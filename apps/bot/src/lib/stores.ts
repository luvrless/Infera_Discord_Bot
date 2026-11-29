import { asPanel } from "./panel";
import {
  ActionRowBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type Interaction,
  type ModalSubmitInteraction,
} from "discord.js";
import { parseJson, type StoreConnection } from "@infera/database";
import { pickStore, runStoreClaim } from "@infera/commands";
import { createLogger, normalizeStoreSettings, renderStorePanel, type StoreProduct, type StoreProvider } from "@infera/shared";
import type { InferaClient } from "../client";

const log = createLogger("stores");

function panelStore(row: StoreConnection) {
  return { id: row.id, provider: row.provider as StoreProvider, name: row.name, storeUrl: row.storeUrl, settings: normalizeStoreSettings(parseJson(row.settings, {})) };
}

/** Handle store buttons and the claim form. Returns true when handled. */
export async function handleStoreInteraction(client: InferaClient, interaction: Interaction): Promise<boolean> {
  if (!(interaction.isButton() || interaction.isModalSubmit()) || !interaction.customId.startsWith("store:")) return false;
  const [, action, id] = interaction.customId.split(":");
  if (!interaction.inCachedGuild() || !id) {
    await interaction.reply({ content: "This only works inside the server.", ephemeral: true }).catch(() => undefined);
    return true;
  }
  try {
    if (action === "claim" && interaction.isButton()) await openClaimForm(client, interaction, id);
    else if (action === "claimf" && interaction.isModalSubmit()) await submitClaim(client, interaction, id);
    else if (action === "refresh" && interaction.isButton()) await refreshFromButton(client, interaction, id);
  } catch (error) {
    log.warn({ err: error, customId: interaction.customId }, "store interaction failed");
    if (!interaction.replied && !interaction.deferred) await interaction.reply({ content: "That didn't work. Try again in a moment.", ephemeral: true }).catch(() => undefined);
  }
  return true;
}

async function openClaimForm(client: InferaClient, interaction: ButtonInteraction<"cached">, storeId: string) {
  const store = await client.services.stores.get(interaction.guildId, storeId);
  if (!store) return interaction.reply({ content: "This store isn't connected anymore.", ephemeral: true });
  if (!normalizeStoreSettings(parseJson(store.settings, {})).claimEnabled) return interaction.reply({ content: "Purchase claiming is turned off.", ephemeral: true });
  const modal = new ModalBuilder()
    .setCustomId(`store:claimf:${store.id}`)
    .setTitle(`Claim a ${store.name} purchase`.slice(0, 45))
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder().setCustomId("invoice").setLabel("Invoice / order ID").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(100).setPlaceholder("Found in your receipt e-mail"),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder().setCustomId("email").setLabel("Checkout e-mail").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(254).setPlaceholder("you@example.com"),
      ),
    );
  return interaction.showModal(modal);
}

async function submitClaim(client: InferaClient, interaction: ModalSubmitInteraction<"cached">, storeId: string) {
  await interaction.deferReply({ ephemeral: true });
  const store = (await client.services.stores.get(interaction.guildId, storeId)) ?? (await pickStore(client.services, interaction.guildId));
  if (!store) return interaction.editReply("This store isn't connected anymore.");
  const member = interaction.member ?? (await interaction.guild.members.fetch(interaction.user.id));
  const outcome = await runStoreClaim(
    client.services,
    interaction.guild,
    member,
    store,
    interaction.fields.getTextInputValue("invoice"),
    interaction.fields.getTextInputValue("email"),
  );
  return interaction.editReply({ content: outcome.message, allowedMentions: { parse: [] } });
}

async function refreshFromButton(client: InferaClient, interaction: ButtonInteraction<"cached">, panelId: string) {
  const panel = await client.services.db.storePanel.findFirst({ where: { id: panelId, guildId: interaction.guildId } });
  if (!panel) return interaction.reply({ content: "This panel isn't active anymore.", ephemeral: true });
  const key = `infera:store:btnrefresh:${panel.id}`;
  if (await client.services.cache.get<boolean>(key)) return interaction.reply({ content: "Stock was just refreshed. Try again in a few seconds.", ephemeral: true });
  await client.services.cache.set(key, true, 20);
  const store = await client.services.stores.get(interaction.guildId, panel.connectionId);
  if (!store) return interaction.reply({ content: "This store isn't connected anymore.", ephemeral: true });
  await interaction.deferUpdate();
  const body = await renderPanelBody(client, store, panel.id, parseJson<string[]>(panel.productIds, []), true);
  await asPanel((payload) => interaction.editReply(payload), body, true);
}

async function renderPanelBody(client: InferaClient, store: StoreConnection, panelId: string, productIds: string[], fresh = false) {
  let products: StoreProduct[] = [];
  let error: string | null = null;
  try {
    products = (await client.services.stores.products(store, { fresh })).filter((product) => product.visibility === "public");
  } catch (err) {
    error = err instanceof Error ? err.message : "Couldn't reach the store.";
  }
  return renderStorePanel(panelStore(store), products, { panelId, productIds, error });
}

/* ---------------------------------------------------------- refresh loop */

let timer: NodeJS.Timeout | null = null;

export function startStoreLoop(client: InferaClient): void {
  if (timer) return;
  timer = setInterval(() => void tick(client).catch((error: Error) => { if (!String(error?.message).startsWith("Lock ")) log.warn({ err: error }, "store tick failed"); }), 60_000);
  timer.unref?.();
}

async function tick(client: InferaClient) {
  await client.services.cache.withLock("infera:store:tick", 55_000, async () => {
    const guildIds = [...client.guilds.cache.keys()];
    if (!guildIds.length) return;
    const stores = await client.services.db.storeConnection.findMany({ where: { guildId: { in: guildIds } } });
    if (!stores.length) return;
    const panels = await client.services.db.storePanel.findMany({ where: { connectionId: { in: stores.map((store) => store.id) } } });
    const now = Date.now();

    for (const store of stores) {
      if (await client.services.platform.isBlacklisted("frozen", store.guildId).catch(() => false)) continue;
      const settings = normalizeStoreSettings(parseJson(store.settings, {}));
      const storePanels = panels.filter((panel) => panel.connectionId === store.id);
      const duePanels: typeof storePanels = [];
      for (const panel of storePanels) {
        const last = (await client.services.cache.get<number>(`infera:store:panelat:${panel.id}`)) ?? 0;
        if (now - last >= panel.refreshMinutes * 60_000 - 5_000) duePanels.push(panel);
      }
      const wantsAlerts = Boolean(settings.alertChannelId && (settings.restockAlerts || settings.outOfStockAlerts));
      if (!duePanels.length && !wantsAlerts) continue;

      // Alerts check stock at most every 2 minutes per store.
      const alertKey = `infera:store:alertat:${store.id}`;
      const alertDue = wantsAlerts && now - ((await client.services.cache.get<number>(alertKey)) ?? 0) >= 115_000;
      if (!duePanels.length && !alertDue) continue;

      let products: StoreProduct[] | null = null;
      let error: string | null = null;
      try {
        products = (await client.services.stores.products(store)).filter((product) => product.visibility === "public");
      } catch (err) {
        error = err instanceof Error ? err.message : "Couldn't reach the store.";
      }

      if (alertDue && products) {
        await client.services.cache.set(alertKey, now, 600);
        await stockAlerts(client, store, settings, products);
      }

      for (const panel of duePanels) {
        await client.services.cache.set(`infera:store:panelat:${panel.id}`, now, 7200);
        const guild = client.guilds.cache.get(store.guildId);
        const channel = guild?.channels.cache.get(panel.channelId);
        if (!channel?.isTextBased()) continue;
        const body = renderStorePanel(panelStore(store), products ?? [], { panelId: panel.id, productIds: parseJson<string[]>(panel.productIds, []), error });
        try {
          await asPanel((payload) => channel.messages.edit(panel.messageId, payload), body, true);
        } catch (err) {
          const code = (err as { code?: number }).code;
          // Message or channel deleted: drop the panel so we stop retrying.
          if (code === 10008 || code === 10003) await client.services.db.storePanel.delete({ where: { id: panel.id } }).catch(() => undefined);
        }
      }
    }
  });
}

async function stockAlerts(client: InferaClient, store: StoreConnection, settings: ReturnType<typeof normalizeStoreSettings>, products: StoreProduct[]) {
  const snapKey = `infera:store:snap:${store.id}`;
  const previous = await client.services.cache.get<Record<string, number | null>>(snapKey);
  const current: Record<string, number | null> = {};
  for (const product of products) current[product.id] = product.stock;
  await client.services.cache.set(snapKey, current, 7 * 86_400);
  if (!previous || !settings.alertChannelId) return; // First look: just remember.

  const restocked = products.filter((product) => {
    const before = previous[product.id];
    return before !== undefined && before !== null && before <= 0 && (product.stock === null || product.stock > 0);
  });
  // Out-of-stock alerts also come instantly from the SellAuth webhook when it's set up.
  const soldOut = store.webhookSecretEnc && store.provider === "sellauth"
    ? []
    : products.filter((product) => {
        const before = previous[product.id];
        return (before === null || (before !== undefined && before > 0)) && product.stock !== null && product.stock <= 0;
      });
  if (!(settings.restockAlerts && restocked.length) && !(settings.outOfStockAlerts && soldOut.length)) return;

  const channel = client.guilds.cache.get(store.guildId)?.channels.cache.get(settings.alertChannelId);
  if (!channel?.isTextBased()) return;
  if (settings.restockAlerts && restocked.length) {
    await channel
      .send({
        content: settings.alertRoleId ? `<@&${settings.alertRoleId}>` : undefined,
        embeds: [
          {
            title: "🟢 Restocked",
            color: 0x22c55e,
            description: restocked
              .slice(0, 15)
              .map((product) => `**${product.name}** · ${product.stock === null ? "unlimited" : product.hideCount ? "back in stock" : `${product.stock} in stock`}${product.price ? ` · ${product.price} ${product.currency}` : ""}${product.url ? ` · [Buy](${product.url})` : ""}`)
              .join("\n"),
            footer: { text: store.name },
            timestamp: new Date().toISOString(),
          },
        ],
        allowedMentions: settings.alertRoleId ? { roles: [settings.alertRoleId] } : { parse: [] },
      })
      .catch(() => undefined);
  }
  if (settings.outOfStockAlerts && soldOut.length) {
    await channel
      .send({
        embeds: [
          {
            title: "🔴 Out of stock",
            color: 0xef4444,
            description: soldOut.slice(0, 15).map((product) => `**${product.name}** just sold out.`).join("\n"),
            footer: { text: store.name },
            timestamp: new Date().toISOString(),
          },
        ],
        allowedMentions: { parse: [] },
      })
      .catch(() => undefined);
  }
}

import { PermissionFlagsBits } from "discord.js";
import { parseJson } from "@infera/database";
import { PermissionLevel, STORE_IDS, discordTimestamp, normalizeStoreSettings, renderStorePanel, type StoreProvider } from "@infera/shared";
import { embed } from "../core/context";
import type { CommandDefinition } from "../core/types";
import { pickStore, runStoreClaim } from "../store-claim";

const NO_STORE = "No store is connected yet. An admin can connect SellAuth or Sellix in the dashboard under **Economy → Stores**.";

const stores: CommandDefinition[] = [
  {
    name: "stock",
    description: "See live stock and prices from the server's store.",
    category: "economy",
    aliases: ["products", "storestock", "restock"],
    usage: "stock [store]",
    slash: true,
    slashOptions: [{ name: "store", description: "Store name (if the server has several)", type: "string", required: false }],
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const store = await pickStore(ctx.services, guild.id, ctx.args.join(" ") || null);
      if (!store) return ctx.error(NO_STORE);
      await ctx.defer();
      let products;
      try {
        products = await ctx.services.stores.publicProducts(store);
      } catch (error) {
        return ctx.error(error instanceof Error ? error.message : "Couldn't reach the store.");
      }
      const body = renderStorePanel(
        { id: store.id, provider: store.provider as StoreProvider, name: store.name, storeUrl: store.storeUrl, settings: normalizeStoreSettings(parseJson(store.settings, {})) },
        products,
        { panelId: "cmd" },
      );
      // No refresh button on a one-off reply.
      const components = (body.components as Array<{ components: Array<{ custom_id?: string }> }>)
        .map((row) => ({ ...row, components: row.components.filter((button) => !button.custom_id?.startsWith("store:refresh:")) }))
        .filter((row) => row.components.length);
      return ctx.reply({ embeds: body.embeds as unknown[], components, allowedMentions: { parse: [] } });
    },
  },
  {
    name: "claim",
    description: "Verify a store purchase to get your buyer roles.",
    category: "economy",
    aliases: ["redeem", "verifypurchase"],
    usage: "claim <invoice id> <e-mail>",
    slash: true,
    cooldownMs: 10_000,
    slashOptions: [
      { name: "invoice", description: "Your invoice / order ID", type: "string", required: true },
      { name: "email", description: "The e-mail you used at checkout", type: "string", required: true },
      { name: "store", description: "Store name (if the server has several)", type: "string", required: false },
    ],
    async execute(ctx) {
      const guild = ctx.requireGuild();
      if (!ctx.isSlash) {
        // Never leave an e-mail sitting in a public channel.
        await ctx.message?.delete().catch(() => undefined);
        return ctx.error("For your privacy, use **/claim** or the **Claim purchase** button on the store panel.");
      }
      const [invoice, email, storeName] = ctx.args;
      if (!invoice || !email) return ctx.error("Give your invoice ID and the e-mail you used at checkout.");
      const store = await pickStore(ctx.services, guild.id, storeName ?? null);
      if (!store) return ctx.error(NO_STORE);
      const member = ctx.member ?? (await guild.members.fetch(ctx.user.id));
      await ctx.defer(true);
      const outcome = await runStoreClaim(ctx.services, guild, member, store, invoice, email);
      return ctx.reply({ content: outcome.message, ephemeral: true, allowedMentions: { parse: [] } });
    },
  },
  {
    name: "storeclaims",
    description: "See the store purchases a member has claimed.",
    category: "economy",
    aliases: ["purchases"],
    usage: "storeclaims [member]",
    level: PermissionLevel.Moderator,
    userPermissions: [PermissionFlagsBits.ManageRoles],
    slash: true,
    slashOptions: [{ name: "member", description: "Member to check", type: "user", required: false }],
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const user = ctx.args[0] ? await ctx.resolveUser(ctx.args[0]) : ctx.user;
      const claims = await ctx.services.db.storeClaim.findMany({ where: { guildId: guild.id, userId: user.id }, orderBy: { createdAt: "desc" }, take: 15 });
      if (!claims.length) return ctx.ok(`${user} hasn't claimed any purchases.`);
      return ctx.reply({
        embeds: [
          embed({
            title: `Purchases claimed by ${user.username}`,
            description: claims
              .map((claim) => `\`${claim.invoiceId}\` · ${parseJson<string[]>(claim.products, []).join(", ").slice(0, 80) || "—"} · ${claim.total ?? "?"} ${claim.currency ?? ""} · ${discordTimestamp(claim.createdAt, "R")}`)
              .join("\n"),
          }),
        ],
      });
    },
  },
  {
    name: "claimpanel",
    description: "Post a button members can use to verify their purchases.",
    category: "economy",
    usage: "claimpanel [store]",
    level: PermissionLevel.Admin,
    userPermissions: [PermissionFlagsBits.ManageGuild],
    slash: true,
    slashOptions: [{ name: "store", description: "Store name (if the server has several)", type: "string", required: false }],
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const store = await pickStore(ctx.services, guild.id, ctx.args.join(" ") || null);
      if (!store) return ctx.error(NO_STORE);
      const settings = normalizeStoreSettings(parseJson(store.settings, {}));
      if (!settings.claimEnabled) return ctx.error("Purchase claiming is turned off for this store. Turn it on in the dashboard.");
      return ctx.reply({
        embeds: [
          embed({
            title: "🧾 Claim your purchase",
            description: `Bought something from **${store.name}**? Press the button and enter your invoice ID and checkout e-mail to get your buyer roles.\n-# Your e-mail is only checked against the invoice and never shown to anyone.`,
            color: Number.parseInt(settings.panelColor.slice(1), 16),
          }),
        ],
        components: [
          {
            type: 1,
            components: [
              { type: 2, style: 1, label: "Claim purchase", emoji: { name: "🧾" }, custom_id: STORE_IDS.claim(store.id) },
              ...(store.storeUrl ? [{ type: 2, style: 5, label: "Open store", emoji: { name: "🛒" }, url: store.storeUrl }] : []),
            ],
          },
        ],
      });
    },
  },
];

export default stores;

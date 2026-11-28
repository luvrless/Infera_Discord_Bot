import type { Guild, GuildMember } from "discord.js";
import { parseJson, type StoreConnection } from "@infera/database";
import type { ServiceContainer } from "@infera/services";
import { normalizeStoreSettings } from "@infera/shared";

export interface StoreClaimOutcome {
  ok: boolean;
  message: string;
  granted: string[];
  failed: string[];
}

/** Verify a purchase and give the configured roles. Shared by /claim and the panel button. */
export async function runStoreClaim(
  services: ServiceContainer,
  guild: Guild,
  member: GuildMember,
  store: StoreConnection,
  invoiceId: string,
  email: string,
): Promise<StoreClaimOutcome> {
  const result = await services.stores.claim(store, member.id, invoiceId, email);
  if (!result.ok || !result.invoice) return { ok: false, message: result.message, granted: [], failed: [] };

  const granted: string[] = [];
  const failed: string[] = [];
  const me = guild.members.me;
  for (const roleId of result.roles ?? []) {
    const role = guild.roles.cache.get(roleId);
    if (!role || role.managed || (me && role.position >= me.roles.highest.position)) {
      failed.push(roleId);
      continue;
    }
    try {
      await member.roles.add(role, `Verified ${store.name} purchase ${result.invoice.id}`);
      granted.push(roleId);
    } catch {
      failed.push(roleId);
    }
  }

  const settings = normalizeStoreSettings(parseJson(store.settings, {}));
  if (settings.claimLogChannelId) {
    const channel = guild.channels.cache.get(settings.claimLogChannelId);
    if (channel?.isTextBased()) {
      await channel
        .send({
          embeds: [
            {
              title: "🧾 Purchase claimed",
              color: 0x22c55e,
              description: [
                `**Member:** ${member} (\`${member.id}\`)`,
                `**Invoice:** \`${result.invoice.id}\``,
                `**Products:** ${result.invoice.productNames.join(", ").slice(0, 500) || "—"}`,
                `**Total:** ${result.invoice.total} ${result.invoice.currency}`,
                granted.length ? `**Roles:** ${granted.map((id) => `<@&${id}>`).join(" ")}` : null,
                failed.length ? `⚠️ Couldn't give ${failed.map((id) => `<@&${id}>`).join(" ")}. Move INFERA's role above them.` : null,
              ]
                .filter(Boolean)
                .join("\n"),
              footer: { text: store.name },
              timestamp: new Date().toISOString(),
            },
          ],
          allowedMentions: { parse: [] },
        })
        .catch(() => undefined);
    }
  }

  const lines = [`✅ Purchase verified: **${result.invoice.productNames.join(", ").slice(0, 300) || "your order"}**.`];
  if (granted.length) lines.push(`You got ${granted.map((id) => `<@&${id}>`).join(" ")}.`);
  if (failed.length) lines.push("Some roles couldn't be given. The staff were notified." );
  return { ok: true, message: lines.join("\n"), granted, failed };
}

/** Find the store a member means: by name/id, or the only one connected. */
export async function pickStore(services: ServiceContainer, guildId: string, query?: string | null): Promise<StoreConnection | null> {
  const stores = await services.db.storeConnection.findMany({ where: { guildId }, orderBy: { createdAt: "asc" } });
  if (!stores.length) return null;
  if (!query) return stores[0] ?? null;
  const needle = query.toLowerCase();
  return stores.find((store) => store.id === query || store.name.toLowerCase() === needle) ?? stores.find((store) => store.name.toLowerCase().includes(needle)) ?? null;
}

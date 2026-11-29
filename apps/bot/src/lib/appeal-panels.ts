import { createLogger } from "@infera/shared";
import type { Message } from "discord.js";
import type { InferaClient } from "../client";

const log = createLogger("appeal-panels");
const ID_PATTERNS = [/apl:(?:approved|rejected):([a-z0-9]{20,40})/, /Appeal ([a-z0-9]{20,40})/];

function appealIdOf(message: Message): string | null {
  const haystack = [
    ...message.components.flatMap((row) => JSON.stringify(row.toJSON())),
    ...message.embeds.map((embed) => embed.footer?.text ?? ""),
  ].join(" ");
  for (const pattern of ID_PATTERNS) {
    const match = pattern.exec(haystack);
    if (match) return match[1]!;
  }
  return null;
}

/**
 * Brings older appeal review messages up to date once: they become the new
 * panel, and decided appeals show "case solved" with their buttons disabled.
 */
export async function refreshOldAppealPanels(client: InferaClient): Promise<void> {
  const appeals = await client.services.db.moderationAppeal.findMany({
    where: { reviewMessageId: null, createdAt: { gt: new Date(Date.now() - 180 * 86_400_000) } },
    select: { id: true, guildId: true },
  });
  if (!appeals.length) return;
  const byGuild = new Map<string, Set<string>>();
  for (const row of appeals) byGuild.set(row.guildId, (byGuild.get(row.guildId) ?? new Set()).add(row.id));

  let updated = 0;
  for (const [guildId, ids] of byGuild) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) continue;
    const channelId = await client.services.config.getValue<string | null>(guildId, "moderation.appeals_channel").catch(() => null);
    const channel = channelId ? guild.channels.cache.get(channelId) : null;
    if (!channel?.isTextBased()) continue;
    const messages = await channel.messages.fetch({ limit: 100 }).catch(() => null);
    if (!messages) continue;
    for (const message of messages.values()) {
      if (message.author.id !== client.user?.id) continue;
      const appealId = appealIdOf(message);
      if (!appealId || !ids.has(appealId)) continue;
      if (await client.services.appeals.refreshReviewMessage(appealId, { channelId: channel.id, messageId: message.id }).catch(() => false)) updated += 1;
      await new Promise((resolve) => setTimeout(resolve, 750));
    }
  }
  if (updated) log.info({ updated }, "refreshed old appeal panels");
}

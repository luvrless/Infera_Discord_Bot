import { createHash } from "node:crypto";
import { DiscordPermissions, IS_COMPONENTS_V2, createLogger, truncate } from "@infera/shared";
import type { Message } from "discord.js";
import type { InferaClient } from "../client";
import { sendLog } from "./logging";
import type { Values } from "./values";

/**
 * Flood protection: Discord's native AutoMod has no message-rate rule, so INFERA
 * watches for bursts (too many messages, across channels) and repeated copies,
 * deletes the whole burst and applies the server's action.
 */

const log = createLogger("bot:flood");
const DUPLICATE_WINDOW_MS = 30_000;

interface Seen {
  at: number;
  channelId: string;
  messageId: string;
  hash: string;
}

const recent = new Map<string, Seen[]>();
const cooldown = new Map<string, number>();

export function sweepFloodHistory(): void {
  const cutoff = Date.now() - 2 * 60_000;
  for (const [key, list] of recent) {
    const kept = list.filter((entry) => entry.at >= cutoff);
    if (kept.length) recent.set(key, kept);
    else recent.delete(key);
  }
  for (const [key, until] of cooldown) if (until < Date.now()) cooldown.delete(key);
}

const fingerprint = (message: Message) =>
  createHash("sha1")
    .update(`${message.content.trim().toLowerCase()}|${message.attachments.map((file) => file.name).join(",")}|${message.stickers.map((sticker) => sticker.id).join(",")}`)
    .digest("hex");

/** Returns true when the message was part of a flood and was handled. */
export async function checkFlood(client: InferaClient, message: Message, values: Values): Promise<boolean> {
  const guild = message.guild;
  const member = message.member;
  if (!guild || !member || !values.bool("automod.flood.enabled", true)) return false;
  if (member.permissions.has(DiscordPermissions.Administrator) || member.permissions.has(DiscordPermissions.ManageMessages)) return false;
  if (values.list("automod.flood.exempt_channels").includes(message.channelId)) return false;
  if (values.list("automod.flood.exempt_roles").some((roleId) => member.roles.cache.has(roleId))) return false;

  const key = `${guild.id}:${message.author.id}`;
  const now = Date.now();
  const limit = Math.max(3, values.num("automod.flood.messages", 6));
  const windowMs = Math.max(2, values.num("automod.flood.seconds", 6)) * 1000;
  const duplicates = Math.max(0, values.num("automod.flood.duplicates", 3));
  const list = (recent.get(key) ?? []).filter((entry) => entry.at >= now - Math.max(windowMs, DUPLICATE_WINDOW_MS));
  const hash = fingerprint(message);
  list.push({ at: now, channelId: message.channelId, messageId: message.id, hash });
  recent.set(key, list);

  // Still cleaning up after a flood: remove follow-up messages right away.
  if ((cooldown.get(key) ?? 0) > now) {
    await message.delete().catch(() => undefined);
    return true;
  }

  const burst = list.filter((entry) => entry.at >= now - windowMs);
  const copies = list.filter((entry) => entry.hash === hash && entry.at >= now - DUPLICATE_WINDOW_MS);
  const byRate = burst.length >= limit;
  const byCopies = duplicates > 0 && message.content.trim().length > 0 && copies.length >= duplicates;
  if (!byRate && !byCopies) return false;

  cooldown.set(key, now + 15_000);
  const flood = byRate ? burst : copies;
  recent.set(key, []);
  const reason = byRate ? `Message flood: ${flood.length} messages in ${Math.round(windowMs / 1000)}s` : `Repeated the same message ${flood.length} times`;

  // Delete the whole burst, grouped per channel.
  const perChannel = new Map<string, string[]>();
  for (const entry of flood) perChannel.set(entry.channelId, [...(perChannel.get(entry.channelId) ?? []), entry.messageId]);
  let deleted = 0;
  for (const [channelId, ids] of perChannel) {
    const channel = guild.channels.cache.get(channelId);
    if (!channel?.isTextBased() || !("bulkDelete" in channel)) continue;
    const result = ids.length > 1 ? await channel.bulkDelete(ids, true).catch(() => null) : await channel.messages.delete(ids[0]!).then(() => ({ size: 1 })).catch(() => null);
    deleted += result?.size ?? 0;
  }

  const action = values.str("automod.flood.action", "timeout");
  const actorId = client.user?.id ?? "0";
  try {
    if (action === "timeout") await client.services.moderation.timeout(guild.id, actorId, message.author.id, { durationMs: Math.max(1, values.num("automod.flood.timeout_minutes", 10)) * 60_000, reason });
    else if (action === "warn") await client.services.moderation.warn(guild.id, actorId, message.author.id, reason);
    else if (action === "kick") await client.services.moderation.kick(guild.id, actorId, message.author.id, { reason });
    else if (action === "ban") await client.services.moderation.ban(guild.id, actorId, message.author.id, { reason, deleteMessageSeconds: 3600 });
  } catch (error) {
    log.warn({ err: error, guildId: guild.id, userId: message.author.id, action }, "flood action failed");
  }

  const alertChannelId = values.str("automod.flood.alert_channel", "");
  if (/^\d{17,20}$/.test(alertChannelId)) {
    await client.services.discord
      .sendMessage(alertChannelId, {
        flags: IS_COMPONENTS_V2,
        allowed_mentions: { parse: [] },
        components: [
          {
            type: 17,
            accent_color: 0xef4444,
            components: [
              { type: 10, content: `### 🌊 Flood stopped\n<@${message.author.id}> · \`${message.author.id}\`\n${reason}` },
              { type: 14, divider: true, spacing: 1 },
              { type: 10, content: `**Deleted** ${deleted} message${deleted === 1 ? "" : "s"} in ${[...perChannel.keys()].map((id) => `<#${id}>`).join(", ")}\n**Action** ${action === "timeout" ? `timeout (${values.num("automod.flood.timeout_minutes", 10)} min)` : action}\n**Sample** ${truncate(message.content || "(no text)", 300)}` },
              { type: 10, content: `-# INFERA flood protection · <t:${Math.floor(now / 1000)}:T>` },
            ],
          },
        ],
      })
      .catch(() => undefined);
  }
  await sendLog(client, guild, "moderation_events", {
    title: "AutoMod · Flood protection",
    description: reason,
    fields: [
      { name: "Member", value: `<@${message.author.id}>`, inline: true },
      { name: "Deleted", value: String(deleted), inline: true },
      { name: "Action", value: action, inline: true },
    ],
    color: 0xed4245,
  }).catch(() => undefined);
  await client.services.analytics.recordMetric(guild.id, "automod").catch(() => undefined);
  return true;
}

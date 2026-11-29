import type { Message, PartialMessage } from "discord.js";
import { afkKey, afkSetKey, editSnipeKey, snipeKey, type AfkEntry, type SnipeEntry } from "@infera/commands";
import type { InferaClient } from "../client";

const SNIPE_TTL = 15 * 60;

/** Clears the author's AFK and tells people when they mention someone AFK. */
export async function handleAfk(client: InferaClient, message: Message<true>): Promise<void> {
  const cache = client.services.cache;
  const set = (await cache.get<string[]>(afkSetKey(message.guildId))) ?? [];
  if (!set.length) return;
  if (set.includes(message.author.id)) {
    const entry = await cache.get<AfkEntry>(afkKey(message.guildId, message.author.id));
    await cache.del(afkKey(message.guildId, message.author.id));
    await cache.set(afkSetKey(message.guildId), set.filter((id) => id !== message.author.id), 7 * 86_400);
    // Ignore the message that set AFK in the first place.
    if (entry && Date.now() - entry.since > 5_000) {
      const reply = await message.reply({ content: `👋 Welcome back ${message.author}, your AFK was removed.`, allowedMentions: { parse: [] } }).catch(() => null);
      if (reply) setTimeout(() => void reply.delete().catch(() => undefined), 8_000);
    }
  }
  const mentioned = [...message.mentions.users.keys()].filter((id) => id !== message.author.id && set.includes(id)).slice(0, 3);
  const lines: string[] = [];
  for (const id of mentioned) {
    const entry = await cache.get<AfkEntry>(afkKey(message.guildId, id));
    if (entry) lines.push(`💤 <@${id}> is AFK: ${entry.reason} (<t:${Math.floor(entry.since / 1000)}:R>)`);
  }
  if (lines.length) await message.reply({ content: lines.join("\n"), allowedMentions: { parse: [] } }).catch(() => undefined);
}

export async function recordDeleted(client: InferaClient, message: Message | PartialMessage): Promise<void> {
  if (!message.inGuild() || message.author?.bot || (!message.content && !message.attachments.size)) return;
  const entry: SnipeEntry = {
    authorId: message.author.id,
    authorTag: message.author.tag,
    avatarUrl: message.author.displayAvatarURL({ size: 64 }),
    content: (message.content ?? "").slice(0, 2000),
    attachments: [...message.attachments.values()].map((a) => a.name).slice(0, 5),
    at: Date.now(),
  };
  await client.services.cache.set(snipeKey(message.channelId), entry, SNIPE_TTL);
}

export async function recordEdited(client: InferaClient, before: Message | PartialMessage, after: Message | PartialMessage): Promise<void> {
  if (!after.inGuild() || after.author?.bot || !before.content || before.content === after.content) return;
  const entry: SnipeEntry = {
    authorId: after.author.id,
    authorTag: after.author.tag,
    avatarUrl: after.author.displayAvatarURL({ size: 64 }),
    content: (after.content ?? "").slice(0, 2000),
    before: before.content.slice(0, 2000),
    attachments: [],
    at: Date.now(),
  };
  await client.services.cache.set(editSnipeKey(after.channelId), entry, SNIPE_TTL);
}

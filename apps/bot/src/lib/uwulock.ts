import { createLogger, uwuify } from "@infera/shared";
import { PermissionFlagsBits, type Message, type TextChannel, type Webhook } from "discord.js";
import type { InferaClient } from "../client";

const log = createLogger("bot:uwulock");
const webhookCache = new Map<string, Webhook>();

export const uwuLockKey = (guildId: string) => `infera:uwulock:${guildId}`;

/** User ids that are uwu-locked in a server (cached 60 s; commands clear it). */
async function lockedUsers(client: InferaClient, guildId: string): Promise<string[]> {
  return client.services.cache.getOrSet(uwuLockKey(guildId), 60, async () =>
    (await client.services.db.uwuLock.findMany({ where: { guildId }, select: { userId: true } })).map((row) => row.userId),
  );
}

async function channelWebhook(client: InferaClient, channel: TextChannel): Promise<Webhook | null> {
  const cached = webhookCache.get(channel.id);
  if (cached) return cached;
  const hooks = await channel.fetchWebhooks().catch(() => null);
  let hook = hooks?.find((entry) => entry.owner?.id === client.user?.id && entry.name === "INFERA uwulock") ?? null;
  if (!hook) hook = await channel.createWebhook({ name: "INFERA uwulock", reason: "uwulock" }).catch(() => null);
  if (hook) webhookCache.set(channel.id, hook);
  return hook;
}

/**
 * If the author is uwu-locked: delete their message and repost an uwu
 * version through a webhook that looks like them. Returns true when handled.
 */
export async function handleUwuLock(client: InferaClient, message: Message<true>): Promise<boolean> {
  if (!message.content || message.webhookId) return false;
  const locked = await lockedUsers(client, message.guildId).catch(() => [] as string[]);
  if (!locked.includes(message.author.id)) return false;
  const channel = message.channel;
  if (channel.isThread() || !("fetchWebhooks" in channel)) return false;
  const me = message.guild.members.me;
  if (!me || !channel.permissionsFor(me)?.has([PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ManageWebhooks])) return false;
  const hook = await channelWebhook(client, channel as TextChannel);
  if (!hook) return false;
  await message.delete().catch(() => undefined);
  await hook
    .send({
      content: uwuify(message.content),
      username: (message.member?.displayName ?? message.author.username).slice(0, 80),
      avatarURL: message.member?.displayAvatarURL({ size: 128 }) ?? message.author.displayAvatarURL({ size: 128 }),
      allowedMentions: { parse: [] },
    })
    .catch((error: unknown) => {
      log.warn({ err: error, guildId: message.guildId }, "uwulock webhook failed");
      webhookCache.delete(channel.id);
    });
  return true;
}

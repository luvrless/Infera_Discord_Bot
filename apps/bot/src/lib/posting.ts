import type { Message } from "discord.js";
import { postBody } from "@infera/services";
import { createLogger } from "@infera/shared";
import type { InferaClient } from "../client";

const log = createLogger("bot:posting");
const pending = new Map<string, NodeJS.Timeout>();
/** Channels with activity since the last timer post (for "only when active"). */
const active = new Set<string>();

/** Called for every guild message: re-posts the channel's sticky after a quiet period. */
export async function handleStickyMessage(client: InferaClient, message: Message): Promise<void> {
  if (!message.inGuild()) return;
  active.add(message.channelId);
  if (message.author.id === client.user?.id) return;
  const channels = await client.services.posting.stickyChannels(message.guildId).catch(() => [] as string[]);
  if (!channels.includes(message.channelId)) return;
  const key = message.channelId;
  const existing = pending.get(key);
  if (existing) clearTimeout(existing);
  const sticky = await client.services.posting.sticky(message.channelId);
  if (!sticky?.enabled) return;
  pending.set(
    key,
    setTimeout(() => {
      pending.delete(key);
      void repostSticky(client, message.channelId).catch((error) => log.warn({ err: error, channelId: key }, "sticky repost failed"));
    }, sticky.delaySeconds * 1000),
  );
}

export async function repostSticky(client: InferaClient, channelId: string): Promise<boolean> {
  const sticky = await client.services.posting.sticky(channelId);
  if (!sticky?.enabled) return false;
  const channel = client.channels.cache.get(channelId);
  if (!channel?.isTextBased() || !("send" in channel)) return false;
  if (sticky.lastMessageId) {
    // Already at the bottom: nothing to do.
    if (channel.lastMessageId === sticky.lastMessageId) return true;
    await channel.messages.delete(sticky.lastMessageId).catch(() => undefined);
  }
  const sent = await channel.send(postBody(sticky) as never);
  await client.services.posting.markStickyPosted(sticky.id, sent.id);
  return true;
}

/* ---------------------------------------------------------------- timers */

let timer: NodeJS.Timeout | null = null;

export function startTimerLoop(client: InferaClient): void {
  if (timer) return;
  timer = setInterval(() => void runTimers(client).catch((error: Error) => { if (!String(error?.message).startsWith("Lock ")) log.warn({ err: error }, "timer tick failed"); }), 30_000);
  timer.unref?.();
}

async function runTimers(client: InferaClient) {
  const guildIds = [...client.guilds.cache.keys()];
  if (!guildIds.length) return;
  await client.services.cache.withLock("infera:timers:tick", 25_000, async () => {
    const due = await client.services.posting.dueTimers(guildIds);
    for (const row of due) {
      let messageId: string | null = null;
      try {
        if (await client.services.platform.isBlacklisted("frozen", row.guildId).catch(() => false)) {
          await client.services.posting.markTimerRun(row, null);
          continue;
        }
        const channel = client.channels.cache.get(row.channelId);
        const skip = row.requireActivity && row.lastRunAt && !active.has(row.channelId);
        if (channel?.isTextBased() && "send" in channel && !skip) {
          if (row.deletePrevious && row.lastMessageId) await channel.messages.delete(row.lastMessageId).catch(() => undefined);
          const sent = await channel.send(postBody(row) as never);
          messageId = sent.id;
          active.delete(row.channelId);
        }
      } catch (error) {
        log.warn({ err: error, timerId: row.id }, "timer post failed");
      }
      await client.services.posting.markTimerRun(row, messageId);
    }
  });
}

import type { ChannelTimer, PrismaClient, StickyMessage } from "@infera/database";
import { ErrorCode, InferaError, toComponentsV2, type Cache } from "@infera/shared";

export const MAX_STICKIES = 25;
export const MAX_TIMERS = 25;
export const MIN_TIMER_MINUTES = 5;

const HEX = /^#[0-9a-fA-F]{6}$/;
const SNOWFLAKE = /^\d{17,20}$/;

export interface PostInput {
  content?: unknown;
  style?: unknown;
  embedTitle?: unknown;
  embedColor?: unknown;
}

/** Raw Discord body for a sticky or timer post. */
export function postBody(row: { content: string; style: string; embedTitle: string | null; embedColor: string | null }): Record<string, unknown> {
  if (row.style === "panel") {
    const color = Number.parseInt((row.embedColor && HEX.test(row.embedColor) ? row.embedColor : "#3B82F6").slice(1), 16);
    const converted = toComponentsV2({ embeds: [{ ...(row.embedTitle ? { title: row.embedTitle } : {}), description: row.content, color }] });
    if (converted) return { components: converted.components, flags: converted.flags, allowed_mentions: { parse: [] } };
  }
  if (row.style === "embed" || row.style === "panel") {
    return {
      embeds: [{ ...(row.embedTitle ? { title: row.embedTitle } : {}), description: row.content, color: Number.parseInt((row.embedColor && HEX.test(row.embedColor) ? row.embedColor : "#3B82F6").slice(1), 16) }],
      allowed_mentions: { parse: [] },
    };
  }
  return { content: row.content, allowed_mentions: { parse: [] } };
}

function cleanPost(input: PostInput, partial = false) {
  const style = input.style === "embed" || input.style === "panel" ? input.style : input.style === "text" ? "text" : undefined;
  const max = style === "text" || style === undefined ? 2000 : 4000;
  const out: Record<string, unknown> = {};
  if (input.content !== undefined || !partial) {
    const content = typeof input.content === "string" ? input.content.trim().slice(0, max) : "";
    if (!content) throw new InferaError("Write the message first", { code: ErrorCode.VALIDATION_ERROR });
    out.content = content;
  }
  if (style || !partial) out.style = style ?? "text";
  if (input.embedTitle !== undefined) out.embedTitle = typeof input.embedTitle === "string" && input.embedTitle.trim() ? input.embedTitle.trim().slice(0, 256) : null;
  if (input.embedColor !== undefined) out.embedColor = typeof input.embedColor === "string" && HEX.test(input.embedColor) ? input.embedColor : null;
  return out;
}

export class PostingService {
  /** Set by the container: plan limits for a server. */
  limitsFor?: (guildId: string) => Promise<{ stickies: number; timers: number }>;

  constructor(
    private readonly db: PrismaClient,
    private readonly cache: Cache,
  ) {}

  /* --------------------------------------------------------------- sticky */

  stickies(guildId: string): Promise<StickyMessage[]> {
    return this.db.stickyMessage.findMany({ where: { guildId }, orderBy: { createdAt: "asc" } });
  }

  /** Channel ids with an enabled sticky, cached for the message hot path. */
  async stickyChannels(guildId: string): Promise<string[]> {
    return this.cache.getOrSet(`infera:sticky:${guildId}`, 120, async () =>
      (await this.db.stickyMessage.findMany({ where: { guildId, enabled: true }, select: { channelId: true } })).map((row) => row.channelId),
    );
  }

  async setSticky(guildId: string, channelId: string, actorId: string, input: PostInput & { delaySeconds?: unknown; enabled?: unknown }): Promise<StickyMessage> {
    if (!SNOWFLAKE.test(channelId)) throw new InferaError("Pick a channel", { code: ErrorCode.VALIDATION_ERROR });
    const existing = await this.db.stickyMessage.findUnique({ where: { channelId } });
    if (existing && existing.guildId !== guildId) throw new InferaError("That channel isn't in this server", { code: ErrorCode.VALIDATION_ERROR });
    const maxStickies = Math.min(MAX_STICKIES, (await this.limitsFor?.(guildId))?.stickies ?? MAX_STICKIES);
    if (!existing && (await this.db.stickyMessage.count({ where: { guildId } })) >= maxStickies)
      throw new InferaError(maxStickies < MAX_STICKIES ? `Free servers can have up to ${maxStickies} sticky messages. Premium raises it to ${MAX_STICKIES}.` : `A server can have up to ${MAX_STICKIES} sticky messages.`, { code: ErrorCode.VALIDATION_ERROR });
    const post = cleanPost(input, Boolean(existing));
    const delay = input.delaySeconds === undefined ? undefined : Math.min(600, Math.max(3, Math.round(Number(input.delaySeconds) || 10)));
    const row = existing
      ? await this.db.stickyMessage.update({
          where: { id: existing.id },
          data: { ...post, ...(delay !== undefined ? { delaySeconds: delay } : {}), ...(typeof input.enabled === "boolean" ? { enabled: input.enabled } : {}) },
        })
      : await this.db.stickyMessage.create({
          data: { guildId, channelId, createdBy: actorId, ...(post as { content: string; style: string }), ...(delay !== undefined ? { delaySeconds: delay } : {}) },
        });
    await this.cache.del(`infera:sticky:${guildId}`);
    return row;
  }

  async removeSticky(guildId: string, channelId: string): Promise<StickyMessage | null> {
    const row = await this.db.stickyMessage.findFirst({ where: { guildId, channelId } });
    if (!row) return null;
    await this.db.stickyMessage.delete({ where: { id: row.id } });
    await this.cache.del(`infera:sticky:${guildId}`);
    return row;
  }

  sticky(channelId: string): Promise<StickyMessage | null> {
    return this.db.stickyMessage.findUnique({ where: { channelId } });
  }

  async markStickyPosted(id: string, messageId: string): Promise<void> {
    await this.db.stickyMessage.update({ where: { id }, data: { lastMessageId: messageId } }).catch(() => undefined);
  }

  /* --------------------------------------------------------------- timers */

  timers(guildId: string): Promise<ChannelTimer[]> {
    return this.db.channelTimer.findMany({ where: { guildId }, orderBy: { createdAt: "asc" } });
  }

  async createTimer(
    guildId: string,
    actorId: string,
    input: PostInput & { channelId?: unknown; name?: unknown; intervalMinutes?: unknown; requireActivity?: unknown; deletePrevious?: unknown; startAt?: unknown },
  ): Promise<ChannelTimer> {
    if (typeof input.channelId !== "string" || !SNOWFLAKE.test(input.channelId)) throw new InferaError("Pick a channel", { code: ErrorCode.VALIDATION_ERROR });
    const maxTimers = Math.min(MAX_TIMERS, (await this.limitsFor?.(guildId))?.timers ?? MAX_TIMERS);
    if ((await this.db.channelTimer.count({ where: { guildId } })) >= maxTimers)
      throw new InferaError(maxTimers < MAX_TIMERS ? `Free servers can have up to ${maxTimers} timers. Premium raises it to ${MAX_TIMERS}.` : `A server can have up to ${MAX_TIMERS} timers.`, { code: ErrorCode.VALIDATION_ERROR });
    const interval = Math.min(43_200, Math.max(MIN_TIMER_MINUTES, Math.round(Number(input.intervalMinutes) || 60)));
    const start = typeof input.startAt === "string" && !Number.isNaN(new Date(input.startAt).getTime()) ? new Date(input.startAt) : new Date(Date.now() + interval * 60_000);
    const post = cleanPost(input) as { content: string; style: string; embedTitle?: string | null; embedColor?: string | null };
    return this.db.channelTimer.create({
      data: {
        guildId,
        channelId: input.channelId,
        name: typeof input.name === "string" && input.name.trim() ? input.name.trim().slice(0, 60) : "Timer",
        ...post,
        intervalMinutes: interval,
        requireActivity: input.requireActivity === true,
        deletePrevious: input.deletePrevious === true,
        nextRunAt: start.getTime() < Date.now() ? new Date(Date.now() + 60_000) : start,
        createdBy: actorId,
      },
    });
  }

  async updateTimer(
    guildId: string,
    id: string,
    input: PostInput & { channelId?: unknown; name?: unknown; intervalMinutes?: unknown; requireActivity?: unknown; deletePrevious?: unknown; enabled?: unknown },
  ): Promise<ChannelTimer> {
    const row = await this.db.channelTimer.findFirst({ where: { id, guildId } });
    if (!row) throw new InferaError("Timer not found", { code: ErrorCode.NOT_FOUND });
    const data: Record<string, unknown> = cleanPost(input, true);
    if (typeof input.channelId === "string" && SNOWFLAKE.test(input.channelId)) data.channelId = input.channelId;
    if (typeof input.name === "string" && input.name.trim()) data.name = input.name.trim().slice(0, 60);
    if (input.intervalMinutes !== undefined) {
      const interval = Math.min(43_200, Math.max(MIN_TIMER_MINUTES, Math.round(Number(input.intervalMinutes) || 60)));
      data.intervalMinutes = interval;
      data.nextRunAt = new Date(Date.now() + interval * 60_000);
    }
    if (typeof input.requireActivity === "boolean") data.requireActivity = input.requireActivity;
    if (typeof input.deletePrevious === "boolean") data.deletePrevious = input.deletePrevious;
    if (typeof input.enabled === "boolean") {
      data.enabled = input.enabled;
      if (input.enabled && !row.enabled) data.nextRunAt = new Date(Date.now() + row.intervalMinutes * 60_000);
    }
    return this.db.channelTimer.update({ where: { id }, data });
  }

  async removeTimer(guildId: string, id: string): Promise<boolean> {
    const result = await this.db.channelTimer.deleteMany({ where: { id, guildId } });
    return result.count > 0;
  }

  dueTimers(guildIds: string[], now = new Date()): Promise<ChannelTimer[]> {
    return this.db.channelTimer.findMany({ where: { enabled: true, nextRunAt: { lte: now }, guildId: { in: guildIds } }, take: 50, orderBy: { nextRunAt: "asc" } });
  }

  async markTimerRun(row: ChannelTimer, messageId: string | null): Promise<void> {
    const next = new Date(Math.max(Date.now(), row.nextRunAt.getTime()) + row.intervalMinutes * 60_000);
    await this.db.channelTimer.update({
      where: { id: row.id },
      data: { nextRunAt: next, lastRunAt: messageId ? new Date() : row.lastRunAt, ...(messageId ? { lastMessageId: messageId } : {}) },
    });
  }
}

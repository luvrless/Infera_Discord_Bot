import { randomInt } from "node:crypto";
import { parseJson, type Giveaway, type PrismaClient } from "@infera/database";
import { ErrorCode, IS_COMPONENTS_V2, InferaError, discordTimestamp, safeImageUrl } from "@infera/shared";
import type { AnalyticsService } from "./analytics-service";
import type { GuildConfigService } from "./config-service";
import type { DiscordApi } from "./discord-api";
import type { RealtimeService } from "./realtime-service";

export interface CreateGiveawayInput {
  guildId: string;
  channelId: string;
  hostId: string;
  prize: string;
  winners?: number;
  durationSeconds?: number;
  requiredRoles?: string[];
  excludedRoles?: string[];
  description?: string | null;
  imageUrl?: string | null;
  /** Extra entries per role, e.g. { boosterRoleId: 2 }. */
  bonusRoles?: Record<string, number>;
  minAccountDays?: number;
  minMemberDays?: number;
  winnerRoleId?: string | null;
  pingRoleId?: string | null;
}

const SNOWFLAKE = /^\d{17,20}$/;
const DISCORD_EPOCH = 1420070400000n;
const accountAgeDays = (userId: string) => (Date.now() - Number((BigInt(userId) >> 22n) + DISCORD_EPOCH)) / 86_400_000;

type PanelState = "active" | "ended" | "cancelled";

/**
 * Giveaways as live Components V2 panels: the countdown is a Discord timestamp
 * (it ticks on every client), the entry count updates as people join, and the
 * panel turns into a results panel the moment the giveaway ends.
 */
export class GiveawayService {
  private readonly refreshTimers = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly db: PrismaClient,
    private readonly discord: DiscordApi,
    private readonly config: GuildConfigService,
    private readonly realtime: RealtimeService,
    private readonly analytics: AnalyticsService,
  ) {}

  private async assertEnabled(guildId: string): Promise<void> {
    const enabled = await this.config.getValue<boolean>(guildId, "giveaways.enabled");
    if (!enabled) {
      throw new InferaError("Giveaways are disabled", {
        code: ErrorCode.FEATURE_DISABLED,
        messageKey: "giveaways.disabled",
      });
    }
  }

  /* --------------------------------------------------------------- panel */

  private panel(giveaway: Giveaway, state: PanelState, info: { entries: number; winners?: string[]; actorId?: string }): Record<string, unknown> {
    const required = parseJson<string[]>(giveaway.requiredRoles, []);
    const excluded = parseJson<string[]>(giveaway.excludedRoles, []);
    const bonus = Object.entries(parseJson<Record<string, number>>(giveaway.bonusRoles, {})).filter(([id, extra]) => SNOWFLAKE.test(id) && extra > 0);
    const color = state === "active" ? 0xd6d6db : state === "cancelled" ? 0xef4444 : (info.winners?.length ?? 0) > 0 ? 0x22c55e : 0x71717a;
    const parts: Array<Record<string, unknown>> = [];

    if (state === "active" && giveaway.pingRoleId) parts.push({ type: 10, content: `<@&${giveaway.pingRoleId}>` });
    const badge = state === "active" ? "🎉 GIVEAWAY" : state === "cancelled" ? "🚫 GIVEAWAY CANCELLED" : "🏆 GIVEAWAY ENDED";
    parts.push({ type: 10, content: `-# ${badge}\n## ${giveaway.prize}${giveaway.description ? `\n${giveaway.description}` : ""}` });
    const image = safeImageUrl(giveaway.imageUrl);
    if (image) parts.push({ type: 12, items: [{ media: { url: image } }] });
    parts.push({ type: 14, divider: true, spacing: 1 });

    if (state === "active") {
      parts.push({
        type: 10,
        content: [
          `⏰ **Ends** ${discordTimestamp(giveaway.endsAt, "R")} · ${discordTimestamp(giveaway.endsAt, "f")}`,
          `🏆 **Winners** ${giveaway.winners}`,
          `👥 **Entries** ${info.entries}`,
          `🎙️ **Hosted by** <@${giveaway.hostId}>`,
        ].join("\n"),
      });
      const rules: string[] = [];
      if (required.length) rules.push(`• Have ${required.length > 1 ? "one of " : ""}${required.map((id) => `<@&${id}>`).join(", ")}`);
      if (excluded.length) rules.push(`• Not have ${excluded.map((id) => `<@&${id}>`).join(", ")}`);
      if (giveaway.minAccountDays > 0) rules.push(`• Discord account at least **${giveaway.minAccountDays}** day${giveaway.minAccountDays === 1 ? "" : "s"} old`);
      if (giveaway.minMemberDays > 0) rules.push(`• In this server for at least **${giveaway.minMemberDays}** day${giveaway.minMemberDays === 1 ? "" : "s"}`);
      if (rules.length || bonus.length) {
        parts.push({ type: 14, divider: true, spacing: 1 });
        parts.push({
          type: 10,
          content: [rules.length ? `**Requirements**\n${rules.join("\n")}` : "", bonus.length ? `**Bonus entries**\n${bonus.map(([id, extra]) => `• <@&${id}> +${extra}`).join("\n")}` : ""].filter(Boolean).join("\n\n"),
        });
      }
      parts.push({
        type: 1,
        components: [
          { type: 2, style: 3, label: `Enter · ${info.entries}`, emoji: { name: "🎉" }, custom_id: `giveaway:enter:${giveaway.id}` },
          { type: 2, style: 2, label: "Participants", emoji: { name: "👥" }, custom_id: `giveaway:list:${giveaway.id}` },
        ],
      });
      parts.push({ type: 10, content: `-# Press Enter to join · ${giveaway.winners} winner${giveaway.winners === 1 ? "" : "s"} drawn at random` });
    } else if (state === "ended") {
      const winners = info.winners ?? [];
      parts.push({
        type: 10,
        content: [
          winners.length ? `🏆 **Winner${winners.length === 1 ? "" : "s"}** ${winners.map((id) => `<@${id}>`).join(", ")}` : "😶 **No valid entries**, so there are no winners.",
          `👥 **Entries** ${info.entries}`,
          `🎙️ **Hosted by** <@${giveaway.hostId}>`,
          `⏱️ **Ended** ${discordTimestamp(giveaway.endedAt ?? new Date(), "R")}`,
        ].join("\n"),
      });
      parts.push({ type: 1, components: [{ type: 2, style: 2, label: "Participants", emoji: { name: "👥" }, custom_id: `giveaway:list:${giveaway.id}` }] });
    } else {
      parts.push({ type: 10, content: `Cancelled${info.actorId ? ` by <@${info.actorId}>` : ""} ${discordTimestamp(new Date(), "R")}.` });
    }

    return {
      flags: IS_COMPONENTS_V2,
      components: [{ type: 17, accent_color: color, components: parts }],
      allowed_mentions: state === "active" && giveaway.pingRoleId ? { roles: [giveaway.pingRoleId] } : { parse: [] },
    };
  }

  private async render(giveaway: Giveaway, state: PanelState, extra: { winners?: string[]; actorId?: string } = {}) {
    if (!giveaway.messageId) return;
    const entries = await this.db.giveawayEntry.count({ where: { giveawayId: giveaway.id } });
    await this.discord.editMessage(giveaway.channelId, giveaway.messageId, this.panel(giveaway, state, { entries, ...extra })).catch(() => undefined);
  }

  /** Update the live entry count, at most once every few seconds per giveaway. */
  private scheduleRefresh(giveawayId: string) {
    if (this.refreshTimers.has(giveawayId)) return;
    const timer = setTimeout(() => {
      this.refreshTimers.delete(giveawayId);
      void this.db.giveaway.findUnique({ where: { id: giveawayId } }).then((giveaway) => (giveaway && giveaway.status === "active" ? this.render(giveaway, "active") : undefined));
    }, 3000);
    timer.unref?.();
    this.refreshTimers.set(giveawayId, timer);
  }

  /* ------------------------------------------------------------ lifecycle */

  async create(input: CreateGiveawayInput): Promise<Giveaway> {
    await this.assertEnabled(input.guildId);
    const defaultDuration = await this.config.getValue<number>(input.guildId, "giveaways.default_duration");
    const defaultWinners = await this.config.getValue<number>(input.guildId, "giveaways.default_winners");
    const durationSeconds = Math.max(10, input.durationSeconds ?? defaultDuration);
    const winners = Math.max(1, Math.min(100, input.winners ?? defaultWinners));
    const bonus = Object.fromEntries(
      Object.entries(input.bonusRoles ?? {})
        .filter(([id, extra]) => SNOWFLAKE.test(id) && Number(extra) > 0)
        .slice(0, 10)
        .map(([id, extra]) => [id, Math.min(10, Math.round(Number(extra)))]),
    );

    const giveaway = await this.db.giveaway.create({
      data: {
        guildId: input.guildId,
        channelId: input.channelId,
        hostId: input.hostId,
        prize: input.prize.slice(0, 200),
        winners,
        requiredRoles: JSON.stringify((input.requiredRoles ?? []).filter((id) => SNOWFLAKE.test(id))),
        excludedRoles: JSON.stringify((input.excludedRoles ?? []).filter((id) => SNOWFLAKE.test(id))),
        endsAt: new Date(Date.now() + durationSeconds * 1000),
        description: input.description?.trim() ? input.description.trim().slice(0, 1000) : null,
        imageUrl: safeImageUrl(input.imageUrl) || null,
        bonusRoles: JSON.stringify(bonus),
        minAccountDays: Math.max(0, Math.min(3650, Math.round(Number(input.minAccountDays) || 0))),
        minMemberDays: Math.max(0, Math.min(3650, Math.round(Number(input.minMemberDays) || 0))),
        winnerRoleId: input.winnerRoleId && SNOWFLAKE.test(input.winnerRoleId) ? input.winnerRoleId : null,
        pingRoleId: input.pingRoleId && SNOWFLAKE.test(input.pingRoleId) ? input.pingRoleId : null,
      },
    });

    try {
      const message = await this.discord.sendMessage(input.channelId, this.panel(giveaway, "active", { entries: 0 }));
      await this.db.giveaway.update({ where: { id: giveaway.id }, data: { messageId: message.id } });
      giveaway.messageId = message.id;
    } catch {
      // The giveaway still exists and can be ended; the message failure is surfaced by the caller.
    }

    await this.realtime.publish(input.guildId, "giveaway.created", {
      giveawayId: giveaway.id,
      prize: giveaway.prize,
      endsAt: giveaway.endsAt.toISOString(),
    });
    return giveaway;
  }

  /** Join a giveaway. Already-entered members get `entered: false` (the bot then offers to leave). */
  async enter(giveawayId: string, userId: string): Promise<{ entered: boolean; entries: number; weight: number }> {
    const giveaway = await this.db.giveaway.findUnique({ where: { id: giveawayId } });
    if (!giveaway) throw new InferaError("Giveaway not found", { code: ErrorCode.NOT_FOUND });
    if (giveaway.status !== "active" || giveaway.endsAt.getTime() <= Date.now()) {
      throw new InferaError("That giveaway has ended", { code: ErrorCode.CONFLICT });
    }
    const existing = await this.db.giveawayEntry.findUnique({ where: { giveawayId_userId: { giveawayId, userId } } });
    if (existing) return { entered: false, entries: await this.db.giveawayEntry.count({ where: { giveawayId } }), weight: existing.weight };

    const required = parseJson<string[]>(giveaway.requiredRoles, []);
    const excluded = parseJson<string[]>(giveaway.excludedRoles, []);
    const bonus = parseJson<Record<string, number>>(giveaway.bonusRoles, {});
    const member = await this.discord.getGuildMember(giveaway.guildId, userId);
    const roles = new Set(member.roles);
    if (required.length > 0 && !required.some((roleId) => roles.has(roleId))) {
      throw new InferaError(`You need ${required.length > 1 ? "one of these roles" : "this role"} to enter: ${required.map((id) => `<@&${id}>`).join(", ")}`, { code: ErrorCode.FORBIDDEN });
    }
    if (excluded.some((roleId) => roles.has(roleId))) {
      throw new InferaError("One of your roles can't enter this giveaway.", { code: ErrorCode.FORBIDDEN });
    }
    if (giveaway.minAccountDays > 0 && accountAgeDays(userId) < giveaway.minAccountDays) {
      throw new InferaError(`Your Discord account must be at least ${giveaway.minAccountDays} days old to enter.`, { code: ErrorCode.FORBIDDEN });
    }
    if (giveaway.minMemberDays > 0 && member.joined_at && (Date.now() - Date.parse(member.joined_at)) / 86_400_000 < giveaway.minMemberDays) {
      throw new InferaError(`You must be in this server for at least ${giveaway.minMemberDays} days to enter.`, { code: ErrorCode.FORBIDDEN });
    }
    const weight = 1 + Object.entries(bonus).reduce((sum, [roleId, extra]) => sum + (roles.has(roleId) ? Math.max(0, Number(extra) || 0) : 0), 0);

    try {
      await this.db.giveawayEntry.create({ data: { giveawayId, userId, weight } });
    } catch (error) {
      if ((error as { code?: string }).code !== "P2002") throw error;
    }
    this.scheduleRefresh(giveawayId);
    return { entered: true, entries: await this.db.giveawayEntry.count({ where: { giveawayId } }), weight };
  }

  async leave(giveawayId: string, userId: string): Promise<{ entries: number }> {
    const giveaway = await this.db.giveaway.findUnique({ where: { id: giveawayId } });
    if (!giveaway || giveaway.status !== "active") throw new InferaError("That giveaway has ended", { code: ErrorCode.CONFLICT });
    await this.db.giveawayEntry.deleteMany({ where: { giveawayId, userId } });
    this.scheduleRefresh(giveawayId);
    return { entries: await this.db.giveawayEntry.count({ where: { giveawayId } }) };
  }

  async participants(giveawayId: string, limit = 50) {
    const [total, rows] = await Promise.all([
      this.db.giveawayEntry.count({ where: { giveawayId } }),
      this.db.giveawayEntry.findMany({ where: { giveawayId }, orderBy: { createdAt: "asc" }, take: limit }),
    ]);
    return { total, users: rows.map((row) => ({ userId: row.userId, weight: row.weight, won: row.won })) };
  }

  /** Weighted draw without replacement (bonus entries raise the chance). */
  private pickWinners(pool: Array<{ userId: string; weight: number }>, count: number): string[] {
    const remaining = pool.map((entry) => ({ ...entry, weight: Math.max(1, entry.weight) }));
    const winners: string[] = [];
    while (winners.length < count && remaining.length) {
      const total = remaining.reduce((sum, entry) => sum + entry.weight, 0);
      let ticket = randomInt(0, total);
      const index = remaining.findIndex((entry) => (ticket -= entry.weight) < 0);
      winners.push(remaining[index]!.userId);
      remaining.splice(index, 1);
    }
    return winners;
  }

  private async announce(giveaway: Giveaway, winners: string[], reroll = false) {
    const jump = giveaway.messageId ? `https://discord.com/channels/${giveaway.guildId}/${giveaway.channelId}/${giveaway.messageId}` : null;
    const text = winners.length
      ? `🎉 ${reroll ? "New winner" : "Congratulations"}${winners.length > 1 ? "s" : ""} ${winners.map((id) => `<@${id}>`).join(", ")}! You won **${giveaway.prize}**.`
      : `😶 The giveaway for **${giveaway.prize}** ended without valid entries.`;
    await this.discord
      .sendMessage(giveaway.channelId, {
        v2: false,
        content: `${text}${jump ? `\n-# ${jump}` : ""}`,
        allowed_mentions: { users: winners },
        ...(giveaway.messageId ? { message_reference: { message_id: giveaway.messageId, fail_if_not_exists: false } } : {}),
      })
      .catch(() => undefined);
    if (giveaway.winnerRoleId) {
      for (const userId of winners) await this.discord.addRole(giveaway.guildId, userId, giveaway.winnerRoleId, `Won giveaway: ${giveaway.prize}`).catch(() => undefined);
    }
    const guildName = await this.discord.getGuild(giveaway.guildId).then((guild) => guild.name).catch(() => "the server");
    for (const userId of winners) {
      await this.discord
        .sendDirectMessage(userId, {
          flags: IS_COMPONENTS_V2,
          allowed_mentions: { parse: [] },
          components: [
            {
              type: 17,
              accent_color: 0x22c55e,
              components: [
                { type: 10, content: `### 🏆 You won a giveaway!\nYou won **${giveaway.prize}** in **${guildName}**. Contact <@${giveaway.hostId}> or the server staff to claim it.` },
                ...(jump ? [{ type: 1, components: [{ type: 2, style: 5, label: "Open the giveaway", url: jump }] }] : []),
              ],
            },
          ],
        })
        .catch(() => undefined);
    }
  }

  async end(giveawayId: string): Promise<{ winners: string[]; entries: number }> {
    const giveaway = await this.db.giveaway.findUnique({ where: { id: giveawayId } });
    if (!giveaway) throw new InferaError("Giveaway not found", { code: ErrorCode.NOT_FOUND });
    if (giveaway.status !== "active") throw new InferaError("That giveaway has already ended", { code: ErrorCode.CONFLICT });
    // Claim it first so two processes never draw twice.
    const claimed = await this.db.giveaway.updateMany({ where: { id: giveawayId, status: "active" }, data: { status: "ended", endedAt: new Date() } });
    if (!claimed.count) throw new InferaError("That giveaway has already ended", { code: ErrorCode.CONFLICT });

    const entries = await this.db.giveawayEntry.findMany({ where: { giveawayId } });
    const winners = this.pickWinners(entries.map((entry) => ({ userId: entry.userId, weight: entry.weight })), giveaway.winners);
    if (winners.length) await this.db.giveawayEntry.updateMany({ where: { giveawayId, userId: { in: winners } }, data: { won: true } });

    const ended = { ...giveaway, status: "ended", endedAt: new Date() };
    await this.render(ended, "ended", { winners });
    await this.announce(ended, winners);
    await this.realtime.publish(giveaway.guildId, "giveaway.ended", { giveawayId, winners });
    await this.analytics.recordMetric(giveaway.guildId, "messages", 0);
    return { winners, entries: entries.length };
  }

  async reroll(giveawayId: string, count?: number): Promise<string[]> {
    const giveaway = await this.db.giveaway.findUnique({ where: { id: giveawayId } });
    if (!giveaway) throw new InferaError("Giveaway not found", { code: ErrorCode.NOT_FOUND });
    if (giveaway.status === "active") throw new InferaError("End the giveaway before rerolling", { code: ErrorCode.CONFLICT });

    const entries = await this.db.giveawayEntry.findMany({ where: { giveawayId } });
    const pool = entries.filter((entry) => !entry.won).map((entry) => ({ userId: entry.userId, weight: entry.weight }));
    const winners = this.pickWinners(pool, count ?? giveaway.winners);
    if (winners.length) await this.db.giveawayEntry.updateMany({ where: { giveawayId, userId: { in: winners } }, data: { won: true } });
    await this.render(giveaway, "ended", { winners });
    await this.announce(giveaway, winners, true);
    await this.realtime.publish(giveaway.guildId, "giveaway.ended", { giveawayId, winners, reroll: true });
    return winners;
  }

  async cancel(giveawayId: string, actorId: string): Promise<void> {
    const giveaway = await this.db.giveaway.findUnique({ where: { id: giveawayId } });
    if (!giveaway) throw new InferaError("Giveaway not found", { code: ErrorCode.NOT_FOUND });
    await this.db.giveaway.update({ where: { id: giveawayId }, data: { status: "cancelled", endedAt: new Date() } });
    await this.render(giveaway, "cancelled", { actorId });
  }

  async list(guildId: string, status?: string) {
    return this.db.giveaway.findMany({
      where: { guildId, ...(status ? { status } : {}) },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
  }

  async get(guildId: string, giveawayId: string) {
    const giveaway = await this.db.giveaway.findFirst({ where: { guildId, id: giveawayId } });
    if (!giveaway) throw new InferaError("Giveaway not found", { code: ErrorCode.NOT_FOUND });
    const entries = await this.db.giveawayEntry.count({ where: { giveawayId } });
    return { ...giveaway, entries };
  }

  /** Called by the bot every few seconds to end expired giveaways. */
  async endExpired(limit = 20): Promise<string[]> {
    const due = await this.db.giveaway.findMany({
      where: { status: "active", endsAt: { lte: new Date() } },
      take: limit,
      select: { id: true },
    });
    const ended: string[] = [];
    for (const giveaway of due) {
      try {
        await this.end(giveaway.id);
        ended.push(giveaway.id);
      } catch {
        // Another process may have ended it first.
      }
    }
    return ended;
  }
}

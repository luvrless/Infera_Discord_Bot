import { randomInt } from "node:crypto";
import type { PrismaClient } from "@infera/database";
import {
  ErrorCode,
  InferaError,
  IS_COMPONENTS_V2,
  captchaCode,
  fillVerification,
  renderVerificationPanel,
  verificationSettings,
  VERIFY_REACTION,
  type Cache,
  type VerificationMode,
  type VerificationSettings,
} from "@infera/shared";
import type { GuildConfigService } from "./config-service";
import type { DiscordApi } from "./discord-api";

const DISCORD_EPOCH = 1420070400000n;
const CAPTCHA_TTL = 300;
const CAPTCHA_ATTEMPTS = 3;

export type VerifyOutcome =
  | { status: "verified"; already: boolean; settings: VerificationSettings }
  | { status: "blocked"; reason: string };

export function accountCreatedAt(userId: string): Date {
  return new Date(Number((BigInt(userId) >> 22n) + DISCORD_EPOCH));
}

export class VerificationService {
  constructor(
    private readonly db: PrismaClient,
    private readonly discord: DiscordApi,
    private readonly config: GuildConfigService,
    private readonly cache: Cache,
  ) {}

  async settings(guildId: string): Promise<VerificationSettings> {
    return verificationSettings(await this.config.getValues(guildId));
  }

  /** Grant the verified role. Every mode (web, button, captcha, reaction, command) ends here. */
  async complete(guildId: string, userId: string, method: VerificationMode | "command" | "manual", guildName?: string): Promise<VerifyOutcome> {
    const settings = await this.settings(guildId);
    if (!settings.enabled) return { status: "blocked", reason: "Verification isn't turned on in this server." };
    if (!settings.roleId) return { status: "blocked", reason: "This server hasn't picked a verified role yet. Let the staff know." };

    let member;
    try {
      member = await this.discord.getGuildMember(guildId, userId);
    } catch {
      return { status: "blocked", reason: "You need to join the server first, then verify." };
    }
    if (member.roles.includes(settings.roleId)) return { status: "verified", already: true, settings };

    if (settings.minAccountAgeDays > 0) {
      const ageDays = (Date.now() - accountCreatedAt(userId).getTime()) / 86_400_000;
      if (ageDays < settings.minAccountAgeDays) {
        await this.log(guildId, userId, settings, `blocked (account ${Math.floor(ageDays)}d old)`, method);
        return { status: "blocked", reason: `Your Discord account must be at least ${settings.minAccountAgeDays} day${settings.minAccountAgeDays === 1 ? "" : "s"} old to verify here.` };
      }
    }

    try {
      await this.discord.addRole(guildId, userId, settings.roleId, `Verified (${method})`);
    } catch {
      return { status: "blocked", reason: "INFERA couldn't give you the verified role. Its role must be above the verified role, and it needs Manage Roles. Let the staff know." };
    }
    if (settings.unverifiedRoleId && member.roles.includes(settings.unverifiedRoleId)) {
      await this.discord.removeRole(guildId, userId, settings.unverifiedRoleId, "Verified").catch(() => undefined);
    }
    await this.db.verificationLog.create({ data: { guildId, userId, method } }).catch(() => undefined);
    await this.log(guildId, userId, settings, "verified", method);
    if (settings.dm) {
      const name = guildName ?? (await this.discord.getGuild(guildId).then((guild) => guild.name).catch(() => "the server"));
      await this.discord
        .sendDm(userId, {
          flags: IS_COMPONENTS_V2,
          components: [{ type: 17, accent_color: Number.parseInt(settings.panel.color.slice(1), 16), components: [{ type: 10, content: `### ✅ Verified\n${fillVerification(settings.dmMessage, { server: name, user: `<@${userId}>` })}` }, { type: 10, content: `-# ${name} · INFERA` }] }],
          allowed_mentions: { parse: [] },
        })
        .catch(() => undefined);
    }
    return { status: "verified", already: false, settings };
  }

  private async log(guildId: string, userId: string, settings: VerificationSettings, result: string, method: string) {
    if (!settings.logChannelId) return;
    const created = Math.floor(accountCreatedAt(userId).getTime() / 1000);
    const ok = result === "verified";
    await this.discord
      .sendMessage(settings.logChannelId, {
        flags: IS_COMPONENTS_V2,
        allowed_mentions: { parse: [] },
        components: [
          {
            type: 17,
            accent_color: ok ? 0x22c55e : 0xf59e0b,
            components: [
              { type: 10, content: `### ${ok ? "✅ Member verified" : "⛔ Verification blocked"}\n<@${userId}> · \`${userId}\`` },
              { type: 14, divider: true, spacing: 1 },
              { type: 10, content: `**Method** ${method}\n**Result** ${result}\n**Account created** <t:${created}:R>` },
              { type: 10, content: `-# <t:${Math.floor(Date.now() / 1000)}:f>` },
            ],
          },
        ],
      })
      .catch(() => undefined);
  }

  /* --------------------------------------------------------------- captcha */

  async newCaptcha(guildId: string, userId: string): Promise<string> {
    const code = captchaCode(6, () => randomInt(0, 1_000_000) / 1_000_000);
    await this.cache.set(`infera:verify:captcha:${guildId}:${userId}`, { code, attempts: 0 }, CAPTCHA_TTL);
    return code;
  }

  /** "ok", "wrong" (with tries left) or "expired". */
  async checkCaptcha(guildId: string, userId: string, input: string): Promise<{ result: "ok" | "wrong" | "expired"; left?: number }> {
    const key = `infera:verify:captcha:${guildId}:${userId}`;
    const state = await this.cache.get<{ code: string; attempts: number }>(key);
    if (!state) return { result: "expired" };
    if (input.trim().toUpperCase().replace(/\s+/g, "") === state.code) {
      await this.cache.del(key);
      return { result: "ok" };
    }
    const attempts = state.attempts + 1;
    if (attempts >= CAPTCHA_ATTEMPTS) {
      await this.cache.del(key);
      return { result: "expired" };
    }
    await this.cache.set(key, { code: state.code, attempts }, CAPTCHA_TTL);
    return { result: "wrong", left: CAPTCHA_ATTEMPTS - attempts };
  }

  /* ----------------------------------------------------------------- panel */

  panel(guildId: string) {
    return this.db.verificationPanel.findUnique({ where: { guildId } });
  }

  async isPanelMessage(guildId: string, messageId: string): Promise<boolean> {
    const panel = await this.cache.getOrSet(`infera:verify:panel:${guildId}`, 300, async () => (await this.panel(guildId))?.messageId ?? null);
    return panel === messageId;
  }

  /** Publish the panel, or update it in place when it's already in that channel. */
  async publishPanel(guildId: string, channelId: string, actorId: string, webOrigin: string) {
    const settings = await this.settings(guildId);
    if (!settings.roleId) throw new InferaError("Pick the verified role first.", { code: ErrorCode.VALIDATION_ERROR });
    const guild = await this.discord.getGuild(guildId);
    const iconUrl = guild.icon ? `https://cdn.discordapp.com/icons/${guildId}/${guild.icon}.${guild.icon.startsWith("a_") ? "gif" : "png"}?size=256` : null;
    const body = { ...renderVerificationPanel(settings, { id: guildId, name: guild.name, iconUrl }, webOrigin), allowed_mentions: { parse: [] } };
    const existing = await this.panel(guildId);
    let messageId: string | null = null;
    if (existing && existing.channelId === channelId) {
      messageId = await this.discord.editMessage(channelId, existing.messageId, body).then((message) => message.id).catch(() => null);
    }
    if (!messageId) {
      try {
        messageId = (await this.discord.sendMessage(channelId, body)).id;
      } catch {
        throw new InferaError("INFERA couldn't post in that channel. Check that it can view the channel and send messages there.", { code: ErrorCode.BOT_MISSING_PERMISSION });
      }
      if (existing && existing.channelId !== channelId) await this.discord.deleteMessage(existing.channelId, existing.messageId).catch(() => undefined);
    }
    if (settings.mode === "reaction") {
      await this.discord.addReaction(channelId, messageId, VERIFY_REACTION).catch(() => undefined);
    }
    const row = await this.db.verificationPanel.upsert({
      where: { guildId },
      create: { guildId, channelId, messageId, createdBy: actorId },
      update: { channelId, messageId, createdBy: actorId },
    });
    await this.cache.del(`infera:verify:panel:${guildId}`);
    return row;
  }

  async stats(guildId: string) {
    const since = new Date(Date.now() - 7 * 86_400_000);
    const [total, week, recent] = await Promise.all([
      this.db.verificationLog.count({ where: { guildId } }),
      this.db.verificationLog.count({ where: { guildId, createdAt: { gte: since } } }),
      this.db.verificationLog.findMany({ where: { guildId }, orderBy: { createdAt: "desc" }, take: 10 }),
    ]);
    const byMethod = await this.db.verificationLog.groupBy({ by: ["method"], where: { guildId }, _count: { _all: true } });
    return {
      total,
      week,
      methods: Object.fromEntries(byMethod.map((row) => [row.method, row._count._all])),
      recent: recent.map((row) => ({ userId: row.userId, method: row.method, createdAt: row.createdAt.toISOString() })),
    };
  }
}

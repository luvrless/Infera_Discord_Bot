import { randomInt } from "node:crypto";
import { ErrorCode, InferaError, captchaCode, fillVerification } from "@infera/shared";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { BASE_PATH, cache, env, services } from "../lib/config";
import { assertGuildAccess, requireConfigAccess } from "../lib/auth";
import { readSession, requireSession, toPublicUser } from "../lib/session";
import { captchaImage } from "../lib/captcha";

const CHECK_TTL = 300;
const CHECK_TRIES = 4;
const checkKey = (guildId: string, userId: string) => `infera:verify:web:${guildId}:${userId}`;

const SNOWFLAKE = /^\d{17,20}$/;

async function publicGuild(guildId: string) {
  if (!SNOWFLAKE.test(guildId)) throw new InferaError("Unknown server", { code: ErrorCode.NOT_FOUND });
  if (await services.platform.isBlacklisted("frozen", guildId).catch(() => false)) throw new InferaError("This server isn't available right now.", { code: ErrorCode.FORBIDDEN });
  const guild = await services.discord.getGuild(guildId).catch(() => null);
  if (!guild) throw new InferaError("INFERA isn't in this server.", { code: ErrorCode.NOT_FOUND });
  return guild;
}

export const verificationRoutes: FastifyPluginAsync = async (app) => {
  /* ------------------------------------------------ public verification page */

  app.get(`${BASE_PATH}/verify/:guildId`, async (request) => {
    const { guildId } = request.params as { guildId: string };
    const guild = await publicGuild(guildId);
    const settings = await services.verification.settings(guildId);
    const session = await readSession(request);
    let verified = false;
    let member = false;
    if (session && settings.roleId) {
      const row = await services.discord.getGuildMember(guildId, session.user.id).catch(() => null);
      member = Boolean(row);
      verified = Boolean(row?.roles.includes(settings.roleId));
    }
    const vars = { server: guild.name, user: session?.user.globalName ?? session?.user.username ?? undefined };
    return {
      guild: {
        id: guild.id,
        name: guild.name,
        icon: guild.icon ?? null,
        banner: guild.banner ?? null,
        memberCount: (guild as { approximate_member_count?: number }).approximate_member_count ?? null,
        onlineCount: (guild as { approximate_presence_count?: number }).approximate_presence_count ?? null,
      },
      enabled: settings.enabled && Boolean(settings.roleId),
      minAccountAgeDays: settings.minAccountAgeDays,
      page: {
        ...settings.page,
        title: fillVerification(settings.page.title, vars),
        description: fillVerification(settings.page.description, vars),
        success: fillVerification(settings.page.success, vars),
        checkTitle: fillVerification(settings.page.checkTitle, vars),
        checkText: fillVerification(settings.page.checkText, vars),
      },
      user: session ? toPublicUser(session.user) : null,
      member,
      verified,
    };
  });

  /** Human check: a fresh image code for this signed-in member. */
  app.get(`${BASE_PATH}/verify/:guildId/challenge`, { config: { rateLimit: { max: 20, timeWindow: "5 minutes" } } }, async (request) => {
    const session = await requireSession(request);
    const { guildId } = request.params as { guildId: string };
    await publicGuild(guildId);
    const settings = await services.verification.settings(guildId);
    const code = captchaCode(6, () => randomInt(0, 1_000_000) / 1_000_000);
    await cache.set(checkKey(guildId, session.user.id), { code, issuedAt: Date.now(), tries: 0 }, CHECK_TTL);
    return { image: `data:image/png;base64,${captchaImage(code, settings.page.accent).toString("base64")}`, expiresIn: CHECK_TTL };
  });

  app.post(`${BASE_PATH}/verify/:guildId`, { config: { rateLimit: { max: 12, timeWindow: "5 minutes" } } }, async (request) => {
    const session = await requireSession(request);
    const { guildId } = request.params as { guildId: string };
    const guild = await publicGuild(guildId);
    // Human check first: the code must match the image this member was shown.
    const answer = String(((request.body ?? {}) as { answer?: unknown }).answer ?? "").toUpperCase().replace(/\s+/g, "");
    const key = checkKey(guildId, session.user.id);
    const check = await cache.get<{ code: string; issuedAt: number; tries: number }>(key);
    if (!check) throw new InferaError("The human check expired. Get a new code and try again.", { code: ErrorCode.VALIDATION_ERROR, details: ["check_expired"] });
    if (Date.now() - check.issuedAt < 1500) throw new InferaError("That was a little too fast. Try again.", { code: ErrorCode.VALIDATION_ERROR, details: ["check_wrong"] });
    if (answer !== check.code) {
      const tries = check.tries + 1;
      if (tries >= CHECK_TRIES) await cache.del(key);
      else await cache.set(key, { ...check, tries }, CHECK_TTL);
      throw new InferaError(tries >= CHECK_TRIES ? "Too many wrong tries. Here's a new code." : "That code doesn't match. Try again.", { code: ErrorCode.VALIDATION_ERROR, details: [tries >= CHECK_TRIES ? "check_expired" : "check_wrong"] });
    }
    await cache.del(key);
    const outcome = await services.verification.complete(guildId, session.user.id, "web", guild.name);
    if (outcome.status === "blocked") throw new InferaError(outcome.reason, { code: ErrorCode.FORBIDDEN });
    if (!outcome.already) await services.audit.record({ guildId, actorId: session.user.id, action: "verification.web", targetId: session.user.id });
    return { verified: true, already: outcome.already, message: fillVerification(outcome.settings.page.success, { server: guild.name }) };
  });

  /* ------------------------------------------------------------- dashboard */

  const access = async (request: FastifyRequest) => {
    const session = await requireSession(request);
    const { guildId } = request.params as { guildId: string };
    const guildAccess = await assertGuildAccess(session, guildId, { requireBot: true });
    requireConfigAccess(guildAccess);
    return { guildId, userId: session.user.id };
  };

  app.get(`${BASE_PATH}/guilds/:guildId/verification`, async (request) => {
    const { guildId } = await access(request);
    const [panel, stats] = await Promise.all([services.verification.panel(guildId), services.verification.stats(guildId)]);
    return {
      panel: panel ? { channelId: panel.channelId, messageId: panel.messageId, updatedAt: panel.updatedAt.toISOString() } : null,
      stats,
      pageUrl: `${env.WEB_APP_ORIGIN.replace(/\/$/, "")}/verify/${guildId}`,
    };
  });

  app.post(`${BASE_PATH}/guilds/:guildId/verification/panel`, { config: { rateLimit: { max: 10, timeWindow: "5 minutes" } } }, async (request) => {
    const { guildId, userId } = await access(request);
    const { channelId } = (request.body ?? {}) as { channelId?: unknown };
    if (typeof channelId !== "string" || !SNOWFLAKE.test(channelId)) throw new InferaError("Pick a channel", { code: ErrorCode.VALIDATION_ERROR });
    const channels = await services.discord.getGuildChannels(guildId);
    if (!channels.some((channel) => channel.id === channelId)) throw new InferaError("That channel isn't in this server", { code: ErrorCode.VALIDATION_ERROR });
    const panel = await services.verification.publishPanel(guildId, channelId, userId, env.WEB_APP_ORIGIN);
    await services.audit.record({ guildId, actorId: userId, action: "verification.panel.publish", targetId: channelId });
    return { panel: { channelId: panel.channelId, messageId: panel.messageId, updatedAt: panel.updatedAt.toISOString() } };
  });

  app.post(`${BASE_PATH}/guilds/:guildId/verification/members/:userId`, async (request) => {
    const { guildId, userId: actorId } = await access(request);
    const { userId } = request.params as { userId: string };
    if (!SNOWFLAKE.test(userId)) throw new InferaError("Unknown member", { code: ErrorCode.VALIDATION_ERROR });
    const outcome = await services.verification.complete(guildId, userId, "manual");
    if (outcome.status === "blocked") throw new InferaError(outcome.reason, { code: ErrorCode.VALIDATION_ERROR });
    await services.audit.record({ guildId, actorId, action: "verification.manual", targetId: userId });
    return { verified: true, already: outcome.already };
  });
};


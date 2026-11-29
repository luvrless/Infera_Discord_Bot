import { ErrorCode, InferaError, fillVerification } from "@infera/shared";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { BASE_PATH, env, services } from "../lib/config";
import { assertGuildAccess, requireConfigAccess } from "../lib/auth";
import { readSession, requireSession, toPublicUser } from "../lib/session";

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
      },
      user: session ? toPublicUser(session.user) : null,
      member,
      verified,
    };
  });

  app.post(`${BASE_PATH}/verify/:guildId`, { config: { rateLimit: { max: 8, timeWindow: "5 minutes" } } }, async (request) => {
    const session = await requireSession(request);
    const { guildId } = request.params as { guildId: string };
    const guild = await publicGuild(guildId);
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


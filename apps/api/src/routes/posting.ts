import { ErrorCode, InferaError } from "@infera/shared";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { BASE_PATH, services } from "../lib/config";
import { assertGuildAccess, requireConfigAccess } from "../lib/auth";
import { requireSession } from "../lib/session";

export const postingRoutes: FastifyPluginAsync = async (app) => {
  const access = async (request: FastifyRequest) => {
    const session = await requireSession(request);
    const { guildId } = request.params as { guildId: string };
    const guildAccess = await assertGuildAccess(session, guildId, { requireBot: true });
    requireConfigAccess(guildAccess);
    return { guildId, userId: session.user.id };
  };
  const assertChannel = async (guildId: string, channelId: unknown) => {
    if (typeof channelId !== "string") throw new InferaError("Pick a channel", { code: ErrorCode.VALIDATION_ERROR });
    const channels = await services.discord.getGuildChannels(guildId);
    if (!channels.some((channel) => channel.id === channelId)) throw new InferaError("That channel isn't in this server", { code: ErrorCode.VALIDATION_ERROR });
    return channelId;
  };

  // --------------------------------------------------------- bot profile
  app.get(`${BASE_PATH}/guilds/:guildId/bot-profile`, async (request) => {
    const { guildId } = await access(request);
    return { profile: await services.botProfile.get(guildId) };
  });

  app.patch(`${BASE_PATH}/guilds/:guildId/bot-profile`, { bodyLimit: 24 * 1024 * 1024, config: { rateLimit: { max: 10, timeWindow: "10 minutes" } } }, async (request) => {
    const { guildId, userId } = await access(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const profile = await services.botProfile.update(guildId, userId, { nick: body.nick, bio: body.bio, avatar: body.avatar, banner: body.banner });
    await services.audit.record({ guildId, actorId: userId, action: "bot_profile.update", metadata: { fields: Object.keys(body) } });
    return { profile };
  });

  app.delete(`${BASE_PATH}/guilds/:guildId/bot-profile`, async (request) => {
    const { guildId, userId } = await access(request);
    const profile = await services.botProfile.reset(guildId, userId);
    await services.audit.record({ guildId, actorId: userId, action: "bot_profile.reset" });
    return { profile };
  });

  app.get(`${BASE_PATH}/guilds/:guildId/posting`, async (request) => {
    const { guildId } = await access(request);
    const [stickies, timers] = await Promise.all([services.posting.stickies(guildId), services.posting.timers(guildId)]);
    return { stickies, timers };
  });

  app.put(`${BASE_PATH}/guilds/:guildId/posting/stickies/:channelId`, async (request) => {
    const { guildId, userId } = await access(request);
    const { channelId } = request.params as { channelId: string };
    await assertChannel(guildId, channelId);
    const sticky = await services.posting.setSticky(guildId, channelId, userId, (request.body ?? {}) as Record<string, unknown>);
    await services.audit.record({ guildId, actorId: userId, action: "sticky.set", targetId: channelId });
    return { sticky };
  });

  app.delete(`${BASE_PATH}/guilds/:guildId/posting/stickies/:channelId`, async (request) => {
    const { guildId, userId } = await access(request);
    const { channelId } = request.params as { channelId: string };
    const removed = await services.posting.removeSticky(guildId, channelId);
    if (!removed) throw new InferaError("Sticky message not found", { code: ErrorCode.NOT_FOUND });
    if (removed.lastMessageId) await services.discord.deleteMessage(removed.channelId, removed.lastMessageId).catch(() => undefined);
    await services.audit.record({ guildId, actorId: userId, action: "sticky.remove", targetId: channelId });
    return { removed: true };
  });

  app.post(`${BASE_PATH}/guilds/:guildId/posting/timers`, async (request) => {
    const { guildId, userId } = await access(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    await assertChannel(guildId, body.channelId);
    const timer = await services.posting.createTimer(guildId, userId, body);
    await services.audit.record({ guildId, actorId: userId, action: "timer.create", targetId: timer.id });
    return { timer };
  });

  app.patch(`${BASE_PATH}/guilds/:guildId/posting/timers/:id`, async (request) => {
    const { guildId, userId } = await access(request);
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (body.channelId !== undefined) await assertChannel(guildId, body.channelId);
    const timer = await services.posting.updateTimer(guildId, id, body);
    await services.audit.record({ guildId, actorId: userId, action: "timer.update", targetId: id });
    return { timer };
  });

  app.delete(`${BASE_PATH}/guilds/:guildId/posting/timers/:id`, async (request) => {
    const { guildId, userId } = await access(request);
    const { id } = request.params as { id: string };
    if (!(await services.posting.removeTimer(guildId, id))) throw new InferaError("Timer not found", { code: ErrorCode.NOT_FOUND });
    await services.audit.record({ guildId, actorId: userId, action: "timer.delete", targetId: id });
    return { removed: true };
  });
};

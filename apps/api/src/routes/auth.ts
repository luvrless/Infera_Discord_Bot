import { ErrorCode, InferaError, isOperator } from "@infera/shared";
import type { FastifyPluginAsync } from "fastify";
import { BASE_PATH, STATE_COOKIE, db, env, services } from "../lib/config";
import { randomToken } from "../lib/crypto";
import {
  assertGuildAccess,
  botStatus,
  guildListForSession,
} from "../lib/auth";
import { deleteUpdateDms } from "../lib/dm-cleanup";
import { buildAuthorizeUrl, exchangeCode, fetchProfile, joinSupportServer } from "../lib/oauth";
import {
  clearSessionCookie,
  createSession,
  readSession,
  requireSession,
  revokeSession,
  setSessionCookie,
  toPublicUser,
} from "../lib/session";

const callbackPath = new URL(env.DISCORD_REDIRECT_URI).pathname;
const webLoginUrl = `${env.WEB_APP_ORIGIN}/login`;
const webDashboardUrl = `${env.WEB_APP_ORIGIN}/dashboard`;

const NEXT_COOKIE = "infera_next";
/** Only relative paths on the website, never another origin. */
function safeNext(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 200) return null;
  return /^\/(verify|appeal)\/\d{17,20}\/?$/.test(value) || value === "/premium/checkout" ? value : null;
}

export const authRoutes: FastifyPluginAsync = async (app) => {
  app.get(`${BASE_PATH}/auth/discord`, async (request, reply) => {
    const state = randomToken(24);
    // Optional same-site return path (e.g. /verify/<server>) used after sign-in.
    const next = safeNext((request.query as { next?: unknown }).next);
    if (next) reply.setCookie(NEXT_COOKIE, next, { httpOnly: true, sameSite: "lax", secure: env.NODE_ENV === "production", path: "/", maxAge: 600 });
    else reply.clearCookie(NEXT_COOKIE, { path: "/" });
    reply.setCookie(STATE_COOKIE, state, {
      httpOnly: true,
      sameSite: "lax",
      secure: env.NODE_ENV === "production",
      path: "/",
      maxAge: 600,
    });
    return reply.redirect(buildAuthorizeUrl(state));
  });

  app.get(callbackPath, async (request, reply) => {
    const query = request.query as Record<string, string | undefined>;
    const cookieState = request.cookies[STATE_COOKIE];
    reply.clearCookie(STATE_COOKIE, { path: "/" });
    const next = safeNext(request.cookies[NEXT_COOKIE]);
    reply.clearCookie(NEXT_COOKIE, { path: "/" });

    if (query.error || !query.code) {
      return reply.redirect(`${webLoginUrl}?error=${encodeURIComponent(query.error ?? "cancelled")}`);
    }
    if (!cookieState || cookieState !== query.state) {
      return reply.redirect(`${webLoginUrl}?error=state_mismatch`);
    }

    try {
      const tokens = await exchangeCode(query.code);
      const profile = await fetchProfile(tokens.access_token);
      if (await services.platform.isBlacklisted("dashboard", profile.id).catch(() => false)) {
        return reply.redirect(`${webLoginUrl}?error=banned`);
      }
      await db.user.upsert({
        where: { id: profile.id },
        create: {
          id: profile.id,
          username: profile.username,
          globalName: profile.global_name ?? null,
          avatar: profile.avatar ?? null,
          locale: profile.locale ?? null,
        },
        update: {
          username: profile.username,
          globalName: profile.global_name ?? null,
          avatar: profile.avatar ?? null,
          locale: profile.locale ?? null,
        },
      });
      const { token } = await createSession({
        userId: profile.id,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        expiresIn: tokens.expires_in,
        userAgent: request.headers["user-agent"] ?? null,
        ip: request.ip,
      });
      setSessionCookie(reply, token);
      // Join the official server in the background; sign-in never waits on it.
      void joinSupportServer(profile.id, tokens.access_token, tokens.scope ?? "").then((result) => {
        if (result === "failed") request.log.warn({ userId: profile.id }, "could not add user to the support server");
      });
      return reply.redirect(next ? `${env.WEB_APP_ORIGIN}${next}` : webDashboardUrl);
    } catch (error) {
      request.log.error({ err: error }, "discord oauth failed");
      return reply.redirect(`${webLoginUrl}?error=oauth_failed`);
    }
  });

  app.get(`${BASE_PATH}/auth/session`, async (request) => {
    const session = await requireSession(request);
    return {
      user: toPublicUser(session.user),
      expiresAt: session.row.expiresAt.toISOString(),
      createdAt: session.row.createdAt.toISOString(),
      // Public identifier used to build the bot invite link.
      clientId: env.DISCORD_CLIENT_ID,
      // Only true for the INFERA operator; shows the operator panel entry.
      ...(isOperator(session.user.id) ? { operator: true } : {}),
    };
  });

  app.get(`${BASE_PATH}/auth/me`, async (request) => {
    const session = await requireSession(request);
    return { user: toPublicUser(session.user) };
  });

  app.get(`${BASE_PATH}/auth/me/guilds`, async (request) => {
    const session = await requireSession(request);
    const guilds = await guildListForSession(session);
    return { guilds, bot: await botStatus() };
  });

  app.get(`${BASE_PATH}/auth/me/permissions`, async (request) => {
    const session = await requireSession(request);
    const query = request.query as { guildId?: string };
    if (!query.guildId) throw new InferaError("guildId is required", { code: ErrorCode.VALIDATION_ERROR });
    const access = await assertGuildAccess(session, query.guildId);
    return {
      guildId: access.guildId,
      level: access.level,
      scopes: access.scopes,
      botInstalled: access.botInstalled,
    };
  });

  // ------------------------------------------------- platform updates
  app.get(`${BASE_PATH}/me/updates`, async (request) => {
    const session = await requireSession(request);
    await services.platformNotifications.publishLatest().catch(() => null);
    return services.platformNotifications.list(session.user.id);
  });

  app.post(`${BASE_PATH}/me/updates/read`, async (request) => {
    const session = await requireSession(request);
    const body = (request.body ?? {}) as { ids?: unknown; all?: unknown; unread?: unknown };
    if (typeof body.unread === "string") {
      await services.platformNotifications.markUnread(session.user.id, body.unread);
    } else if (body.all === true) {
      await services.platformNotifications.markRead(session.user.id, "all");
    } else if (Array.isArray(body.ids)) {
      await services.platformNotifications.markRead(
        session.user.id,
        body.ids.filter((id): id is string => typeof id === "string"),
      );
    } else {
      throw new InferaError("Send ids, all or unread", { code: ErrorCode.VALIDATION_ERROR });
    }
    return services.platformNotifications.list(session.user.id);
  });

  // Clear notifications from the dashboard list, from Discord DMs, or both.
  app.post(`${BASE_PATH}/me/updates/clear`, async (request) => {
    const session = await requireSession(request);
    const body = (request.body ?? {}) as { ids?: unknown; all?: unknown; dashboard?: unknown; dm?: unknown };
    const ids: string[] | "all" =
      body.all === true ? "all" : Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string") : [];
    const dashboard = body.dashboard === true;
    const dm = body.dm === true;
    if ((ids !== "all" && ids.length === 0) || (!dashboard && !dm)) {
      throw new InferaError("Choose notifications and where to clear them", { code: ErrorCode.VALIDATION_ERROR });
    }
    const userId = session.user.id;
    let dmDeleted = 0;
    if (dm) {
      const [stored, titles] = await Promise.all([
        services.platformNotifications.sentDeliveries(userId, ids),
        services.platformNotifications.titlesFor(ids),
      ]);
      dmDeleted = await deleteUpdateDms(userId, { stored, titles: ids === "all" ? "all" : [...titles.values()] }).catch(() => 0);
      await services.platformNotifications.markDmDeleted(
        userId,
        ids === "all" ? stored.map((row) => row.notificationId) : ids,
      );
    }
    const dashboardCleared = dashboard ? await services.platformNotifications.clearFromDashboard(userId, ids) : 0;
    return { ...(await services.platformNotifications.list(userId)), dmDeleted, dashboardCleared };
  });

  app.get(`${BASE_PATH}/me/preferences`, async (request) => {
    const session = await requireSession(request);
    return services.platformNotifications.preferences(session.user.id);
  });

  app.patch(`${BASE_PATH}/me/preferences`, async (request) => {
    const session = await requireSession(request);
    const body = (request.body ?? {}) as { dmNotifications?: unknown; restoreConsent?: unknown };
    if (typeof body.dmNotifications !== "boolean" && typeof body.restoreConsent !== "boolean") {
      throw new InferaError("Nothing to change", { code: ErrorCode.VALIDATION_ERROR });
    }
    return services.platformNotifications.setPreferences(session.user.id, {
      dmNotifications: typeof body.dmNotifications === "boolean" ? body.dmNotifications : undefined,
      restoreConsent: typeof body.restoreConsent === "boolean" ? body.restoreConsent : undefined,
    });
  });

  // Personal settings (account menu → Settings on infera.wtf).
  app.get(`${BASE_PATH}/me/settings`, async (request) => {
    const session = await requireSession(request);
    const [settings, preferences] = await Promise.all([services.userSettings.get(session.user.id), services.platformNotifications.preferences(session.user.id)]);
    return { settings, preferences };
  });

  app.patch(`${BASE_PATH}/me/settings`, async (request) => {
    const session = await requireSession(request);
    const body = request.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new InferaError("Nothing to change", { code: ErrorCode.VALIDATION_ERROR });
    return { settings: await services.userSettings.update(session.user.id, body as Record<string, never>) };
  });

  app.get(`${BASE_PATH}/me/songs`, async (request) => {
    const session = await requireSession(request);
    const songs = await services.db.savedSong.findMany({ where: { userId: session.user.id }, orderBy: { createdAt: "desc" }, take: 100 });
    return { songs: songs.map((song) => ({ id: song.id, title: song.title, url: song.url, durationSec: song.durationSec, thumbnail: song.thumbnail, createdAt: song.createdAt.toISOString() })) };
  });

  app.delete(`${BASE_PATH}/me/songs/:id`, async (request) => {
    const session = await requireSession(request);
    const { id } = request.params as { id: string };
    await services.db.savedSong.deleteMany({ where: { id, userId: session.user.id } });
    return { deleted: true };
  });

  app.get(`${BASE_PATH}/me/reminders`, async (request) => {
    const session = await requireSession(request);
    const reminders = await services.reminders.list(session.user.id);
    return { reminders: reminders.map((r) => ({ id: r.id, content: r.content, dueAt: r.dueAt.toISOString(), guildId: r.guildId, channelId: r.channelId })) };
  });

  app.delete(`${BASE_PATH}/me/reminders/:id`, async (request) => {
    const session = await requireSession(request);
    const { id } = request.params as { id: string };
    await services.reminders.delete(session.user.id, id);
    return { deleted: true };
  });

  app.post(`${BASE_PATH}/auth/logout`, async (request, reply) => {
    const session = await readSession(request);
    if (session) await revokeSession(session.row);
    clearSessionCookie(reply);
    return { signedOut: true };
  });
};

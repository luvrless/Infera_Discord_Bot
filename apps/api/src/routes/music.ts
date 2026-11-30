import { randomUUID } from "node:crypto";
import { ErrorCode, InferaError } from "@infera/shared";
import type { FastifyPluginAsync } from "fastify";
import { BASE_PATH, services } from "../lib/config";
import { assertGuildAccess } from "../lib/auth";
import { requireSession } from "../lib/session";

/** Live music player for the dashboard. The bot process runs the player; commands travel over Redis. */

const ACTIONS = new Set(["play", "join", "toggle", "pause", "resume", "skip", "prev", "stop", "leave", "shuffle", "loop", "volume", "seek", "remove", "move", "jump", "clear"]);

interface Reply {
  id: string;
  ok: boolean;
  message: string;
  state?: unknown;
}

const pending = new Map<string, (reply: Reply) => void>();
let listening: Promise<void> | null = null;

function listen() {
  listening ??= services.cache.subscribe("infera:music:replies", (payload) => {
    try {
      const reply = JSON.parse(payload) as Reply;
      pending.get(reply.id)?.(reply);
    } catch {
      // ignore malformed replies
    }
  });
  return listening;
}

async function send(command: Record<string, unknown>, timeoutMs: number): Promise<Reply> {
  await listen();
  const id = randomUUID();
  const reply = new Promise<Reply>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new InferaError("INFERA didn't answer in time. Is the bot online?", { code: ErrorCode.EXTERNAL_API_UNAVAILABLE }));
    }, timeoutMs);
    pending.set(id, (value) => {
      clearTimeout(timer);
      pending.delete(id);
      resolve(value);
    });
  });
  await services.cache.publish("infera:music:cmd", JSON.stringify({ id, ...command }));
  return reply;
}

export const musicRoutes: FastifyPluginAsync = async (app) => {
  app.get(`${BASE_PATH}/guilds/:guildId/music/player`, async (request) => {
    const session = await requireSession(request);
    const { guildId } = request.params as { guildId: string };
    await assertGuildAccess(session, guildId, { requireBot: true });
    const [premium, state] = await Promise.all([services.premium.isGuildPremium(guildId).catch(() => false), services.cache.get(`infera:music:state:${guildId}`)]);
    return { premium, state: state ?? null };
  });

  app.post(`${BASE_PATH}/guilds/:guildId/music/player`, async (request) => {
    const session = await requireSession(request);
    const { guildId } = request.params as { guildId: string };
    await assertGuildAccess(session, guildId, { requireBot: true });
    const body = (request.body ?? {}) as { action?: unknown; arg?: unknown; query?: unknown; channelId?: unknown; index?: unknown; to?: unknown };
    const action = typeof body.action === "string" ? body.action : "";
    if (!ACTIONS.has(action)) throw new InferaError("Unknown player action", { code: ErrorCode.VALIDATION_ERROR });
    if (!["leave", "stop"].includes(action)) await services.premium.requireGuildPremium(guildId, "Music");
    const query = typeof body.query === "string" ? body.query.trim().slice(0, 500) : undefined;
    if (action === "play" && !query) throw new InferaError("Paste a link or type a song name.", { code: ErrorCode.VALIDATION_ERROR });
    const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
    const snowflake = typeof body.channelId === "string" && /^\d{17,20}$/.test(body.channelId) ? body.channelId : undefined;
    const reply = await send({ guildId, userId: session.user.id, action, arg: num(body.arg), query, channelId: snowflake, index: num(body.index), to: num(body.to) }, action === "play" ? 60_000 : 15_000);
    if (!reply.ok) throw new InferaError(reply.message, { code: ErrorCode.VALIDATION_ERROR });
    return { message: reply.message, state: reply.state ?? null };
  });
};

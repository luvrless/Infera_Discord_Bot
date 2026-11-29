import { createHmac, timingSafeEqual } from "node:crypto";
import { ErrorCode, InferaError, isOperator } from "@infera/shared";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { BASE_PATH, env, services } from "../lib/config";
import { ACTION_BY_ID, OPERATOR_ACTIONS } from "../lib/operator-actions";

/**
 * Server-to-server routes for the bot's private Discord operator panel.
 * Requests are signed with HMAC-SHA256 over `${timestamp}.${method}.${path}.${body}`
 * using WEBHOOK_SIGNING_SECRET (shared by the bot and API processes), must be
 * fresh (60 s) and name the operator as the actor. Anything else looks like a
 * route that doesn't exist.
 */
const P = `${BASE_PATH}/internal/operator`;

export function signInternal(secret: string, timestamp: string, method: string, path: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${method}.${path}.${body}`).digest("hex");
}

function verified(request: FastifyRequest): boolean {
  const timestamp = String(request.headers["x-infera-ts"] ?? "");
  const signature = String(request.headers["x-infera-sig"] ?? "");
  if (!/^\d{13}$/.test(timestamp) || !/^[0-9a-f]{64}$/.test(signature)) return false;
  if (Math.abs(Date.now() - Number(timestamp)) > 60_000) return false;
  const path = request.url.split("?")[0] ?? "";
  const body = request.method === "GET" ? "" : JSON.stringify(request.body ?? {});
  const expected = Buffer.from(signInternal(env.WEBHOOK_SIGNING_SECRET, timestamp, request.method, path, body));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export const internalRoutes: FastifyPluginAsync = async (app) => {
  app.addHook("onRequest", async (request, reply) => {
    if (!request.url.startsWith(P)) return;
    reply.header("cache-control", "no-store");
  });
  app.addHook("preHandler", async (request, reply) => {
    if (!request.url.startsWith(P)) return;
    const actor = request.method === "GET" ? String(request.headers["x-infera-actor"] ?? "") : String((request.body as { actorId?: unknown } | undefined)?.actorId ?? "");
    if (!verified(request) || !isOperator(actor)) return reply.callNotFound();
  });

  app.get(`${P}/actions`, async () => ({
    actions: OPERATOR_ACTIONS.map(({ run: _run, ...action }) => action),
  }));

  app.post(`${P}/actions/:actionId`, async (request) => {
    const action = ACTION_BY_ID.get((request.params as { actionId: string }).actionId);
    if (!action) throw new InferaError("Unknown action", { code: ErrorCode.NOT_FOUND });
    const body = (request.body ?? {}) as { actorId: string; params?: Record<string, unknown>; confirm?: string };
    if (action.danger === 2 && body.confirm !== action.id) throw new InferaError(`Type ${action.id} to confirm`, { code: ErrorCode.VALIDATION_ERROR });
    const params = body.params && typeof body.params === "object" ? body.params : {};
    for (const param of action.params) {
      const value = params[param.key];
      if (param.required && (value === undefined || value === null || (typeof value === "string" && !value.trim()))) {
        throw new InferaError(`${param.label} is required`, { code: ErrorCode.VALIDATION_ERROR });
      }
    }
    const result = await action.run({ actorId: body.actorId, ip: "discord-panel", params });
    await services.platform.audit(body.actorId, `action.${action.id}`, (params.guildId ?? params.userId ?? params.channelId ?? null) as string | null, { via: "discord", params: Object.fromEntries(Object.entries(params).filter(([key]) => key !== "json")) }, "discord-panel");
    return result;
  });
};

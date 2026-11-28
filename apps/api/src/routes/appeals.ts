import { ErrorCode, InferaError } from "@infera/shared";
import type { FastifyPluginAsync } from "fastify";
import { BASE_PATH, services } from "../lib/config";
import { requireSession } from "../lib/session";

const SNOWFLAKE = /^\d{17,20}$/;

/** Public appeal page: any signed-in Discord user, no server access needed (banned users can't be in the server). */
export const appealRoutes: FastifyPluginAsync = async (app) => {
  app.get(`${BASE_PATH}/appeals/:guildId`, async (request) => {
    const session = await requireSession(request);
    const { guildId } = request.params as { guildId: string };
    if (!SNOWFLAKE.test(guildId)) throw new InferaError("Unknown server", { code: ErrorCode.NOT_FOUND });
    if (await services.platform.isBlacklisted("frozen", guildId).catch(() => false)) throw new InferaError("This server isn't available right now.", { code: ErrorCode.FORBIDDEN });
    return services.appeals.overview(guildId, session.user.id);
  });

  app.post(`${BASE_PATH}/appeals/:guildId`, { config: { rateLimit: { max: 5, timeWindow: "10 minutes" } } }, async (request) => {
    const session = await requireSession(request);
    const { guildId } = request.params as { guildId: string };
    if (!SNOWFLAKE.test(guildId)) throw new InferaError("Unknown server", { code: ErrorCode.NOT_FOUND });
    if (await services.platform.isBlacklisted("frozen", guildId).catch(() => false)) throw new InferaError("This server isn't available right now.", { code: ErrorCode.FORBIDDEN });
    const body = (request.body ?? {}) as { caseId?: unknown; answers?: unknown };
    if (typeof body.caseId !== "string") throw new InferaError("Pick the punishment you want to appeal", { code: ErrorCode.VALIDATION_ERROR });
    const answers = Array.isArray(body.answers) ? body.answers.map((answer) => String(answer ?? "")) : [];
    const appeal = await services.appeals.submit(guildId, { id: session.user.id, username: session.user.username }, body.caseId, answers);
    await services.audit.record({ guildId, actorId: session.user.id, action: "moderation.appeal.submit", targetId: appeal.id, metadata: { caseId: body.caseId } });
    return { appeal };
  });
};

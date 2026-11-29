import { AUTOMOD_SECTIONS, type AutomodSection } from "@infera/services";
import { ErrorCode, InferaError } from "@infera/shared";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { BASE_PATH, services } from "../lib/config";
import { assertGuildAccess, requireConfigAccess } from "../lib/auth";
import { requireSession } from "../lib/session";

/** Discord native AutoMod, managed from the dashboard. */
export const automodRoutes: FastifyPluginAsync = async (app) => {
  const access = async (request: FastifyRequest) => {
    const session = await requireSession(request);
    const { guildId } = request.params as { guildId: string };
    const guildAccess = await assertGuildAccess(session, guildId, { requireBot: true });
    requireConfigAccess(guildAccess);
    return { guildId, userId: session.user.id, tag: session.user.username };
  };
  const sectionOf = (request: FastifyRequest): AutomodSection => {
    const { section } = request.params as { section: string };
    if (!(AUTOMOD_SECTIONS as readonly string[]).includes(section)) throw new InferaError("Unknown AutoMod section", { code: ErrorCode.NOT_FOUND });
    return section as AutomodSection;
  };

  app.get(`${BASE_PATH}/guilds/:guildId/automod/native`, async (request) => {
    const { guildId } = await access(request);
    const values = await services.config.getValues(guildId);
    try {
      const overview = await services.automod.overview(guildId);
      return { ...overview, engine: values["automod.engine"] === "native" ? "native" : "legacy", canManage: true };
    } catch (error) {
      if (error instanceof InferaError && error.code === ErrorCode.BOT_MISSING_PERMISSION) {
        return { sections: null, otherRules: [], keywordRules: 0, engine: values["automod.engine"] === "native" ? "native" : "legacy", canManage: false };
      }
      throw error;
    }
  });

  app.put(`${BASE_PATH}/guilds/:guildId/automod/native/:section`, { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (request) => {
    const { guildId, userId, tag } = await access(request);
    const section = sectionOf(request);
    const config = await services.automod.save(guildId, section, (request.body ?? {}) as Record<string, unknown>, tag);
    await services.audit.record({ guildId, actorId: userId, action: "automod.native.save", metadata: { section, enabled: config.enabled } });
    return { section: config };
  });

  app.delete(`${BASE_PATH}/guilds/:guildId/automod/native/:section`, async (request) => {
    const { guildId, userId, tag } = await access(request);
    const section = sectionOf(request);
    await services.automod.remove(guildId, section, tag);
    await services.audit.record({ guildId, actorId: userId, action: "automod.native.remove", metadata: { section } });
    return { removed: true };
  });

  app.patch(`${BASE_PATH}/guilds/:guildId/automod/native/rules/:ruleId`, async (request) => {
    const { guildId, userId, tag } = await access(request);
    const { ruleId } = request.params as { ruleId: string };
    const { enabled } = (request.body ?? {}) as { enabled?: unknown };
    if (typeof enabled !== "boolean") throw new InferaError("enabled must be true or false", { code: ErrorCode.VALIDATION_ERROR });
    await services.automod.toggleOther(guildId, ruleId, enabled, tag);
    await services.audit.record({ guildId, actorId: userId, action: "automod.native.toggle", targetId: ruleId, metadata: { enabled } });
    return { ok: true };
  });

  /** Switch now: turn the server's old filters into native rules and stop the old engine. */
  app.post(`${BASE_PATH}/guilds/:guildId/automod/native/migrate`, async (request) => {
    const { guildId, userId } = await access(request);
    const values = await services.config.getValues(guildId);
    const created = values["automod.engine"] === "native" ? [] : await services.automod.migrateLegacy(guildId, values, typeof values["security.alert_channel"] === "string" ? (values["security.alert_channel"] as string) : null);
    await services.config.update(guildId, { "automod.engine": "native" }, userId);
    await services.audit.record({ guildId, actorId: userId, action: "automod.native.migrate", metadata: { created } });
    return { created, overview: await services.automod.overview(guildId) };
  });
};

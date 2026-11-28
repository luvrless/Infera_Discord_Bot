import { APPLICATION_STATUSES, ErrorCode, InferaError, type ApplicationStatus } from "@infera/shared";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { BASE_PATH, services } from "../lib/config";
import { assertGuildAccess, requireConfigAccess, requireModerator } from "../lib/auth";
import { requireSession } from "../lib/session";

const SNOWFLAKE = /^\d{17,20}$/;

export const applicationRoutes: FastifyPluginAsync = async (app) => {
  const access = async (request: FastifyRequest, level: "admin" | "mod" = "admin") => {
    const session = await requireSession(request);
    const { guildId } = request.params as { guildId: string };
    const guildAccess = await assertGuildAccess(session, guildId, { requireBot: true });
    if (level === "admin") requireConfigAccess(guildAccess);
    else requireModerator(guildAccess);
    return { guildId, guildAccess, userId: session.user.id };
  };

  // ------------------------------------------------------------------ forms
  app.get(`${BASE_PATH}/guilds/:guildId/applications`, async (request) => {
    const { guildId } = await access(request, "mod");
    const [forms, stats] = await Promise.all([services.applications.forms(guildId), services.applications.stats(guildId)]);
    return { forms, stats };
  });

  app.post(`${BASE_PATH}/guilds/:guildId/applications/forms`, async (request) => {
    const { guildId, userId } = await access(request);
    const form = await services.applications.createForm(guildId, (request.body ?? {}) as Record<string, unknown>);
    await services.audit.record({ guildId, actorId: userId, action: "applications.form.create", targetId: form.id, metadata: { name: form.name } });
    return { form };
  });

  app.patch(`${BASE_PATH}/guilds/:guildId/applications/forms/:formId`, async (request) => {
    const { guildId, userId } = await access(request);
    const { formId } = request.params as { formId: string };
    const form = await services.applications.updateForm(guildId, formId, (request.body ?? {}) as Record<string, unknown>);
    await services.audit.record({ guildId, actorId: userId, action: "applications.form.update", targetId: form.id });
    return { form };
  });

  app.delete(`${BASE_PATH}/guilds/:guildId/applications/forms/:formId`, async (request) => {
    const { guildId, userId } = await access(request);
    const { formId } = request.params as { formId: string };
    await services.applications.deleteForm(guildId, formId);
    await services.audit.record({ guildId, actorId: userId, action: "applications.form.delete", targetId: formId });
    return { removed: true };
  });

  app.post(`${BASE_PATH}/guilds/:guildId/applications/forms/:formId/publish`, async (request) => {
    const { guildId, userId } = await access(request);
    const { formId } = request.params as { formId: string };
    const body = (request.body ?? {}) as { channelId?: unknown; title?: unknown; description?: unknown; buttonLabel?: unknown };
    if (typeof body.channelId !== "string" || !SNOWFLAKE.test(body.channelId)) throw new InferaError("Pick a channel", { code: ErrorCode.VALIDATION_ERROR });
    const channels = await services.discord.getGuildChannels(guildId);
    if (!channels.some((channel) => channel.id === body.channelId)) throw new InferaError("That channel isn't in this server", { code: ErrorCode.VALIDATION_ERROR });
    try {
      const form = await services.applications.publish(guildId, formId, body.channelId, {
        title: typeof body.title === "string" ? body.title : undefined,
        description: typeof body.description === "string" ? body.description : undefined,
        buttonLabel: typeof body.buttonLabel === "string" ? body.buttonLabel : undefined,
      });
      await services.audit.record({ guildId, actorId: userId, action: "applications.form.publish", targetId: formId, metadata: { channelId: body.channelId } });
      return { form };
    } catch (error) {
      if (error instanceof InferaError) throw error;
      throw new InferaError("Couldn't post in that channel. Check that INFERA can send messages and embeds there.", { code: ErrorCode.VALIDATION_ERROR });
    }
  });

  // ------------------------------------------------------------ submissions
  app.get(`${BASE_PATH}/guilds/:guildId/applications/submissions`, async (request) => {
    const { guildId } = await access(request, "mod");
    const query = request.query as Record<string, string | undefined>;
    return services.applications.submissions(guildId, {
      status: query.status,
      formId: query.formId,
      userId: query.userId && SNOWFLAKE.test(query.userId) ? query.userId : undefined,
      page: Number(query.page) || 1,
      pageSize: Number(query.pageSize) || 25,
    });
  });

  app.get(`${BASE_PATH}/guilds/:guildId/applications/submissions/:submissionId`, async (request) => {
    const { guildId } = await access(request, "mod");
    const { submissionId } = request.params as { submissionId: string };
    return services.applications.submission(guildId, submissionId);
  });

  app.post(`${BASE_PATH}/guilds/:guildId/applications/submissions/:submissionId/decide`, async (request) => {
    const { guildId, guildAccess, userId } = await access(request, "mod");
    const { submissionId } = request.params as { submissionId: string };
    const body = (request.body ?? {}) as { status?: unknown; reason?: unknown };
    const status = body.status as ApplicationStatus;
    if (!APPLICATION_STATUSES.includes(status) || status === "pending") throw new InferaError("Unknown status", { code: ErrorCode.VALIDATION_ERROR });
    const reason = typeof body.reason === "string" ? body.reason : null;
    if (status === "info_required" && !reason?.trim()) throw new InferaError("Write what you need from the applicant", { code: ErrorCode.VALIDATION_ERROR });
    const result = await services.applications.decide(guildId, submissionId, userId, status, reason, { guildName: guildAccess.userGuild.name });
    await services.audit.record({ guildId, actorId: userId, action: `applications.${status}`, targetId: submissionId });
    return result;
  });

  app.post(`${BASE_PATH}/guilds/:guildId/applications/submissions/:submissionId/notes`, async (request) => {
    const { guildId, userId } = await access(request, "mod");
    const { submissionId } = request.params as { submissionId: string };
    const body = (request.body ?? {}) as { content?: unknown };
    return { event: await services.applications.addNote(guildId, submissionId, userId, typeof body.content === "string" ? body.content : "") };
  });
};

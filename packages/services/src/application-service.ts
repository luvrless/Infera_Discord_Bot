import { parseJson, toJson, type ApplicationForm, type ApplicationSubmission, type PrismaClient } from "@infera/database";
import {
  APPLICATION_STATUSES,
  ErrorCode,
  InferaError,
  fillApplicationMessage,
  normalizeApplicationSettings,
  renderApplicationReview,
  type ApplicationAnswer,
  type ApplicationSettings,
  type ApplicationStatus,
} from "@infera/shared";
import type { DiscordApi } from "./discord-api";

export interface FormView {
  id: string;
  guildId: string;
  name: string;
  description: string | null;
  emoji: string | null;
  enabled: boolean;
  published: boolean;
  position: number;
  settings: ApplicationSettings;
  createdAt: string;
  updatedAt: string;
}

export interface SubmissionView {
  id: string;
  formId: string;
  number: number;
  userId: string;
  username: string;
  avatarUrl: string | null;
  answers: ApplicationAnswer[];
  status: ApplicationStatus;
  assignedTo: string | null;
  reviewerId: string | null;
  decisionReason: string | null;
  reviewChannelId: string | null;
  reviewMessageId: string | null;
  createdAt: string;
  updatedAt: string;
  decidedAt: string | null;
}

export const MAX_APPLICATION_FORMS = 25;

export function formView(row: ApplicationForm): FormView {
  return {
    id: row.id,
    guildId: row.guildId,
    name: row.name,
    description: row.description,
    emoji: row.emoji,
    enabled: row.enabled,
    published: row.published,
    position: row.position,
    settings: normalizeApplicationSettings(parseJson(row.settings, {})),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function submissionView(row: ApplicationSubmission): SubmissionView {
  return {
    id: row.id,
    formId: row.formId,
    number: row.number,
    userId: row.userId,
    username: row.username,
    avatarUrl: row.avatarUrl,
    answers: parseJson<ApplicationAnswer[]>(row.answers, []),
    status: (APPLICATION_STATUSES as string[]).includes(row.status) ? (row.status as ApplicationStatus) : "pending",
    assignedTo: row.assignedTo,
    reviewerId: row.reviewerId,
    decisionReason: row.decisionReason,
    reviewChannelId: row.reviewChannelId,
    reviewMessageId: row.reviewMessageId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
  };
}

const clean = (value: unknown, max: number): string | null => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null);

export class ApplicationService {
  constructor(
    private readonly db: PrismaClient,
    private readonly discord: DiscordApi,
  ) {}

  /* ----------------------------------------------------------------- forms */

  async forms(guildId: string): Promise<FormView[]> {
    const rows = await this.db.applicationForm.findMany({ where: { guildId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] });
    return rows.map(formView);
  }

  async form(guildId: string, formId: string): Promise<FormView> {
    const row = await this.db.applicationForm.findFirst({ where: { id: formId, guildId } });
    if (!row) throw new InferaError("Application form not found", { code: ErrorCode.NOT_FOUND });
    return formView(row);
  }

  async createForm(guildId: string, input: { name?: unknown; description?: unknown; emoji?: unknown; settings?: unknown }): Promise<FormView> {
    const count = await this.db.applicationForm.count({ where: { guildId } });
    if (count >= MAX_APPLICATION_FORMS) throw new InferaError(`A server can have up to ${MAX_APPLICATION_FORMS} application forms.`, { code: ErrorCode.VALIDATION_ERROR });
    const name = clean(input.name, 45);
    if (!name) throw new InferaError("Give the application a name", { code: ErrorCode.VALIDATION_ERROR });
    const row = await this.db.applicationForm.create({
      data: {
        guildId,
        name,
        description: clean(input.description, 1000),
        emoji: clean(input.emoji, 64),
        position: count,
        settings: toJson(normalizeApplicationSettings(input.settings ?? {})),
      },
    });
    return formView(row);
  }

  async updateForm(guildId: string, formId: string, input: { name?: unknown; description?: unknown; emoji?: unknown; enabled?: unknown; position?: unknown; settings?: unknown }): Promise<FormView> {
    const current = await this.form(guildId, formId);
    const data: Record<string, unknown> = {};
    if (input.name !== undefined) {
      const name = clean(input.name, 45);
      if (!name) throw new InferaError("Give the application a name", { code: ErrorCode.VALIDATION_ERROR });
      data.name = name;
    }
    if (input.description !== undefined) data.description = clean(input.description, 1000);
    if (input.emoji !== undefined) data.emoji = clean(input.emoji, 64);
    if (typeof input.enabled === "boolean") data.enabled = input.enabled;
    if (typeof input.position === "number") data.position = Math.max(0, Math.min(100, Math.round(input.position)));
    if (input.settings !== undefined && input.settings && typeof input.settings === "object") {
      // Panel location is managed by publish, never by the editor.
      const next = normalizeApplicationSettings({ ...current.settings, ...(input.settings as object), panelChannelId: current.settings.panelChannelId, panelMessageId: current.settings.panelMessageId });
      data.settings = toJson(next);
    }
    const row = await this.db.applicationForm.update({ where: { id: formId }, data });
    return formView(row);
  }

  async deleteForm(guildId: string, formId: string): Promise<void> {
    const form = await this.form(guildId, formId);
    if (form.settings.panelChannelId && form.settings.panelMessageId)
      await this.discord.deleteMessage(form.settings.panelChannelId, form.settings.panelMessageId).catch(() => undefined);
    await this.db.applicationSubmission.deleteMany({ where: { guildId, formId } });
    await this.db.applicationForm.delete({ where: { id: formId } });
  }

  /** Post (or move) the apply panel. Returns the message id. */
  async publish(guildId: string, formId: string, channelId: string, override?: { title?: string; description?: string; buttonLabel?: string }): Promise<FormView> {
    const form = await this.form(guildId, formId);
    if (!form.settings.questions.length) throw new InferaError("Add at least one question before publishing", { code: ErrorCode.VALIDATION_ERROR });
    if (!form.settings.reviewChannelId) throw new InferaError("Pick a review channel so staff can see submissions", { code: ErrorCode.VALIDATION_ERROR });
    const buttonLabel = (override?.buttonLabel?.trim() || form.settings.buttonLabel).slice(0, 80);
    const body = {
      // Clears any text an older bot version wrote over the panel.
      content: "",
      embeds: [
        {
          title: (override?.title?.trim() || `${form.emoji ? `${form.emoji} ` : ""}${form.name}`).slice(0, 256),
          description: (override?.description?.trim() || form.description || "Press the button below to apply.").slice(0, 4000),
          color: Number.parseInt(form.settings.color.slice(1), 16),
          footer: { text: `${form.settings.questions.length} question${form.settings.questions.length === 1 ? "" : "s"}` },
        },
      ],
      components: [{ type: 1, components: [{ type: 2, style: 1, label: buttonLabel, custom_id: `app:apply:${form.id}`, ...(form.emoji && !/^<|:/.test(form.emoji) ? { emoji: { name: form.emoji } } : {}) }] }],
    };
    if (form.settings.panelChannelId && form.settings.panelMessageId) {
      if (form.settings.panelChannelId === channelId) {
        const edited = await this.discord.editMessage(channelId, form.settings.panelMessageId, body).catch(() => null);
        if (edited) {
          const row = await this.db.applicationForm.update({ where: { id: form.id }, data: { published: true, settings: toJson({ ...form.settings, buttonLabel }) } });
          return formView(row);
        }
      } else {
        await this.discord.deleteMessage(form.settings.panelChannelId, form.settings.panelMessageId).catch(() => undefined);
      }
    }
    const message = await this.discord.sendMessage(channelId, body);
    const row = await this.db.applicationForm.update({
      where: { id: form.id },
      data: { published: true, settings: toJson({ ...form.settings, buttonLabel, panelChannelId: channelId, panelMessageId: message.id }) },
    });
    return formView(row);
  }

  /**
   * Redraw every published apply panel in place (embed + Apply button).
   * Repairs panels an earlier bug overwrote after a submission.
   */
  async repairPanels(guildIds: string[]): Promise<number> {
    const rows = await this.db.applicationForm.findMany({ where: { guildId: { in: guildIds }, published: true } });
    let repaired = 0;
    for (const row of rows) {
      const form = formView(row);
      if (!form.settings.panelChannelId || !form.settings.panelMessageId) continue;
      try {
        await this.publish(form.guildId, form.id, form.settings.panelChannelId);
        repaired += 1;
      } catch {
        // panel deleted or no access: leave it
      }
    }
    return repaired;
  }

  /* ------------------------------------------------------------ applying */

  /** Returns a reason the member can't apply, or null. */
  async blockReason(form: FormView, userId: string, accountCreatedAt?: Date): Promise<string | null> {
    const s = form.settings;
    if (!form.enabled) return "This application is closed right now.";
    if (!s.questions.length) return "This application has no questions yet.";
    const now = Date.now();
    if (s.opensAt && new Date(s.opensAt).getTime() > now) return `This application opens <t:${Math.floor(new Date(s.opensAt).getTime() / 1000)}:R>.`;
    if (s.closesAt && new Date(s.closesAt).getTime() <= now) return "This application has closed.";
    if (s.requireMinAccountAgeDays && accountCreatedAt && now - accountCreatedAt.getTime() < s.requireMinAccountAgeDays * 86_400_000)
      return `Your Discord account must be at least ${s.requireMinAccountAgeDays} days old to apply.`;
    const [open, mine, total, lastDecided] = await Promise.all([
      this.db.applicationSubmission.count({ where: { formId: form.id, userId, status: { in: ["pending", "reviewing", "info_required"] } } }),
      s.maxPerUser ? this.db.applicationSubmission.count({ where: { formId: form.id, userId } }) : Promise.resolve(0),
      s.maxSubmissions ? this.db.applicationSubmission.count({ where: { formId: form.id } }) : Promise.resolve(0),
      s.cooldownHours ? this.db.applicationSubmission.findFirst({ where: { formId: form.id, userId, decidedAt: { not: null } }, orderBy: { decidedAt: "desc" } }) : Promise.resolve(null),
    ]);
    if (open) return "You already have an application waiting for review.";
    if (s.maxPerUser && mine >= s.maxPerUser) return "You've reached the limit of applications for this form.";
    if (s.maxSubmissions && total >= s.maxSubmissions) return "This application isn't accepting more submissions.";
    if (lastDecided?.decidedAt) {
      const until = lastDecided.decidedAt.getTime() + s.cooldownHours * 3_600_000;
      if (until > now) return `You can apply again <t:${Math.floor(until / 1000)}:R>.`;
    }
    return null;
  }

  async submit(
    form: FormView,
    applicant: { id: string; username: string; avatarUrl: string | null; accountCreatedAt?: Date | null },
    answers: ApplicationAnswer[],
  ): Promise<SubmissionView> {
    const block = await this.blockReason(form, applicant.id, applicant.accountCreatedAt ?? undefined);
    if (block) throw new InferaError(block, { code: ErrorCode.VALIDATION_ERROR });
    let row: ApplicationSubmission | null = null;
    for (let attempt = 0; attempt < 3 && !row; attempt += 1) {
      const last = await this.db.applicationSubmission.findFirst({ where: { guildId: form.guildId }, orderBy: { number: "desc" }, select: { number: true } });
      try {
        row = await this.db.applicationSubmission.create({
          data: {
            guildId: form.guildId,
            formId: form.id,
            number: (last?.number ?? 0) + 1,
            userId: applicant.id,
            username: applicant.username.slice(0, 100),
            avatarUrl: applicant.avatarUrl,
            answers: toJson(answers.map((answer) => ({ ...answer, answer: answer.answer.slice(0, 4000) }))),
          },
        });
      } catch {
        row = null; // number race; retry
      }
    }
    if (!row) throw new InferaError("Couldn't save your application. Try again.", { code: ErrorCode.INTERNAL_ERROR });
    await this.db.applicationEvent.create({ data: { submissionId: row.id, actorId: applicant.id, type: "submitted" } });

    const s = form.settings;
    if (s.reviewChannelId) {
      try {
        const message = await this.discord.sendMessage(
          s.reviewChannelId,
          renderApplicationReview({ formName: form.name, color: s.color, submission: { ...submissionView(row), createdAt: row.createdAt, accountCreatedAt: applicant.accountCreatedAt ?? null }, mentionRoles: s.notifyRoles }),
        );
        row = await this.db.applicationSubmission.update({ where: { id: row.id }, data: { reviewChannelId: s.reviewChannelId, reviewMessageId: message.id } });
      } catch {
        // Review channel missing or no access: the submission still shows in the dashboard.
      }
    }
    return submissionView(row);
  }

  /* ------------------------------------------------------------ reviewing */

  async submissions(guildId: string, filter: { status?: string; formId?: string; userId?: string; page?: number; pageSize?: number }) {
    const where = {
      guildId,
      ...(filter.status && (APPLICATION_STATUSES as string[]).includes(filter.status) ? { status: filter.status } : {}),
      ...(filter.formId ? { formId: filter.formId } : {}),
      ...(filter.userId ? { userId: filter.userId } : {}),
    };
    const pageSize = Math.min(100, Math.max(1, filter.pageSize ?? 25));
    const page = Math.max(1, filter.page ?? 1);
    const [rows, total, counts] = await Promise.all([
      this.db.applicationSubmission.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * pageSize, take: pageSize }),
      this.db.applicationSubmission.count({ where }),
      this.db.applicationSubmission.groupBy({ by: ["status"], where: { guildId, ...(filter.formId ? { formId: filter.formId } : {}) }, _count: { _all: true } }),
    ]);
    const byStatus = Object.fromEntries(APPLICATION_STATUSES.map((status) => [status, 0])) as Record<ApplicationStatus, number>;
    for (const row of counts) if (row.status in byStatus) byStatus[row.status as ApplicationStatus] = row._count._all;
    return { items: rows.map(submissionView), total, page, pageSize, counts: byStatus };
  }

  async submission(guildId: string, id: string) {
    const row = await this.db.applicationSubmission.findFirst({ where: { id, guildId }, include: { events: { orderBy: { createdAt: "asc" } } } });
    if (!row) throw new InferaError("Application not found", { code: ErrorCode.NOT_FOUND });
    return {
      submission: submissionView(row),
      events: row.events.map((event) => ({ id: event.id, actorId: event.actorId, type: event.type, content: event.content, createdAt: event.createdAt.toISOString() })),
    };
  }

  async addNote(guildId: string, id: string, actorId: string, content: string) {
    const text = content.trim().slice(0, 2000);
    if (!text) throw new InferaError("Write a note first", { code: ErrorCode.VALIDATION_ERROR });
    const { submission } = await this.submission(guildId, id);
    const event = await this.db.applicationEvent.create({ data: { submissionId: submission.id, actorId, type: "note", content: text } });
    return { id: event.id, actorId, type: event.type, content: event.content, createdAt: event.createdAt.toISOString() };
  }

  /**
   * Change a submission's status and run the side effects: roles, DM to the
   * applicant, announcement and the review message.
   */
  async decide(
    guildId: string,
    id: string,
    actorId: string,
    status: ApplicationStatus,
    reason: string | null,
    context: { guildName: string },
  ): Promise<{ submission: SubmissionView; warnings: string[] }> {
    const row = await this.db.applicationSubmission.findFirst({ where: { id, guildId } });
    if (!row) throw new InferaError("Application not found", { code: ErrorCode.NOT_FOUND });
    const current = submissionView(row);
    if (current.status === "approved" || current.status === "rejected") throw new InferaError(`This application was already ${current.status}.`, { code: ErrorCode.VALIDATION_ERROR });
    const formRow = await this.db.applicationForm.findFirst({ where: { id: row.formId, guildId } });
    const form = formRow ? formView(formRow) : null;
    const finalDecision = status === "approved" || status === "rejected";
    const cleanReason = reason?.trim().slice(0, 1000) || null;

    const updated = await this.db.applicationSubmission.update({
      where: { id },
      data: {
        status,
        reviewerId: status === "reviewing" ? row.reviewerId ?? actorId : actorId,
        ...(status === "reviewing" ? { assignedTo: actorId } : {}),
        ...(cleanReason || finalDecision ? { decisionReason: cleanReason } : {}),
        ...(finalDecision ? { decidedAt: new Date() } : {}),
      },
    });
    await this.db.applicationEvent.create({ data: { submissionId: id, actorId, type: status === "info_required" ? "info_request" : "status", content: `${status}${cleanReason ? `: ${cleanReason}` : ""}` } });

    const warnings: string[] = [];
    const s = form?.settings;
    const vars = { user: `<@${row.userId}>`, application: form?.name ?? "application", server: context.guildName, reason: cleanReason, number: row.number };

    if (s && status === "approved") {
      for (const roleId of s.approvedRoles) await this.discord.addRole(guildId, row.userId, roleId, `Application #${row.number} approved`).catch(() => warnings.push(`Couldn't give role ${roleId}`));
      for (const roleId of s.removeRolesOnApprove) await this.discord.removeRole(guildId, row.userId, roleId, `Application #${row.number} approved`).catch(() => warnings.push(`Couldn't remove role ${roleId}`));
      if (s.announceChannelId && s.announceMessage.trim())
        await this.discord
          .sendMessage(s.announceChannelId, { content: fillApplicationMessage(s.announceMessage, vars).slice(0, 2000), allowed_mentions: { users: [row.userId] } })
          .catch(() => warnings.push("Couldn't post the announcement"));
    }
    if (s?.dmApplicant && status !== "reviewing") {
      const template =
        status === "approved" ? s.approvedMessage : status === "rejected" ? s.rejectedMessage : "Staff need more information about your **{application}** application in **{server}**:\n{reason}";
      const color = status === "approved" ? 0x22c55e : status === "rejected" ? 0xef4444 : 0xf59e0b;
      await this.discord
        .sendDirectMessage(row.userId, {
          embeds: [
            {
              title: `${form?.name ?? "Application"} · ${status === "approved" ? "Approved" : status === "rejected" ? "Not accepted" : "More info needed"}`,
              description: [fillApplicationMessage(template, vars), cleanReason && status !== "info_required" ? `\n**Reason:** ${cleanReason}` : ""].join("").slice(0, 4000),
              color,
              footer: { text: context.guildName },
            },
          ],
        })
        .catch(() => warnings.push("The applicant has DMs closed"));
    }
    if (updated.reviewChannelId && updated.reviewMessageId) {
      await this.discord
        .editMessage(
          updated.reviewChannelId,
          updated.reviewMessageId,
          renderApplicationReview({ formName: form?.name ?? "Application", color: s?.color ?? "#3B82F6", submission: { ...submissionView(updated), createdAt: updated.createdAt } }),
        )
        .catch(() => undefined);
    }
    return { submission: submissionView(updated), warnings };
  }

  /** Reviewer check for in-Discord buttons. */
  async canReview(guildId: string, formId: string, memberRoleIds: string[], hasManageGuild: boolean): Promise<boolean> {
    if (hasManageGuild) return true;
    const row = await this.db.applicationForm.findFirst({ where: { id: formId, guildId } });
    if (!row) return false;
    const reviewers = formView(row).settings.reviewerRoles;
    return reviewers.some((roleId) => memberRoleIds.includes(roleId));
  }

  async stats(guildId: string) {
    const [forms, pending, total] = await Promise.all([
      this.db.applicationForm.count({ where: { guildId } }),
      this.db.applicationSubmission.count({ where: { guildId, status: { in: ["pending", "reviewing", "info_required"] } } }),
      this.db.applicationSubmission.count({ where: { guildId } }),
    ]);
    return { forms, pending, total };
  }
}

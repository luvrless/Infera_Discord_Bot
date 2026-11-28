import { parseJson, toJson, type ModerationAppeal, type PrismaClient } from "@infera/database";
import { ErrorCode, InferaError } from "@infera/shared";
import type { GuildConfigService } from "./config-service";
import type { DiscordApi } from "./discord-api";

/** Case types a member can appeal while the punishment still applies. */
export const APPEALABLE_TYPES = ["ban", "tempban", "softban", "timeout", "mute", "warn"];
export const DEFAULT_APPEAL_QUESTIONS = ["Why were you punished?", "Why should we lift it?"];

export interface AppealAnswer {
  question: string;
  answer: string;
}

export interface AppealView {
  id: string;
  caseId: string;
  caseNumber: number | null;
  caseType: string | null;
  status: string;
  answers: AppealAnswer[];
  reviewNotes: string | null;
  createdAt: string;
  updatedAt: string;
}

function appealAnswers(raw: string): AppealAnswer[] {
  const value = parseJson<unknown>(raw, []);
  if (Array.isArray(value)) return value.filter((entry): entry is AppealAnswer => Boolean(entry && typeof entry === "object" && "question" in entry));
  if (value && typeof value === "object") return Object.entries(value as Record<string, unknown>).map(([question, answer]) => ({ question, answer: String(answer ?? "") }));
  return [];
}

export class AppealService {
  constructor(
    private readonly db: PrismaClient,
    private readonly discord: DiscordApi,
    private readonly config: GuildConfigService,
  ) {}

  async questions(guildId: string): Promise<string[]> {
    const list = ((await this.config.getValue<string[]>(guildId, "moderation.appeals_questions").catch(() => [])) ?? []).map((q) => q.trim()).filter(Boolean);
    return (list.length ? list : DEFAULT_APPEAL_QUESTIONS).slice(0, 5).map((q) => q.slice(0, 200));
  }

  /** Everything the public appeal page needs for one signed-in user. */
  async overview(guildId: string, userId: string) {
    const guild = await this.db.guild.findUnique({ where: { id: guildId }, select: { id: true, name: true, icon: true, leftAt: true } });
    if (!guild || guild.leftAt) throw new InferaError("This server doesn't use INFERA.", { code: ErrorCode.NOT_FOUND });
    const enabled = Boolean(await this.config.getValue<boolean>(guildId, "moderation.appeals_enabled").catch(() => false));
    if (!enabled) return { guild: { id: guild.id, name: guild.name, icon: guild.icon }, enabled: false, questions: [], cases: [], appeals: [] };
    const [questions, cases, appeals] = await Promise.all([
      this.questions(guildId),
      this.db.moderationCase.findMany({
        where: { guildId, targetId: userId, type: { in: APPEALABLE_TYPES }, status: "active" },
        orderBy: { createdAt: "desc" },
        take: 25,
      }),
      this.db.moderationAppeal.findMany({ where: { guildId, userId }, orderBy: { createdAt: "desc" }, take: 50 }),
    ]);
    const cooldownDays = Number(await this.config.getValue<number>(guildId, "moderation.appeals_cooldown_days").catch(() => 7)) || 0;
    return {
      guild: { id: guild.id, name: guild.name, icon: guild.icon },
      enabled: true,
      questions,
      cases: cases.map((row) => {
        const mine = appeals.filter((appeal) => appeal.caseId === row.id);
        const pending = mine.find((appeal) => appeal.status === "pending");
        const lastDenied = mine.find((appeal) => appeal.status === "rejected");
        const retryAt = lastDenied && cooldownDays ? new Date(lastDenied.updatedAt.getTime() + cooldownDays * 86_400_000) : null;
        return {
          id: row.id,
          caseNumber: row.caseNumber,
          type: row.type,
          reason: row.reason,
          createdAt: row.createdAt.toISOString(),
          expiresAt: row.expiresAt?.toISOString() ?? null,
          canAppeal: !pending && !(retryAt && retryAt.getTime() > Date.now()),
          blockedReason: pending ? "You already have an appeal waiting for review." : retryAt && retryAt.getTime() > Date.now() ? `You can appeal again on ${retryAt.toISOString().slice(0, 10)}.` : null,
        };
      }),
      appeals: appeals.map((appeal) => this.view(appeal, cases.find((row) => row.id === appeal.caseId))),
    };
  }

  view(row: ModerationAppeal, kase?: { caseNumber: number; type: string } | null): AppealView {
    return {
      id: row.id,
      caseId: row.caseId,
      caseNumber: kase?.caseNumber ?? null,
      caseType: kase?.type ?? null,
      status: row.status,
      answers: appealAnswers(row.answers),
      reviewNotes: row.reviewNotes,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async submit(guildId: string, user: { id: string; username: string }, caseId: string, answers: string[]) {
    const overview = await this.overview(guildId, user.id);
    if (!overview.enabled) throw new InferaError("Appeals are turned off in this server.", { code: ErrorCode.FORBIDDEN });
    const kase = overview.cases.find((entry) => entry.id === caseId);
    if (!kase) throw new InferaError("That punishment can't be appealed.", { code: ErrorCode.NOT_FOUND });
    if (!kase.canAppeal) throw new InferaError(kase.blockedReason ?? "You can't appeal this right now.", { code: ErrorCode.VALIDATION_ERROR });
    const list: AppealAnswer[] = overview.questions.map((question, index) => ({ question, answer: String(answers[index] ?? "").trim().slice(0, 2000) }));
    if (list.some((entry) => entry.answer.length < 3)) throw new InferaError("Answer every question.", { code: ErrorCode.VALIDATION_ERROR });

    const row = await this.db.moderationAppeal.create({ data: { guildId, caseId, userId: user.id, answers: toJson(list) } });

    const channelId = await this.config.getValue<string | null>(guildId, "moderation.appeals_channel").catch(() => null);
    if (channelId) {
      const pings = ((await this.config.getValue<string[]>(guildId, "moderation.appeals_ping_roles").catch(() => [])) ?? []).slice(0, 5);
      await this.discord
        .sendMessage(channelId, {
          content: pings.length ? pings.map((id) => `<@&${id}>`).join(" ") : undefined,
          allowed_mentions: { roles: pings },
          ...this.reviewMessage(row, { caseNumber: kase.caseNumber, type: kase.type, reason: kase.reason }, user.username),
        })
        .catch(() => undefined);
    }
    return this.view(row, { caseNumber: kase.caseNumber, type: kase.type });
  }

  reviewMessage(row: ModerationAppeal, kase: { caseNumber: number; type: string; reason: string | null }, username: string) {
    const answers = appealAnswers(row.answers);
    const decided = row.status !== "pending";
    return {
      embeds: [
        {
          title: `Appeal · case #${kase.caseNumber} (${kase.type})`,
          description: [
            `**Member:** <@${row.userId}> (${username}, \`${row.userId}\`)`,
            `**Punishment reason:** ${kase.reason?.slice(0, 300) || "None given"}`,
            decided ? `**Decision:** ${row.status === "approved" ? "✅ Accepted" : "❌ Denied"}${row.reviewerId ? ` by <@${row.reviewerId}>` : ""}` : null,
            decided && row.reviewNotes ? `**Note:** ${row.reviewNotes.slice(0, 500)}` : null,
          ]
            .filter(Boolean)
            .join("\n"),
          fields: answers.slice(0, 5).map((entry) => ({ name: entry.question.slice(0, 256), value: entry.answer.slice(0, 1024) || "—" })),
          color: decided ? (row.status === "approved" ? 0x22c55e : 0xef4444) : 0xf59e0b,
          footer: { text: `Appeal ${row.id}` },
          timestamp: row.createdAt.toISOString(),
        },
      ],
      components: decided
        ? []
        : [
            {
              type: 1,
              components: [
                { type: 2, style: 3, label: "Accept", emoji: { name: "✅" }, custom_id: `apl:approved:${row.id}` },
                { type: 2, style: 4, label: "Deny", emoji: { name: "✖️" }, custom_id: `apl:rejected:${row.id}` },
              ],
            },
          ],
    };
  }

  /** Accept or deny. On accept the punishment is lifted when auto-lift is on. */
  async decide(guildId: string, appealId: string, reviewerId: string, status: "approved" | "rejected", notes: string | null, context: { guildName: string; message?: { channelId: string; messageId: string } }) {
    const existing = await this.db.moderationAppeal.findFirst({ where: { id: appealId, guildId } });
    if (!existing) throw new InferaError("Appeal not found", { code: ErrorCode.NOT_FOUND });
    if (existing.status !== "pending") throw new InferaError(`This appeal was already ${existing.status === "approved" ? "accepted" : "denied"}.`, { code: ErrorCode.VALIDATION_ERROR });
    const updated = await this.db.moderationAppeal.update({ where: { id: appealId }, data: { status, reviewerId, reviewNotes: notes?.trim().slice(0, 2000) || null } });
    const kase = await this.db.moderationCase.findFirst({ where: { id: existing.caseId, guildId } });
    const warnings: string[] = [];

    if (status === "approved" && kase) {
      const autoLift = (await this.config.getValue<boolean>(guildId, "moderation.appeals_auto_lift").catch(() => true)) !== false;
      if (autoLift) {
        try {
          if (["ban", "tempban", "softban"].includes(kase.type)) await this.discord.unban(guildId, existing.userId, `Appeal accepted (case #${kase.caseNumber})`);
          else if (["timeout", "mute"].includes(kase.type)) await this.discord.timeout(guildId, existing.userId, null, `Appeal accepted (case #${kase.caseNumber})`);
          else if (kase.type === "warn") await this.db.moderationWarning.updateMany({ where: { guildId, userId: existing.userId, caseId: kase.id }, data: { active: false } }).catch(() => undefined);
        } catch {
          warnings.push("Couldn't lift the punishment automatically. It may already be lifted, or INFERA lacks permission.");
        }
      }
      await this.db.moderationCase.update({ where: { id: kase.id }, data: { status: "resolved", resolvedAt: new Date(), resolvedBy: reviewerId } }).catch(() => undefined);
    }

    const base = (process.env.WEB_APP_URL ?? "https://infera.wtf").replace(/\/$/, "");
    await this.discord
      .sendDirectMessage(existing.userId, {
        embeds: [
          {
            title: status === "approved" ? "Your appeal was accepted" : "Your appeal was denied",
            description: [
              status === "approved"
                ? `Your appeal in **${context.guildName}**${kase ? ` for case #${kase.caseNumber}` : ""} was accepted.${kase && ["ban", "tempban", "softban"].includes(kase.type) ? " You can join the server again." : ""}`
                : `Your appeal in **${context.guildName}**${kase ? ` for case #${kase.caseNumber}` : ""} was denied.`,
              updated.reviewNotes ? `\n**Staff note:** ${updated.reviewNotes}` : "",
              status === "rejected" ? `\nYou can check your appeals at ${base}/appeal/${guildId}` : "",
            ].join(""),
            color: status === "approved" ? 0x22c55e : 0xef4444,
          },
        ],
      })
      .catch(() => warnings.push("The member has DMs closed"));

    if (context.message && kase) {
      const user = await this.discord.getUser(existing.userId).catch(() => ({ username: "unknown" }));
      await this.discord.editMessage(context.message.channelId, context.message.messageId, this.reviewMessage(updated, kase, user.username)).catch(() => undefined);
    }
    return { appeal: this.view(updated, kase), warnings };
  }
}

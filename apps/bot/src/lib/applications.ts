import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
  type ButtonInteraction,
  type Interaction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import type { FormView } from "@infera/services";
import { APP_IDS, applicationPages, createLogger, fillApplicationMessage, validateAppAnswer, type AppQuestion, type ApplicationAnswer } from "@infera/shared";
import type { InferaClient } from "../client";

const log = createLogger("bot:applications");
const DRAFT_TTL = 30 * 60;
const draftKey = (formId: string, userId: string) => `infera:app:draft:${formId}:${userId}`;

function questionLabel(question: AppQuestion): LabelBuilder {
  const label = new LabelBuilder().setLabel(question.label.slice(0, 45));
  if (question.description) label.setDescription(question.description.slice(0, 100));
  const choice = question.type === "choice" || question.type === "dropdown" || question.type === "yesno" || question.type === "checkboxes";
  if (choice && question.options.length) {
    const select = new StringSelectMenuBuilder()
      .setCustomId(question.id)
      .setRequired(question.required)
      .setMinValues(question.required ? 1 : 0)
      .setMaxValues(question.type === "checkboxes" ? Math.min(question.options.length, 25) : 1)
      .addOptions(question.options.slice(0, 25).map((option, index) => new StringSelectMenuOptionBuilder().setLabel(option.slice(0, 100)).setValue(String(index))));
    if (question.placeholder) select.setPlaceholder(question.placeholder.slice(0, 150));
    return label.setStringSelectMenuComponent(select);
  }
  if (question.type === "user") {
    const select = new UserSelectMenuBuilder().setCustomId(question.id).setRequired(question.required).setMinValues(question.required ? 1 : 0).setMaxValues(1);
    if (question.placeholder) select.setPlaceholder(question.placeholder.slice(0, 150));
    return label.setUserSelectMenuComponent(select);
  }
  const long = question.type === "long";
  const limit = long ? 4000 : question.type === "number" || question.type === "date" ? 40 : 1000;
  const input = new TextInputBuilder()
    .setCustomId(question.id)
    .setStyle(long ? TextInputStyle.Paragraph : TextInputStyle.Short)
    .setRequired(question.required)
    .setMaxLength(question.type === "number" || question.type === "date" ? limit : Math.max(1, Math.min(question.max, limit)));
  if ((question.type === "short" || question.type === "long") && question.min > 0) input.setMinLength(Math.min(question.min, question.max, limit));
  const placeholder = question.placeholder || (question.type === "date" ? "YYYY-MM-DD" : question.type === "number" ? `${question.min}–${question.max}` : "");
  if (placeholder) input.setPlaceholder(placeholder.slice(0, 100));
  return label.setTextInputComponent(input);
}

function readAnswer(interaction: ModalSubmitInteraction, question: AppQuestion): string {
  try {
    if (question.type === "user") return interaction.fields.getSelectedUsers(question.id)?.map((user) => `${user.username} (${user.id})`).join(", ") ?? "";
    if (question.options.length && ["choice", "dropdown", "yesno", "checkboxes"].includes(question.type))
      return interaction.fields.getStringSelectValues(question.id).map((value) => question.options[Number(value)] ?? value).join(", ");
    return interaction.fields.getTextInputValue(question.id);
  } catch {
    return "";
  }
}

function pageModal(form: FormView, page: number): ModalBuilder {
  const pages = applicationPages(form.settings.questions);
  const title = `${form.name}${pages.length > 1 ? ` (${page + 1}/${pages.length})` : ""}`.slice(0, 45);
  const modal = new ModalBuilder().setCustomId(APP_IDS.page(form.id, page)).setTitle(title);
  for (const question of pages[page] ?? []) modal.addLabelComponents(questionLabel(question));
  return modal;
}

async function loadForm(client: InferaClient, guildId: string, formId: string): Promise<FormView | null> {
  return client.services.applications.form(guildId, formId).catch(() => null);
}

async function startApplication(client: InferaClient, interaction: ButtonInteraction<"cached"> | StringSelectMenuInteraction<"cached">, formId: string) {
  const form = await loadForm(client, interaction.guildId, formId);
  if (!form) return interaction.reply({ content: "This application doesn't exist anymore.", ephemeral: true });
  const block = await client.services.applications.blockReason(form, interaction.user.id, interaction.user.createdAt);
  if (block) return interaction.reply({ content: block, ephemeral: true });
  await client.services.cache.del(draftKey(form.id, interaction.user.id));
  return interaction.showModal(pageModal(form, 0));
}

async function continueApplication(client: InferaClient, interaction: ButtonInteraction<"cached">, formId: string, page: number) {
  const form = await loadForm(client, interaction.guildId, formId);
  if (!form) return interaction.reply({ content: "This application doesn't exist anymore.", ephemeral: true });
  const draft = await client.services.cache.get<Record<string, string>>(draftKey(form.id, interaction.user.id));
  if (page > 0 && !draft) return interaction.reply({ content: "Your progress expired. Press **Apply** to start again.", ephemeral: true });
  return interaction.showModal(pageModal(form, page));
}

/**
 * True only when the form was opened from our private "Continue" message.
 * A form opened from the public Apply panel must never edit that panel.
 */
function fromContinueMessage(interaction: ModalSubmitInteraction<"cached">): boolean {
  return interaction.isFromMessage() && interaction.message.flags.has(MessageFlags.Ephemeral);
}

async function submitPage(client: InferaClient, interaction: ModalSubmitInteraction<"cached">, formId: string, page: number) {
  const form = await loadForm(client, interaction.guildId, formId);
  if (!form) return interaction.reply({ content: "This application doesn't exist anymore.", ephemeral: true });
  const pages = applicationPages(form.settings.questions);
  const questions = pages[page] ?? [];
  const key = draftKey(form.id, interaction.user.id);
  const draft = (await client.services.cache.get<Record<string, string>>(key)) ?? {};
  const errors: string[] = [];
  for (const question of questions) {
    const answer = readAnswer(interaction, question);
    draft[question.id] = answer;
    const error = validateAppAnswer(question, answer);
    if (error) errors.push(error);
  }
  await client.services.cache.set(key, draft, DRAFT_TTL);

  if (errors.length) {
    return interaction.reply({
      content: `Please fix this and try again:\n${errors.map((error) => `• ${error}`).join("\n")}`.slice(0, 1900),
      components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(APP_IDS.next(form.id, page)).setLabel(`Edit page ${page + 1}`).setStyle(ButtonStyle.Primary))],
      ephemeral: true,
    });
  }
  if (page + 1 < pages.length) {
    const payload = {
      content: `Page ${page + 1} of ${pages.length} saved. Your answers are kept for 30 minutes.`,
      components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(APP_IDS.next(form.id, page + 1)).setLabel(`Continue (${page + 2}/${pages.length})`).setStyle(ButtonStyle.Primary))],
    };
    // Update the previous "continue" message instead of stacking new ones.
    if (fromContinueMessage(interaction) && interaction.isFromMessage()) return interaction.update(payload);
    return interaction.reply({ ...payload, ephemeral: true });
  }

  // Last page: every page must be answered.
  const missing = form.settings.questions.filter((question) => question.required && !(draft[question.id] ?? "").trim());
  if (missing.length) return interaction.reply({ content: "Some answers were lost. Press **Apply** to start again.", ephemeral: true });
  const answers: ApplicationAnswer[] = form.settings.questions.map((question) => ({ questionId: question.id, question: question.label, answer: draft[question.id] ?? "" }));
  if (fromContinueMessage(interaction)) await interaction.deferUpdate();
  else await interaction.deferReply({ ephemeral: true });
  try {
    const submission = await client.services.applications.submit(
      form,
      { id: interaction.user.id, username: interaction.user.username, avatarUrl: interaction.user.displayAvatarURL({ size: 128 }), accountCreatedAt: interaction.user.createdAt },
      answers,
    );
    await client.services.cache.del(key);
    const text = fillApplicationMessage(form.settings.submittedMessage, { user: `${interaction.user}`, application: form.name, server: interaction.guild.name, number: submission.number });
    await interaction.editReply({ content: `✅ ${text}\n-# Application #${submission.number}`, components: [] });
    if (form.settings.dmApplicant)
      await interaction.user
        .send({ embeds: [{ title: `${form.name} · received`, description: `${text}\n\nApplication **#${submission.number}** in **${interaction.guild.name}**.`, color: Number.parseInt(form.settings.color.slice(1), 16) }] })
        .catch(() => undefined);
  } catch (error) {
    await interaction.editReply({ content: error instanceof Error ? error.message : "Couldn't send your application.", components: [] });
  }
}

/* ------------------------------------------------------------- reviewing */

async function reviewerCheck(client: InferaClient, interaction: ButtonInteraction<"cached"> | ModalSubmitInteraction<"cached">, submissionId: string) {
  const row = await client.services.db.applicationSubmission.findFirst({ where: { id: submissionId, guildId: interaction.guildId } });
  if (!row) {
    await interaction.reply({ content: "This application doesn't exist anymore.", ephemeral: true });
    return null;
  }
  const allowed = await client.services.applications.canReview(
    interaction.guildId,
    row.formId,
    [...interaction.member.roles.cache.keys()],
    interaction.memberPermissions.has(PermissionFlagsBits.ManageGuild),
  );
  if (!allowed) {
    await interaction.reply({ content: "Only application reviewers can do that.", ephemeral: true });
    return null;
  }
  return row;
}

async function decisionModal(client: InferaClient, interaction: ButtonInteraction<"cached">, decision: "approve" | "reject" | "info", submissionId: string) {
  if (!(await reviewerCheck(client, interaction, submissionId))) return;
  const titles = { approve: "Approve application", reject: "Reject application", info: "Ask for more info" };
  const input = new TextInputBuilder()
    .setCustomId("reason")
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(decision === "info")
    .setMaxLength(1000)
    .setPlaceholder(decision === "info" ? "What do you need to know? The applicant gets this in DMs." : "Optional. Shared with the applicant if DMs are on.");
  const modal = new ModalBuilder()
    .setCustomId(APP_IDS.reason(decision, submissionId))
    .setTitle(titles[decision])
    .addLabelComponents(new LabelBuilder().setLabel(decision === "info" ? "Question for the applicant" : "Reason").setTextInputComponent(input));
  await interaction.showModal(modal);
}

async function applyDecision(
  client: InferaClient,
  interaction: ButtonInteraction<"cached"> | ModalSubmitInteraction<"cached">,
  decision: "approve" | "reject" | "info" | "review",
  submissionId: string,
  reason: string | null,
) {
  if (!(await reviewerCheck(client, interaction, submissionId))) return;
  await interaction.deferReply({ ephemeral: true });
  const status = decision === "approve" ? "approved" : decision === "reject" ? "rejected" : decision === "info" ? "info_required" : "reviewing";
  try {
    const result = await client.services.applications.decide(interaction.guildId, submissionId, interaction.user.id, status, reason, { guildName: interaction.guild.name });
    const label = { approved: "approved ✅", rejected: "rejected", info_required: "marked as needing more info", reviewing: "marked as under review" }[status];
    await interaction.editReply(`Application #${result.submission.number} ${label}.${result.warnings.length ? `\n⚠️ ${result.warnings.join(" · ")}` : ""}`);
  } catch (error) {
    await interaction.editReply(error instanceof Error ? error.message : "That didn't work.");
  }
}

/* ---------------------------------------------------------------- router */

export async function handleApplicationInteraction(client: InferaClient, interaction: Interaction): Promise<boolean> {
  if (!(interaction.isButton() || interaction.isModalSubmit() || interaction.isStringSelectMenu()) || !interaction.customId.startsWith("app:")) return false;
  if (!interaction.inCachedGuild()) {
    await interaction.reply({ content: "Applications only work inside the server.", ephemeral: true }).catch(() => undefined);
    return true;
  }
  const [, action, id, extra] = interaction.customId.split(":");
  try {
    if (interaction.isStringSelectMenu() && interaction.customId === APP_IDS.pick) {
      const formId = interaction.values[0];
      if (formId) await startApplication(client, interaction, formId);
    } else if (interaction.isButton()) {
      if (action === "apply" && id) await startApplication(client, interaction, id);
      else if (action === "next" && id) await continueApplication(client, interaction, id, Number(extra) || 0);
      else if ((action === "approve" || action === "reject" || action === "info") && id) await decisionModal(client, interaction, action, id);
      else if (action === "review" && id) await applyDecision(client, interaction, "review", id, null);
    } else if (interaction.isModalSubmit()) {
      if (action === "p" && id) await submitPage(client, interaction, id, Number(extra) || 0);
      else if (action === "r" && id && extra && (id === "approve" || id === "reject" || id === "info")) {
        let reason: string | null = null;
        try {
          reason = interaction.fields.getTextInputValue("reason") || null;
        } catch {
          reason = null;
        }
        await applyDecision(client, interaction, id, extra, reason);
      }
    }
  } catch (error) {
    log.warn({ err: error, customId: interaction.customId }, "application interaction failed");
    if (interaction.isRepliable() && !interaction.replied && !interaction.deferred)
      await interaction.reply({ content: "That didn't work. Try again in a moment.", ephemeral: true }).catch(() => undefined);
  }
  return true;
}

/* ---------------------------------------------------------------- appeals */

/** Accept / deny buttons on appeal review messages. */
export async function handleAppealInteraction(client: InferaClient, interaction: Interaction): Promise<boolean> {
  if (!interaction.isButton() || !interaction.customId.startsWith("apl:")) return false;
  if (!interaction.inCachedGuild()) return true;
  const [, status, appealId] = interaction.customId.split(":");
  if ((status !== "approved" && status !== "rejected") || !appealId) return true;
  const allowed = interaction.memberPermissions.has(PermissionFlagsBits.BanMembers) || interaction.memberPermissions.has(PermissionFlagsBits.ModerateMembers);
  if (!allowed) {
    await interaction.reply({ content: "Only moderators can review appeals.", ephemeral: true });
    return true;
  }
  await interaction.deferReply({ ephemeral: true });
  try {
    const result = await client.services.appeals.decide(interaction.guildId, appealId, interaction.user.id, status, null, {
      guildName: interaction.guild.name,
      message: { channelId: interaction.channelId, messageId: interaction.message.id },
    });
    await interaction.editReply(`Appeal ${status === "approved" ? "accepted ✅" : "denied"}.${result.warnings.length ? `\n⚠️ ${result.warnings.join(" · ")}` : ""}`);
  } catch (error) {
    await interaction.editReply(error instanceof Error ? error.message : "That didn't work.");
  }
  return true;
}

/* ------------------------------------------------------------ tic-tac-toe */

/** Stateless tic-tac-toe: the whole board lives in the button custom ids. */
export async function handleTicTacToe(interaction: Interaction): Promise<boolean> {
  if (!interaction.isButton() || !interaction.customId.startsWith("ttt:")) return false;
  const { tttBoard, tttWinner } = await import("@infera/commands");
  const [, p1, p2, turnText, board, cellText] = interaction.customId.split(":");
  const turn = Number(turnText) as 0 | 1;
  const cell = Number(cellText);
  if (!p1 || !p2 || !board || board.length !== 9 || !Number.isInteger(cell)) return true;
  const current = turn === 0 ? p1 : p2;
  if (interaction.user.id !== p1 && interaction.user.id !== p2) {
    await interaction.reply({ content: "This game isn't yours. Start one with `tictactoe @someone`.", ephemeral: true });
    return true;
  }
  if (interaction.user.id !== current) {
    await interaction.reply({ content: "It's not your turn.", ephemeral: true });
    return true;
  }
  if (board[cell] !== "-") {
    await interaction.reply({ content: "That square is taken.", ephemeral: true });
    return true;
  }
  const next = `${board.slice(0, cell)}${turn === 0 ? "x" : "o"}${board.slice(cell + 1)}`;
  const result = tttWinner(next);
  const status = result === "draw" ? `🤝 It's a draw between <@${p1}> and <@${p2}>!` : result ? `🏆 <@${result === "x" ? p1 : p2}> wins!` : undefined;
  await interaction.update(tttBoard(p1, p2, turn === 0 ? 1 : 0, next, status) as never);
  return true;
}

/** Refresh button on the now-playing card. */
export async function handleNowPlayingRefresh(interaction: Interaction): Promise<boolean> {
  if (!interaction.isButton() || interaction.customId !== "np:refresh") return false;
  const { nowPlayingMessage } = await import("@infera/commands");
  await interaction.deferUpdate();
  const message = await nowPlayingMessage();
  if (!message) await interaction.editReply({ content: "INFERA isn't listening to anything right now.", embeds: [], files: [], components: [], attachments: [] });
  else await interaction.editReply({ ...(message as object), attachments: [] } as never);
  return true;
}

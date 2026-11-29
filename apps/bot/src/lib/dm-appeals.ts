import { ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, type Interaction } from "discord.js";
import { IS_COMPONENTS_V2, createLogger } from "@infera/shared";
import type { InferaClient } from "../client";

const log = createLogger("dm-appeals");
const TYPE_LABEL: Record<string, string> = { ban: "Ban", tempban: "Temporary ban", softban: "Softban", timeout: "Timeout", mute: "Mute", warn: "Warning" };

const panel = (color: number, content: string) => ({ flags: IS_COMPONENTS_V2 | (1 << 6), components: [{ type: 17, accent_color: color, components: [{ type: 10, content }] }] });

/**
 * "Appeal here" in a punishment DM: opens the server's appeal questions as a
 * form right in Discord and files the appeal exactly like the website does.
 */
export async function handleDmAppealInteraction(client: InferaClient, interaction: Interaction): Promise<boolean> {
  const isButton = interaction.isButton() && interaction.customId.startsWith("apd:");
  const isForm = interaction.isModalSubmit() && interaction.customId.startsWith("apdf:");
  if (!isButton && !isForm) return false;
  try {
    if (interaction.isButton()) {
      const guildId = interaction.customId.split(":")[1] ?? "";
      const overview = await client.services.appeals.overview(guildId, interaction.user.id);
      if (!overview.enabled) {
        await interaction.reply(panel(0x71717a, `### Appeals are closed\n**${overview.guild.name}** doesn't accept appeals through INFERA right now.`) as never);
        return true;
      }
      const kase = overview.cases.find((entry) => entry.canAppeal);
      if (!kase) {
        const blocked = overview.cases.find((entry) => entry.blockedReason)?.blockedReason;
        await interaction.reply(panel(0x71717a, `### Nothing to appeal right now\n${blocked ?? `You have no active punishment in **${overview.guild.name}** that can be appealed.`}`) as never);
        return true;
      }
      const modal = new ModalBuilder()
        .setCustomId(`apdf:${guildId}:${kase.id}`)
        .setTitle(`Appeal · ${TYPE_LABEL[kase.type] ?? kase.type} #${kase.caseNumber}`.slice(0, 45));
      for (const [index, question] of overview.questions.slice(0, 5).entries()) {
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId(`q${index}`)
              .setLabel(question.length > 45 ? `${question.slice(0, 42)}…` : question)
              .setPlaceholder(question.slice(0, 100))
              .setStyle(TextInputStyle.Paragraph)
              .setMinLength(3)
              .setMaxLength(1000)
              .setRequired(true),
          ),
        );
      }
      await interaction.showModal(modal);
      return true;
    }
    if (interaction.isModalSubmit()) {
      const [, guildId = "", caseId = ""] = interaction.customId.split(":");
      await interaction.deferReply({ ephemeral: true });
      const answers = interaction.fields.fields.map((field) => ("value" in field ? String(field.value) : ""));
      await client.services.appeals.submit(guildId, { id: interaction.user.id, username: interaction.user.username }, caseId, answers);
      await interaction.editReply(
        panel(0x22c55e, "### ✅ Appeal sent\nThe staff will review it. You'll get a DM from INFERA with the decision, so keep your DMs open.\n-# You can check its status on the website appeal page too.") as never,
      );
      return true;
    }
  } catch (error) {
    log.warn({ err: error, customId: "customId" in interaction ? interaction.customId : null }, "dm appeal failed");
    const message = error instanceof Error ? error.message : "That didn't work. Try again in a moment.";
    if (interaction.isRepliable()) {
      if (interaction.deferred || interaction.replied) await interaction.editReply(panel(0xef4444, `### Couldn't send your appeal\n${message}`) as never).catch(() => undefined);
      else await interaction.reply(panel(0xef4444, `### Couldn't open the appeal\n${message}`) as never).catch(() => undefined);
    }
  }
  return true;
}

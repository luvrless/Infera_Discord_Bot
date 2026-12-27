import {
  ActionRowBuilder,
  ChannelType,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
  type GuildMember,
  type Interaction,
  type VoiceChannel,
} from "discord.js";
import { createLogger } from "@infera/shared";
import type { InferaClient } from "../client";

const log = createLogger("bot:voice-panel");

type Tracked = { id: string; channelId: string; ownerId: string };

async function reply(interaction: Interaction, content: string) {
  if (!interaction.isRepliable()) return;
  const payload = { content, ephemeral: true };
  if (interaction.deferred || interaction.replied) await interaction.followUp(payload).catch(() => undefined);
  else await interaction.reply(payload).catch(() => undefined);
}

/** The member's current temporary channel, if INFERA created it. */
async function currentChannel(client: InferaClient, member: GuildMember): Promise<{ channel: VoiceChannel; tracked: Tracked } | string> {
  const channel = member.voice.channel;
  if (!channel || channel.type !== ChannelType.GuildVoice) return "Join your voice channel first, then use these buttons.";
  const tracked = await client.services.db.voiceChannel.findUnique({ where: { channelId: channel.id } }).catch(() => null);
  if (!tracked) return "This isn't a join-to-create channel.";
  return { channel, tracked };
}

const isStaff = (member: GuildMember) => member.permissions.has(PermissionFlagsBits.ManageChannels);

/**
 * Buttons, menus and modals of the voice control panel (`tv:*`). Returns true
 * when the interaction belonged to the panel.
 */
export async function handleVoicePanelInteraction(client: InferaClient, interaction: Interaction): Promise<boolean> {
  if (!("customId" in interaction) || typeof interaction.customId !== "string" || !interaction.customId.startsWith("tv:")) return false;
  if (!interaction.inCachedGuild()) return true;
  const member = interaction.member;
  const [, action, extra] = interaction.customId.split(":");
  try {
    const found = await currentChannel(client, member);
    if (typeof found === "string") {
      await reply(interaction, found);
      return true;
    }
    const { channel, tracked } = found;
    const everyone = interaction.guild.roles.everyone;

    if (action === "claim") {
      if (tracked.ownerId === member.id) { await reply(interaction, "You already own this channel."); return true; }
      if (channel.members.has(tracked.ownerId)) { await reply(interaction, "The owner is still in the channel."); return true; }
      await client.services.db.voiceChannel.update({ where: { id: tracked.id }, data: { ownerId: member.id } });
      await channel.permissionOverwrites.delete(tracked.ownerId).catch(() => undefined);
      await channel.permissionOverwrites.edit(member.id, { ManageChannels: true, MoveMembers: true, Connect: true });
      await reply(interaction, "👑 You now own this channel.");
      return true;
    }

    if (tracked.ownerId !== member.id && !isStaff(member)) {
      await reply(interaction, "Only the channel owner can do that. If the owner left, press **Claim**.");
      return true;
    }

    // Menus and modals that finish an action.
    if (interaction.isUserSelectMenu()) {
      const targetId = interaction.values[0];
      if (!targetId) return true;
      if (action === "kickpick") {
        const target = channel.members.get(targetId);
        if (!target) { await reply(interaction, "They aren't in your channel."); return true; }
        if (target.id === member.id) { await reply(interaction, "You can't kick yourself."); return true; }
        await target.voice.disconnect(`Kicked from temporary channel by ${member.user.tag}`);
        await channel.permissionOverwrites.edit(target.id, { Connect: false });
        await reply(interaction, `👢 Kicked <@${target.id}> from your channel.`);
      } else if (action === "permitpick") {
        await channel.permissionOverwrites.edit(targetId, { Connect: true, ViewChannel: true });
        await reply(interaction, `✅ <@${targetId}> can now join your channel.`);
      } else if (action === "transferpick") {
        const target = channel.members.get(targetId);
        if (!target || target.user.bot) { await reply(interaction, "Pick someone who is in your channel."); return true; }
        await client.services.db.voiceChannel.update({ where: { id: tracked.id }, data: { ownerId: target.id } });
        await channel.permissionOverwrites.delete(tracked.ownerId).catch(() => undefined);
        await channel.permissionOverwrites.edit(target.id, { ManageChannels: true, MoveMembers: true, Connect: true });
        await reply(interaction, `🔁 <@${target.id}> now owns this channel.`);
      }
      return true;
    }
    if (interaction.isModalSubmit()) {
      if (action === "limitset") {
        const value = Number(interaction.fields.getTextInputValue("value").trim());
        if (!Number.isInteger(value) || value < 0 || value > 99) { await reply(interaction, "Enter a number from 0 to 99 (0 = no limit)."); return true; }
        await channel.setUserLimit(value);
        await client.services.db.voiceChannel.update({ where: { id: tracked.id }, data: { limit: value } }).catch(() => undefined);
        await reply(interaction, value ? `👥 Limit set to **${value}**.` : "👥 Limit removed.");
      } else if (action === "renameset") {
        const name = interaction.fields.getTextInputValue("value").trim().slice(0, 100);
        if (!name) { await reply(interaction, "Enter a name."); return true; }
        await channel.setName(name);
        await reply(interaction, `✏️ Renamed to **${name}**. (Discord allows 2 renames every 10 minutes.)`);
      }
      return true;
    }
    if (!interaction.isButton()) return true;

    const picker = (id: string, placeholder: string) =>
      interaction.reply({
        ephemeral: true,
        components: [new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(new UserSelectMenuBuilder().setCustomId(`tv:${id}`).setPlaceholder(placeholder).setMaxValues(1))],
      });
    const modal = (id: string, title: string, label: string, value: string, max: number) =>
      interaction.showModal(
        new ModalBuilder()
          .setCustomId(`tv:${id}`)
          .setTitle(title)
          .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId("value").setLabel(label).setStyle(TextInputStyle.Short).setValue(value).setMaxLength(max).setRequired(true))),
      );

    switch (action) {
      case "lock":
        await channel.permissionOverwrites.edit(everyone, { Connect: false });
        await client.services.db.voiceChannel.update({ where: { id: tracked.id }, data: { locked: true } }).catch(() => undefined);
        await reply(interaction, "🔒 Locked. Use **Permit** to let someone in.");
        break;
      case "unlock":
        await channel.permissionOverwrites.edit(everyone, { Connect: null });
        await client.services.db.voiceChannel.update({ where: { id: tracked.id }, data: { locked: false } }).catch(() => undefined);
        await reply(interaction, "🔓 Unlocked.");
        break;
      case "hide":
        await channel.permissionOverwrites.edit(everyone, { ViewChannel: false });
        await channel.permissionOverwrites.edit(member.id, { ViewChannel: true });
        await client.services.db.voiceChannel.update({ where: { id: tracked.id }, data: { hidden: true } }).catch(() => undefined);
        await reply(interaction, "🙈 Hidden from everyone else.");
        break;
      case "show":
        await channel.permissionOverwrites.edit(everyone, { ViewChannel: null });
        await client.services.db.voiceChannel.update({ where: { id: tracked.id }, data: { hidden: false } }).catch(() => undefined);
        await reply(interaction, "👁️ Visible again.");
        break;
      case "limit":
        await modal("limitset", "User limit", "How many people can join? (0 = no limit)", String(channel.userLimit), 2);
        break;
      case "rename":
        await modal("renameset", "Rename channel", "New name", channel.name, 100);
        break;
      case "kick":
        await picker("kickpick", "Who should be kicked?");
        break;
      case "permit":
        await picker("permitpick", "Who can join?");
        break;
      case "transfer":
        await picker("transferpick", "Who gets the channel?");
        break;
      case "delete":
        await reply(interaction, "🗑️ Deleting your channel.");
        await channel.delete(`Deleted by ${member.user.tag}`);
        await client.services.db.voiceChannel.delete({ where: { id: tracked.id } }).catch(() => undefined);
        break;
      default:
        await reply(interaction, "That button isn't available anymore.");
    }
    void extra;
  } catch (error) {
    log.warn({ err: error, guildId: interaction.guildId, action }, "voice panel action failed");
    await reply(interaction, "That didn't work. INFERA needs **Manage Channels** and **Move Members**.");
  }
  return true;
}

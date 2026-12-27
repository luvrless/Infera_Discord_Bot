import { ChannelType, PermissionFlagsBits } from "discord.js";
import { PermissionLevel } from "@infera/shared";
import type { CommandDefinition } from "../core/types";
import { voicePanel } from "../voice-panel";

/** Join-to-create voice setup and the control panel. */
const voice: CommandDefinition[] = [
  {
    name: "voicesetup",
    description: "Create the join-to-create channel, a category and the control panel in one step.",
    category: "configuration",
    level: PermissionLevel.Admin,
    slash: true,
    slashGroup: "voice",
    slashName: "setup",
    botPermissions: [PermissionFlagsBits.ManageChannels, PermissionFlagsBits.MoveMembers],
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const reason = `Join-to-create setup by ${ctx.user.tag}`;
      const category = await guild.channels.create({ name: "Voice Channels", type: ChannelType.GuildCategory, reason });
      const panelChannel = await guild.channels.create({ name: "voice-interface", type: ChannelType.GuildText, parent: category.id, reason });
      const lobby = await guild.channels.create({ name: "➕ Join to Create", type: ChannelType.GuildVoice, parent: category.id, reason });
      await ctx.services.config.update(
        guild.id,
        { "voice.enabled": true, "voice.lobby_channel_id": lobby.id, "voice.category_id": category.id, "voice.allow_user_control": true },
        ctx.user.id,
      );
      await panelChannel.send(voicePanel(lobby.id));
      return ctx.ok(`Join <#${lobby.id}> to get your own channel. Controls are in <#${panelChannel.id}> and inside every new channel's chat.`, "🔊 Join-to-create is ready");
    },
  },
  {
    name: "voicepanel",
    description: "Post the voice channel control panel in a channel.",
    category: "configuration",
    level: PermissionLevel.Admin,
    slash: true,
    slashGroup: "voice",
    slashName: "panel",
    slashOptions: [{ name: "channel", description: "Channel for the panel (default: this one)", type: "channel", required: false }],
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const raw = ctx.args[0]?.replace(/[<#>]/g, "");
      const channelId = raw && /^\d{17,20}$/.test(raw) ? raw : ctx.channelId;
      const channel = channelId ? await guild.channels.fetch(channelId).catch(() => null) : null;
      if (!channel || !channel.isTextBased()) return ctx.error("Pick a text channel.");
      const lobbyId = await ctx.services.config.getValue<string | null>(guild.id, "voice.lobby_channel_id");
      await channel.send(voicePanel(lobbyId));
      return ctx.ok(`Voice controls posted in <#${channel.id}>.${lobbyId ? "" : " Set a join-to-create channel with `/voice setup` or on the dashboard."}`);
    },
  },
];

export default voice;

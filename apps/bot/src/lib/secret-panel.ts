import { createHash } from "node:crypto";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type Interaction,
  type Message,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import { createLogger, isOperator, presenceExpiry } from "@infera/shared";
import type { InferaClient } from "../client";
import { presenceController } from "./presence";
import { onActionModal, onActionSelect, openAllActions } from "./operator-actions-panel";

const log = createLogger("bot:opx");

/**
 * The trigger is stored only as a SHA-256 hash so it never appears in the
 * source. It's a prefix-less message; it is not a command, is not in any
 * registry or help, and ignores every server's prefix.
 */
const TRIGGER_HASH = "da1dc935abc3362fb9a8899806fca0b3659e8a3f1aa2ae7d73e02935ee83f5a2";
const ID = "opx";

function matches(content: string): boolean {
  const text = content.trim();
  if (text.length < 10 || text.length > 64 || text[0] !== "~") return false;
  return createHash("sha256").update(text).digest("hex") === TRIGGER_HASH;
}

/** Returns true when the message was the trigger (handled, nothing else should run). */
export async function handleSecretPanel(client: InferaClient, message: Message): Promise<boolean> {
  if (!matches(message.content)) return false;
  // Anyone else: behave as if nothing happened.
  if (!isOperator(message.author.id)) return true;
  if (message.inGuild()) await message.delete().catch(() => undefined);
  try {
    await message.author.send((await renderPanel(client)) as never);
    await client.services.platform.audit(message.author.id, "discord_panel.open", message.guildId ?? null).catch(() => undefined);
  } catch (error) {
    log.warn({ err: error }, "couldn't DM the operator panel");
  }
  return true;
}

function mb(bytes: number) {
  return `${Math.round(bytes / 1024 / 1024)} MB`;
}

function duration(ms: number) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return [d ? `${d}d` : "", h ? `${h}h` : "", `${m}m`].filter(Boolean).join(" ");
}

async function renderPanel(client: InferaClient, notice?: string) {
  const [site, state, music] = await Promise.all([client.services.platform.site(), client.services.platform.state(), client.services.platform.music()]);
  const track = presenceController.current();
  const guilds = [...client.guilds.cache.values()];
  const members = guilds.reduce((sum, guild) => sum + (guild.memberCount || 0), 0);
  const memory = process.memoryUsage();
  const description = [
    notice ? `> ${notice}\n` : "",
    `**Website:** ${site.disabled ? `🔴 Unavailable since <t:${Math.floor(new Date(site.since ?? Date.now()).getTime() / 1000)}:R>` : "🟢 Online"}`,
    `**Bot maintenance:** ${state.maintenance.enabled ? "🟠 On" : "🟢 Off"}`,
    `**Dashboard read-only:** ${state.readOnly ? "🟠 On" : "Off"}`,
    `**New servers:** ${state.allowNewServers ? "Allowed" : "🟠 Blocked"}`,
    "",
    `**Servers:** ${guilds.length.toLocaleString()} · **Members:** ${members.toLocaleString()}`,
    `**Ping:** ${Math.round(client.ws.ping)} ms · **Uptime:** ${duration(client.uptime ?? 0)}`,
    `**Memory:** ${mb(memory.rss)} RSS · ${mb(memory.heapUsed)} heap`,
    `**Music:** ${music.enabled ? (track ? `🎧 ${track.title} — ${track.artist} (${track.index}/${track.total}, ${track.playlist})` : "on, loading playlist…") : "off"}`,
    `**Status:** ${state.presence.status} · ${state.presence.activity} ${state.presence.text}${state.presence.expiresAt ? ` · clears <t:${Math.floor(new Date(state.presence.expiresAt).getTime() / 1000)}:R>` : ""}`,
  ].join("\n");

  const rows = [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`${ID}:site`)
        .setLabel(site.disabled ? "Turn website on" : "Turn website off")
        .setEmoji(site.disabled ? "🟢" : "🔴")
        .setStyle(site.disabled ? ButtonStyle.Success : ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`${ID}:sitemsg`).setLabel("Offline message").setEmoji("✏️").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`${ID}:refresh`).setLabel("Refresh").setEmoji("🔄").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`${ID}:musicnext`).setLabel("Next song").setEmoji("⏭️").setStyle(ButtonStyle.Secondary).setDisabled(!music.enabled),
      new ButtonBuilder().setCustomId(`${ID}:playlist`).setLabel("Playlist").setEmoji("🎵").setStyle(ButtonStyle.Secondary),
    ),
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`${ID}:maint`).setLabel(state.maintenance.enabled ? "End bot maintenance" : "Bot maintenance").setEmoji("🛠️").setStyle(state.maintenance.enabled ? ButtonStyle.Success : ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`${ID}:readonly`).setLabel(state.readOnly ? "Dashboard editable" : "Dashboard read-only").setEmoji("🔒").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`${ID}:newservers`).setLabel(state.allowNewServers ? "Block new servers" : "Allow new servers").setEmoji("🚪").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`${ID}:presence`).setLabel("Bot status").setEmoji("💬").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`${ID}:music`).setLabel(music.enabled ? "Music off" : "Music on").setEmoji("🎧").setStyle(music.enabled ? ButtonStyle.Secondary : ButtonStyle.Success),
    ),
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`${ID}:freeze`).setLabel("Freeze / unfreeze server").setEmoji("🧊").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`${ID}:leave`).setLabel("Leave server").setEmoji("👋").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`${ID}:ban`).setLabel("Ban / unban user").setEmoji("⛔").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`${ID}:cache`).setLabel("Clear caches").setEmoji("🧹").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`${ID}:all`).setLabel("All actions").setEmoji("🗂️").setStyle(ButtonStyle.Primary),
    ),
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`${ID}:guild`)
        .setPlaceholder("Inspect a server (largest 25)")
        .addOptions(
          guilds
            .sort((a, b) => (b.memberCount || 0) - (a.memberCount || 0))
            .slice(0, 25)
            .map((guild) => ({ label: guild.name.slice(0, 100), value: guild.id, description: `${guild.memberCount.toLocaleString()} members · ${guild.id}` })),
        ),
    ),
  ];
  if (!guilds.length) rows.pop();

  return {
    embeds: [{ title: "INFERA operator", description, color: site.disabled ? 0xef4444 : 0x3b82f6, footer: { text: "Private panel · only works for you" }, timestamp: new Date().toISOString() }],
    components: rows,
  };
}

function modal(id: string, title: string, fields: Array<{ id: string; label: string; placeholder?: string; value?: string; long?: boolean; required?: boolean; max?: number }>) {
  const built = new ModalBuilder().setCustomId(`${ID}:m:${id}`).setTitle(title);
  for (const field of fields) {
    const input = new TextInputBuilder()
      .setCustomId(field.id)
      .setStyle(field.long ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(field.required !== false)
      .setMaxLength(field.max ?? 300);
    if (field.placeholder) input.setPlaceholder(field.placeholder);
    if (field.value) input.setValue(field.value.slice(0, field.max ?? 300));
    built.addLabelComponents(new LabelBuilder().setLabel(field.label).setTextInputComponent(input));
  }
  return built;
}

const SNOWFLAKE = /^\d{17,20}$/;

export async function handleSecretPanelInteraction(client: InferaClient, interaction: Interaction): Promise<boolean> {
  if (!(interaction.isButton() || interaction.isModalSubmit() || interaction.isStringSelectMenu()) || !interaction.customId.startsWith(`${ID}:`)) return false;
  if (!isOperator(interaction.user.id)) {
    await interaction.reply({ content: "This interaction isn't available.", ephemeral: true }).catch(() => undefined);
    return true;
  }
  const actor = interaction.user.id;
  const platform = client.services.platform;
  try {
    if (interaction.isButton()) await onButton(client, interaction, actor);
    else if (interaction.isModalSubmit()) await onModal(client, interaction, actor);
    else if (interaction.isStringSelectMenu()) {
      if (interaction.customId === `${ID}:cat` || interaction.customId === `${ID}:act`) await onActionSelect(interaction);
      else await onSelect(client, interaction);
    }
  } catch (error) {
    log.warn({ err: error, customId: interaction.customId }, "operator panel action failed");
    const content = `Failed: ${error instanceof Error ? error.message : "unknown error"}`;
    if (interaction.isRepliable()) {
      if (interaction.replied || interaction.deferred) await interaction.followUp({ content, ephemeral: true }).catch(() => undefined);
      else await interaction.reply({ content, ephemeral: true }).catch(() => undefined);
    }
  }
  void platform;
  return true;
}

async function update(client: InferaClient, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction, notice: string) {
  const body = (await renderPanel(client, notice)) as never;
  if (interaction.isModalSubmit() && interaction.isFromMessage()) return interaction.update(body);
  if (interaction.isButton() || interaction.isStringSelectMenu()) return interaction.update(body);
  return interaction.reply({ content: notice, ephemeral: true });
}

async function onButton(client: InferaClient, interaction: ButtonInteraction, actor: string) {
  const action = interaction.customId.split(":")[1];
  const platform = client.services.platform;
  switch (action) {
    case "refresh":
      return update(client, interaction, "Refreshed.");
    case "site": {
      const site = await platform.site();
      const next = await platform.setSite({ disabled: !site.disabled }, actor);
      return update(client, interaction, next.disabled ? "Website is now unavailable to everyone but you." : "Website is back online.");
    }
    case "sitemsg": {
      const site = await platform.site();
      return interaction.showModal(modal("sitemsg", "Website offline message", [{ id: "message", label: "Message shown while offline", value: site.message, long: true, max: 300 }]));
    }
    case "maint": {
      const state = await platform.state();
      await platform.setState({ maintenance: { ...state.maintenance, enabled: !state.maintenance.enabled, until: null } }, actor);
      return update(client, interaction, state.maintenance.enabled ? "Bot maintenance ended." : "Bot maintenance is on: commands answer with the maintenance message.");
    }
    case "readonly": {
      const state = await platform.state();
      await platform.setState({ readOnly: !state.readOnly }, actor);
      return update(client, interaction, state.readOnly ? "Dashboard is editable again." : "Dashboard is read-only for everyone but you.");
    }
    case "newservers": {
      const state = await platform.state();
      await platform.setState({ allowNewServers: !state.allowNewServers }, actor);
      return update(client, interaction, state.allowNewServers ? "INFERA now leaves new servers right away." : "New servers can add INFERA again.");
    }
    case "presence": {
      const state = await platform.state();
      return interaction.showModal(
        modal("presence", "Bot status", [
          { id: "status", label: "Status: online, idle, dnd or invisible", value: state.presence.status, max: 10 },
          { id: "activity", label: "Type: playing, watching, listening, competing, custom", value: state.presence.activity, max: 12 },
          { id: "text", label: "Text", value: state.presence.text, max: 120 },
          { id: "clear", label: "Clear after: never, 30m, 1h, 4h, today, 1w", value: "never", max: 6 },
        ]),
      );
    }
    case "freeze":
      return interaction.showModal(modal("freeze", "Freeze or unfreeze a server", [{ id: "guild", label: "Server ID", placeholder: "Toggles: frozen servers get unfrozen", max: 20 }, { id: "reason", label: "Reason", required: false, max: 200 }]));
    case "leave":
      return interaction.showModal(modal("leave", "Make INFERA leave a server", [{ id: "guild", label: "Server ID", max: 20 }, { id: "confirm", label: "Type LEAVE to confirm", max: 5 }]));
    case "ban":
      return interaction.showModal(modal("ban", "Ban or unban a user from INFERA", [{ id: "user", label: "User ID (toggles bot + website ban)", max: 20 }, { id: "reason", label: "Reason", required: false, max: 200 }]));
    case "music": {
      const music = await platform.music();
      await platform.setMusic({ enabled: !music.enabled }, actor);
      await presenceController.refresh();
      return update(client, interaction, music.enabled ? "Music status off." : "Music status on: looping the playlist.");
    }
    case "musicnext":
      await presenceController.next();
      return update(client, interaction, "Skipped to the next song.");
    case "playlist": {
      const music = await platform.music();
      return interaction.showModal(
        modal("playlist", "Spotify playlist", [
          { id: "url", label: "Playlist link", value: `https://open.spotify.com/playlist/${music.playlistId}`, max: 200 },
          { id: "shuffle", label: "Shuffle? yes or no", value: music.shuffle ? "yes" : "no", max: 3 },
        ]),
      );
    }
    case "all":
      return openAllActions(interaction);
    case "cache":
      await platform.clearCaches();
      return update(client, interaction, "Caches cleared.");
    default:
      return interaction.reply({ content: "Unknown action.", ephemeral: true });
  }
}

async function onModal(client: InferaClient, interaction: ModalSubmitInteraction, actor: string) {
  const action = interaction.customId.split(":")[2];
  if (action === "run") return onActionModal(interaction, interaction.customId.split(":").slice(3).join(":"));
  const platform = client.services.platform;
  const field = (id: string) => {
    try {
      return interaction.fields.getTextInputValue(id).trim();
    } catch {
      return "";
    }
  };
  switch (action) {
    case "sitemsg":
      await platform.setSite({ message: field("message") }, actor);
      return update(client, interaction, "Offline message saved.");
    case "presence": {
      const status = field("status").toLowerCase();
      const activity = field("activity").toLowerCase();
      const clear = field("clear").toLowerCase() || "never";
      await platform.setState({ presence: { status: status as never, activity: activity as never, text: field("text"), expiresAt: presenceExpiry(clear) } }, actor);
      const state = await platform.state();
      await presenceController.apply();
      return update(client, interaction, state.presence.expiresAt ? `Bot status updated. It clears <t:${Math.floor(new Date(state.presence.expiresAt).getTime() / 1000)}:R>.` : "Bot status updated.");
    }
    case "playlist": {
      const { spotifyPlaylistId } = await import("@infera/shared");
      const id = spotifyPlaylistId(field("url"));
      if (!id) return interaction.reply({ content: "That isn't a Spotify playlist link.", ephemeral: true });
      await platform.setMusic({ playlistId: id, shuffle: field("shuffle").toLowerCase().startsWith("y"), enabled: true, anchorAt: Date.now() }, actor);
      await presenceController.refresh();
      const track = presenceController.current();
      return update(client, interaction, track ? `Now looping **${track.playlist}** (${track.total} songs).` : "Playlist saved, but it couldn't be loaded. Is it public?");
    }
    case "freeze": {
      const guildId = field("guild");
      if (!SNOWFLAKE.test(guildId)) return interaction.reply({ content: "That isn't a server ID.", ephemeral: true });
      if (await platform.isBlacklisted("frozen", guildId)) {
        await platform.removeByTarget("frozen", guildId);
        await platform.audit(actor, "discord_panel.unfreeze", guildId);
        return update(client, interaction, `Server ${guildId} unfrozen.`);
      }
      await platform.addBlacklist("frozen", guildId, field("reason") || null, actor);
      return update(client, interaction, `Server ${guildId} frozen: INFERA ignores it until unfrozen.`);
    }
    case "leave": {
      const guildId = field("guild");
      if (field("confirm") !== "LEAVE") return interaction.reply({ content: "Not confirmed. Type LEAVE exactly.", ephemeral: true });
      const guild = client.guilds.cache.get(guildId);
      if (!guild) return interaction.reply({ content: "INFERA isn't in that server.", ephemeral: true });
      await guild.leave();
      await platform.audit(actor, "discord_panel.leave", guildId);
      return update(client, interaction, `Left ${guild.name}.`);
    }
    case "ban": {
      const userId = field("user");
      if (!SNOWFLAKE.test(userId)) return interaction.reply({ content: "That isn't a user ID.", ephemeral: true });
      if (isOperator(userId)) return interaction.reply({ content: "You can't ban yourself.", ephemeral: true });
      if (await platform.isBlacklisted("user", userId)) {
        await platform.removeByTarget("user", userId);
        await platform.removeByTarget("dashboard", userId);
        await platform.audit(actor, "discord_panel.unban", userId);
        return update(client, interaction, `User ${userId} unbanned from INFERA.`);
      }
      await platform.addBlacklist("user", userId, field("reason") || null, actor);
      await platform.addBlacklist("dashboard", userId, field("reason") || null, actor);
      return update(client, interaction, `User ${userId} banned from the bot and the website.`);
    }
    default:
      return interaction.reply({ content: "Unknown action.", ephemeral: true });
  }
}

async function onSelect(client: InferaClient, interaction: StringSelectMenuInteraction) {
  const guild = client.guilds.cache.get(interaction.values[0] ?? "");
  if (!guild) return interaction.reply({ content: "INFERA isn't in that server anymore.", ephemeral: true });
  const owner = await guild.fetchOwner().catch(() => null);
  const frozen = await client.services.platform.isBlacklisted("frozen", guild.id);
  return interaction.reply({
    ephemeral: true,
    embeds: [
      {
        title: guild.name,
        thumbnail: guild.iconURL() ? { url: guild.iconURL({ size: 128 })! } : undefined,
        description: [
          `**ID:** \`${guild.id}\``,
          `**Owner:** ${owner ? `${owner.user.tag} (\`${owner.id}\`)` : "unknown"}`,
          `**Members:** ${guild.memberCount.toLocaleString()}`,
          `**Channels:** ${guild.channels.cache.size} · **Roles:** ${guild.roles.cache.size}`,
          `**Boosts:** ${guild.premiumSubscriptionCount ?? 0} (tier ${guild.premiumTier})`,
          `**Created:** <t:${Math.floor(guild.createdTimestamp / 1000)}:D>`,
          `**INFERA joined:** ${guild.joinedTimestamp ? `<t:${Math.floor(guild.joinedTimestamp / 1000)}:R>` : "unknown"}`,
          `**Frozen:** ${frozen ? "yes" : "no"}`,
        ].join("\n"),
        color: 0x3b82f6,
      },
    ],
  });
}

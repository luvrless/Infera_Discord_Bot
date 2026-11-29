import { ChannelType, GuildMember, PermissionFlagsBits, type Guild, type GuildBasedChannel, type Role } from "discord.js";
import { PermissionLevel, discordTimestamp } from "@infera/shared";
import { embed } from "../core/context";
import type { CommandContextLike, CommandDefinition, SlashOption } from "../core/types";

/**
 * Server tools: info lookups, channel and role management, extra moderation.
 * Everything reads live Discord data. Slash: `/info …`, `/channel …`, `/role …`, `/mod …`.
 */

interface Spec {
  name: string;
  description: string;
  group: "info" | "channel" | "role" | "mod";
  slashName?: string;
  aliases?: string[];
  usage?: string;
  options?: SlashOption[];
  level?: PermissionLevel;
  userPermissions?: bigint[];
  botPermissions?: bigint[];
  run(ctx: CommandContextLike, guild: Guild): Promise<unknown>;
}

function cmd(spec: Spec): CommandDefinition {
  return {
    name: spec.name,
    description: spec.description,
    category: spec.group === "info" ? "utility" : spec.group === "mod" ? "moderation" : "configuration",
    aliases: spec.aliases,
    usage: spec.usage ?? spec.name,
    level: spec.level,
    userPermissions: spec.userPermissions,
    botPermissions: spec.botPermissions,
    slash: true,
    slashGroup: spec.group,
    slashName: spec.slashName,
    slashOptions: spec.options,
    guildOnly: true,
    cooldownMs: 3000,
    execute: (ctx) => spec.run(ctx, ctx.requireGuild()),
  };
}

const list = (items: string[], max = 40) => (items.length > max ? `${items.slice(0, max).join(", ")} … and ${items.length - max} more` : items.join(", ")) || "None";

async function findChannel(ctx: CommandContextLike, guild: Guild, input?: string): Promise<GuildBasedChannel> {
  const id = input?.match(/\d{17,20}/)?.[0] ?? (input ? undefined : ctx.channelId ?? undefined);
  const byId = id ? guild.channels.cache.get(id) : undefined;
  const byName = !byId && input ? guild.channels.cache.find((c) => c.name.toLowerCase() === input.replace(/^#/, "").toLowerCase()) : undefined;
  const channel = byId ?? byName;
  if (!channel) throw new Error("Channel not found.");
  return channel;
}

function findRole(guild: Guild, input?: string): Role {
  if (!input) throw new Error("Give a role (mention, ID or name).");
  const id = input.match(/\d{17,20}/)?.[0];
  const role = (id ? guild.roles.cache.get(id) : undefined) ?? guild.roles.cache.find((r) => r.name.toLowerCase() === input.toLowerCase()) ?? guild.roles.cache.find((r) => r.name.toLowerCase().includes(input.toLowerCase()));
  if (!role) throw new Error("Role not found.");
  return role;
}

function manageable(guild: Guild, role: Role): void {
  const me = guild.members.me;
  if (role.managed) throw new Error("That role is managed by an integration and can't be changed.");
  if (me && role.position >= me.roles.highest.position) throw new Error("That role is above INFERA's highest role.");
}

function callerAbove(ctx: CommandContextLike, guild: Guild, role: Role): void {
  const member = ctx.member;
  if (!member || guild.ownerId === member.id) return;
  if (role.position >= member.roles.highest.position) throw new Error("That role is at or above your highest role.");
}

const textLike = (channel: GuildBasedChannel) => channel.isTextBased() && !channel.isThread() && channel.type !== ChannelType.GuildVoice;
const MOD = PermissionLevel.Moderator;
const ADMIN = PermissionLevel.Admin;
const run = async <T>(ctx: CommandContextLike, task: () => Promise<T>) => {
  try {
    return await task();
  } catch (error) {
    return ctx.error(error instanceof Error ? error.message : "That didn't work.");
  }
};

const serverTools: CommandDefinition[] = [
  // ------------------------------------------------------------------ info
  cmd({ name: "emojiinfo", description: "Info about a custom emoji.", group: "info", slashName: "emoji", aliases: ["emoteinfo"], usage: "emojiinfo <emoji>", options: [{ name: "emoji", description: "A custom emoji", type: "string", required: true }], run: (ctx, guild) => run(ctx, async () => {
    const match = ctx.args.join(" ").match(/<(a?):(\w+):(\d+)>/) ?? ctx.args.join(" ").match(/(\d{17,20})/);
    if (!match) throw new Error("Give a custom emoji.");
    const id = match[3] ?? match[1]!;
    const animated = match[1] === "a";
    const cached = guild.emojis.cache.get(id);
    const url = `https://cdn.discordapp.com/emojis/${id}.${animated || cached?.animated ? "gif" : "png"}?size=256`;
    return ctx.reply({ embeds: [embed({ title: `:${cached?.name ?? match[2] ?? "emoji"}:`, thumbnail: url, description: [`**ID:** \`${id}\``, `**Animated:** ${animated || cached?.animated ? "yes" : "no"}`, `**From this server:** ${cached ? "yes" : "no"}`, cached ? `**Added:** ${discordTimestamp(cached.createdAt, "R")}` : null, `[Open image](${url})`].filter(Boolean).join("\n") })] });
  }) }),
  cmd({ name: "enlarge", description: "Show a custom emoji in full size.", group: "info", aliases: ["bigemoji", "jumbo"], usage: "enlarge <emoji>", options: [{ name: "emoji", description: "A custom emoji", type: "string", required: true }], run: (ctx) => run(ctx, async () => {
    const match = ctx.args.join(" ").match(/<(a?):\w+:(\d+)>/);
    if (!match) throw new Error("Give a custom emoji.");
    return ctx.reply({ content: `https://cdn.discordapp.com/emojis/${match[2]}.${match[1] ? "gif" : "png"}?size=512` });
  }) }),
  cmd({ name: "inrole", description: "List members who have a role.", group: "info", aliases: ["rolemembers", "whohas"], usage: "inrole <role>", options: [{ name: "role", description: "Role", type: "role", required: true }], run: (ctx, guild) => run(ctx, async () => {
    const role = findRole(guild, ctx.args.join(" "));
    await guild.members.fetch().catch(() => undefined);
    const members = [...role.members.values()];
    return ctx.reply({ embeds: [embed({ title: `${role.name} · ${members.length} member${members.length === 1 ? "" : "s"}`, color: role.color || undefined, description: list(members.map((m) => `${m}`), 60) })], allowedMentions: { parse: [] } });
  }) }),
  cmd({ name: "joinposition", description: "Which number a member joined as.", group: "info", aliases: ["joinpos"], usage: "joinposition [member]", options: [{ name: "member", description: "Member", type: "member" }], run: (ctx, guild) => run(ctx, async () => {
    const member = ctx.args[0] ? await ctx.resolveMember(ctx.args[0]) : ctx.requireMember();
    await guild.members.fetch().catch(() => undefined);
    const sorted = [...guild.members.cache.values()].filter((m) => m.joinedTimestamp).sort((a, b) => a.joinedTimestamp! - b.joinedTimestamp!);
    const position = sorted.findIndex((m) => m.id === member.id) + 1;
    return ctx.ok(`${member} was member **#${position.toLocaleString()}** of ${sorted.length.toLocaleString()} (joined ${discordTimestamp(member.joinedAt ?? new Date(), "R")}).`);
  }) }),
  cmd({ name: "joined", description: "When a member joined this server.", group: "info", aliases: ["joindate"], usage: "joined [member]", options: [{ name: "member", description: "Member", type: "member" }], run: (ctx) => run(ctx, async () => {
    const member = ctx.args[0] ? await ctx.resolveMember(ctx.args[0]) : ctx.requireMember();
    return ctx.ok(`${member} joined ${member.joinedAt ? `${discordTimestamp(member.joinedAt, "F")} (${discordTimestamp(member.joinedAt, "R")})` : "at an unknown time"}.`);
  }) }),
  cmd({ name: "oldestmembers", description: "The members who joined first.", group: "info", aliases: ["firstjoins"], run: (ctx, guild) => run(ctx, async () => {
    await guild.members.fetch().catch(() => undefined);
    const rows = [...guild.members.cache.values()].filter((m) => m.joinedTimestamp && !m.user.bot).sort((a, b) => a.joinedTimestamp! - b.joinedTimestamp!).slice(0, 15);
    return ctx.reply({ embeds: [embed({ title: "First members to join", description: rows.map((m, i) => `${i + 1}. ${m} · ${discordTimestamp(m.joinedAt!, "D")}`).join("\n") })], allowedMentions: { parse: [] } });
  }) }),
  cmd({ name: "newestmembers", description: "The most recent members to join.", group: "info", aliases: ["newjoins", "recentjoins"], run: (ctx, guild) => run(ctx, async () => {
    await guild.members.fetch().catch(() => undefined);
    const rows = [...guild.members.cache.values()].filter((m) => m.joinedTimestamp).sort((a, b) => b.joinedTimestamp! - a.joinedTimestamp!).slice(0, 15);
    return ctx.reply({ embeds: [embed({ title: "Newest members", description: rows.map((m, i) => `${i + 1}. ${m} · ${discordTimestamp(m.joinedAt!, "R")}`).join("\n") })], allowedMentions: { parse: [] } });
  }) }),
  cmd({ name: "oldestaccounts", description: "Members with the oldest Discord accounts.", group: "info", run: (ctx, guild) => run(ctx, async () => {
    await guild.members.fetch().catch(() => undefined);
    const rows = [...guild.members.cache.values()].filter((m) => !m.user.bot).sort((a, b) => a.user.createdTimestamp - b.user.createdTimestamp).slice(0, 15);
    return ctx.reply({ embeds: [embed({ title: "Oldest accounts here", description: rows.map((m, i) => `${i + 1}. ${m} · created ${discordTimestamp(m.user.createdAt, "D")}`).join("\n") })], allowedMentions: { parse: [] } });
  }) }),
  cmd({ name: "newaccounts", description: "Members whose accounts are younger than N days.", group: "info", aliases: ["youngaccounts", "alts"], usage: "newaccounts [days]", options: [{ name: "days", description: "Max account age in days (default 7)", type: "integer" }], level: MOD, run: (ctx, guild) => run(ctx, async () => {
    const days = Math.min(365, Math.max(1, Number(ctx.args[0]) || 7));
    await guild.members.fetch().catch(() => undefined);
    const cutoff = Date.now() - days * 86_400_000;
    const rows = [...guild.members.cache.values()].filter((m) => !m.user.bot && m.user.createdTimestamp > cutoff).sort((a, b) => b.user.createdTimestamp - a.user.createdTimestamp);
    return ctx.reply({ embeds: [embed({ title: `${rows.length} account${rows.length === 1 ? "" : "s"} younger than ${days} days`, description: rows.slice(0, 30).map((m) => `${m} · created ${discordTimestamp(m.user.createdAt, "R")}`).join("\n") || "None." })], allowedMentions: { parse: [] } });
  }) }),
  cmd({ name: "bots", description: "List the bots in this server.", group: "info", aliases: ["botlist"], run: (ctx, guild) => run(ctx, async () => {
    await guild.members.fetch().catch(() => undefined);
    const bots = [...guild.members.cache.values()].filter((m) => m.user.bot);
    return ctx.reply({ embeds: [embed({ title: `${bots.length} bots`, description: list(bots.map((m) => `${m}`), 60) })], allowedMentions: { parse: [] } });
  }) }),
  cmd({ name: "humans", description: "Count humans, bots and online members.", group: "info", aliases: ["membercounts"], run: (ctx, guild) => run(ctx, async () => {
    await guild.members.fetch().catch(() => undefined);
    const all = [...guild.members.cache.values()];
    const bots = all.filter((m) => m.user.bot).length;
    return ctx.ok(`**${(guild.memberCount - bots).toLocaleString()}** humans · **${bots}** bots · **${guild.memberCount.toLocaleString()}** total`);
  }) }),
  cmd({ name: "rolecount", description: "How many roles and how they're used.", group: "info", run: (ctx, guild) => run(ctx, async () => {
    const roles = [...guild.roles.cache.values()].filter((r) => r.id !== guild.id);
    return ctx.ok(`**${roles.length}** roles · ${roles.filter((r) => r.managed).length} managed by bots · ${roles.filter((r) => r.hoist).length} shown separately · ${roles.filter((r) => r.mentionable).length} mentionable · ${roles.filter((r) => r.permissions.has(PermissionFlagsBits.Administrator)).length} with Administrator`);
  }) }),
  cmd({ name: "channelcount", description: "Channels by type.", group: "info", run: (ctx, guild) => run(ctx, async () => {
    const all = [...guild.channels.cache.values()];
    const count = (types: ChannelType[]) => all.filter((c) => types.includes(c.type)).length;
    return ctx.ok(`**${all.length}** channels · ${count([ChannelType.GuildText])} text · ${count([ChannelType.GuildVoice])} voice · ${count([ChannelType.GuildStageVoice])} stage · ${count([ChannelType.GuildForum])} forum · ${count([ChannelType.GuildAnnouncement])} announcement · ${count([ChannelType.GuildCategory])} categories · ${count([ChannelType.PublicThread, ChannelType.PrivateThread, ChannelType.AnnouncementThread])} active threads`);
  }) }),
  cmd({ name: "serverowner", description: "Who owns this server.", group: "info", aliases: ["owner"], run: (ctx, guild) => run(ctx, async () => {
    const owner = await guild.fetchOwner();
    return ctx.ok(`👑 ${owner} (\`${owner.id}\`) owns **${guild.name}**.`);
  }) }),
  cmd({ name: "servercreated", description: "When this server was created.", group: "info", aliases: ["serverage"], run: (ctx, guild) => ctx.ok(`**${guild.name}** was created ${discordTimestamp(guild.createdAt, "F")} (${discordTimestamp(guild.createdAt, "R")}).`) }),
  cmd({ name: "vanity", description: "This server's vanity invite, if it has one.", group: "info", run: (ctx, guild) => run(ctx, async () => (guild.vanityURLCode ? ctx.ok(`discord.gg/**${guild.vanityURLCode}**`) : ctx.ok("This server has no vanity invite."))) }),
  cmd({ name: "splash", description: "This server's invite splash image.", group: "info", run: (ctx, guild) => { const url = guild.splashURL({ size: 1024 }); return url ? ctx.reply({ embeds: [embed({ title: "Invite splash", image: url })] }) : ctx.ok("This server has no invite splash."); } }),
  cmd({ name: "boosters", description: "Members boosting this server.", group: "info", aliases: ["boosterlist"], run: (ctx, guild) => run(ctx, async () => {
    await guild.members.fetch().catch(() => undefined);
    const rows = [...guild.members.cache.values()].filter((m) => m.premiumSince).sort((a, b) => a.premiumSinceTimestamp! - b.premiumSinceTimestamp!);
    return ctx.reply({ embeds: [embed({ title: `${rows.length} booster${rows.length === 1 ? "" : "s"} · tier ${guild.premiumTier}`, description: rows.map((m) => `${m} · since ${discordTimestamp(m.premiumSince!, "R")}`).join("\n").slice(0, 4000) || "No boosters yet." })], allowedMentions: { parse: [] } });
  }) }),
  cmd({ name: "topic", description: "Show a channel's topic.", group: "info", usage: "topic [channel]", options: [{ name: "channel", description: "Channel", type: "channel" }], run: (ctx, guild) => run(ctx, async () => {
    const channel = await findChannel(ctx, guild, ctx.args[0]);
    const topic = "topic" in channel ? (channel as { topic: string | null }).topic : null;
    return ctx.ok(topic ? `**#${channel.name}:** ${topic}` : `#${channel.name} has no topic.`);
  }) }),
  cmd({ name: "rolecolor", description: "Show a role's color.", group: "info", usage: "rolecolor <role>", options: [{ name: "role", description: "Role", type: "role", required: true }], run: (ctx, guild) => run(ctx, async () => {
    const role = findRole(guild, ctx.args.join(" "));
    return ctx.reply({ embeds: [embed({ title: role.name, color: role.color || undefined, description: role.color ? `**${role.hexColor.toUpperCase()}** · rgb(${(role.color >> 16) & 255}, ${(role.color >> 8) & 255}, ${role.color & 255})` : "This role has no color." })] });
  }) }),
  cmd({ name: "roleperms", description: "List a role's permissions.", group: "info", usage: "roleperms <role>", options: [{ name: "role", description: "Role", type: "role", required: true }], run: (ctx, guild) => run(ctx, async () => {
    const role = findRole(guild, ctx.args.join(" "));
    const perms = role.permissions.toArray();
    return ctx.reply({ embeds: [embed({ title: `${role.name} permissions (${perms.length})`, color: role.color || undefined, description: perms.length ? perms.map((p) => `\`${p.replace(/([a-z])([A-Z])/g, "$1 $2")}\``).join(" ") : "No permissions." })] });
  }) }),
  cmd({ name: "emojicount", description: "Custom emoji and sticker counts.", group: "info", run: (ctx, guild) => run(ctx, async () => {
    const emojis = [...guild.emojis.cache.values()];
    return ctx.ok(`**${emojis.length}** emojis (${emojis.filter((e) => e.animated).length} animated) · **${guild.stickers.cache.size}** stickers`);
  }) }),
  cmd({ name: "membersince", description: "How long a member has been here, in days.", group: "info", aliases: ["tenure"], usage: "membersince [member]", options: [{ name: "member", description: "Member", type: "member" }], run: (ctx) => run(ctx, async () => {
    const member = ctx.args[0] ? await ctx.resolveMember(ctx.args[0]) : ctx.requireMember();
    const days = member.joinedTimestamp ? Math.floor((Date.now() - member.joinedTimestamp) / 86_400_000) : 0;
    return ctx.ok(`${member} has been here for **${days.toLocaleString()}** day${days === 1 ? "" : "s"}.`);
  }) }),
  cmd({ name: "roleage", description: "When a role was created.", group: "info", usage: "roleage <role>", options: [{ name: "role", description: "Role", type: "role", required: true }], run: (ctx, guild) => run(ctx, async () => {
    const role = findRole(guild, ctx.args.join(" "));
    return ctx.ok(`**${role.name}** was created ${discordTimestamp(role.createdAt, "F")} (${discordTimestamp(role.createdAt, "R")}).`);
  }) }),

  // --------------------------------------------------------------- channel
  cmd({ name: "settopic", description: "Set this channel's topic.", group: "channel", slashName: "topic", usage: "settopic <topic>", options: [{ name: "topic", description: "New topic (empty clears it)", type: "string" }], level: ADMIN, userPermissions: [PermissionFlagsBits.ManageChannels], botPermissions: [PermissionFlagsBits.ManageChannels], run: (ctx, guild) => run(ctx, async () => {
    const channel = await findChannel(ctx, guild);
    if (!("setTopic" in channel)) throw new Error("This channel has no topic.");
    const topic = (ctx.isSlash ? ctx.args.join(" ") : ctx.rawArgs).slice(0, 1024);
    await (channel as { setTopic: (t: string | null, r?: string) => Promise<unknown> }).setTopic(topic || null, `By ${ctx.user.tag}`);
    return ctx.ok(topic ? "Topic updated." : "Topic cleared.");
  }) }),
  cmd({ name: "renamechannel", description: "Rename this channel.", group: "channel", slashName: "rename", aliases: ["chname"], usage: "renamechannel <name>", options: [{ name: "name", description: "New name", type: "string", required: true }], level: ADMIN, userPermissions: [PermissionFlagsBits.ManageChannels], botPermissions: [PermissionFlagsBits.ManageChannels], run: (ctx, guild) => run(ctx, async () => {
    const name = (ctx.isSlash ? ctx.args.join(" ") : ctx.rawArgs).trim().slice(0, 100);
    if (!name) throw new Error("Give the new name.");
    const channel = await findChannel(ctx, guild);
    await channel.setName(name, `By ${ctx.user.tag}`);
    return ctx.ok(`Channel renamed to **${channel.name}**.`);
  }) }),
  cmd({ name: "nsfw", description: "Toggle age-restriction (NSFW) on this channel.", group: "channel", level: ADMIN, userPermissions: [PermissionFlagsBits.ManageChannels], botPermissions: [PermissionFlagsBits.ManageChannels], run: (ctx, guild) => run(ctx, async () => {
    const channel = await findChannel(ctx, guild);
    if (!("nsfw" in channel) || !("setNSFW" in channel)) throw new Error("This channel can't be age-restricted.");
    const next = !(channel as { nsfw: boolean }).nsfw;
    await (channel as { setNSFW: (v: boolean, r?: string) => Promise<unknown> }).setNSFW(next, `By ${ctx.user.tag}`);
    return ctx.ok(next ? "🔞 Channel is now age-restricted." : "Channel is no longer age-restricted.");
  }) }),
  cmd({ name: "clonechannel", description: "Duplicate this channel with its permissions.", group: "channel", slashName: "clone", usage: "clonechannel [new name]", options: [{ name: "name", description: "Name for the copy", type: "string" }], level: ADMIN, userPermissions: [PermissionFlagsBits.ManageChannels], botPermissions: [PermissionFlagsBits.ManageChannels], run: (ctx, guild) => run(ctx, async () => {
    const channel = await findChannel(ctx, guild);
    if (!("clone" in channel)) throw new Error("This channel can't be cloned.");
    const name = (ctx.isSlash ? ctx.args.join(" ") : ctx.rawArgs).trim().slice(0, 100);
    const copy = await (channel as unknown as { clone: (o: { name?: string; reason?: string }) => Promise<GuildBasedChannel> }).clone({ ...(name ? { name } : {}), reason: `By ${ctx.user.tag}` });
    return ctx.ok(`Cloned to ${copy}.`);
  }) }),
  cmd({ name: "channelposition", description: "Move this channel up or down.", group: "channel", slashName: "move", usage: "channelposition <up|down|top|bottom>", options: [{ name: "direction", description: "up, down, top or bottom", type: "string", required: true, choices: [{ name: "up", value: "up" }, { name: "down", value: "down" }, { name: "top", value: "top" }, { name: "bottom", value: "bottom" }] }], level: ADMIN, userPermissions: [PermissionFlagsBits.ManageChannels], botPermissions: [PermissionFlagsBits.ManageChannels], run: (ctx, guild) => run(ctx, async () => {
    const channel = await findChannel(ctx, guild);
    if (!("setPosition" in channel)) throw new Error("This channel can't be moved.");
    const dir = (ctx.args[0] ?? "").toLowerCase();
    const siblings = guild.channels.cache.filter((c) => "position" in c && c.parentId === channel.parentId).size;
    const current = (channel as unknown as { position: number }).position;
    const target = dir === "up" ? current - 1 : dir === "down" ? current + 1 : dir === "top" ? 0 : dir === "bottom" ? siblings - 1 : NaN;
    if (Number.isNaN(target)) throw new Error("Use up, down, top or bottom.");
    await (channel as unknown as { setPosition: (p: number, o?: { reason?: string }) => Promise<unknown> }).setPosition(Math.max(0, target), { reason: `By ${ctx.user.tag}` });
    return ctx.ok(`Moved **#${channel.name}** ${dir}.`);
  }) }),
  cmd({ name: "lockall", description: "Lock every text channel (members can't send).", group: "channel", level: ADMIN, userPermissions: [PermissionFlagsBits.ManageGuild], botPermissions: [PermissionFlagsBits.ManageChannels], run: (ctx, guild) => run(ctx, async () => {
    let done = 0;
    for (const channel of guild.channels.cache.values()) {
      if (!textLike(channel) || !("permissionOverwrites" in channel)) continue;
      await channel.permissionOverwrites.edit(guild.roles.everyone, { SendMessages: false }, { reason: `Lock all by ${ctx.user.tag}` }).then(() => done++).catch(() => undefined);
    }
    return ctx.ok(`🔒 Locked **${done}** channels. Use \`unlockall\` to undo.`);
  }) }),
  cmd({ name: "unlockall", description: "Undo lockall: let members send again everywhere.", group: "channel", level: ADMIN, userPermissions: [PermissionFlagsBits.ManageGuild], botPermissions: [PermissionFlagsBits.ManageChannels], run: (ctx, guild) => run(ctx, async () => {
    let done = 0;
    for (const channel of guild.channels.cache.values()) {
      if (!textLike(channel) || !("permissionOverwrites" in channel)) continue;
      const current = channel.permissionOverwrites.cache.get(guild.id);
      if (!current?.deny.has(PermissionFlagsBits.SendMessages)) continue;
      await channel.permissionOverwrites.edit(guild.roles.everyone, { SendMessages: null }, { reason: `Unlock all by ${ctx.user.tag}` }).then(() => done++).catch(() => undefined);
    }
    return ctx.ok(`🔓 Unlocked **${done}** channels.`);
  }) }),
  cmd({ name: "createchannel", description: "Create a text channel.", group: "channel", slashName: "create", aliases: ["newchannel"], usage: "createchannel <name>", options: [{ name: "name", description: "Channel name", type: "string", required: true }], level: ADMIN, userPermissions: [PermissionFlagsBits.ManageChannels], botPermissions: [PermissionFlagsBits.ManageChannels], run: (ctx, guild) => run(ctx, async () => {
    const name = (ctx.isSlash ? ctx.args.join(" ") : ctx.rawArgs).trim().slice(0, 100);
    if (!name) throw new Error("Give a name.");
    const channel = await guild.channels.create({ name, type: ChannelType.GuildText, reason: `By ${ctx.user.tag}` });
    return ctx.ok(`Created ${channel}.`);
  }) }),
  cmd({ name: "createvoice", description: "Create a voice channel.", group: "channel", slashName: "voice", usage: "createvoice <name>", options: [{ name: "name", description: "Channel name", type: "string", required: true }], level: ADMIN, userPermissions: [PermissionFlagsBits.ManageChannels], botPermissions: [PermissionFlagsBits.ManageChannels], run: (ctx, guild) => run(ctx, async () => {
    const name = (ctx.isSlash ? ctx.args.join(" ") : ctx.rawArgs).trim().slice(0, 100);
    if (!name) throw new Error("Give a name.");
    const channel = await guild.channels.create({ name, type: ChannelType.GuildVoice, reason: `By ${ctx.user.tag}` });
    return ctx.ok(`Created ${channel}.`);
  }) }),
  cmd({ name: "slowmodeall", description: "Set slowmode on every text channel (0 to clear).", group: "channel", usage: "slowmodeall <seconds>", options: [{ name: "seconds", description: "0–21600", type: "integer", required: true, min: 0, max: 21600 }], level: ADMIN, userPermissions: [PermissionFlagsBits.ManageGuild], botPermissions: [PermissionFlagsBits.ManageChannels], run: (ctx, guild) => run(ctx, async () => {
    const seconds = Math.min(21600, Math.max(0, Number(ctx.args[0]) || 0));
    let done = 0;
    for (const channel of guild.channels.cache.values()) {
      if (channel.type !== ChannelType.GuildText) continue;
      await channel.setRateLimitPerUser(seconds, `By ${ctx.user.tag}`).then(() => done++).catch(() => undefined);
    }
    return ctx.ok(seconds ? `🐢 Slowmode of **${seconds}s** on ${done} channels.` : `Slowmode cleared on ${done} channels.`);
  }) }),

  // ------------------------------------------------------------------ role
  cmd({ name: "createrole", description: "Create a role.", group: "role", slashName: "create", aliases: ["newrole"], usage: "createrole <name> [#color]", options: [{ name: "name", description: "Role name", type: "string", required: true }, { name: "color", description: "Hex color, e.g. #3B82F6", type: "string" }], level: ADMIN, userPermissions: [PermissionFlagsBits.ManageRoles], botPermissions: [PermissionFlagsBits.ManageRoles], run: (ctx, guild) => run(ctx, async () => {
    const text = ctx.isSlash ? ctx.args.join(" ") : ctx.rawArgs;
    const color = text.match(/#([0-9a-f]{6})\b/i)?.[1];
    const name = text.replace(/#[0-9a-f]{6}\b/i, "").trim().slice(0, 100);
    if (!name) throw new Error("Give a role name.");
    const role = await guild.roles.create({ name, ...(color ? { color: parseInt(color, 16) } : {}), reason: `By ${ctx.user.tag}` });
    return ctx.ok(`Created ${role}.`);
  }) }),
  cmd({ name: "deleterole", description: "Delete a role.", group: "role", slashName: "delete", usage: "deleterole <role>", options: [{ name: "role", description: "Role", type: "role", required: true }], level: ADMIN, userPermissions: [PermissionFlagsBits.ManageRoles], botPermissions: [PermissionFlagsBits.ManageRoles], run: (ctx, guild) => run(ctx, async () => {
    const role = findRole(guild, ctx.args.join(" "));
    manageable(guild, role);
    callerAbove(ctx, guild, role);
    await role.delete(`By ${ctx.user.tag}`);
    return ctx.ok(`Deleted **${role.name}**.`);
  }) }),
  cmd({ name: "renamerole", description: "Rename a role.", group: "role", slashName: "rename", usage: "renamerole <role> | <new name>", options: [{ name: "role", description: "Role", type: "role", required: true }, { name: "name", description: "New name", type: "string", required: true }], level: ADMIN, userPermissions: [PermissionFlagsBits.ManageRoles], botPermissions: [PermissionFlagsBits.ManageRoles], run: (ctx, guild) => run(ctx, async () => {
    const [target, name] = ctx.isSlash ? [ctx.args[0], ctx.args.slice(1).join(" ")] : ctx.rawArgs.split("|").map((p) => p.trim());
    const role = findRole(guild, target);
    if (!name) throw new Error("Use `renamerole <role> | <new name>`.");
    manageable(guild, role);
    callerAbove(ctx, guild, role);
    await role.setName(name.slice(0, 100), `By ${ctx.user.tag}`);
    return ctx.ok(`Renamed to ${role}.`);
  }) }),
  cmd({ name: "setrolecolor", description: "Change a role's color.", group: "role", slashName: "color", usage: "setrolecolor <role> <#hex>", options: [{ name: "role", description: "Role", type: "role", required: true }, { name: "color", description: "Hex color, e.g. #3B82F6", type: "string", required: true }], level: ADMIN, userPermissions: [PermissionFlagsBits.ManageRoles], botPermissions: [PermissionFlagsBits.ManageRoles], run: (ctx, guild) => run(ctx, async () => {
    const all = ctx.args.join(" ");
    const hex = all.match(/#?([0-9a-f]{6})\s*$/i)?.[1];
    if (!hex) throw new Error("Give a hex color like #3B82F6.");
    const role = findRole(guild, all.replace(/#?[0-9a-f]{6}\s*$/i, "").trim());
    manageable(guild, role);
    callerAbove(ctx, guild, role);
    await role.setColor(parseInt(hex, 16), `By ${ctx.user.tag}`);
    return ctx.ok(`${role} is now **#${hex.toUpperCase()}**.`);
  }) }),
  cmd({ name: "hoistrole", description: "Toggle showing a role separately in the member list.", group: "role", slashName: "hoist", usage: "hoistrole <role>", options: [{ name: "role", description: "Role", type: "role", required: true }], level: ADMIN, userPermissions: [PermissionFlagsBits.ManageRoles], botPermissions: [PermissionFlagsBits.ManageRoles], run: (ctx, guild) => run(ctx, async () => {
    const role = findRole(guild, ctx.args.join(" "));
    manageable(guild, role);
    callerAbove(ctx, guild, role);
    await role.setHoist(!role.hoist, `By ${ctx.user.tag}`);
    return ctx.ok(role.hoist ? `${role} is now shown separately.` : `${role} is no longer shown separately.`);
  }) }),
  cmd({ name: "mentionablerole", description: "Toggle whether everyone can mention a role.", group: "role", slashName: "mentionable", usage: "mentionablerole <role>", options: [{ name: "role", description: "Role", type: "role", required: true }], level: ADMIN, userPermissions: [PermissionFlagsBits.ManageRoles], botPermissions: [PermissionFlagsBits.ManageRoles], run: (ctx, guild) => run(ctx, async () => {
    const role = findRole(guild, ctx.args.join(" "));
    manageable(guild, role);
    callerAbove(ctx, guild, role);
    await role.setMentionable(!role.mentionable, `By ${ctx.user.tag}`);
    return ctx.ok(role.mentionable ? `${role} can now be mentioned by everyone.` : `${role} can no longer be mentioned by everyone.`);
  }) }),
  cmd({ name: "roleall", description: "Give a role to every human member.", group: "role", slashName: "all", usage: "roleall <role>", options: [{ name: "role", description: "Role", type: "role", required: true }], level: ADMIN, userPermissions: [PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageRoles], botPermissions: [PermissionFlagsBits.ManageRoles], run: (ctx, guild) => run(ctx, async () => {
    const role = findRole(guild, ctx.args.join(" "));
    manageable(guild, role);
    callerAbove(ctx, guild, role);
    if (role.permissions.has(PermissionFlagsBits.Administrator) || role.permissions.has(PermissionFlagsBits.ManageGuild)) throw new Error("For safety, roles with Administrator or Manage Server can't be mass-assigned.");
    await ctx.defer();
    await guild.members.fetch();
    const targets = [...guild.members.cache.values()].filter((m) => !m.user.bot && !m.roles.cache.has(role.id)).slice(0, 2000);
    let done = 0;
    for (const member of targets) await member.roles.add(role, `Role all by ${ctx.user.tag}`).then(() => done++).catch(() => undefined);
    return ctx.ok(`Gave ${role} to **${done}** member${done === 1 ? "" : "s"}.`);
  }) }),
  cmd({ name: "removeroleall", description: "Remove a role from everyone who has it.", group: "role", slashName: "removeall", usage: "removeroleall <role>", options: [{ name: "role", description: "Role", type: "role", required: true }], level: ADMIN, userPermissions: [PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageRoles], botPermissions: [PermissionFlagsBits.ManageRoles], run: (ctx, guild) => run(ctx, async () => {
    const role = findRole(guild, ctx.args.join(" "));
    manageable(guild, role);
    callerAbove(ctx, guild, role);
    await ctx.defer();
    await guild.members.fetch();
    let done = 0;
    for (const member of role.members.values()) await member.roles.remove(role, `Remove role all by ${ctx.user.tag}`).then(() => done++).catch(() => undefined);
    return ctx.ok(`Removed ${role} from **${done}** member${done === 1 ? "" : "s"}.`);
  }) }),
  cmd({ name: "rolehumans", description: "Give a role to members who joined in the last N days.", group: "role", slashName: "recent", usage: "rolehumans <days> <role>", options: [{ name: "days", description: "Joined within this many days", type: "integer", required: true, min: 1, max: 365 }, { name: "role", description: "Role", type: "role", required: true }], level: ADMIN, userPermissions: [PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageRoles], botPermissions: [PermissionFlagsBits.ManageRoles], run: (ctx, guild) => run(ctx, async () => {
    const days = Math.min(365, Math.max(1, Number(ctx.args[0]) || 0));
    if (!days) throw new Error("Give a number of days first.");
    const role = findRole(guild, ctx.args.slice(1).join(" "));
    manageable(guild, role);
    callerAbove(ctx, guild, role);
    if (role.permissions.has(PermissionFlagsBits.Administrator)) throw new Error("Roles with Administrator can't be mass-assigned.");
    await ctx.defer();
    await guild.members.fetch();
    const cutoff = Date.now() - days * 86_400_000;
    let done = 0;
    for (const member of guild.members.cache.values()) if (!member.user.bot && (member.joinedTimestamp ?? 0) > cutoff && !member.roles.cache.has(role.id)) await member.roles.add(role).then(() => done++).catch(() => undefined);
    return ctx.ok(`Gave ${role} to **${done}** member${done === 1 ? "" : "s"} who joined in the last ${days} days.`);
  }) }),
  cmd({ name: "temprole", description: "Give a role for a limited time.", group: "role", slashName: "temp", usage: "temprole <member> <duration> <role>", options: [{ name: "member", description: "Member", type: "member", required: true }, { name: "duration", description: "e.g. 1h, 7d", type: "string", required: true }, { name: "role", description: "Role", type: "role", required: true }], level: MOD, userPermissions: [PermissionFlagsBits.ManageRoles], botPermissions: [PermissionFlagsBits.ManageRoles], run: (ctx, guild) => run(ctx, async () => {
    const member = await ctx.resolveMember(ctx.args[0]);
    const ms = ctx.duration(1);
    const role = findRole(guild, ctx.args.slice(2).join(" "));
    manageable(guild, role);
    callerAbove(ctx, guild, role);
    await member.roles.add(role, `Temp role by ${ctx.user.tag}`);
    await ctx.services.scheduler.schedule({ guildId: guild.id, type: "role_remove", payload: { userId: member.id, roleId: role.id }, runAt: new Date(Date.now() + ms) });
    return ctx.ok(`Gave ${role} to ${member} until ${discordTimestamp(new Date(Date.now() + ms), "R")}.`);
  }) }),

  // ------------------------------------------------------------------- mod
  cmd({ name: "purgebots", description: "Delete recent messages from bots.", group: "mod", usage: "purgebots [amount]", options: [{ name: "amount", description: "Messages to scan (max 100)", type: "integer", min: 1, max: 100 }], level: MOD, userPermissions: [PermissionFlagsBits.ManageMessages], botPermissions: [PermissionFlagsBits.ManageMessages], run: (ctx, guild) => purgeWhere(ctx, guild, (m) => m.author.bot, "bot messages") }),
  cmd({ name: "purgeuser", description: "Delete a member's recent messages.", group: "mod", usage: "purgeuser <member> [amount]", options: [{ name: "member", description: "Member", type: "user", required: true }, { name: "amount", description: "Messages to scan (max 100)", type: "integer", min: 1, max: 100 }], level: MOD, userPermissions: [PermissionFlagsBits.ManageMessages], botPermissions: [PermissionFlagsBits.ManageMessages], run: async (ctx, guild) => {
    const user = await ctx.resolveUser(ctx.args[0]);
    return purgeWhere(ctx, guild, (m) => m.author.id === user.id, `messages from ${user.username}`, 1);
  } }),
  cmd({ name: "purgelinks", description: "Delete recent messages with links.", group: "mod", usage: "purgelinks [amount]", options: [{ name: "amount", description: "Messages to scan (max 100)", type: "integer", min: 1, max: 100 }], level: MOD, userPermissions: [PermissionFlagsBits.ManageMessages], botPermissions: [PermissionFlagsBits.ManageMessages], run: (ctx, guild) => purgeWhere(ctx, guild, (m) => /https?:\/\/\S+/i.test(m.content), "messages with links") }),
  cmd({ name: "purgeimages", description: "Delete recent messages with attachments.", group: "mod", aliases: ["purgefiles"], usage: "purgeimages [amount]", options: [{ name: "amount", description: "Messages to scan (max 100)", type: "integer", min: 1, max: 100 }], level: MOD, userPermissions: [PermissionFlagsBits.ManageMessages], botPermissions: [PermissionFlagsBits.ManageMessages], run: (ctx, guild) => purgeWhere(ctx, guild, (m) => m.attachments.size > 0, "messages with files") }),
  cmd({ name: "purgeembeds", description: "Delete recent messages with embeds.", group: "mod", usage: "purgeembeds [amount]", options: [{ name: "amount", description: "Messages to scan (max 100)", type: "integer", min: 1, max: 100 }], level: MOD, userPermissions: [PermissionFlagsBits.ManageMessages], botPermissions: [PermissionFlagsBits.ManageMessages], run: (ctx, guild) => purgeWhere(ctx, guild, (m) => m.embeds.length > 0, "messages with embeds") }),
  cmd({ name: "purgecontains", description: "Delete recent messages containing a word.", group: "mod", usage: "purgecontains <text> [amount]", options: [{ name: "text", description: "Text to match", type: "string", required: true }, { name: "amount", description: "Messages to scan (max 100)", type: "integer", min: 1, max: 100 }], level: MOD, userPermissions: [PermissionFlagsBits.ManageMessages], botPermissions: [PermissionFlagsBits.ManageMessages], run: (ctx, guild) => {
    const needle = (ctx.args[0] ?? "").toLowerCase();
    if (!needle) return ctx.error("Give the text to match.");
    return purgeWhere(ctx, guild, (m) => m.content.toLowerCase().includes(needle), `messages containing “${needle}”`, 1);
  } }),
  cmd({ name: "purgementions", description: "Delete recent messages that mention someone.", group: "mod", usage: "purgementions [amount]", options: [{ name: "amount", description: "Messages to scan (max 100)", type: "integer", min: 1, max: 100 }], level: MOD, userPermissions: [PermissionFlagsBits.ManageMessages], botPermissions: [PermissionFlagsBits.ManageMessages], run: (ctx, guild) => purgeWhere(ctx, guild, (m) => m.mentions.users.size > 0 || m.mentions.roles.size > 0 || m.mentions.everyone, "messages with mentions") }),
  cmd({ name: "purgehumans", description: "Delete recent messages from humans only.", group: "mod", usage: "purgehumans [amount]", options: [{ name: "amount", description: "Messages to scan (max 100)", type: "integer", min: 1, max: 100 }], level: MOD, userPermissions: [PermissionFlagsBits.ManageMessages], botPermissions: [PermissionFlagsBits.ManageMessages], run: (ctx, guild) => purgeWhere(ctx, guild, (m) => !m.author.bot, "messages from humans") }),
  cmd({ name: "dehoist", description: "Remove leading symbols from nicknames that jump to the top of the list.", group: "mod", level: MOD, userPermissions: [PermissionFlagsBits.ManageNicknames], botPermissions: [PermissionFlagsBits.ManageNicknames], run: (ctx, guild) => run(ctx, async () => {
    await ctx.defer();
    await guild.members.fetch();
    let done = 0;
    for (const member of guild.members.cache.values()) {
      if (!/^[^a-z0-9\p{L}]/iu.test(member.displayName) || !member.manageable) continue;
      const clean = member.displayName.replace(/^[^a-z0-9\p{L}]+/iu, "").slice(0, 32) || "dehoisted";
      await member.setNickname(clean, `Dehoist by ${ctx.user.tag}`).then(() => done++).catch(() => undefined);
    }
    return ctx.ok(`Dehoisted **${done}** member${done === 1 ? "" : "s"}.`);
  }) }),
  cmd({ name: "nickall", description: "Reset every nickname INFERA can change.", group: "mod", slashName: "resetnicks", level: ADMIN, userPermissions: [PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageNicknames], botPermissions: [PermissionFlagsBits.ManageNicknames], run: (ctx, guild) => run(ctx, async () => {
    await ctx.defer();
    await guild.members.fetch();
    let done = 0;
    for (const member of guild.members.cache.values()) if (member.nickname && member.manageable) await member.setNickname(null, `Reset by ${ctx.user.tag}`).then(() => done++).catch(() => undefined);
    return ctx.ok(`Reset **${done}** nickname${done === 1 ? "" : "s"}.`);
  }) }),
  cmd({ name: "vcmute", description: "Server-mute a member in voice.", group: "mod", usage: "vcmute <member>", options: [{ name: "member", description: "Member", type: "member", required: true }], level: MOD, userPermissions: [PermissionFlagsBits.MuteMembers], botPermissions: [PermissionFlagsBits.MuteMembers], run: (ctx) => run(ctx, async () => {
    const member = await ctx.resolveMember(ctx.args[0]);
    if (!member.voice.channel) throw new Error("That member isn't in voice.");
    await member.voice.setMute(!member.voice.serverMute, `By ${ctx.user.tag}`);
    return ctx.ok(member.voice.serverMute ? `🔇 ${member} is server-muted.` : `🔊 ${member} is unmuted.`);
  }) }),
  cmd({ name: "vckick", description: "Disconnect a member from voice.", group: "mod", usage: "vckick <member>", options: [{ name: "member", description: "Member", type: "member", required: true }], level: MOD, userPermissions: [PermissionFlagsBits.MoveMembers], botPermissions: [PermissionFlagsBits.MoveMembers], run: (ctx) => run(ctx, async () => {
    const member = await ctx.resolveMember(ctx.args[0]);
    if (!member.voice.channel) throw new Error("That member isn't in voice.");
    await member.voice.disconnect(`By ${ctx.user.tag}`);
    return ctx.ok(`Disconnected ${member} from voice.`);
  }) }),
  cmd({ name: "moveall", description: "Move everyone from your voice channel to another.", group: "mod", usage: "moveall <channel>", options: [{ name: "channel", description: "Destination voice channel", type: "channel", required: true }], level: MOD, userPermissions: [PermissionFlagsBits.MoveMembers], botPermissions: [PermissionFlagsBits.MoveMembers], run: (ctx, guild) => run(ctx, async () => {
    const from = ctx.member?.voice.channel;
    if (!from) throw new Error("Join the voice channel you want to move people from.");
    const to = await findChannel(ctx, guild, ctx.args.join(" "));
    if (!to.isVoiceBased()) throw new Error("The destination must be a voice channel.");
    let done = 0;
    for (const member of from.members.values()) await member.voice.setChannel(to, `Move all by ${ctx.user.tag}`).then(() => done++).catch(() => undefined);
    return ctx.ok(`Moved **${done}** member${done === 1 ? "" : "s"} to ${to}.`);
  }) }),
  cmd({ name: "vcdisconnectall", description: "Disconnect everyone from your voice channel.", group: "mod", slashName: "vcclear", level: MOD, userPermissions: [PermissionFlagsBits.MoveMembers], botPermissions: [PermissionFlagsBits.MoveMembers], run: (ctx) => run(ctx, async () => {
    const channel = ctx.member?.voice.channel;
    if (!channel) throw new Error("Join the voice channel first.");
    let done = 0;
    for (const member of channel.members.values()) if (member.id !== ctx.user.id) await member.voice.disconnect(`By ${ctx.user.tag}`).then(() => done++).catch(() => undefined);
    return ctx.ok(`Disconnected **${done}** member${done === 1 ? "" : "s"}.`);
  }) }),
];

async function purgeWhere(ctx: CommandContextLike, guild: Guild, predicate: (message: import("discord.js").Message) => boolean, label: string, amountIndex = 0): Promise<unknown> {
  return run(ctx, async () => {
    const channel = guild.channels.cache.get(ctx.channelId ?? "");
    if (!channel?.isTextBased() || !("bulkDelete" in channel)) throw new Error("Use this in a text channel.");
    const scan = Math.min(100, Math.max(1, Number(ctx.args[amountIndex]) || 100));
    await ctx.defer(true);
    const fetched = await channel.messages.fetch({ limit: scan });
    const twoWeeks = Date.now() - 14 * 86_400_000 + 60_000;
    const targets = fetched.filter((m) => predicate(m) && m.createdTimestamp > twoWeeks && m.id !== ctx.message?.id);
    const deleted = targets.size ? await channel.bulkDelete(targets, true) : null;
    await ctx.message?.delete().catch(() => undefined);
    return ctx.reply({ content: `🧹 Deleted **${deleted?.size ?? 0}** ${label} (scanned ${fetched.size}).`, ephemeral: true });
  });
}

void GuildMember;
export default serverTools;

import { EmbedBuilder, PermissionFlagsBits, type Guild } from "discord.js";
import { BRAND_COLOR, PermissionLevel, discordTimestamp } from "@infera/shared";
import { embed } from "../core/context";
import type { CommandContextLike, CommandDefinition, SlashOption } from "../core/types";

/** Handy utilities. Prefix commands plus `/tools …`. */

export interface AfkEntry {
  reason: string;
  since: number;
  /** Mentions collected while away (only when the user turned on "missed mentions" DMs). */
  mentions?: Array<{ by: string; url: string; at: number; text: string }>;
}
export interface SnipeEntry {
  authorId: string;
  authorTag: string;
  avatarUrl: string | null;
  content: string;
  attachments: string[];
  at: number;
  before?: string;
}

export const afkKey = (guildId: string, userId: string) => `infera:afk:${guildId}:${userId}`;
export const afkSetKey = (guildId: string) => `infera:afkset:${guildId}`;
export const snipeKey = (channelId: string) => `infera:snipe:${channelId}`;
export const editSnipeKey = (channelId: string) => `infera:editsnipe:${channelId}`;

function tool(spec: {
  name: string;
  description: string;
  aliases?: string[];
  usage?: string;
  slashName?: string;
  options?: SlashOption[];
  level?: PermissionLevel;
  userPermissions?: bigint[];
  botPermissions?: bigint[];
  guildOnly?: boolean;
  run(ctx: CommandContextLike): Promise<unknown>;
}): CommandDefinition {
  return {
    name: spec.name,
    description: spec.description,
    category: "utility",
    aliases: spec.aliases,
    usage: spec.usage ?? spec.name,
    level: spec.level,
    userPermissions: spec.userPermissions,
    botPermissions: spec.botPermissions,
    slash: true,
    slashGroup: "tools",
    slashName: spec.slashName,
    slashOptions: spec.options,
    guildOnly: spec.guildOnly ?? true,
    cooldownMs: 3000,
    async execute(ctx) {
      try {
        return await spec.run(ctx);
      } catch (error) {
        return ctx.error(error instanceof Error ? error.message : "That didn't work.");
      }
    },
  };
}

const text = (ctx: CommandContextLike) => (ctx.isSlash ? ctx.args.join(" ") : ctx.rawArgs).trim();

async function parseMessageLink(ctx: CommandContextLike, guild: Guild, link: string) {
  const m = link.match(/channels\/(\d{17,20}|@me)\/(\d{17,20})\/(\d{17,20})/);
  if (!m) throw new Error("Give a message link (right-click a message → Copy Message Link).");
  if (m[1] !== guild.id) throw new Error("That message is in another server.");
  const channel = guild.channels.cache.get(m[2]!);
  if (!channel?.isTextBased()) throw new Error("Channel not found.");
  const member = ctx.member;
  if (member && !channel.permissionsFor(member).has(PermissionFlagsBits.ViewChannel)) throw new Error("You can't see that channel.");
  return channel.messages.fetch(m[3]!);
}

const memberTools: CommandDefinition[] = [
  tool({ name: "afk", description: "Set yourself AFK. People who mention you get told, and it clears when you talk again.", usage: "afk [reason]", options: [{ name: "reason", description: "Why you're away" }].map((o) => ({ ...o, type: "string" as const })), run: async (ctx) => {
    const guild = ctx.requireGuild();
    const personal = await ctx.services.userSettings.get(ctx.user.id).catch(() => null);
    const given = text(ctx).slice(0, 200);
    // Running .afk again with no reason while AFK turns it off (needed when auto-clear is off).
    const existing = await ctx.services.cache.get<AfkEntry>(afkKey(guild.id, ctx.user.id));
    if (existing && !given) {
      await ctx.services.cache.del(afkKey(guild.id, ctx.user.id));
      const left = ((await ctx.services.cache.get<string[]>(afkSetKey(guild.id))) ?? []).filter((id) => id !== ctx.user.id);
      await ctx.services.cache.set(afkSetKey(guild.id), left, 7 * 86_400);
      return ctx.ok(`👋 Welcome back, your AFK was removed.${existing.mentions?.length ? ` You were mentioned ${existing.mentions.length} time${existing.mentions.length === 1 ? "" : "s"}.` : ""}`);
    }
    const reason = given || personal?.afkMessage || "AFK";
    const entry: AfkEntry = { reason, since: Date.now() };
    await ctx.services.cache.set(afkKey(guild.id, ctx.user.id), entry, 7 * 86_400);
    const set = (await ctx.services.cache.get<string[]>(afkSetKey(guild.id))) ?? [];
    if (!set.includes(ctx.user.id)) await ctx.services.cache.set(afkSetKey(guild.id), [...set, ctx.user.id].slice(-5000), 7 * 86_400);
    return ctx.ok(`💤 You're AFK: ${reason}`);
  } }),
  tool({ name: "snipe", description: "Show the last deleted message in this channel (kept 15 minutes).", run: async (ctx) => {
    const entry = await ctx.services.cache.get<SnipeEntry>(snipeKey(ctx.channelId ?? ""));
    if (!entry) return ctx.ok("Nothing to snipe here.");
    // Just the message, with who wrote it on top (no profile card).
    const sniped = new EmbedBuilder()
      .setColor(BRAND_COLOR)
      .setAuthor({ name: entry.authorTag, ...(entry.avatarUrl ? { iconURL: entry.avatarUrl } : {}) })
      .setDescription(`${entry.content || "*no text*"}${entry.attachments.length ? `\n\n📎 ${entry.attachments.length} attachment${entry.attachments.length === 1 ? "" : "s"}` : ""}`.slice(0, 4000))
      .setFooter({ text: "Deleted" })
      .setTimestamp(new Date(entry.at));
    return ctx.reply({ embeds: [sniped], allowedMentions: { parse: [] } });
  } }),
  tool({ name: "editsnipe", description: "Show the last edited message in this channel, before and after.", aliases: ["esnipe"], run: async (ctx) => {
    const entry = await ctx.services.cache.get<SnipeEntry>(editSnipeKey(ctx.channelId ?? ""));
    if (!entry) return ctx.ok("No recent edits here.");
    const edited = new EmbedBuilder()
      .setColor(BRAND_COLOR)
      .setAuthor({ name: entry.authorTag, ...(entry.avatarUrl ? { iconURL: entry.avatarUrl } : {}) })
      .addFields({ name: "Before", value: (entry.before || "*empty*").slice(0, 1024) }, { name: "After", value: (entry.content || "*empty*").slice(0, 1024) })
      .setFooter({ text: "Edited" })
      .setTimestamp(new Date(entry.at));
    return ctx.reply({ embeds: [edited], allowedMentions: { parse: [] } });
  } }),
  tool({ name: "stealemoji", description: "Add a custom emoji from another server to this one.", aliases: ["steal", "addemoji"], usage: "stealemoji <emoji or image URL> [name]", options: [{ name: "emoji", description: "A custom emoji or image URL", type: "string", required: true }, { name: "name", description: "Name for the new emoji", type: "string" }], level: PermissionLevel.Admin, userPermissions: [PermissionFlagsBits.ManageGuildExpressions], botPermissions: [PermissionFlagsBits.ManageGuildExpressions], run: async (ctx) => {
    const guild = ctx.requireGuild();
    const [source, nameInput] = ctx.args;
    const emoji = source?.match(/<(a?):(\w+):(\d+)>/);
    const url = emoji ? `https://cdn.discordapp.com/emojis/${emoji[3]}.${emoji[1] ? "gif" : "png"}` : source && /^https:\/\/\S+\.(png|jpe?g|gif|webp)(\?\S*)?$/i.test(source) ? source : null;
    if (!url) throw new Error("Give a custom emoji or a direct image link.");
    const name = (nameInput ?? emoji?.[2] ?? "emoji").replace(/[^\w]/g, "").slice(0, 32) || "emoji";
    const created = await guild.emojis.create({ attachment: url, name, reason: `Added by ${ctx.user.tag}` });
    return ctx.ok(`Added ${created} as \`:${created.name}:\`.`);
  } }),
  tool({ name: "deleteemoji", description: "Delete a custom emoji from this server.", aliases: ["removeemoji"], usage: "deleteemoji <emoji>", options: [{ name: "emoji", description: "The emoji", type: "string", required: true }], level: PermissionLevel.Admin, userPermissions: [PermissionFlagsBits.ManageGuildExpressions], botPermissions: [PermissionFlagsBits.ManageGuildExpressions], run: async (ctx) => {
    const guild = ctx.requireGuild();
    const id = ctx.args.join(" ").match(/(\d{17,20})/)?.[1];
    const target = (id ? guild.emojis.cache.get(id) : undefined) ?? guild.emojis.cache.find((e) => e.name === ctx.args[0]?.replace(/:/g, ""));
    if (!target) throw new Error("Emoji not found in this server.");
    await target.delete(`By ${ctx.user.tag}`);
    return ctx.ok(`Deleted \`:${target.name}:\`.`);
  } }),
  tool({ name: "renameemoji", description: "Rename a custom emoji.", usage: "renameemoji <emoji> <new name>", options: [{ name: "emoji", description: "The emoji", type: "string", required: true }, { name: "name", description: "New name", type: "string", required: true }], level: PermissionLevel.Admin, userPermissions: [PermissionFlagsBits.ManageGuildExpressions], botPermissions: [PermissionFlagsBits.ManageGuildExpressions], run: async (ctx) => {
    const guild = ctx.requireGuild();
    const id = ctx.args[0]?.match(/(\d{17,20})/)?.[1];
    const target = (id ? guild.emojis.cache.get(id) : undefined) ?? guild.emojis.cache.find((e) => e.name === ctx.args[0]?.replace(/:/g, ""));
    const name = (ctx.args[1] ?? "").replace(/[^\w]/g, "").slice(0, 32);
    if (!target) throw new Error("Emoji not found in this server.");
    if (name.length < 2) throw new Error("Give a new name (2+ letters, numbers or _).");
    await target.setName(name, `By ${ctx.user.tag}`);
    return ctx.ok(`Renamed to \`:${name}:\`.`);
  } }),
  tool({ name: "firstmessage", description: "Link to the first message in this channel.", aliases: ["firstmsg"], run: async (ctx) => {
    const channel = ctx.requireGuild().channels.cache.get(ctx.channelId ?? "");
    if (!channel?.isTextBased()) throw new Error("Use this in a text channel.");
    const first = (await channel.messages.fetch({ after: "0", limit: 1 })).first();
    if (!first) return ctx.ok("This channel has no messages.");
    return ctx.ok(`[Jump to the first message](${first.url}) by ${first.author} · ${discordTimestamp(first.createdAt, "D")}`);
  } }),
  tool({ name: "quotemessage", description: "Quote a message from a link.", aliases: ["quotemsg", "msglink"], slashName: "quote", usage: "quotemessage <message link>", options: [{ name: "link", description: "Message link", type: "string", required: true }], run: async (ctx) => {
    const guild = ctx.requireGuild();
    const message = await parseMessageLink(ctx, guild, ctx.args.join(" "));
    const image = message.attachments.find((a) => a.contentType?.startsWith("image/"))?.url;
    return ctx.reply({ embeds: [embed({ description: `${message.content || "*no text*"}\n\n[Jump to message](${message.url})`.slice(0, 4000), footer: `${message.author.tag} · #${"name" in message.channel ? message.channel.name : "channel"}`, image, thumbnail: message.author.displayAvatarURL({ size: 64 }) })], allowedMentions: { parse: [] } });
  } }),
  tool({ name: "createinvite", description: "Create an invite to this channel.", aliases: ["makeinvite"], usage: "createinvite [hours, 0 = never expires] [max uses]", options: [{ name: "hours", description: "Expires after (0 = never)", type: "integer", min: 0, max: 168 }, { name: "uses", description: "Max uses (0 = unlimited)", type: "integer", min: 0, max: 100 }], userPermissions: [PermissionFlagsBits.CreateInstantInvite], botPermissions: [PermissionFlagsBits.CreateInstantInvite], run: async (ctx) => {
    const channel = ctx.requireGuild().channels.cache.get(ctx.channelId ?? "");
    if (!channel || !("createInvite" in channel)) throw new Error("Invites can't be made for this channel.");
    const hours = Math.min(168, Math.max(0, Number(ctx.args[0] ?? 24) || 0));
    const uses = Math.min(100, Math.max(0, Number(ctx.args[1]) || 0));
    const invite = await (channel as unknown as { createInvite: (o: object) => Promise<{ url: string }> }).createInvite({ maxAge: hours * 3600, maxUses: uses, unique: true, reason: `By ${ctx.user.tag}` });
    return ctx.ok(`${invite.url}\n-# ${hours ? `Expires in ${hours}h` : "Never expires"} · ${uses ? `${uses} uses` : "unlimited uses"}`);
  } }),
  tool({ name: "nickme", description: "Change your own nickname.", aliases: ["mynick"], usage: "nickme [nickname]", options: [{ name: "nickname", description: "Empty resets it", type: "string" }], userPermissions: [PermissionFlagsBits.ChangeNickname], botPermissions: [PermissionFlagsBits.ManageNicknames], run: async (ctx) => {
    const member = ctx.requireMember();
    if (!member.manageable) throw new Error("INFERA can't change your nickname (your role is higher, or you own the server).");
    const nick = text(ctx).slice(0, 32);
    await member.setNickname(nick || null, "Self nickname");
    return ctx.ok(nick ? `Your nickname is now **${nick}**.` : "Your nickname was reset.");
  } }),
  tool({ name: "vote", description: "Quick yes/no vote with reactions.", aliases: ["quickpoll"], usage: "vote <question>", options: [{ name: "question", description: "The question", type: "string", required: true }], run: async (ctx) => {
    const question = text(ctx).slice(0, 300);
    if (!question) throw new Error("Ask a question.");
    const sent = (await ctx.reply({ embeds: [embed({ title: "📊 Vote", description: question, footer: `Asked by ${ctx.user.username}` })], allowedMentions: { parse: [] } })) as { react?: (e: string) => Promise<unknown>; fetch?: () => Promise<{ react: (e: string) => Promise<unknown> }> } | undefined;
    const message = sent && typeof sent.react === "function" ? sent : ctx.interaction ? await ctx.interaction.fetchReply() : null;
    if (message && "react" in message) for (const emoji of ["👍", "👎", "🤷"]) await (message as { react: (e: string) => Promise<unknown> }).react(emoji).catch(() => undefined);
    return undefined;
  } }),
  tool({ name: "say", description: "Make INFERA send a message (staff only).", aliases: ["echo"], usage: "say <message>", options: [{ name: "message", description: "What to send", type: "string", required: true }], level: PermissionLevel.Moderator, userPermissions: [PermissionFlagsBits.ManageMessages], run: async (ctx) => {
    const content = text(ctx).slice(0, 2000);
    if (!content) throw new Error("Write the message.");
    const channel = ctx.requireGuild().channels.cache.get(ctx.channelId ?? "");
    if (!channel?.isTextBased()) throw new Error("Use this in a text channel.");
    await ctx.message?.delete().catch(() => undefined);
    await channel.send({ content, allowedMentions: { parse: [] } });
    return ctx.isSlash ? ctx.reply({ content: "Sent.", ephemeral: true }) : undefined;
  } }),
  tool({ name: "embedsay", description: "Send an embed: title | description | #color (staff only).", aliases: ["sayembed"], usage: "embedsay <title> | <description> | [#color]", options: [{ name: "content", description: "title | description | #color", type: "string", required: true }], level: PermissionLevel.Moderator, userPermissions: [PermissionFlagsBits.ManageMessages], run: async (ctx) => {
    const [title, description, color] = text(ctx).split("|").map((part) => part.trim());
    if (!title && !description) throw new Error("Use `embedsay Title | Description | #3B82F6`.");
    const channel = ctx.requireGuild().channels.cache.get(ctx.channelId ?? "");
    if (!channel?.isTextBased()) throw new Error("Use this in a text channel.");
    await ctx.message?.delete().catch(() => undefined);
    await channel.send({ embeds: [{ ...(title ? { title: title.slice(0, 256) } : {}), ...(description ? { description: description.slice(0, 4000) } : {}), color: color && /^#?[0-9a-f]{6}$/i.test(color) ? parseInt(color.replace("#", ""), 16) : 0x3b82f6 }], allowedMentions: { parse: [] } });
    return ctx.isSlash ? ctx.reply({ content: "Sent.", ephemeral: true }) : undefined;
  } }),
  tool({ name: "afklist", description: "Who is AFK in this server.", run: async (ctx) => {
    const guild = ctx.requireGuild();
    const ids = (await ctx.services.cache.get<string[]>(afkSetKey(guild.id))) ?? [];
    const rows: string[] = [];
    for (const id of ids.slice(-50)) {
      const entry = await ctx.services.cache.get<AfkEntry>(afkKey(guild.id, id));
      if (entry) rows.push(`<@${id}> · ${entry.reason} · since ${discordTimestamp(new Date(entry.since), "R")}`);
    }
    return ctx.reply({ embeds: [embed({ title: `AFK (${rows.length})`, description: rows.join("\n") || "Nobody is AFK." })], allowedMentions: { parse: [] } });
  } }),
];

export default memberTools;

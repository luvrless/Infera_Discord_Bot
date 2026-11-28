import { PermissionFlagsBits } from "discord.js";
import { PermissionLevel, discordTimestamp, uwuify } from "@infera/shared";
import { embed } from "../core/context";
import type { CommandDefinition } from "../core/types";

const BADGES: Record<string, string> = {
  Staff: "Discord Staff", Partner: "Partner", Hypesquad: "HypeSquad Events", BugHunterLevel1: "Bug Hunter", BugHunterLevel2: "Bug Hunter Gold",
  HypeSquadOnlineHouse1: "Bravery", HypeSquadOnlineHouse2: "Brilliance", HypeSquadOnlineHouse3: "Balance", PremiumEarlySupporter: "Early Supporter",
  VerifiedDeveloper: "Early Verified Bot Developer", CertifiedModerator: "Moderator Programs Alumni", ActiveDeveloper: "Active Developer", VerifiedBot: "Verified Bot",
};

const extras: CommandDefinition[] = [
  {
    name: "uwulock",
    description: "Lock a member into uwu-speak: their messages are replaced with an uwu version.",
    category: "fun",
    usage: "uwulock <member>",
    level: PermissionLevel.Moderator,
    userPermissions: [PermissionFlagsBits.ManageMessages],
    botPermissions: [PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ManageWebhooks],
    slash: true,
    slashOptions: [{ name: "member", description: "Member to uwulock", type: "member", required: true }],
    async execute(ctx) {
      const member = await ctx.resolveMember(ctx.args[0]);
      if (member.id === ctx.user.id) return ctx.error("You can't uwulock yourself.");
      if (member.user.bot) return ctx.error("Bots can't be uwulocked.");
      await ctx.checkHierarchy(member);
      const guildId = ctx.requireGuild().id;
      await ctx.services.db.uwuLock.upsert({ where: { guildId_userId: { guildId, userId: member.id } }, create: { guildId, userId: member.id, createdBy: ctx.user.id }, update: {} });
      await ctx.services.cache.del(`infera:uwulock:${guildId}`);
      return ctx.ok(`${member} is now uwulocked. Their messages will be uwu-ified. ${uwuify("Have fun!")}`);
    },
  },
  {
    name: "uwulockremove",
    description: "Remove a member's uwulock.",
    category: "fun",
    aliases: ["uwuunlock"],
    usage: "uwulockremove <member>",
    level: PermissionLevel.Moderator,
    userPermissions: [PermissionFlagsBits.ManageMessages],
    slash: true,
    slashOptions: [{ name: "member", description: "Member to free", type: "member", required: true }],
    async execute(ctx) {
      const user = await ctx.resolveUser(ctx.args[0]);
      const guildId = ctx.requireGuild().id;
      const result = await ctx.services.db.uwuLock.deleteMany({ where: { guildId, userId: user.id } });
      await ctx.services.cache.del(`infera:uwulock:${guildId}`);
      return result.count ? ctx.ok(`${user} is free from uwu-speak.`) : ctx.error("That member isn't uwulocked.");
    },
  },
  {
    name: "invites",
    description: "See how many members someone has invited.",
    category: "utility",
    aliases: ["invs"],
    usage: "invites [member]",
    slash: true,
    slashOptions: [{ name: "member", description: "Member to check", type: "user", required: false }],
    async execute(ctx) {
      const guildId = ctx.requireGuild().id;
      const user = ctx.args[0] ? await ctx.resolveUser(ctx.args[0]) : ctx.user;
      const [total, left, fake] = await Promise.all([
        ctx.services.db.inviteJoin.count({ where: { guildId, inviterId: user.id } }),
        ctx.services.db.inviteJoin.count({ where: { guildId, inviterId: user.id, leftAt: { not: null } } }),
        ctx.services.db.inviteJoin.count({ where: { guildId, inviterId: user.id, fake: true, leftAt: null } }),
      ]);
      const regular = total - left - fake;
      return ctx.reply({
        embeds: [
          embed({
            title: `📨 ${user.username}'s invites`,
            thumbnail: user.displayAvatarURL({ size: 128 }),
            description: `**${regular}** invites`,
            fields: [
              { name: "Joined", value: String(total), inline: true },
              { name: "Left", value: String(left), inline: true },
              { name: "New accounts", value: String(fake), inline: true },
            ],
            footer: "Invite tracking must be turned on in the dashboard (Welcome & Goodbye)",
          }),
        ],
      });
    },
  },
  {
    name: "inviteleaderboard",
    description: "Top inviters in this server.",
    category: "utility",
    aliases: ["invlb", "inviteslb", "topinvites"],
    slash: true,
    async execute(ctx) {
      const guildId = ctx.requireGuild().id;
      const rows = await ctx.services.db.inviteJoin.groupBy({
        by: ["inviterId"],
        where: { guildId, inviterId: { not: null }, leftAt: null, fake: false },
        _count: { inviterId: true },
        orderBy: { _count: { inviterId: "desc" } },
        take: 10,
      });
      if (rows.length === 0) return ctx.error("No tracked invites yet. Turn on invite tracking in the dashboard (Welcome & Goodbye).");
      const medals = ["🥇", "🥈", "🥉"];
      return ctx.reply({
        embeds: [
          embed({
            title: "🏆 Invite leaderboard",
            description: rows.map((row, index) => `${medals[index] ?? `**${index + 1}.**`} <@${row.inviterId}> — **${row._count.inviterId}** invites`).join("\n"),
          }),
        ],
        allowedMentions: { parse: [] },
      });
    },
  },
  {
    name: "user",
    description: "Look up any Discord user by mention or ID, even outside this server.",
    category: "general",
    aliases: ["lookup", "ui"],
    usage: "user [user or ID]",
    guildOnly: false,
    slash: true,
    slashOptions: [{ name: "user", description: "User or ID", type: "user", required: false }],
    async execute(ctx) {
      const base = ctx.args[0] ? await ctx.resolveUser(ctx.args[0]) : ctx.user;
      const user = await base.fetch(true).catch(() => base);
      const flags = (user.flags?.toArray() ?? []).map((flag) => BADGES[flag]).filter(Boolean);
      const member = ctx.guild ? await ctx.guild.members.fetch(user.id).catch(() => null) : null;
      const banner = user.bannerURL({ size: 1024 });
      const result = embed({
        title: user.globalName ? `${user.globalName} (@${user.username})` : `@${user.username}`,
        thumbnail: user.displayAvatarURL({ size: 512 }),
        image: banner ?? undefined,
        fields: [
          { name: "ID", value: `\`${user.id}\``, inline: true },
          { name: "Created", value: discordTimestamp(user.createdAt, "R"), inline: true },
          { name: "Bot", value: user.bot ? "Yes" : "No", inline: true },
          ...(member?.joinedAt ? [{ name: "Joined this server", value: discordTimestamp(member.joinedAt, "R"), inline: true }] : []),
          ...(flags.length ? [{ name: "Badges", value: flags.join(", ") }] : []),
          { name: "Links", value: `[Avatar](${user.displayAvatarURL({ size: 4096 })})${banner ? ` · [Banner](${user.bannerURL({ size: 4096 })})` : ""}`, inline: false },
        ],
      });
      if (user.accentColor) result.setColor(user.accentColor);
      return ctx.reply({ embeds: [result] });
    },
  },
  {
    name: "clear",
    description: "In your DMs with INFERA: delete every message INFERA sent you there.",
    category: "general",
    guildOnly: false,
    cooldownMs: 30_000,
    async execute(ctx) {
      if (ctx.guildId) return ctx.error("Use this in your DMs with INFERA.");
      const channel = ctx.message?.channel ?? ctx.interaction?.channel;
      if (!channel || !("messages" in channel)) return ctx.error("I can't read this DM.");
      let deleted = 0;
      let before: string | undefined;
      for (let page = 0; page < 10; page += 1) {
        const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => null);
        if (!batch || batch.size === 0) break;
        for (const message of batch.values()) {
          if (message.author.id !== ctx.client.user?.id) continue;
          if (await message.delete().then(() => true).catch(() => false)) deleted += 1;
        }
        before = batch.last()?.id;
        if (batch.size < 100) break;
      }
      return ctx.reply({ content: `🧹 Deleted ${deleted} of my messages here.` }).then(async (reply) => {
        setTimeout(() => void (reply as { delete?: () => Promise<unknown> })?.delete?.().catch(() => undefined), 5000);
      });
    },
  },
];

export default extras;

import { ChannelType, version as djsVersion } from "discord.js";
import {
  BRAND_COLOR,
  DISCORD_PERMISSION_NAMES,
  INFERA_NAME,
  INFERA_SUPPORT_SERVER,
  INFERA_WEBSITE,
  PermissionLevel,
  discordTimestamp,
  formatNumber,
  truncate,
} from "@infera/shared";
import { embed } from "../core/context";
import { registry } from "../core/registry";
import { helpHome } from "../help-panel";
import type { CommandDefinition } from "../core/types";

const general: CommandDefinition[] = [
  {
    name: "help",
    description: "Browse the command directory or inspect a single command.",
    category: "general",
    aliases: ["h", "commands"],
    usage: "help [command]",
    examples: ["help", "help ban"],
    guildOnly: false,
    slash: true,
    slashOptions: [{ name: "command", description: "Command to inspect", type: "string", required: false }],
    async execute(ctx) {
      const query = ctx.args[0]?.toLowerCase();
      if (query) {
        const command = registry.get(query);
        if (!command) {
          return ctx.error(ctx.t("commands.general.help.not_found", { name: query }));
        }
        return ctx.reply({
          embeds: [
            embed({
              title: `\`${ctx.prefix}${command.name}\``,
              description: command.description,
              fields: [
                { name: "Category", value: command.category, inline: true },
                { name: "Aliases", value: command.aliases?.length ? command.aliases.map((a) => `\`${a}\``).join(", ") : "None", inline: true },
                { name: "Usage", value: `\`${ctx.prefix === "/" ? "." : ctx.prefix}${command.usage ?? command.name}\`` },
                { name: "Slash", value: registry.slashPath(command) ? `\`${registry.slashPath(command)}\`` : "Prefix only", inline: true },
                ...(command.examples?.length
                  ? [{ name: "Examples", value: command.examples.map((example) => `\`${ctx.prefix}${example}\``).join("\n") }]
                  : []),
                { name: "Required level", value: `Level ${command.level ?? 0}`, inline: true },
                { name: "Cooldown", value: `${((command.cooldownMs ?? 3000) / 1000).toFixed(1)}s`, inline: true },
              ],
              footer: `${INFERA_NAME} · ${registry.count()} commands`,
            }),
          ],
        });
      }

      const style = (await ctx.services.userSettings.get(ctx.user.id).catch(() => null))?.helpStyle;
      if (style === "list") {
        // Compact help: every category with its commands, in one message.
        const byCategory = new Map<string, string[]>();
        for (const command of registry.all()) {
          byCategory.set(command.category, [...(byCategory.get(command.category) ?? []), command.name]);
        }
        const fields = [...byCategory.entries()].slice(0, 25).map(([category, names]) => ({ name: `${category} (${names.length})`, value: names.map((n) => `\`${n}\``).join(" ").slice(0, 1024) }));
        return ctx.reply({ embeds: [embed({ title: `${INFERA_NAME} commands`, description: `Use \`${ctx.prefix === "/" ? "." : ctx.prefix}help <command>\` for details.`, fields, footer: `${registry.count()} commands · change the help style in your INFERA settings` })] });
      }
      return ctx.reply(helpHome({ prefix: ctx.prefix, userId: ctx.user.id, avatarUrl: ctx.client.user?.displayAvatarURL({ size: 256 }) ?? null, botName: ctx.client.user?.username }));
    },
  },
  {
    name: "ping",
    description: "Check the bot's gateway and round-trip latency.",
    category: "general",
    aliases: ["latency"],
    guildOnly: false,
    slash: true,
    cooldownMs: 2000,
    async execute(ctx) {
      const started = Date.now();
      await ctx.reply({ content: "Pinging…" });
      const roundtrip = Date.now() - started;
      const gateway = Math.round(ctx.client.ws.ping);
      await ctx.reply({
        embeds: [
          embed({
            description: ctx.t("commands.general.ping.response", { gateway, roundtrip }),
            footer: INFERA_NAME,
          }),
        ],
      });
    },
  },
  {
    name: "uptime",
    description: "Show how long the bot has been online.",
    category: "general",
    slash: true,
    async execute(ctx) {
      const ms = ctx.client.uptime ?? 0;
      const seconds = Math.floor(ms / 1000);
      const days = Math.floor(seconds / 86400);
      const hours = Math.floor((seconds % 86400) / 3600);
      const minutes = Math.floor((seconds % 3600) / 60);
      return ctx.ok(
        ctx.t("commands.general.uptime.response", { uptime: `${days}d ${hours}h ${minutes}m` }),
        "Uptime",
      );
    },
  },
  {
    name: "botinfo",
    description: "Display information about the INFERA bot.",
    category: "general",
    aliases: ["info", "stats"],
    slash: true,
    async execute(ctx) {
      const client = ctx.client;
      const guilds = client.guilds.cache.size;
      const users = client.guilds.cache.reduce((acc, guild) => acc + (guild.memberCount ?? 0), 0);
      const memory = process.memoryUsage().heapUsed / 1024 / 1024;
      return ctx.reply({
        embeds: [
          embed({
            title: `${INFERA_NAME} · Bot Information`,
            thumbnail: client.user?.displayAvatarURL({ size: 256 }),
            fields: [
              { name: "Servers", value: formatNumber(guilds), inline: true },
              { name: "Members", value: formatNumber(users), inline: true },
              { name: "Commands", value: formatNumber(registry.count()), inline: true },
              { name: "Gateway", value: `${Math.round(client.ws.ping)}ms`, inline: true },
              { name: "Uptime", value: `${Math.floor((client.uptime ?? 0) / 3600000)}h`, inline: true },
              { name: "Memory", value: `${memory.toFixed(1)} MiB`, inline: true },
              { name: "discord.js", value: djsVersion, inline: true },
              { name: "Node.js", value: process.version, inline: true },
            ],
            footer: `${INFERA_NAME} · ${INFERA_WEBSITE}`,
          }),
        ],
      });
    },
  },
  {
    name: "invite",
    description: "Get the link to invite INFERA to your server.",
    category: "general",
    aliases: ["add"],
    slash: true,
    async execute(ctx) {
      const id = ctx.client.user?.id ?? "";
      const url = `https://discord.com/oauth2/authorize?client_id=${id}&permissions=8&scope=bot%20applications.commands`;
      return ctx.reply({
        embeds: [embed({ description: ctx.t("commands.general.invite.response", { url }), title: "Invite INFERA" })],
      });
    },
  },
  {
    name: "support",
    description: "Join the INFERA support server.",
    category: "general",
    aliases: ["supportserver", "discord"],
    slash: true,
    async execute(ctx) {
      return ctx.reply({
        embeds: [embed({ description: ctx.t("commands.general.support.response", { url: INFERA_SUPPORT_SERVER }) })],
      });
    },
  },
  {
    name: "serverinfo",
    description: "Server info: this server, or any server by invite link or ID (works in DMs too).",
    category: "general",
    aliases: ["si", "guildinfo", "server"],
    usage: "serverinfo [invite or server ID]",
    guildOnly: false,
    slash: true,
    slashOptions: [{ name: "server", description: "Invite link/code or server ID (empty = this server)", type: "string", required: false }],
    async execute(ctx) {
      const input = ctx.args.join(" ").trim();
      const local = !input && ctx.guild ? ctx.guild : /^\d{17,20}$/.test(input) ? ctx.client.guilds.cache.get(input) ?? null : null;
      if (local) {
        const owner = await local.fetchOwner().catch(() => null);
        return ctx.reply({
          embeds: [
            embed({
              title: local.name,
              description: local.description ?? undefined,
              thumbnail: local.iconURL({ size: 256 }) ?? undefined,
              image: local.bannerURL({ size: 1024 }) ?? undefined,
              fields: [
                { name: "Owner", value: owner ? `${owner.user.tag}` : local.ownerId, inline: true },
                { name: "ID", value: `\`${local.id}\``, inline: true },
                { name: "Created", value: discordTimestamp(local.createdAt, "D"), inline: true },
                { name: "Members", value: formatNumber(local.memberCount), inline: true },
                { name: "Channels", value: formatNumber(local.channels.cache.size), inline: true },
                { name: "Roles", value: formatNumber(local.roles.cache.size), inline: true },
                { name: "Emojis", value: formatNumber(local.emojis.cache.size), inline: true },
                { name: "Boosts", value: `${local.premiumSubscriptionCount ?? 0} (Tier ${local.premiumTier})`, inline: true },
                { name: "Vanity", value: local.vanityURLCode ? `discord.gg/${local.vanityURLCode}` : "None", inline: true },
              ],
            }),
          ],
        });
      }
      if (!input) return ctx.error("Give an invite link or server ID, e.g. serverinfo discord.gg/abc123");
      const code = input.replace(/^(https?:\/\/)?(www\.)?(discord\.gg|discord(app)?\.com\/invite)\//i, "").split(/[\s/?#]/)[0] ?? "";
      if (/^\d{17,20}$/.test(code)) {
        // A server INFERA isn't in: only its public widget can be read.
        const widget = await fetch(`https://discord.com/api/v10/guilds/${code}/widget.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null) as { name?: string; presence_count?: number; instant_invite?: string | null } | null;
        if (!widget?.name) return ctx.error("I'm not in that server and its widget is disabled. Use an invite link instead.");
        return ctx.reply({ embeds: [embed({ title: widget.name, fields: [{ name: "ID", value: `\`${code}\``, inline: true }, { name: "Online now", value: formatNumber(widget.presence_count ?? 0), inline: true }, ...(widget.instant_invite ? [{ name: "Invite", value: widget.instant_invite, inline: false }] : [])] })] });
      }
      const invite = await ctx.client.fetchInvite(code, { withCounts: true } as never).catch(() => null);
      if (!invite?.guild) return ctx.error("That invite is invalid or expired.");
      const g = invite.guild;
      return ctx.reply({
        embeds: [
          embed({
            title: g.name,
            description: ("description" in g && g.description) || undefined,
            thumbnail: g.iconURL({ size: 256 }) ?? undefined,
            image: g.bannerURL({ size: 1024 }) ?? undefined,
            fields: [
              { name: "ID", value: `\`${g.id}\``, inline: true },
              { name: "Created", value: discordTimestamp(g.createdAt, "D"), inline: true },
              { name: "Members", value: invite.memberCount ? formatNumber(invite.memberCount) : "Unknown", inline: true },
              { name: "Online", value: invite.presenceCount ? formatNumber(invite.presenceCount) : "Unknown", inline: true },
              { name: "Boosts", value: "premiumSubscriptionCount" in g && g.premiumSubscriptionCount != null ? String(g.premiumSubscriptionCount) : "Unknown", inline: true },
              { name: "Vanity", value: g.vanityURLCode ? `discord.gg/${g.vanityURLCode}` : "None", inline: true },
              { name: "Invite", value: `discord.gg/${invite.code}${invite.inviter ? ` · by ${invite.inviter.username}` : ""}${invite.channel ? ` · #${invite.channel.name}` : ""}`, inline: false },
            ],
          }),
        ],
      });
    },
  },
  {
    name: "servericon",
    description: "Show the server icon.",
    category: "general",
    slash: true,
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const url = guild.iconURL({ size: 1024 });
      if (!url) return ctx.error("This server has no icon.");
      return ctx.reply({ embeds: [embed({ title: `${guild.name} icon`, image: url })] });
    },
  },
  {
    name: "serverbanner",
    description: "Show the server banner.",
    category: "general",
    slash: true,
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const url = guild.bannerURL({ size: 2048 });
      if (!url) return ctx.error("This server has no banner.");
      return ctx.reply({ embeds: [embed({ title: `${guild.name} banner`, image: url })] });
    },
  },
  {
    name: "serverroles",
    description: "List the roles in this server.",
    category: "general",
    slash: true,
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const roles = [...guild.roles.cache.values()]
        .filter((role) => role.id !== guild.id)
        .sort((a, b) => b.position - a.position)
        .slice(0, 40);
      return ctx.reply({
        embeds: [
          embed({
            title: `Roles · ${guild.name}`,
            description: truncate(
              roles.map((role) => `<@&${role.id}> · ${role.members.size} members`).join("\n"),
              4096,
            ),
            footer: `${guild.roles.cache.size - 1} roles total`,
          }),
        ],
      });
    },
  },
  {
    name: "serverchannels",
    description: "List the channels in this server.",
    category: "general",
    slash: true,
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const groups = new Map<string, string[]>();
      for (const channel of guild.channels.cache.values()) {
        if (channel.type === ChannelType.GuildCategory) continue;
        const parent = channel.parent?.name ?? "No category";
        const list = groups.get(parent) ?? [];
        list.push(`<#${channel.id}>`);
        groups.set(parent, list);
      }
      const fields = [...groups.entries()].slice(0, 20).map(([name, channels]) => ({
        name: truncate(name, 256),
        value: truncate(channels.join(" "), 1024),
      }));
      return ctx.reply({
        embeds: [embed({ title: `Channels · ${guild.name}`, fields, footer: `${guild.channels.cache.size} channels` })],
      });
    },
  },
  {
    name: "serveremojis",
    description: "List the custom emojis in this server.",
    category: "general",
    slash: true,
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const emojis = [...guild.emojis.cache.values()].slice(0, 50);
      if (emojis.length === 0) return ctx.error("This server has no custom emojis.");
      return ctx.reply({
        embeds: [
          embed({
            title: `Emojis · ${guild.name}`,
            description: truncate(emojis.map((emoji) => `${emoji} \`:${emoji.name}:\``).join(" "), 4096),
            footer: `${guild.emojis.cache.size} emojis`,
          }),
        ],
      });
    },
  },
  {
    name: "serverboost",
    description: "Show this server's boost status.",
    category: "general",
    aliases: ["boost", "boosts"],
    slash: true,
    async execute(ctx) {
      const guild = ctx.requireGuild();
      return ctx.reply({
        embeds: [
          embed({
            title: `Boost status · ${guild.name}`,
            thumbnail: guild.iconURL({ size: 256 }) ?? undefined,
            fields: [
              { name: "Level", value: `Tier ${guild.premiumTier}`, inline: true },
              { name: "Boosts", value: String(guild.premiumSubscriptionCount ?? 0), inline: true },
              { name: "Boosters", value: String(guild.members.cache.filter((member) => member.premiumSince).size), inline: true },
            ],
          }),
        ],
      });
    },
  },
  {
    name: "membercount",
    description: "Show the member count of this server.",
    category: "general",
    aliases: ["members"],
    slash: true,
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const bots = guild.members.cache.filter((member) => member.user.bot).size;
      return ctx.reply({
        embeds: [
          embed({
            title: `Members · ${guild.name}`,
            fields: [
              { name: "Total", value: formatNumber(guild.memberCount), inline: true },
              { name: "Humans", value: formatNumber(guild.memberCount - bots), inline: true },
              { name: "Bots", value: formatNumber(bots), inline: true },
            ],
          }),
        ],
      });
    },
  },
  {
    name: "userinfo",
    description: "Display information about a member.",
    category: "general",
    aliases: ["whois", "memberinfo"],
    usage: "userinfo [member]",
    slash: true,
    slashOptions: [{ name: "member", description: "Member to inspect", type: "member", required: false }],
    async execute(ctx) {
      // Members of this server get the full profile; anyone else still gets their Discord account info.
      const raw = ctx.args[0];
      let member = raw ? await ctx.resolveMember(raw).catch(() => null) : ctx.member;
      const user = member?.user ?? (raw ? await ctx.resolveUser(raw) : ctx.user);
      const full = await ctx.client.users.fetch(user.id, { force: true }).catch(() => user);
      if (!member && ctx.guild) member = await ctx.guild.members.fetch(user.id).catch(() => null);
      const FLAG_NAMES: Record<string, string> = { Staff: "Discord Staff", Partner: "Partner", Hypesquad: "HypeSquad Events", BugHunterLevel1: "Bug Hunter", BugHunterLevel2: "Bug Hunter Gold", HypeSquadOnlineHouse1: "Bravery", HypeSquadOnlineHouse2: "Brilliance", HypeSquadOnlineHouse3: "Balance", PremiumEarlySupporter: "Early Supporter", VerifiedDeveloper: "Early Verified Bot Developer", CertifiedModerator: "Moderator Alumni", ActiveDeveloper: "Active Developer", VerifiedBot: "Verified Bot" };
      const badges = (full.flags?.toArray() ?? []).map((flag) => FLAG_NAMES[flag]).filter(Boolean);
      const ageDays = Math.floor((Date.now() - full.createdTimestamp) / 86_400_000);
      const fields: Array<{ name: string; value: string; inline?: boolean }> = [
        { name: "User", value: `<@${full.id}>\n\`${full.id}\``, inline: true },
        { name: "Account created", value: `${discordTimestamp(full.createdAt, "D")}\n${discordTimestamp(full.createdAt, "R")}${ageDays < 30 ? " ⚠️ new" : ""}`, inline: true },
        { name: "Type", value: full.bot ? (full.flags?.has("VerifiedBot") ? "Verified bot" : "Bot") : full.system ? "System" : "User", inline: true },
      ];
      if (badges.length) fields.push({ name: "Badges", value: badges.join(" · "), inline: false });
      const zone = (await ctx.services.userSettings.get(full.id).catch(() => null))?.timezone;
      if (zone) fields.push({ name: "Local time", value: `${new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", weekday: "short" }).format(new Date())} · ${zone.replace(/_/g, " ")}`, inline: true });
      if (member) {
        const joinedPos = ctx.guild ? [...ctx.guild.members.cache.values()].filter((m) => (m.joinedTimestamp ?? 0) < (member!.joinedTimestamp ?? 0)).length + 1 : null;
        const roles = member.roles.cache.filter((role) => role.id !== ctx.guildId).sort((x, y) => y.position - x.position);
        const keyPerms = (["Administrator", "ManageGuild", "ManageRoles", "ManageChannels", "BanMembers", "KickMembers", "ModerateMembers", "ManageMessages", "MentionEveryone"] as const).filter((perm) => member!.permissions.has(perm));
        fields.push(
          { name: "Joined server", value: member.joinedAt ? `${discordTimestamp(member.joinedAt, "D")}\n${discordTimestamp(member.joinedAt, "R")}${joinedPos ? ` · #${joinedPos}` : ""}` : "Unknown", inline: true },
          { name: "Display name", value: `${member.displayName}${member.nickname ? " (nickname)" : ""}`, inline: true },
          { name: "Highest role", value: roles.first() ? `<@&${roles.first()!.id}>` : "None", inline: true },
        );
        if (member.premiumSince) fields.push({ name: "Boosting since", value: discordTimestamp(member.premiumSince, "R"), inline: true });
        if (member.communicationDisabledUntil && member.communicationDisabledUntil.getTime() > Date.now()) fields.push({ name: "Timed out", value: `until ${discordTimestamp(member.communicationDisabledUntil, "R")}`, inline: true });
        if (member.voice.channelId) fields.push({ name: "In voice", value: `<#${member.voice.channelId}>`, inline: true });
        if (member.pending) fields.push({ name: "Membership", value: "Hasn't passed membership screening", inline: true });
        fields.push({ name: `Roles · ${roles.size}`, value: truncate(roles.map((role) => `<@&${role.id}>`).join(" ") || "None", 1024) });
        if (keyPerms.length) fields.push({ name: "Key permissions", value: keyPerms.map((perm) => perm.replace(/([a-z])([A-Z])/g, "$1 $2")).join(", ") });
        if (ctx.guildId) {
          const [cases, warns, level] = await Promise.all([
            ctx.services.db.moderationCase.count({ where: { guildId: ctx.guildId, targetId: member.id } }).catch(() => 0),
            ctx.services.db.moderationWarning.count({ where: { guildId: ctx.guildId, userId: member.id, active: true } }).catch(() => 0),
            ctx.services.db.levelingUser.findFirst({ where: { guildId: ctx.guildId, userId: member.id } }).catch(() => null),
          ]);
          fields.push({ name: "INFERA", value: `Level **${(level as { level?: number } | null)?.level ?? 0}** · **${cases}** case${cases === 1 ? "" : "s"} · **${warns}** active warning${warns === 1 ? "" : "s"}` });
        }
      } else if (ctx.guild) {
        fields.push({ name: "Server", value: "Not a member of this server" });
      }
      const banner = full.bannerURL({ size: 1024 });
      return ctx.reply({
        embeds: [
          embed({
            title: `${full.globalName ?? full.username}${full.globalName ? ` (@${full.username})` : ""}`,
            thumbnail: (member ?? full).displayAvatarURL({ size: 256 }),
            image: banner ?? undefined,
            color: full.accentColor ?? undefined,
            fields,
          }),
        ],
        allowedMentions: { parse: [] },
      });
    },
  },
  {
    name: "avatar",
    description: "Show anyone's avatar (server or global).",
    category: "general",
    aliases: ["av", "pfp"],
    guildOnly: false,
    slash: true,
    slashOptions: [{ name: "user", description: "User whose avatar to show", type: "user", required: false }],
    async execute(ctx) {
      // Works for anyone: server members show their server avatar, others their global one.
      const member = ctx.guild && ctx.args[0] ? await ctx.resolveMember(ctx.args[0]).catch(() => null) : ctx.args[0] ? null : ctx.member;
      const user = member?.user ?? (ctx.args[0] ? await ctx.resolveUser(ctx.args[0]) : ctx.user);
      const url = member?.displayAvatarURL({ size: 1024 }) ?? user.displayAvatarURL({ size: 1024 });
      return ctx.reply({
        embeds: [
          embed({
            title: `${user.username}'s avatar`,
            description: `[Open full size](${member?.displayAvatarURL({ size: 4096 }) ?? user.displayAvatarURL({ size: 4096 })})${member && member.avatar ? ` · [Global avatar](${user.displayAvatarURL({ size: 4096 })})` : ""}`,
            image: url,
          }),
        ],
      });
    },
  },
  {
    name: "banner",
    description: "Show any user's profile banner.",
    category: "general",
    guildOnly: false,
    slash: true,
    slashOptions: [{ name: "user", description: "User whose banner to show", type: "user", required: false }],
    async execute(ctx) {
      const user = ctx.args[0] ? await ctx.resolveUser(ctx.args[0]) : ctx.user;
      const fetched = await user.fetch(true).catch(() => user);
      const url = fetched.bannerURL({ size: 1024 });
      if (!url) return ctx.error("That user has no banner.");
      return ctx.reply({ embeds: [embed({ title: `${fetched.tag}'s banner`, image: url })] });
    },
  },
  {
    name: "permissions",
    description: "Show the permissions a member holds.",
    category: "general",
    aliases: ["perms"],
    slash: true,
    slashOptions: [{ name: "member", description: "Member to inspect", type: "member", required: false }],
    async execute(ctx) {
      const member = ctx.args[0] ? await ctx.resolveMember(ctx.args[0]) : ctx.requireMember();
      const names = Object.entries(DISCORD_PERMISSION_NAMES)
        .filter(([, flag]) => member.permissions.has(flag))
        .map(([name]) => name);
      return ctx.reply({
        embeds: [
          embed({
            title: `Permissions · ${member.user.tag}`,
            description: truncate(names.join(", ") || "No permissions", 4096),
            footer: `${names.length} permissions`,
            color: BRAND_COLOR,
          }),
        ],
      });
    },
  },
];

export default general;

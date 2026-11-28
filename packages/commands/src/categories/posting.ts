import { PermissionFlagsBits } from "discord.js";
import { PermissionLevel, discordTimestamp, formatDuration, parseDuration } from "@infera/shared";
import { embed } from "../core/context";
import type { CommandDefinition } from "../core/types";

const ADMIN: { level: PermissionLevel; userPermissions: bigint[] } = { level: PermissionLevel.Admin, userPermissions: [PermissionFlagsBits.ManageMessages] };

const posting: CommandDefinition[] = [
  {
    name: "stick",
    description: "Keep a message at the bottom of this channel.",
    category: "utility",
    aliases: ["sticky", "setsticky"],
    usage: "stick <message>",
    ...ADMIN,
    slash: true,
    slashOptions: [{ name: "message", description: "The message to keep at the bottom", type: "string", required: true }],
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const content = ctx.isSlash ? ctx.args.join(" ") : ctx.rawArgs;
      if (!content.trim()) return ctx.error("Write the message to stick.");
      if (!ctx.channelId) return ctx.error("Use this in a text channel.");
      await ctx.services.posting.setSticky(guild.id, ctx.channelId, ctx.user.id, { content, style: "text" });
      await ctx.ok("Sticky message set. It moves back to the bottom a few seconds after people chat.");
      const channel = guild.channels.cache.get(ctx.channelId);
      if (channel?.isTextBased()) {
        const sticky = await ctx.services.posting.sticky(ctx.channelId);
        if (sticky) {
          const sent = await channel.send({ content: sticky.content, allowedMentions: { parse: [] } });
          await ctx.services.posting.markStickyPosted(sticky.id, sent.id);
        }
      }
      return undefined;
    },
  },
  {
    name: "unstick",
    description: "Remove this channel's sticky message.",
    category: "utility",
    aliases: ["unsticky", "removesticky"],
    usage: "unstick",
    ...ADMIN,
    slash: true,
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const removed = await ctx.services.posting.removeSticky(guild.id, ctx.channelId ?? "");
      if (!removed) return ctx.error("This channel has no sticky message.");
      if (removed.lastMessageId) {
        const channel = guild.channels.cache.get(removed.channelId);
        if (channel?.isTextBased()) await channel.messages.delete(removed.lastMessageId).catch(() => undefined);
      }
      return ctx.ok("Sticky message removed.");
    },
  },
  {
    name: "stickies",
    description: "List the sticky messages in this server.",
    category: "utility",
    aliases: ["stickylist"],
    usage: "stickies",
    level: PermissionLevel.Moderator,
    slash: true,
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const rows = await ctx.services.posting.stickies(guild.id);
      if (!rows.length) return ctx.ok("No sticky messages yet. Use `stick <message>` in a channel.");
      return ctx.reply({
        embeds: [
          embed({
            title: `Sticky messages (${rows.length})`,
            description: rows.map((row) => `<#${row.channelId}>${row.enabled ? "" : " *(paused)*"} · ${row.content.replace(/\s+/g, " ").slice(0, 80)}`).join("\n"),
          }),
        ],
      });
    },
  },
  {
    name: "timer",
    description: "Post a message in this channel on a repeating interval.",
    category: "utility",
    aliases: ["addtimer", "repeat"],
    usage: "timer <interval, e.g. 2h> <message>",
    ...ADMIN,
    slash: true,
    slashOptions: [
      { name: "interval", description: "How often, e.g. 30m, 2h, 1d (min 5m)", type: "string", required: true },
      { name: "message", description: "What to post", type: "string", required: true },
    ],
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const [intervalText, ...rest] = ctx.args;
      const ms = intervalText ? parseDuration(intervalText) : null;
      if (!ms || ms < 5 * 60_000) return ctx.error("Give an interval of at least 5 minutes, like `30m` or `2h`.");
      const content = ctx.isSlash ? rest.join(" ") : ctx.rawArgs.slice(ctx.rawArgs.indexOf(intervalText!) + intervalText!.length).trim();
      if (!content) return ctx.error("Write the message to repeat.");
      const row = await ctx.services.posting.createTimer(guild.id, ctx.user.id, {
        channelId: ctx.channelId ?? "",
        name: content.slice(0, 40),
        content,
        intervalMinutes: Math.round(ms / 60_000),
      });
      return ctx.ok(`Timer created. It posts every **${formatDuration(row.intervalMinutes * 60_000)}**, first ${discordTimestamp(row.nextRunAt, "R")}. ID: \`${row.id}\``);
    },
  },
  {
    name: "timers",
    description: "List the repeating timers in this server.",
    category: "utility",
    aliases: ["timerlist"],
    usage: "timers",
    level: PermissionLevel.Moderator,
    slash: true,
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const rows = await ctx.services.posting.timers(guild.id);
      if (!rows.length) return ctx.ok("No timers yet. Use `timer 1h <message>` in a channel.");
      return ctx.reply({
        embeds: [
          embed({
            title: `Timers (${rows.length})`,
            description: rows
              .map(
                (row) =>
                  `\`${row.id}\` · <#${row.channelId}> · every ${formatDuration(row.intervalMinutes * 60_000)} · ${row.enabled ? `next ${discordTimestamp(row.nextRunAt, "R")}` : "paused"}\n${row.content.replace(/\s+/g, " ").slice(0, 70)}`,
              )
              .join("\n\n")
              .slice(0, 4000),
          }),
        ],
      });
    },
  },
  {
    name: "timerdelete",
    description: "Delete a repeating timer.",
    category: "utility",
    aliases: ["deltimer", "removetimer"],
    usage: "timerdelete <id>",
    ...ADMIN,
    slash: true,
    slashOptions: [{ name: "id", description: "Timer ID from /timers", type: "string", required: true }],
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const removed = await ctx.services.posting.removeTimer(guild.id, ctx.args[0] ?? "");
      return removed ? ctx.ok("Timer deleted.") : ctx.error("No timer with that ID. See `timers`.");
    },
  },
  {
    name: "timerpause",
    description: "Pause or resume a repeating timer.",
    category: "utility",
    aliases: ["timertoggle"],
    usage: "timerpause <id>",
    ...ADMIN,
    slash: true,
    slashOptions: [{ name: "id", description: "Timer ID from /timers", type: "string", required: true }],
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const row = (await ctx.services.posting.timers(guild.id)).find((entry) => entry.id === ctx.args[0]);
      if (!row) return ctx.error("No timer with that ID. See `timers`.");
      await ctx.services.posting.updateTimer(guild.id, row.id, { enabled: !row.enabled });
      return ctx.ok(row.enabled ? "Timer paused." : "Timer resumed.");
    },
  },
];

export default posting;

import { PermissionFlagsBits } from "discord.js";
import { APP_IDS, APPLICATION_STATUS_LABEL, PermissionLevel, discordTimestamp } from "@infera/shared";
import { embed } from "../core/context";
import type { CommandDefinition } from "../core/types";

const applications: CommandDefinition[] = [
  {
    name: "apply",
    description: "Apply for a role or position in this server.",
    category: "community",
    aliases: ["application", "applications"],
    usage: "apply",
    slash: true,
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const forms = (await ctx.services.applications.forms(guild.id)).filter((form) => form.enabled && form.settings.questions.length);
      if (!forms.length) return ctx.error("This server has no open applications right now.");
      return ctx.reply({
        embeds: [
          embed({
            title: "Applications",
            description: forms
              .slice(0, 25)
              .map((form) => `${form.emoji ? `${form.emoji} ` : ""}**${form.name}**${form.description ? `\n${form.description.slice(0, 120)}` : ""}`)
              .join("\n\n"),
          }),
        ],
        components: [
          {
            type: 1,
            components: [
              {
                type: 3,
                custom_id: APP_IDS.pick,
                placeholder: "Choose an application",
                options: forms.slice(0, 25).map((form) => ({
                  label: form.name.slice(0, 100),
                  value: form.id,
                  description: form.description?.slice(0, 100) || undefined,
                  ...(form.emoji && !/^<|:/.test(form.emoji) ? { emoji: { name: form.emoji } } : {}),
                })),
              },
            ],
          },
        ],
        ephemeral: true,
      });
    },
  },
  {
    name: "applicationhistory",
    description: "See a member's applications in this server.",
    category: "community",
    aliases: ["apphistory", "apps"],
    usage: "applicationhistory [member]",
    level: PermissionLevel.Moderator,
    userPermissions: [PermissionFlagsBits.ManageGuild],
    slash: true,
    slashOptions: [{ name: "member", description: "Member to check", type: "user", required: false }],
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const user = ctx.args[0] ? await ctx.resolveUser(ctx.args[0]) : ctx.user;
      const [result, forms] = await Promise.all([ctx.services.applications.submissions(guild.id, { userId: user.id, pageSize: 15 }), ctx.services.applications.forms(guild.id)]);
      if (!result.items.length) return ctx.ok(`${user} hasn't applied for anything.`);
      const names = Object.fromEntries(forms.map((form) => [form.id, form.name]));
      return ctx.reply({
        embeds: [
          embed({
            title: `Applications by ${user.username}`,
            description: result.items
              .map((item) => `**#${item.number}** ${names[item.formId] ?? "Deleted form"} · ${APPLICATION_STATUS_LABEL[item.status]} · ${discordTimestamp(new Date(item.createdAt), "R")}`)
              .join("\n"),
          }),
        ],
      });
    },
  },
];

export default applications;

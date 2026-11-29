import { PermissionFlagsBits } from "discord.js";
import { PermissionLevel } from "@infera/shared";
import { embed } from "../core/context";
import type { CommandContextLike, CommandDefinition, SlashOption } from "../core/types";

/** INFERA's profile in this server only. Slash: `/profile …`. */

async function imageToDataUri(url: string): Promise<string> {
  if (!/^https:\/\/\S+$/i.test(url)) throw new Error("Give an https image link or attach an image.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error("Couldn't download that image.");
    const type = (response.headers.get("content-type") ?? "").split(";")[0]!.trim();
    if (!/^image\/(png|jpe?g|gif|webp)$/.test(type)) throw new Error("The image must be PNG, JPG, GIF or WEBP.");
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 8 * 1024 * 1024) throw new Error("The image must be under 8 MB.");
    return `data:${type};base64,${bytes.toString("base64")}`;
  } finally {
    clearTimeout(timer);
  }
}

function imageInput(ctx: CommandContextLike): string | null {
  const attachment = ctx.message?.attachments.first()?.url ?? ctx.interaction?.options.getAttachment("image")?.url;
  return attachment ?? ctx.args.find((arg) => /^https:\/\//i.test(arg)) ?? null;
}

function profileCmd(spec: { name: string; description: string; slashName: string; aliases?: string[]; usage?: string; options?: SlashOption[]; run(ctx: CommandContextLike): Promise<unknown> }): CommandDefinition {
  return {
    name: spec.name,
    description: spec.description,
    category: "configuration",
    aliases: spec.aliases,
    usage: spec.usage ?? spec.name,
    level: PermissionLevel.Admin,
    userPermissions: [PermissionFlagsBits.ManageGuild],
    slash: true,
    slashGroup: "profile",
    slashName: spec.slashName,
    slashOptions: spec.options,
    guildOnly: true,
    cooldownMs: 10_000,
    async execute(ctx) {
      try {
        return await spec.run(ctx);
      } catch (error) {
        return ctx.error(error instanceof Error ? error.message : "That didn't work.");
      }
    },
  };
}

const show = (ctx: CommandContextLike, view: Awaited<ReturnType<CommandContextLike["services"]["botProfile"]["get"]>>, title: string) =>
  ctx.reply({
    embeds: [
      embed({
        title,
        thumbnail: view.server.avatarUrl ?? view.global.avatarUrl ?? undefined,
        image: view.server.bannerUrl ?? undefined,
        description: [
          `**Name here:** ${view.server.nick ?? `${view.global.displayName} *(default)*`}`,
          `**Bio here:** ${view.server.bio ?? "*default*"}`,
          `**Avatar here:** ${view.server.avatarUrl ? "custom" : "*default*"}`,
          `**Banner here:** ${view.server.bannerUrl ? "custom" : "*default*"}`,
          "-# These only change how INFERA looks in this server. Edit with a live preview in the dashboard under Bot Profile.",
        ].join("\n"),
      }),
    ],
  });

const botProfile: CommandDefinition[] = [
  profileCmd({ name: "botprofile", description: "Show INFERA's profile in this server.", slashName: "view", run: async (ctx) => show(ctx, await ctx.services.botProfile.get(ctx.requireGuild().id), "INFERA in this server") }),
  profileCmd({ name: "botnick", description: "Set INFERA's display name in this server.", slashName: "name", usage: "botnick [name]", options: [{ name: "name", description: "Empty resets it", type: "string" }], run: async (ctx) => {
    const name = (ctx.isSlash ? ctx.args.join(" ") : ctx.rawArgs).trim();
    return show(ctx, await ctx.services.botProfile.update(ctx.requireGuild().id, ctx.user.id, { nick: name || null }), name ? "Name updated" : "Name reset");
  } }),
  profileCmd({ name: "botbio", description: "Set INFERA's bio in this server.", slashName: "bio", usage: "botbio [text]", options: [{ name: "bio", description: "Up to 190 characters, empty resets it", type: "string" }], run: async (ctx) => {
    const bio = (ctx.isSlash ? ctx.args.join(" ") : ctx.rawArgs).trim();
    return show(ctx, await ctx.services.botProfile.update(ctx.requireGuild().id, ctx.user.id, { bio: bio || null }), bio ? "Bio updated" : "Bio reset");
  } }),
  profileCmd({ name: "botavatar", description: "Set INFERA's avatar in this server (attach an image or give a link).", slashName: "avatar", usage: "botavatar <image link or attachment | reset>", options: [{ name: "link", description: "Image link (or 'reset')", type: "string" }], run: async (ctx) => {
    const reset = ctx.args[0]?.toLowerCase() === "reset";
    const source = reset ? null : imageInput(ctx);
    if (!reset && !source) throw new Error("Attach an image or give an image link (or `reset`).");
    await ctx.defer();
    const avatar = source ? await imageToDataUri(source) : null;
    return show(ctx, await ctx.services.botProfile.update(ctx.requireGuild().id, ctx.user.id, { avatar }), reset ? "Avatar reset" : "Avatar updated");
  } }),
  profileCmd({ name: "botbanner", description: "Set INFERA's profile banner in this server.", slashName: "banner", usage: "botbanner <image link or attachment | reset>", options: [{ name: "link", description: "Image link (or 'reset')", type: "string" }], run: async (ctx) => {
    const reset = ctx.args[0]?.toLowerCase() === "reset";
    const source = reset ? null : imageInput(ctx);
    if (!reset && !source) throw new Error("Attach an image or give an image link (or `reset`).");
    await ctx.defer();
    const banner = source ? await imageToDataUri(source) : null;
    return show(ctx, await ctx.services.botProfile.update(ctx.requireGuild().id, ctx.user.id, { banner }), reset ? "Banner reset" : "Banner updated");
  } }),
  profileCmd({ name: "botprofilereset", description: "Reset INFERA's name, bio, avatar and banner in this server.", slashName: "reset", run: async (ctx) => show(ctx, await ctx.services.botProfile.reset(ctx.requireGuild().id, ctx.user.id), "Profile reset to default") }),
];

export default botProfile;

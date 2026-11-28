import { INFERA_NAME, INFERA_WEBSITE } from "@infera/shared";
import { EmbedBuilder } from "discord.js";
import { registry } from "./core/registry";

const CATEGORY_META: Record<string, { label: string; emoji: string; blurb: string }> = {
  general: { label: "General", emoji: "🏠", blurb: "Everyday commands and info" },
  moderation: { label: "Moderation", emoji: "🛡️", blurb: "Ban, kick, timeout, purge" },
  cases: { label: "Cases", emoji: "📁", blurb: "Moderation history" },
  automod: { label: "AutoMod", emoji: "🤖", blurb: "Automatic filters" },
  security: { label: "Security", emoji: "🔒", blurb: "Anti-nuke, anti-raid, lockdown" },
  configuration: { label: "Configuration", emoji: "⚙️", blurb: "Server settings" },
  roles: { label: "Roles", emoji: "🎭", blurb: "Role tools" },
  leveling: { label: "Leveling", emoji: "📈", blurb: "XP, ranks, rewards" },
  economy: { label: "Economy", emoji: "💰", blurb: "Coins, shop, daily" },
  economy_games: { label: "Casino", emoji: "🎰", blurb: "Economy games" },
  giveaways: { label: "Giveaways", emoji: "🎉", blurb: "Run giveaways" },
  tickets: { label: "Tickets", emoji: "🎫", blurb: "Support tickets" },
  community: { label: "Community", emoji: "💬", blurb: "Suggestions, confessions, more" },
  fun: { label: "Fun", emoji: "🎮", blurb: "Games and silly stuff" },
  image: { label: "Images", emoji: "🖼️", blurb: "Image commands" },
  games: { label: "Games", emoji: "🕹️", blurb: "Mini games" },
  roblox: { label: "Roblox", emoji: "🧱", blurb: "Roblox lookups" },
  discord: { label: "Discord", emoji: "🔎", blurb: "Discord lookups" },
  utility: { label: "Utility", emoji: "🧰", blurb: "Handy tools" },
  voice: { label: "Voice", emoji: "🔊", blurb: "Voice channels" },
  social: { label: "Socials", emoji: "📣", blurb: "Social feeds" },
  customization: { label: "Customization", emoji: "🎨", blurb: "Personalise INFERA" },
  music: { label: "Music", emoji: "🎵", blurb: "Music player" },
  profile: { label: "Profile", emoji: "👤", blurb: "Your profile" },
};

function visibleCategories(): Array<[string, number]> {
  return Object.entries(registry.byCategory())
    .filter(([category]) => category !== "owner")
    .map(([category, commands]) => [category, commands.length] as [string, number])
    .sort((a, b) => (CATEGORY_META[a[0]]?.label ?? a[0]).localeCompare(CATEGORY_META[b[0]]?.label ?? b[0]));
}

function menu(userId: string, selected: string) {
  const options = [
    { label: "Home", value: "home", description: "Back to the overview", emoji: { name: "🧭" }, default: selected === "home" },
    ...visibleCategories()
      .slice(0, 24)
      .map(([category, count]) => ({
        label: CATEGORY_META[category]?.label ?? category,
        value: category,
        description: `${CATEGORY_META[category]?.blurb ?? "Commands"} · ${count}`,
        emoji: { name: CATEGORY_META[category]?.emoji ?? "📂" },
        default: selected === category,
      })),
  ];
  return [{ type: 1, components: [{ type: 3, custom_id: `help:${userId}`, placeholder: "Select a category", options }] }];
}

/** The help overview: real counts, category menu. */
export function helpHome(options: { prefix: string; userId: string; avatarUrl?: string | null; botName?: string }) {
  const categories = visibleCategories();
  const embed = new EmbedBuilder()
    .setColor(0x3b82f6)
    .setAuthor({ name: `${options.botName ?? INFERA_NAME} help`, ...(options.avatarUrl ? { iconURL: options.avatarUrl } : {}) })
    .setTitle(`${INFERA_NAME} — one bot for your whole server`)
    .setDescription(
      [
        "Moderation, security, tickets, leveling, economy and more, all configurable from the dashboard.",
        "",
        `**\`>_\` Prefix** \`${options.prefix}\``,
        `**\`{ }\` Commands** \`${registry.count()}\``,
        `**\`▦\` Categories** \`${categories.length}\``,
        "",
        `📖 Use \`${options.prefix}help <command>\` for details on a command.`,
        `🌐 Dashboard: ${INFERA_WEBSITE}/dashboard`,
      ].join("\n"),
    );
  if (options.avatarUrl) embed.setThumbnail(options.avatarUrl);
  return { embeds: [embed], components: menu(options.userId, "home") };
}

/** One category page. */
export function helpCategory(options: { prefix: string; userId: string; category: string; avatarUrl?: string | null }) {
  const commands = (registry.byCategory()[options.category] ?? []).slice().sort((a, b) => a.name.localeCompare(b.name));
  const meta = CATEGORY_META[options.category];
  const lines: string[] = [];
  let length = 0;
  for (const command of commands) {
    const line = `\`${options.prefix}${command.name}\` — ${command.description}`;
    if (length + line.length > 3800) {
      lines.push(`…and ${commands.length - lines.length} more. Use \`${options.prefix}help <command>\`.`);
      break;
    }
    lines.push(line);
    length += line.length + 1;
  }
  const embed = new EmbedBuilder()
    .setColor(0x3b82f6)
    .setTitle(`${meta?.emoji ?? "📂"} ${meta?.label ?? options.category} · ${commands.length} commands`)
    .setDescription(lines.join("\n") || "No commands in this category.")
    .setFooter({ text: `Use ${options.prefix}help <command> for details` });
  if (options.avatarUrl) embed.setThumbnail(options.avatarUrl);
  return { embeds: [embed], components: menu(options.userId, options.category) };
}

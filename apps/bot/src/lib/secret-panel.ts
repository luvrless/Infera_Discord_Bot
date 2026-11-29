import { createHash } from "node:crypto";
import {
  LabelBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  version as djsVersion,
  type ButtonInteraction,
  type Interaction,
  type Message,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import { IS_COMPONENTS_V2, createLogger, effectivePresence, isOperator, presenceExpiry } from "@infera/shared";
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
const SNOWFLAKE = /^\d{17,20}$/;

type Page = "home" | "website" | "bot" | "servers" | "users" | "actions" | "activity" | "system";
const PAGES: Array<{ id: Page; label: string; emoji: string; description: string }> = [
  { id: "home", label: "Overview", emoji: "🏠", description: "Status at a glance" },
  { id: "website", label: "Website", emoji: "🌐", description: "Availability, banner, read-only" },
  { id: "bot", label: "Bot", emoji: "🤖", description: "Maintenance, status, new servers" },
  { id: "servers", label: "Servers", emoji: "🗄️", description: "Browse, inspect, freeze, leave" },
  { id: "users", label: "Users", emoji: "👥", description: "Look up, ban and unban" },
  { id: "actions", label: "All actions", emoji: "🗂️", description: "Every operator action" },
  { id: "activity", label: "Activity", emoji: "📜", description: "Latest operator audit log" },
  { id: "system", label: "System", emoji: "⚙️", description: "Process, memory, caches" },
];

/** Which page each panel message shows, so actions re-render the same page. */
const pageOf = new Map<string, Page | `guild:${string}` | `user:${string}`>();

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
    const sent = await message.author.send((await render(client, "home")) as never);
    pageOf.set(sent.id, "home");
    await client.services.platform.audit(message.author.id, "discord_panel.open", message.guildId ?? null).catch(() => undefined);
  } catch (error) {
    log.warn({ err: error }, "couldn't DM the operator panel");
  }
  return true;
}

/* ------------------------------------------------------------- building */

type C = Record<string, unknown>;
const text = (content: string): C => ({ type: 10, content: content.slice(0, 2000) });
const sep = (divider = true, large = false): C => ({ type: 14, divider, spacing: large ? 2 : 1 });
const row = (...components: C[]): C => ({ type: 1, components });
const button = (id: string, label: string, style: 1 | 2 | 3 | 4 = 2, emoji?: string, disabled = false): C => ({ type: 2, style, label, custom_id: `${ID}:${id}`, ...(emoji ? { emoji: { name: emoji } } : {}), disabled });
const link = (url: string, label: string, emoji?: string): C => ({ type: 2, style: 5, label, url, ...(emoji ? { emoji: { name: emoji } } : {}) });
const section = (lines: string[], accessory: C): C => ({ type: 9, components: lines.slice(0, 3).map(text), accessory });
const container = (accent: number, components: C[]): C => ({ type: 17, accent_color: accent, components });
const thumb = (url: string): C => ({ type: 11, media: { url } });
const ts = (date: Date | number | string | null | undefined, style = "R") => (date ? `<t:${Math.floor(new Date(date).getTime() / 1000)}:${style}>` : "never");
const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;
function duration(ms: number) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return [d ? `${d}d` : "", h ? `${h}h` : "", `${m}m`].filter(Boolean).join(" ");
}

const BLUE = 0x3b82f6;
const RED = 0xef4444;
const AMBER = 0xf59e0b;
const GREEN = 0x22c55e;

function navRow(current: string): C {
  return row({
    type: 3,
    custom_id: `${ID}:nav`,
    placeholder: "Go to…",
    options: PAGES.map((page) => ({ label: page.label, value: page.id, description: page.description, emoji: { name: page.emoji }, default: page.id === current })),
  });
}

function header(client: InferaClient, title: string, subtitle: string, notice?: string): C[] {
  const avatar = client.user?.displayAvatarURL({ size: 128 });
  const head = [`## ${title}`, `-# ${subtitle}`];
  return [avatar ? section(head, thumb(avatar)) : text(head.join("\n")), ...(notice ? [sep(false), text(`> ${notice}`)] : []), sep()];
}

async function render(client: InferaClient, page: string, notice?: string): Promise<{ flags: number; components: C[] }> {
  const platform = client.services.platform;
  const [site, state] = await Promise.all([platform.site(), platform.state()]);
  const guilds = [...client.guilds.cache.values()];
  const members = guilds.reduce((sum, guild) => sum + (guild.memberCount || 0), 0);
  const alert = site.disabled ? RED : state.maintenance.enabled ? AMBER : BLUE;
  const body: C[] = [];
  const panel = (accent: number, title: string, subtitle: string, inner: C[]) => body.push(container(accent, [...header(client, title, subtitle, notice), ...inner]));

  if (page === "home") {
    const presence = effectivePresence(state.presence);
    panel(alert, "INFERA Control", "Private operator panel · only works for you", [
      text(
        [
          `🌐 **Website** — ${site.disabled ? `🔴 Unavailable ${ts(site.since)}` : "🟢 Online"}`,
          `🛠️ **Bot maintenance** — ${state.maintenance.enabled ? "🟠 On" : "🟢 Off"}`,
          `🔒 **Dashboard** — ${state.readOnly ? "🟠 Read-only" : "🟢 Editable"}`,
          `🚪 **New servers** — ${state.allowNewServers ? "🟢 Allowed" : "🟠 Blocked"}`,
          `💬 **Status** — ${presence.activity === "none" || !presence.text ? "No activity" : `${presence.activity} ${presence.text}`}`,
        ].join("\n"),
      ),
      sep(),
      text(
        [
          `**${guilds.length.toLocaleString()}** servers · **${members.toLocaleString()}** members`,
          `**${Math.round(client.ws.ping)} ms** ping · up **${duration(client.uptime ?? 0)}** · **${mb(process.memoryUsage().rss)}** memory`,
        ].join("\n"),
      ),
      sep(false),
      row(
        button(`site`, site.disabled ? "Website on" : "Website off", site.disabled ? 3 : 4, site.disabled ? "🟢" : "🔴"),
        button(`maint`, state.maintenance.enabled ? "End maintenance" : "Maintenance", state.maintenance.enabled ? 3 : 2, "🛠️"),
        button(`go:actions`, "All actions", 1, "🗂️"),
        button(`refresh`, "Refresh", 2, "🔄"),
      ),
    ]);
  } else if (page === "website") {
    panel(site.disabled ? RED : BLUE, "🌐 Website", "infera.wtf and the dashboard", [
      section([`**Availability**`, site.disabled ? `🔴 Unavailable since ${ts(site.since)}. Visitors see the offline page; you can still get in.` : "🟢 Online for everyone."], button("site", site.disabled ? "Turn on" : "Turn off", site.disabled ? 3 : 4)),
      section([`**Offline message**`, `> ${site.message.slice(0, 300)}`], button("sitemsg", "Edit", 2, "✏️")),
      sep(),
      section([`**Dashboard read-only**`, state.readOnly ? "🟠 Only you can change settings." : "🟢 Server admins can change settings."], button("readonly", state.readOnly ? "Make editable" : "Make read-only", 2, "🔒")),
      section([`**Dashboard banner**`, state.dashboardBanner.text ? `> ${state.dashboardBanner.text.slice(0, 200)} (${state.dashboardBanner.tone})` : "No banner shown."], button("banner", state.dashboardBanner.text ? "Edit" : "Add", 2, "📣")),
      row(link("https://infera.wtf", "Open site", "🔗"), link("https://infera.wtf/dashboard/operator", "Web operator panel", "👑")),
    ]);
  } else if (page === "bot") {
    const presence = effectivePresence(state.presence);
    panel(state.maintenance.enabled ? AMBER : BLUE, "🤖 Bot", "Commands, status and growth", [
      section([`**Maintenance**`, state.maintenance.enabled ? `🟠 On: “${state.maintenance.message.slice(0, 150)}”` : "🟢 Off. Commands run normally."], button("maint", state.maintenance.enabled ? "End" : "Start", state.maintenance.enabled ? 3 : 2, "🛠️")),
      section([`**New servers**`, state.allowNewServers ? "🟢 Anyone can add INFERA." : "🟠 INFERA leaves new servers right away."], button("newservers", state.allowNewServers ? "Block" : "Allow", 2, "🚪")),
      section(
        [`**Status**`, presence.activity === "none" || !presence.text ? `${presence.status} · no activity` : `${presence.status} · ${presence.activity} ${presence.text}${state.presence.expiresAt ? ` · clears ${ts(state.presence.expiresAt)}` : ""}`],
        button("presence", "Change", 2, "💬"),
      ),
      section([`**Disabled commands**`, state.disabledCommands.length ? state.disabledCommands.slice(0, 20).map((c) => `\`${c}\``).join(" ") : "None. Manage them in All actions."], button("go:actions", "Manage", 2, "🗂️")),
    ]);
  } else if (page === "servers") {
    const top = [...guilds].sort((a, b) => (b.memberCount || 0) - (a.memberCount || 0));
    const frozen = new Set(await platform.listIds("frozen"));
    panel(BLUE, "🗄️ Servers", `${guilds.length} servers · ${members.toLocaleString()} members`, [
      text(top.slice(0, 10).map((g, i) => `\`${String(i + 1).padStart(2, "0")}\` **${g.name.slice(0, 40)}**${frozen.has(g.id) ? " 🧊" : ""} · ${g.memberCount.toLocaleString()} · \`${g.id}\``).join("\n") || "INFERA isn't in any servers."),
      ...(top.length
        ? [
            row({
              type: 3,
              custom_id: `${ID}:guild`,
              placeholder: "Inspect a server…",
              options: top.slice(0, 25).map((g) => ({ label: g.name.slice(0, 100), value: g.id, description: `${g.memberCount.toLocaleString()} members · ${g.id}`, emoji: { name: frozen.has(g.id) ? "🧊" : "🗄️" } })),
            }),
          ]
        : []),
      row(button("freeze", "Freeze by ID", 2, "🧊"), button("leave", "Leave by ID", 4, "👋")),
    ]);
  } else if (page.startsWith("guild:")) {
    const guild = client.guilds.cache.get(page.slice(6));
    if (!guild) return render(client, "servers", "INFERA isn't in that server anymore.");
    const owner = await guild.fetchOwner().catch(() => null);
    const isFrozen = await platform.isBlacklisted("frozen", guild.id);
    const icon = guild.iconURL({ size: 256 });
    const inner: C[] = [
      icon ? section([`## ${guild.name}`, `-# \`${guild.id}\``], thumb(icon)) : text(`## ${guild.name}\n-# \`${guild.id}\``),
      ...(notice ? [text(`> ${notice}`)] : []),
      sep(),
      text(
        [
          `👑 **Owner** — ${owner ? `${owner.user.tag} (\`${owner.id}\`)` : "unknown"}`,
          `👥 **Members** — ${guild.memberCount.toLocaleString()}`,
          `💬 **Channels** — ${guild.channels.cache.size} · 🎭 **Roles** — ${guild.roles.cache.size}`,
          `🚀 **Boosts** — ${guild.premiumSubscriptionCount ?? 0} (tier ${guild.premiumTier})`,
          `📅 **Created** — ${ts(guild.createdAt, "D")} · 📥 **INFERA joined** — ${ts(guild.joinedAt)}`,
          `🧊 **Frozen** — ${isFrozen ? "yes" : "no"}`,
        ].join("\n"),
      ),
      sep(false),
      row(button(`gfreeze:${guild.id}`, isFrozen ? "Unfreeze" : "Freeze", isFrozen ? 3 : 2, "🧊"), button(`gleave:${guild.id}`, "Leave", 4, "👋"), button("go:servers", "Back", 2, "↩️")),
    ];
    body.push(container(isFrozen ? AMBER : BLUE, inner));
  } else if (page === "users") {
    const [banned, dashboardBanned, users] = await Promise.all([platform.listIds("user"), platform.listIds("dashboard"), client.services.db.user.count().catch(() => 0)]);
    panel(BLUE, "👥 Users", `${users.toLocaleString()} dashboard accounts`, [
      text([`⛔ **Banned from the bot** — ${banned.length}`, `🌐 **Banned from the website** — ${dashboardBanned.length}`].join("\n")),
      sep(),
      section([`**Look up a user**`, "Account, bans and servers they own with INFERA."], button("lookup", "Look up", 1, "🔎")),
      section([`**Ban or unban**`, "Toggles the bot and website ban together."], button("ban", "Ban / unban", 4, "⛔")),
    ]);
  } else if (page.startsWith("user:")) {
    const userId = page.slice(5);
    const user = await client.users.fetch(userId).catch(() => null);
    if (!user) return render(client, "users", "No Discord user with that ID.");
    const [botBan, webBan, account] = await Promise.all([platform.isBlacklisted("user", userId), platform.isBlacklisted("dashboard", userId), client.services.db.user.findUnique({ where: { id: userId } }).catch(() => null)]);
    const owned = [...client.guilds.cache.values()].filter((g) => g.ownerId === userId);
    body.push(
      container(botBan || webBan ? RED : BLUE, [
        section([`## ${user.globalName ?? user.username}`, `-# @${user.username} · \`${user.id}\`${user.bot ? " · bot" : ""}`], thumb(user.displayAvatarURL({ size: 256 }))),
        ...(notice ? [text(`> ${notice}`)] : []),
        sep(),
        text(
          [
            `📅 **Account created** — ${ts(user.createdAt, "D")}`,
            `🌐 **Dashboard account** — ${account ? `yes, since ${ts(account.createdAt, "D")}` : "never signed in"}`,
            `⛔ **Bot ban** — ${botBan ? "yes" : "no"} · **Website ban** — ${webBan ? "yes" : "no"}`,
            `👑 **Owns** — ${owned.length ? owned.slice(0, 8).map((g) => `${g.name} (${g.memberCount})`).join(", ") : "no servers with INFERA"}`,
          ].join("\n"),
        ),
        sep(false),
        row(button(`uban:${userId}`, botBan || webBan ? "Unban" : "Ban", botBan || webBan ? 3 : 4, "⛔", isOperator(userId)), button("go:users", "Back", 2, "↩️")),
      ]),
    );
  } else if (page === "actions") {
    panel(BLUE, "🗂️ All actions", "The same 127 actions as the website operator panel", [
      text("Open the action browser to pick a category, then an action. Risky actions ask for confirmation; the most dangerous need the action ID typed out. Everything is written to the audit log."),
      row(button("all", "Open action browser", 1, "🗂️")),
    ]);
  } else if (page === "activity") {
    const rows = await client.services.db.operatorAudit.findMany({ orderBy: { createdAt: "desc" }, take: 15 }).catch(() => []);
    panel(BLUE, "📜 Activity", "Latest operator audit log", [
      text(rows.length ? rows.map((r) => `${ts(r.createdAt)} · \`${r.action}\`${r.targetId ? ` · \`${r.targetId}\`` : ""}${r.ip === "discord-panel" ? " · via Discord" : ""}`).join("\n") : "Nothing logged yet."),
    ]);
  } else if (page === "system") {
    const memory = process.memoryUsage();
    panel(BLUE, "⚙️ System", "The bot process", [
      text(
        [
          `⏱️ **Uptime** — bot ${duration(client.uptime ?? 0)} · process ${duration(process.uptime() * 1000)}`,
          `📶 **Gateway ping** — ${Math.round(client.ws.ping)} ms · shards ${client.ws.shards.size}`,
          `🧠 **Memory** — ${mb(memory.rss)} RSS · ${mb(memory.heapUsed)} / ${mb(memory.heapTotal)} heap`,
          `🗃️ **Cache** — ${client.guilds.cache.size} servers · ${client.channels.cache.size} channels · ${client.users.cache.size} users`,
          `🧩 **Runtime** — Node ${process.version} · discord.js ${djsVersion}`,
        ].join("\n"),
      ),
      sep(),
      section(["**Clear caches**", "Config, permissions and platform caches are rebuilt on next use."], button("cache", "Clear", 2, "🧹")),
    ]);
  } else {
    return render(client, "home", notice);
  }

  const current = page.startsWith("guild:") ? "servers" : page.startsWith("user:") ? "users" : page;
  body.push(navRow(current));
  return { flags: IS_COMPONENTS_V2, components: body };
}

/* ------------------------------------------------------------- handling */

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

export async function handleSecretPanelInteraction(client: InferaClient, interaction: Interaction): Promise<boolean> {
  if (!(interaction.isButton() || interaction.isModalSubmit() || interaction.isStringSelectMenu()) || !interaction.customId.startsWith(`${ID}:`)) return false;
  if (!isOperator(interaction.user.id)) {
    await interaction.reply({ content: "This interaction isn't available.", ephemeral: true }).catch(() => undefined);
    return true;
  }
  const actor = interaction.user.id;
  try {
    if (interaction.isButton()) await onButton(client, interaction, actor);
    else if (interaction.isModalSubmit()) await onModal(client, interaction, actor);
    else if (interaction.isStringSelectMenu()) {
      if (interaction.customId === `${ID}:cat` || interaction.customId === `${ID}:act`) await onActionSelect(interaction);
      else if (interaction.customId === `${ID}:nav`) await show(client, interaction, interaction.values[0] ?? "home");
      else if (interaction.customId === `${ID}:guild`) await show(client, interaction, `guild:${interaction.values[0]}`);
    }
  } catch (error) {
    log.warn({ err: error, customId: interaction.customId }, "operator panel action failed");
    const content = `Failed: ${error instanceof Error ? error.message : "unknown error"}`;
    if (interaction.isRepliable()) {
      if (interaction.replied || interaction.deferred) await interaction.followUp({ content, ephemeral: true }).catch(() => undefined);
      else await interaction.reply({ content, ephemeral: true }).catch(() => undefined);
    }
  }
  return true;
}

/** Re-render the panel in place (or post a fresh one if the old message can't become a V2 panel). */
async function show(client: InferaClient, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction, page: string, notice?: string) {
  const body = await render(client, page, notice);
  const messageId = interaction.message?.id;
  try {
    if (interaction.isModalSubmit()) {
      if (!interaction.isFromMessage()) throw new Error("not from a message");
      await interaction.update(body as never);
    } else await interaction.update(body as never);
    if (messageId) pageOf.set(messageId, page as Page);
  } catch {
    // Older embed panels can't be turned into a V2 panel: send a new one.
    const sent = interaction.replied || interaction.deferred ? await interaction.followUp(body as never) : await interaction.reply(body as never).then(() => interaction.fetchReply());
    pageOf.set(sent.id, page as Page);
  }
}

const currentPage = (interaction: ButtonInteraction | ModalSubmitInteraction) => (interaction.message ? pageOf.get(interaction.message.id) : undefined) ?? "home";

async function onButton(client: InferaClient, interaction: ButtonInteraction, actor: string) {
  const [, action, arg] = interaction.customId.split(":");
  const platform = client.services.platform;
  const here = currentPage(interaction);
  switch (action) {
    case "go":
      return show(client, interaction, arg ?? "home");
    case "refresh":
      return show(client, interaction, here, "Refreshed.");
    case "site": {
      const site = await platform.site();
      const next = await platform.setSite({ disabled: !site.disabled }, actor);
      return show(client, interaction, here, next.disabled ? "Website is now unavailable to everyone but you." : "Website is back online.");
    }
    case "sitemsg": {
      const site = await platform.site();
      return interaction.showModal(modal("sitemsg", "Website offline message", [{ id: "message", label: "Message shown while offline", value: site.message, long: true, max: 300 }]));
    }
    case "banner": {
      const state = await platform.state();
      return interaction.showModal(
        modal("banner", "Dashboard banner", [
          { id: "text", label: "Banner text (empty hides it)", value: state.dashboardBanner.text, long: true, required: false, max: 300 },
          { id: "tone", label: "Tone: info, warning or danger", value: state.dashboardBanner.tone, max: 7 },
        ]),
      );
    }
    case "maint": {
      const state = await platform.state();
      await platform.setState({ maintenance: { ...state.maintenance, enabled: !state.maintenance.enabled, until: null } }, actor);
      return show(client, interaction, here, state.maintenance.enabled ? "Bot maintenance ended." : "Bot maintenance is on: commands answer with the maintenance message.");
    }
    case "readonly": {
      const state = await platform.state();
      await platform.setState({ readOnly: !state.readOnly }, actor);
      return show(client, interaction, here, state.readOnly ? "Dashboard is editable again." : "Dashboard is read-only for everyone but you.");
    }
    case "newservers": {
      const state = await platform.state();
      await platform.setState({ allowNewServers: !state.allowNewServers }, actor);
      return show(client, interaction, here, state.allowNewServers ? "INFERA now leaves new servers right away." : "New servers can add INFERA again.");
    }
    case "presence": {
      const state = await platform.state();
      return interaction.showModal(
        modal("presence", "Bot status", [
          { id: "status", label: "Status: online, idle, dnd or invisible", value: state.presence.status, max: 10 },
          { id: "activity", label: "Type: none, playing, watching, listening, competing, custom", value: state.presence.activity, max: 12 },
          { id: "text", label: "Text (empty = no activity)", value: state.presence.text, required: false, max: 120 },
          { id: "clear", label: "Clear after: never, 30m, 1h, 4h, today, 1w", value: "never", max: 6 },
        ]),
      );
    }
    case "freeze":
      return interaction.showModal(modal("freeze", "Freeze or unfreeze a server", [{ id: "guild", label: "Server ID", placeholder: "Toggles: frozen servers get unfrozen", max: 20 }, { id: "reason", label: "Reason", required: false, max: 200 }]));
    case "leave":
      return interaction.showModal(modal("leave", "Make INFERA leave a server", [{ id: "guild", label: "Server ID", max: 20 }, { id: "confirm", label: "Type LEAVE to confirm", max: 5 }]));
    case "gfreeze": {
      const guildId = arg ?? "";
      if (await platform.isBlacklisted("frozen", guildId)) {
        await platform.removeByTarget("frozen", guildId);
        await platform.audit(actor, "discord_panel.unfreeze", guildId);
        return show(client, interaction, `guild:${guildId}`, "Server unfrozen.");
      }
      await platform.addBlacklist("frozen", guildId, null, actor);
      return show(client, interaction, `guild:${guildId}`, "Server frozen: INFERA ignores it until unfrozen.");
    }
    case "gleave":
      return interaction.showModal(modal(`gleave:${arg}`, "Leave this server?", [{ id: "confirm", label: "Type LEAVE to confirm", max: 5 }]));
    case "ban":
      return interaction.showModal(modal("ban", "Ban or unban a user from INFERA", [{ id: "user", label: "User ID (toggles bot + website ban)", max: 20 }, { id: "reason", label: "Reason", required: false, max: 200 }]));
    case "uban":
      return interaction.showModal(modal(`uban:${arg}`, "Ban or unban this user", [{ id: "reason", label: "Reason (for bans)", required: false, max: 200 }]));
    case "lookup":
      return interaction.showModal(modal("lookup", "Look up a user", [{ id: "user", label: "User ID", max: 20 }]));
    case "all":
      return openAllActions(interaction);
    case "cache":
      await platform.clearCaches();
      return show(client, interaction, here, "Caches cleared.");
    default:
      return interaction.reply({ content: "Unknown action.", ephemeral: true });
  }
}

async function toggleBan(client: InferaClient, actor: string, userId: string, reason: string | null): Promise<string> {
  const platform = client.services.platform;
  if (isOperator(userId)) return "You can't ban yourself.";
  if ((await platform.isBlacklisted("user", userId)) || (await platform.isBlacklisted("dashboard", userId))) {
    await platform.removeByTarget("user", userId);
    await platform.removeByTarget("dashboard", userId);
    await platform.audit(actor, "discord_panel.unban", userId);
    return "User unbanned from INFERA.";
  }
  await platform.addBlacklist("user", userId, reason, actor);
  await platform.addBlacklist("dashboard", userId, reason, actor);
  return "User banned from the bot and the website.";
}

async function onModal(client: InferaClient, interaction: ModalSubmitInteraction, actor: string) {
  const [, , action, arg] = interaction.customId.split(":");
  if (action === "run") return onActionModal(interaction, interaction.customId.split(":").slice(3).join(":"));
  const platform = client.services.platform;
  const here = currentPage(interaction);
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
      return show(client, interaction, here, "Offline message saved.");
    case "banner": {
      const tone = field("tone").toLowerCase();
      await platform.setState({ dashboardBanner: { text: field("text"), tone: (["info", "warning", "danger"].includes(tone) ? tone : "info") as "info" } }, actor);
      return show(client, interaction, here, field("text") ? "Dashboard banner saved." : "Dashboard banner hidden.");
    }
    case "presence": {
      const textValue = field("text");
      const activity = textValue ? field("activity").toLowerCase() : "none";
      await platform.setState({ presence: { status: field("status").toLowerCase() as never, activity: activity as never, text: textValue, expiresAt: presenceExpiry(field("clear").toLowerCase() || "never") } }, actor);
      await presenceController.apply();
      const state = await platform.state();
      return show(client, interaction, here, state.presence.expiresAt ? `Bot status updated. It clears ${ts(state.presence.expiresAt)}.` : "Bot status updated.");
    }
    case "freeze": {
      const guildId = field("guild");
      if (!SNOWFLAKE.test(guildId)) return interaction.reply({ content: "That isn't a server ID.", ephemeral: true });
      if (await platform.isBlacklisted("frozen", guildId)) {
        await platform.removeByTarget("frozen", guildId);
        await platform.audit(actor, "discord_panel.unfreeze", guildId);
        return show(client, interaction, here, `Server ${guildId} unfrozen.`);
      }
      await platform.addBlacklist("frozen", guildId, field("reason") || null, actor);
      return show(client, interaction, here, `Server ${guildId} frozen: INFERA ignores it until unfrozen.`);
    }
    case "leave":
    case "gleave": {
      const guildId = action === "gleave" ? arg ?? "" : field("guild");
      if (field("confirm") !== "LEAVE") return interaction.reply({ content: "Not confirmed. Type LEAVE exactly.", ephemeral: true });
      const guild = client.guilds.cache.get(guildId);
      if (!guild) return interaction.reply({ content: "INFERA isn't in that server.", ephemeral: true });
      await guild.leave();
      await platform.audit(actor, "discord_panel.leave", guildId);
      return show(client, interaction, "servers", `Left ${guild.name}.`);
    }
    case "ban": {
      const userId = field("user");
      if (!SNOWFLAKE.test(userId)) return interaction.reply({ content: "That isn't a user ID.", ephemeral: true });
      return show(client, interaction, here, await toggleBan(client, actor, userId, field("reason") || null));
    }
    case "uban":
      return show(client, interaction, `user:${arg}`, await toggleBan(client, actor, arg ?? "", field("reason") || null));
    case "lookup": {
      const userId = field("user");
      if (!SNOWFLAKE.test(userId)) return interaction.reply({ content: "That isn't a user ID.", ephemeral: true });
      return show(client, interaction, `user:${userId}`);
    }
    default:
      return interaction.reply({ content: "Unknown action.", ephemeral: true });
  }
}

void GREEN;
export const renderPanelForTest = render;

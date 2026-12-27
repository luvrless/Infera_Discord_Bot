import { ApplicationIntegrationType, InteractionContextType, SlashCommandBuilder, SlashCommandSubcommandBuilder } from "discord.js";
import { InferaError, PermissionLevel } from "@infera/shared";
import type { CommandCategory, CommandDefinition, SlashOption } from "./types";

export interface CommandManifestEntry {
  name: string;
  description: string;
  category: CommandCategory;
  aliases: string[];
  usage: string | null;
  examples: string[];
  level: PermissionLevel;
  cooldownMs: number;
  guildOnly: boolean;
  ownerOnly: boolean;
  slash: boolean;
  slashPath: string | null;
  module: string | null;
}

/** Options work the same on commands and subcommands. */
function addOption(target: SlashCommandBuilder | SlashCommandSubcommandBuilder, option: SlashOption): void {
  const builder = target as SlashCommandSubcommandBuilder;
  switch (option.type) {
    case "string": {
      const adder = builder.addStringOption((opt) => {
        const base = opt.setName(option.name).setDescription(option.description).setRequired(option.required ?? false);
        return option.choices
          ? base.addChoices(...(option.choices as Array<{ name: string; value: string }>))
          : base.setMaxLength(2000);
      });
      void adder;
      break;
    }
    case "integer": {
      builder.addIntegerOption((opt) => {
        let base = opt.setName(option.name).setDescription(option.description).setRequired(option.required ?? false);
        if (option.min !== undefined) base = base.setMinValue(option.min);
        if (option.max !== undefined) base = base.setMaxValue(option.max);
        return base;
      });
      break;
    }
    case "number":
      builder.addNumberOption((opt) =>
        opt.setName(option.name).setDescription(option.description).setRequired(option.required ?? false),
      );
      break;
    case "boolean":
      builder.addBooleanOption((opt) =>
        opt.setName(option.name).setDescription(option.description).setRequired(option.required ?? false),
      );
      break;
    case "user":
      builder.addUserOption((opt) =>
        opt.setName(option.name).setDescription(option.description).setRequired(option.required ?? false),
      );
      break;
    case "member":
      builder.addUserOption((opt) =>
        opt.setName(option.name).setDescription(option.description).setRequired(option.required ?? false),
      );
      break;
    case "channel":
      builder.addChannelOption((opt) =>
        opt.setName(option.name).setDescription(option.description).setRequired(option.required ?? false),
      );
      break;
    case "role":
      builder.addRoleOption((opt) =>
        opt.setName(option.name).setDescription(option.description).setRequired(option.required ?? false),
      );
      break;
    default:
      break;
  }
}

/** Descriptions for slash groups (`/<group> <subcommand>`). */
export const SLASH_GROUPS: Record<string, string> = {
  text: "Text tools: reverse, mock, count words and more",
  fonts: "Fancy unicode fonts and styles",
  encode: "Encode, decode, hash and cipher text",
  math: "Math and number tools",
  convert: "Convert units, temperatures, sizes and more",
  xp: "Manage leveling XP",
  action: "Roleplay actions: hug, pat, slap and more",
  badword: "Manage the blocked words list",
  roblox: "Roblox lookups",
  timer: "Repeating messages in a channel",
  levelreward: "Roles given at levels",
  info: "Server, channel, role and emoji information",
  tools: "Handy utilities",
  game: "Mini games",
  fun: "Fun and random",
  mod: "Extra moderation tools",
  channel: "Channel management",
  role: "Role management",
  profile: "INFERA's profile in this server",
  voice: "Join-to-create voice channels",
};

export interface SlashGroup {
  kind: "group";
  name: string;
  description: string;
  members: CommandDefinition[];
}

export type SlashEntry = CommandDefinition | SlashGroup;

const isGroup = (entry: SlashEntry): entry is SlashGroup => (entry as SlashGroup).kind === "group";

function buildGroupData(group: SlashGroup): ReturnType<SlashCommandBuilder["toJSON"]> {
  const builder = new SlashCommandBuilder().setName(group.name).setDescription(group.description.slice(0, 100));
  // Available in DMs and group chats when any subcommand works there; server-only ones explain themselves.
  if (group.members.some((member) => member.guildOnly === false)) {
    builder
      .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM, InteractionContextType.PrivateChannel)
      .setIntegrationTypes(ApplicationIntegrationType.GuildInstall, ApplicationIntegrationType.UserInstall);
  } else {
    builder.setContexts(InteractionContextType.Guild).setIntegrationTypes(ApplicationIntegrationType.GuildInstall);
  }
  for (const member of group.members) {
    builder.addSubcommand((sub) => {
      sub.setName(member.slashName ?? member.name).setDescription(member.description.slice(0, 100));
      for (const option of member.slashOptions ?? []) addOption(sub, option);
      return sub;
    });
  }
  return builder.toJSON();
}

export function buildSlashData(entry: SlashEntry): ReturnType<SlashCommandBuilder["toJSON"]> {
  if (isGroup(entry)) return buildGroupData(entry);
  const command = entry;
  const builder = new SlashCommandBuilder()
    .setName(command.name)
    .setDescription(command.description.slice(0, 100));
  // Server-only commands (moderation etc.) never appear in DMs or group chats.
  if (command.guildOnly === false) {
    builder
      .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM, InteractionContextType.PrivateChannel)
      .setIntegrationTypes(ApplicationIntegrationType.GuildInstall, ApplicationIntegrationType.UserInstall);
  } else {
    builder.setContexts(InteractionContextType.Guild).setIntegrationTypes(ApplicationIntegrationType.GuildInstall);
  }

  for (const option of command.slashOptions ?? []) addOption(builder, option);

  if (command.userPermissions && command.userPermissions.length > 0) {
    const combined = command.userPermissions.reduce((acc, permission) => acc | permission, 0n);
    builder.setDefaultMemberPermissions(combined.toString());
  }

  return builder.toJSON();
}

/**
 * Central command registry. The same definitions power prefix commands, slash
 * commands and the generated manifest.
 */
export class CommandRegistry {
  private readonly commands = new Map<string, CommandDefinition>();
  private readonly aliases = new Map<string, string>();

  register(command: CommandDefinition): void {
    if (!/^[a-z0-9-]{1,32}$/.test(command.name)) {
      throw new Error(`Invalid command name: ${command.name}`);
    }
    if (this.commands.has(command.name)) throw new Error(`Duplicate command: ${command.name}`);
    if (this.aliases.has(command.name)) throw new Error(`Command ${command.name} collides with an alias of ${this.aliases.get(command.name)}`);
    for (const alias of command.aliases ?? []) {
      if (this.commands.has(alias)) throw new Error(`Alias ${alias} collides with a command`);
      if (this.aliases.has(alias)) throw new Error(`Duplicate alias: ${alias}`);
      this.aliases.set(alias, command.name);
    }
    this.commands.set(command.name, command);
  }

  registerAll(commands: CommandDefinition[]): void {
    for (const command of commands) this.register(command);
  }

  get(nameOrAlias: string): CommandDefinition | undefined {
    const direct = this.commands.get(nameOrAlias.toLowerCase());
    if (direct) return direct;
    const canonical = this.aliases.get(nameOrAlias.toLowerCase());
    return canonical ? this.commands.get(canonical) : undefined;
  }

  all(): CommandDefinition[] {
    return [...this.commands.values()];
  }

  count(): number {
    return this.commands.size;
  }

  aliasCount(): number {
    return this.aliases.size;
  }

  byCategory(): Record<string, CommandDefinition[]> {
    const grouped: Record<string, CommandDefinition[]> = {};
    for (const command of this.commands.values()) (grouped[command.category] ??= []).push(command);
    for (const list of Object.values(grouped)) list.sort((a, b) => a.name.localeCompare(b.name));
    return grouped;
  }

  /** Slash commands are capped at Discord's 100-command limit. */
  slashCommands(limit = 100): SlashEntry[] {
    return this.slashCatalogue().slice(0, limit);
  }

  /** Resolve a slash interaction to a command, including `/<group> <subcommand>`. */
  resolveSlash(commandName: string, subcommand: string | null): CommandDefinition | undefined {
    const group = this.groups().get(commandName);
    if (group) return subcommand ? group.members.find((member) => (member.slashName ?? member.name) === subcommand) : undefined;
    const command = this.commands.get(commandName);
    return command && !command.slashGroup ? command : undefined;
  }

  /** How a command is invoked as slash, e.g. "/text mock" or "/ping". */
  slashPath(command: CommandDefinition): string | null {
    if (command.slash === false) return null;
    return command.slashGroup ? `/${command.slashGroup} ${command.slashName ?? command.name}` : `/${command.name}`;
  }

  groups(): Map<string, SlashGroup> {
    const groups = new Map<string, SlashGroup>();
    for (const command of this.commands.values()) {
      if (command.slash === false || !command.slashGroup) continue;
      const group = groups.get(command.slashGroup) ?? { kind: "group" as const, name: command.slashGroup, description: SLASH_GROUPS[command.slashGroup] ?? command.slashGroup, members: [] };
      group.members.push(command);
      groups.set(command.slashGroup, group);
    }
    for (const group of groups.values()) group.members.sort((a, b) => (a.slashName ?? a.name).localeCompare(b.slashName ?? b.name));
    return groups;
  }

  /** Throws when the slash layout breaks a Discord limit. Run at startup and in tests. */
  validateSlash(): void {
    for (const group of this.groups().values()) {
      if (group.members.length > 25) throw new Error(`Slash group /${group.name} has ${group.members.length} subcommands (max 25)`);
      const names = new Set<string>();
      for (const member of group.members) {
        const sub = member.slashName ?? member.name;
        if (names.has(sub)) throw new Error(`Duplicate subcommand /${group.name} ${sub}`);
        names.add(sub);
      }
    }
    const total = this.slashCatalogue().length;
    if (total > 200) throw new Error(`${total} top-level slash commands; Discord allows 200 (100 global + 100 per server)`);
  }

  /**
   * Commands past the global 100-command cap. Discord allows another 100
   * guild-scoped commands per server, so the overflow is registered there.
   */
  slashOverflow(limit = 100): SlashEntry[] {
    return this.slashCatalogue().slice(limit, limit * 2);
  }

  /**
   * Top-level slash entries. Everything that works in DMs comes first so it
   * lands in the global set (guild-scoped overflow can't be used in DMs).
   */
  private slashCatalogue(): SlashEntry[] {
    const groups = [...this.groups().values()];
    const singles = this.all().filter((command) => command.slash !== false && !command.slashGroup);
    const dmSafe = (entry: SlashEntry) => (isGroup(entry) ? entry.members.every((m) => m.guildOnly === false) : entry.guildOnly === false);
    const level = (entry: SlashEntry) => (isGroup(entry) ? Math.min(...entry.members.map((m) => m.level ?? 0)) : entry.level ?? 0);
    return [...singles, ...groups].sort((a, b) => Number(dmSafe(b)) - Number(dmSafe(a)) || level(a) - level(b) || a.name.localeCompare(b.name));
  }

  manifest(): CommandManifestEntry[] {
    return this.all()
      .map((command) => ({
        name: command.name,
        description: command.description,
        category: command.category,
        aliases: command.aliases ?? [],
        usage: command.usage ?? null,
        examples: command.examples ?? [],
        level: command.level ?? PermissionLevel.Member,
        cooldownMs: command.cooldownMs ?? 3_000,
        guildOnly: command.guildOnly ?? true,
        ownerOnly: command.ownerOnly ?? false,
        slash: command.slash !== false,
        slashPath: this.slashPath(command),
        module: command.module ?? null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  categories(): Array<{ id: CommandCategory; count: number }> {
    const counts = new Map<CommandCategory, number>();
    for (const command of this.commands.values()) {
      counts.set(command.category, (counts.get(command.category) ?? 0) + 1);
    }
    return [...counts.entries()].map(([id, count]) => ({ id, count })).sort((a, b) => a.id.localeCompare(b.id));
  }

  require(nameOrAlias: string): CommandDefinition {
    const command = this.get(nameOrAlias);
    if (!command) throw new InferaError(`Unknown command: ${nameOrAlias}`, { code: "NOT_FOUND" });
    return command;
  }
}

export const registry = new CommandRegistry();

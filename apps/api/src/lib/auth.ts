import { guildMemberCount, type DiscordGuild } from "@infera/services";
import {
  isOperator,
  DashboardScope,
  ErrorCode,
  InferaError,
  PermissionLevel,
  scopesForLevel,
} from "@infera/shared";
import { cache, db, env, services } from "./config";
import { accessTokenFor, type SessionContext } from "./session";
import { fetchUserGuilds, type DiscordGuildSummary } from "./oauth";

const MANAGE_GUILD = 1n << 5n;
const ADMINISTRATOR = 1n << 3n;
const GUILD_CACHE_TTL = 5 * 60_000;
const MEMBER_CACHE_TTL = 2 * 60_000;
const BOT_GUILD_TTL = 5 * 60_000;
const ACCESS_TTL = 60_000;

/** One in-flight request per key: parallel dashboard requests share it. */
const inflight = new Map<string, Promise<unknown>>();
function once<T>(key: string, task: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const promise = task().finally(() => inflight.delete(key));
  inflight.set(key, promise);
  return promise;
}

interface CacheEntry<T> {
  expires: number;
  value: T;
}

const guildListCache = new Map<string, CacheEntry<DiscordGuildSummary[]>>();
const botGuildCache = new Map<string, CacheEntry<DiscordGuild>>();
const memberCache = new Map<string, CacheEntry<{ roles: string[] }>>();
const accessCache = new Map<string, CacheEntry<GuildAccess>>();
let heartbeatCache: CacheEntry<BotStatus> | null = null;

export interface BotStatus {
  online: boolean;
  lastSeenAt: string | null;
  guilds: number;
  commands: number;
  user: string | null;
}

export interface GuildListItem {
  id: string;
  name: string;
  icon: string | null;
  owner: boolean;
  permissions: string;
  botInstalled: boolean;
  botOnline: boolean;
  memberCount: number;
}

export interface GuildAccess {
  session: SessionContext;
  guildId: string;
  level: PermissionLevel;
  scopes: DashboardScope[];
  userGuild: DiscordGuildSummary;
  botInstalled: boolean;
  botGuild: DiscordGuild | null;
  roles: string[];
}

function hasManage(permissions: string): boolean {
  try {
    const bits = BigInt(permissions);
    return (bits & MANAGE_GUILD) !== 0n || (bits & ADMINISTRATOR) !== 0n;
  } catch {
    return false;
  }
}

function hasAdministrator(permissions: string): boolean {
  try {
    return (BigInt(permissions) & ADMINISTRATOR) !== 0n;
  } catch {
    return false;
  }
}

export async function botStatus(): Promise<BotStatus> {
  if (heartbeatCache && heartbeatCache.expires > Date.now()) return heartbeatCache.value;
  const row = await db.systemEvent.findFirst({
    where: { source: "bot:heartbeat" },
    orderBy: { createdAt: "desc" },
  });
  let data: { guilds?: number; commands?: number; user?: string } = {};
  if (row) {
    try {
      data = JSON.parse(row.message) as typeof data;
    } catch {
      data = {};
    }
  }
  const status: BotStatus = {
    online: Boolean(row && Date.now() - row.createdAt.getTime() < 3 * 60_000),
    lastSeenAt: row?.createdAt.toISOString() ?? null,
    guilds: data.guilds ?? 0,
    commands: data.commands ?? 0,
    user: data.user ?? null,
  };
  heartbeatCache = { expires: Date.now() + 15_000, value: status };
  return status;
}

export async function userGuilds(session: SessionContext): Promise<DiscordGuildSummary[]> {
  const userId = session.user.id;
  const cached = guildListCache.get(userId);
  if (cached && cached.expires > Date.now()) return cached.value;
  return once(`guilds:${userId}`, async () => {
    // Shared cache (Redis) survives restarts and is shared by all API processes.
    const shared = await cache.get<DiscordGuildSummary[]>(`infera:userguilds:${userId}`).catch(() => null);
    if (shared && !cached) {
      guildListCache.set(userId, { expires: Date.now() + 60_000, value: shared });
      return shared;
    }
    try {
      const token = await accessTokenFor(session.row);
      const guilds = await fetchUserGuilds(token);
      guildListCache.set(userId, { expires: Date.now() + GUILD_CACHE_TTL, value: guilds });
      await cache.set(`infera:userguilds:${userId}`, guilds, 30 * 60).catch(() => undefined);
      return guilds;
    } catch (error) {
      // Discord hiccup or rate limit: keep working with the last known list.
      const stale = cached?.value ?? shared;
      if (stale) return stale;
      throw error;
    }
  });
}

export async function guildListForSession(session: SessionContext): Promise<GuildListItem[]> {
  const [guilds, status] = await Promise.all([userGuilds(session), botStatus()]);
  const manageable = guilds.filter((guild) => guild.owner || hasManage(guild.permissions));
  const rows = await db.guild.findMany({
    where: { id: { in: manageable.map((guild) => guild.id) } },
    select: { id: true, leftAt: true, memberCount: true },
  });
  const installed = new Map(rows.filter((row) => !row.leftAt).map((row) => [row.id, row]));
  return manageable
    .map((guild) => ({
      id: guild.id,
      name: guild.name,
      icon: guild.icon,
      owner: guild.owner,
      permissions: guild.permissions,
      botInstalled: installed.has(guild.id),
      botOnline: installed.has(guild.id) && status.online,
      memberCount: installed.get(guild.id)?.memberCount ?? 0,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function getBotGuild(guildId: string): Promise<DiscordGuild> {
  const cached = botGuildCache.get(guildId);
  if (cached && cached.expires > Date.now()) return cached.value;
  return once(`botguild:${guildId}`, async () => {
    try {
      const guild = await services.discord.getGuild(guildId);
      botGuildCache.set(guildId, { expires: Date.now() + BOT_GUILD_TTL, value: guild });
      return guild;
    } catch (error) {
      if (cached && !(error instanceof InferaError && error.code === ErrorCode.TARGET_NOT_FOUND)) return cached.value;
      throw error;
    }
  });
}

async function getMemberRoles(guildId: string, userId: string): Promise<string[]> {
  const key = `${guildId}:${userId}`;
  const cached = memberCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value.roles;
  return once(`member:${key}`, async () => {
    const member = await services.discord.getGuildMember(guildId, userId);
    memberCache.set(key, { expires: Date.now() + MEMBER_CACHE_TTL, value: { roles: member.roles } });
    return member.roles;
  });
}

export interface GuildAccessOptions {
  requireBot?: boolean;
}

/**
 * Authoritative guild authorization: the user's live Discord permissions are
 * checked first, then INFERA's own permission levels. Never trusts a guild ID
 * or role list supplied by the browser.
 */
export async function assertGuildAccess(
  session: SessionContext,
  guildId: string,
  options: GuildAccessOptions = {},
): Promise<GuildAccess> {
  const cacheKey = `${session.user.id}:${guildId}:${options.requireBot ? "bot" : "any"}`;
  const cached = accessCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) return cached.value;
  return once(`access:${cacheKey}`, () => computeGuildAccess(session, guildId, options, cacheKey));
}

async function computeGuildAccess(
  session: SessionContext,
  guildId: string,
  options: GuildAccessOptions,
  cacheKey: string,
): Promise<GuildAccess> {

  const operator = isOperator(session.user.id);
  // A server frozen by the operator can't be managed from the dashboard.
  if (!operator && (await services.platform.isBlacklisted("frozen", guildId).catch(() => false))) {
    throw new InferaError("INFERA has been frozen in this server by the INFERA team.", { code: ErrorCode.FORBIDDEN, details: [{ reason: "frozen", guildId }] });
  }
  const guilds = await userGuilds(session);
  let userGuild = guilds.find((guild) => guild.id === guildId);
  if (!userGuild && operator) {
    // The operator can open any server INFERA is in, with full access.
    const row = await db.guild.findUnique({ where: { id: guildId }, select: { name: true, icon: true, leftAt: true } });
    if (row && !row.leftAt) userGuild = { id: guildId, name: row.name, icon: row.icon, owner: false, permissions: "8" };
  }
  if (!userGuild) {
    throw new InferaError("You cannot manage that server", { code: ErrorCode.GUILD_NOT_AUTHORIZED });
  }
  if (!operator && !userGuild.owner && !hasManage(userGuild.permissions)) {
    throw new InferaError("You need the Manage Server permission", {
      code: ErrorCode.MISSING_PERMISSION,
    });
  }

  const row = await db.guild.findUnique({ where: { id: guildId }, select: { leftAt: true } });
  const botInstalled = Boolean(row && !row.leftAt);
  if (options.requireBot && !botInstalled) {
    throw new InferaError("INFERA is not installed in this server", {
      code: ErrorCode.GUILD_NOT_FOUND,
      details: [{ reason: "bot_not_installed", guildId }],
    });
  }

  let botGuild: DiscordGuild | null = null;
  let roles: string[] = [];
  let level: PermissionLevel = userGuild.owner
    ? PermissionLevel.GuildOwner
    : hasAdministrator(userGuild.permissions)
      ? PermissionLevel.Admin
      : PermissionLevel.Admin;

  if (botInstalled) {
    try {
      [botGuild, roles] = await Promise.all([
        getBotGuild(guildId),
        operator ? getMemberRoles(guildId, session.user.id).catch(() => [] as string[]) : getMemberRoles(guildId, session.user.id),
      ]);
      level = await services.permissions.resolveLevel(guildId, {
        userId: session.user.id,
        roleIds: roles,
        isGuildOwner: botGuild.owner_id === session.user.id || userGuild.owner,
        hasAdministrator: hasAdministrator(userGuild.permissions),
        isPlatformOwner: env.INFERA_OWNER_IDS.includes(session.user.id) || operator,
      });
      if (operator) level = PermissionLevel.PlatformOwner;
      // Keep the local guild mirror fresh for dashboard stats.
      await services.config
        .ensureGuild({
          id: botGuild.id,
          name: botGuild.name,
          icon: botGuild.icon ?? null,
          ownerId: botGuild.owner_id,
          memberCount: guildMemberCount(botGuild),
          locale: botGuild.preferred_locale ?? null,
          premiumTier: botGuild.premium_tier ?? 0,
        })
        .catch(() => undefined);
    } catch (error) {
      if (error instanceof InferaError && error.code === ErrorCode.TARGET_NOT_FOUND) {
        throw new InferaError("You are no longer a member of that server", {
          code: ErrorCode.FORBIDDEN,
        });
      }
      throw error;
    }
  }

  const access: GuildAccess = {
    session,
    guildId,
    level,
    scopes: scopesForLevel(level),
    userGuild,
    botInstalled,
    botGuild,
    roles,
  };
  accessCache.set(cacheKey, { expires: Date.now() + ACCESS_TTL, value: access });
  return access;
}

export function requireLevel(access: GuildAccess, required: PermissionLevel, message?: string): void {
  if (access.level >= required) return;
  throw new InferaError(message ?? "You do not have permission to do that", {
    code: ErrorCode.MISSING_PERMISSION,
  });
}

export function requireConfigAccess(access: GuildAccess): void {
  requireLevel(access, PermissionLevel.Admin, "You need administrator access in this server");
}

export function requireModerator(access: GuildAccess): void {
  requireLevel(access, PermissionLevel.Moderator, "You need moderator access in this server");
}

export function clearUserCache(userId: string): void {
  guildListCache.delete(userId);
  for (const key of accessCache.keys()) {
    if (key.startsWith(`${userId}:`)) accessCache.delete(key);
  }
}

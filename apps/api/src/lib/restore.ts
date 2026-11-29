import { randomUUID } from "node:crypto";
import { BASE_PATH, cache, db, env, services } from "./config";
import { accessTokenFor } from "./session";

/**
 * Member restore with guardrails (Discord's developer policy: never add users
 * to servers without their permission):
 *  - only users who turned on "restoreConsent" in their account settings are
 *    added with their OAuth token (guilds.join scope);
 *  - everyone else can at most get a DM invite they choose to accept;
 *  - the target must be a server INFERA is in; runs are rate limited, capped
 *    and audited.
 */

export interface AuthorizedUser {
  id: string;
  username: string;
  globalName: string | null;
  avatar: string | null;
  lastSeenAt: string;
  consent: boolean;
  canAdd: boolean;
}

export interface RestoreJob {
  id: string;
  guildId: string;
  status: "running" | "done";
  total: number;
  processed: number;
  added: number;
  alreadyMember: number;
  invited: number;
  skipped: number;
  failed: number;
  startedAt: string;
  finishedAt: string | null;
}

const MAX_USERS = 1000;
const DELAY_MS = 1200;
const jobKey = (id: string) => `infera:restore:job:${id}`;

export async function authorizedUsers(): Promise<AuthorizedUser[]> {
  const sessions = await db.oAuthSession.findMany({
    where: { revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { lastUsedAt: "desc" },
    select: { userId: true, lastUsedAt: true, refreshToken: true },
  });
  const latest = new Map<string, { lastUsedAt: Date; hasRefresh: boolean }>();
  for (const row of sessions) {
    const entry = latest.get(row.userId);
    if (!entry) latest.set(row.userId, { lastUsedAt: row.lastUsedAt, hasRefresh: Boolean(row.refreshToken) });
    else if (row.refreshToken) entry.hasRefresh = true;
  }
  const ids = [...latest.keys()];
  const [users, prefs] = await Promise.all([
    db.user.findMany({ where: { id: { in: ids } } }),
    db.userPreference.findMany({ where: { userId: { in: ids } }, select: { userId: true, restoreConsent: true } }),
  ]);
  const consent = new Map(prefs.map((row) => [row.userId, row.restoreConsent]));
  return users
    .map((user) => {
      const session = latest.get(user.id)!;
      const ok = consent.get(user.id) ?? false;
      return {
        id: user.id,
        username: user.username,
        globalName: user.globalName,
        avatar: user.avatar,
        lastSeenAt: session.lastUsedAt.toISOString(),
        consent: ok,
        canAdd: ok && session.hasRefresh,
      };
    })
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

export async function startRestore(actorId: string, guildId: string, userIds: string[], inviteOthers: boolean): Promise<RestoreJob> {
  const guild = await db.guild.findUnique({ where: { id: guildId }, select: { leftAt: true } });
  if (!guild || guild.leftAt) throw new Error("INFERA must be in the target server.");
  const unique = [...new Set(userIds)].slice(0, MAX_USERS);
  const job: RestoreJob = { id: randomUUID(), guildId, status: "running", total: unique.length, processed: 0, added: 0, alreadyMember: 0, invited: 0, skipped: 0, failed: 0, startedAt: new Date().toISOString(), finishedAt: null };
  await cache.set(jobKey(job.id), job, 86_400);
  await services.platform.audit(actorId, "restore.start", guildId, { users: unique.length, inviteOthers });
  void runRestore(job, unique, inviteOthers, actorId);
  return job;
}

export async function restoreJob(id: string): Promise<RestoreJob | null> {
  return cache.get<RestoreJob>(jobKey(id));
}

async function runRestore(job: RestoreJob, userIds: string[], inviteOthers: boolean, actorId: string) {
  const prefs = new Map((await db.userPreference.findMany({ where: { userId: { in: userIds } }, select: { userId: true, restoreConsent: true } })).map((row) => [row.userId, row.restoreConsent]));
  let inviteUrl: string | null = null;
  const getInvite = async () => {
    if (inviteUrl) return inviteUrl;
    const channels = await services.discord.getGuildChannels(job.guildId);
    const text = channels.find((channel) => channel.type === 0);
    if (!text) return null;
    const invite = await services.discord.createInvite(text.id, { maxAge: 7 * 86_400, reason: "Server restore invite" });
    inviteUrl = `https://discord.gg/${invite.code}`;
    return inviteUrl;
  };
  const guildName = (await db.guild.findUnique({ where: { id: job.guildId }, select: { name: true } }))?.name ?? "a server";

  for (const userId of userIds) {
    try {
      if (prefs.get(userId)) {
        const session = await db.oAuthSession.findFirst({ where: { userId, revokedAt: null, expiresAt: { gt: new Date() }, refreshToken: { not: null } }, orderBy: { lastUsedAt: "desc" } });
        if (!session) {
          job.skipped += 1;
        } else {
          const token = await accessTokenFor(session);
          const response = await fetch(`https://discord.com/api/v10/guilds/${job.guildId}/members/${userId}`, {
            method: "PUT",
            headers: { authorization: `Bot ${env.DISCORD_TOKEN}`, "content-type": "application/json" },
            body: JSON.stringify({ access_token: token }),
            signal: AbortSignal.timeout(10_000),
          });
          if (response.status === 201) job.added += 1;
          else if (response.status === 204) job.alreadyMember += 1;
          else if (response.status === 429) {
            const wait = Number((await response.json().catch(() => ({})) as { retry_after?: number }).retry_after ?? 5);
            await new Promise((resolve) => setTimeout(resolve, Math.min(60, wait) * 1000));
            job.failed += 1;
          } else job.failed += 1;
        }
      } else if (inviteOthers) {
        const url = await getInvite();
        if (url) {
          await services.discord.sendDirectMessage(userId, {
            embeds: [{ title: "You're invited back", description: `**${guildName}** was restored. You can rejoin here: ${url}\n\nINFERA only added people who allowed it in their account settings, so this is just an invite.`, color: 0x3b82f6 }],
          });
          job.invited += 1;
        } else job.failed += 1;
      } else {
        job.skipped += 1;
      }
    } catch {
      job.failed += 1;
    }
    job.processed += 1;
    await cache.set(jobKey(job.id), job, 86_400);
    await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
  }
  job.status = "done";
  job.finishedAt = new Date().toISOString();
  await cache.set(jobKey(job.id), job, 86_400);
  await services.platform.audit(actorId, "restore.done", job.guildId, { added: job.added, alreadyMember: job.alreadyMember, invited: job.invited, skipped: job.skipped, failed: job.failed });
}

void BASE_PATH;

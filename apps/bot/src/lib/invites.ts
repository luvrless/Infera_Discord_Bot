import { createLogger } from "@infera/shared";
import type { Guild, GuildMember, Invite } from "discord.js";
import type { InferaClient } from "../client";
import { resolveSendableChannel } from "./channels";
import { readConfig } from "./guilds";

const log = createLogger("bot:invites");
/** guildId -> invite code -> { uses, inviterId } */
const snapshots = new Map<string, Map<string, { uses: number; inviterId: string | null }>>();

async function snapshot(guild: Guild): Promise<Map<string, { uses: number; inviterId: string | null }> | null> {
  const invites = await guild.invites.fetch().catch(() => null);
  if (!invites) return null;
  const map = new Map<string, { uses: number; inviterId: string | null }>();
  for (const invite of invites.values()) map.set(invite.code, { uses: invite.uses ?? 0, inviterId: invite.inviterId ?? null });
  if (guild.vanityURLCode) {
    const vanity = await guild.fetchVanityData().catch(() => null);
    if (vanity) map.set(`vanity:${guild.vanityURLCode}`, { uses: vanity.uses, inviterId: null });
  }
  snapshots.set(guild.id, map);
  return map;
}

async function enabled(client: InferaClient, guildId: string): Promise<boolean> {
  const values = await readConfig(client, guildId);
  return Boolean(values?.bool("invites.enabled"));
}

/** Take invite snapshots for servers that use the tracker. */
export async function primeInvites(client: InferaClient): Promise<void> {
  for (const guild of client.guilds.cache.values()) {
    if (await enabled(client, guild.id)) {
      await snapshot(guild);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
}

export function onInviteCreate(invite: Invite): void {
  if (!invite.guild) return;
  snapshots.get(invite.guild.id)?.set(invite.code, { uses: invite.uses ?? 0, inviterId: invite.inviterId ?? null });
}

export function onInviteDelete(invite: Invite): void {
  if (!invite.guild) return;
  snapshots.get(invite.guild.id)?.delete(invite.code);
}

/** Work out which invite a new member used and record it. */
export async function trackJoin(client: InferaClient, member: GuildMember): Promise<void> {
  if (!(await enabled(client, member.guild.id))) return;
  const before = snapshots.get(member.guild.id) ?? (await snapshot(member.guild));
  const after = await snapshot(member.guild);
  if (!before || !after) return;
  let code: string | null = null;
  let inviterId: string | null = null;
  for (const [key, now] of after) {
    const old = before.get(key)?.uses ?? 0;
    if (now.uses > old) {
      code = key.startsWith("vanity:") ? key.slice(7) : key;
      inviterId = now.inviterId;
      break;
    }
  }
  const fake = Date.now() - member.user.createdTimestamp < 7 * 86_400_000;
  await client.services.db.inviteJoin
    .create({ data: { guildId: member.guild.id, memberId: member.id, inviterId, code, fake } })
    .catch((error: unknown) => log.warn({ err: error }, "could not record invite join"));

  const values = await readConfig(client, member.guild.id);
  const channel = await resolveSendableChannel(member.guild, values?.id("invites.log_channel") ?? null);
  if (!channel) return;
  const total = inviterId
    ? await client.services.db.inviteJoin.count({ where: { guildId: member.guild.id, inviterId, leftAt: null, fake: false } })
    : 0;
  const text = (values?.str("invites.message") || "{user} joined using **{inviter}**'s invite.")
    .replaceAll("{user}", `<@${member.id}>`)
    .replaceAll("{inviter}", inviterId ? `<@${inviterId}>` : code ? "the vanity link" : "an unknown invite")
    .replaceAll("{code}", code ?? "unknown")
    .replaceAll("{invites}", String(total));
  await channel.send({ content: text.slice(0, 2000), allowedMentions: { users: [member.id] } }).catch(() => undefined);
}

export async function trackLeave(client: InferaClient, guildId: string, memberId: string): Promise<void> {
  await client.services.db.inviteJoin
    .updateMany({ where: { guildId, memberId, leftAt: null }, data: { leftAt: new Date() } })
    .catch(() => undefined);
}

import type { PrismaClient } from "@infera/database";
import { ErrorCode, InferaError, type Cache } from "@infera/shared";
import type { DiscordApi } from "./discord-api";

export interface BotProfileView {
  global: { id: string; username: string; displayName: string; avatarUrl: string | null };
  server: { nick: string | null; bio: string | null; avatarUrl: string | null; bannerUrl: string | null };
  updatedAt: string | null;
}

const IMAGE = /^data:image\/(png|jpeg|jpg|gif|webp);base64,([A-Za-z0-9+/=]+)$/;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

function checkImage(value: unknown, label: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value !== "string") throw new InferaError(`Invalid ${label}`, { code: ErrorCode.VALIDATION_ERROR });
  const match = value.match(IMAGE);
  if (!match) throw new InferaError(`The ${label} must be a PNG, JPG, GIF or WEBP image.`, { code: ErrorCode.VALIDATION_ERROR });
  if (Math.floor((match[2]!.length * 3) / 4) > MAX_IMAGE_BYTES) throw new InferaError(`The ${label} must be under 8 MB.`, { code: ErrorCode.VALIDATION_ERROR });
  return value;
}

/**
 * INFERA's profile per server: nickname, avatar, banner and bio. These only
 * change how INFERA looks in that one server (Discord's Modify Current Member).
 */
export class BotProfileService {
  constructor(
    private readonly db: PrismaClient,
    private readonly discord: DiscordApi,
    private readonly cache: Cache,
    private readonly botUserId: string,
  ) {}

  private async me() {
    return this.cache.getOrSet("infera:bot:self", 600, () => this.discord.getCurrentUser());
  }

  async get(guildId: string): Promise<BotProfileView> {
    const [user, member, row] = await Promise.all([
      this.me(),
      this.discord.getCurrentMember(guildId, this.botUserId).catch(() => null),
      this.db.botProfile.findUnique({ where: { guildId } }),
    ]);
    const avatarHash = member?.avatar ?? null;
    const bannerHash = member?.banner ?? row?.bannerHash ?? null;
    const ext = (hash: string) => (hash.startsWith("a_") ? "gif" : "png");
    return {
      global: {
        id: user.id,
        username: user.username,
        displayName: user.global_name ?? user.username,
        avatarUrl: user.avatar ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${ext(user.avatar)}?size=256` : null,
      },
      server: {
        nick: member?.nick ?? null,
        bio: member?.bio ?? row?.bio ?? null,
        avatarUrl: avatarHash ? `https://cdn.discordapp.com/guilds/${guildId}/users/${user.id}/avatars/${avatarHash}.${ext(avatarHash)}?size=256` : null,
        bannerUrl: bannerHash ? `https://cdn.discordapp.com/guilds/${guildId}/users/${user.id}/banners/${bannerHash}.${ext(bannerHash)}?size=600` : null,
      },
      updatedAt: row?.updatedAt.toISOString() ?? null,
    };
  }

  /** Set by the container: throws when the server can't use premium features. */
  requirePremium?: (guildId: string) => Promise<void>;

  async update(guildId: string, actorId: string, input: { nick?: unknown; bio?: unknown; avatar?: unknown; banner?: unknown }): Promise<BotProfileView> {
    // Clearing a field stays free; setting one is Premium.
    const setsSomething = [input.nick, input.bio, input.avatar, input.banner].some((value) => typeof value === "string" && value.trim() !== "");
    if (setsSomething) await this.requirePremium?.(guildId);
    const body: { nick?: string | null; bio?: string | null; avatar?: string | null; banner?: string | null } = {};
    if (input.nick !== undefined) {
      const nick = typeof input.nick === "string" ? input.nick.trim() : "";
      if (nick.length > 32) throw new InferaError("The display name can be at most 32 characters.", { code: ErrorCode.VALIDATION_ERROR });
      body.nick = nick || null;
    }
    if (input.bio !== undefined) {
      const bio = typeof input.bio === "string" ? input.bio.trim() : "";
      if (bio.length > 190) throw new InferaError("The bio can be at most 190 characters.", { code: ErrorCode.VALIDATION_ERROR });
      body.bio = bio || null;
    }
    const avatar = checkImage(input.avatar, "avatar");
    const banner = checkImage(input.banner, "banner");
    if (avatar !== undefined) body.avatar = avatar;
    if (banner !== undefined) body.banner = banner;
    if (!Object.keys(body).length) throw new InferaError("Nothing to change.", { code: ErrorCode.VALIDATION_ERROR });

    let member;
    try {
      member = await this.discord.editCurrentMember(guildId, body, `Bot profile updated by ${actorId}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (/rate|429|too fast/i.test(message)) throw new InferaError("Discord is rate limiting profile changes. Try again in a few minutes.", { code: ErrorCode.RATE_LIMITED });
      if (/nick/i.test(message) || /permission/i.test(message)) throw new InferaError("INFERA needs the Change Nickname permission to set its name here.", { code: ErrorCode.VALIDATION_ERROR });
      throw new InferaError("Discord rejected the change. Check the image size and format.", { code: ErrorCode.VALIDATION_ERROR });
    }
    const data = {
      ...(body.nick !== undefined ? { nick: body.nick } : {}),
      ...(body.bio !== undefined ? { bio: body.bio } : {}),
      avatarHash: member?.avatar ?? null,
      bannerHash: member?.banner ?? (body.banner === null ? null : undefined),
      updatedBy: actorId,
    };
    await this.db.botProfile.upsert({ where: { guildId }, create: { guildId, ...data, bannerHash: data.bannerHash ?? null }, update: data });
    return this.get(guildId);
  }

  async reset(guildId: string, actorId: string): Promise<BotProfileView> {
    return this.update(guildId, actorId, { nick: null, bio: null, avatar: null, banner: null });
  }
}

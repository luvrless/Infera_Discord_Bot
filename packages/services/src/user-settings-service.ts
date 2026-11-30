import type { Prisma, PrismaClient } from "@infera/database";
import { normalizeUserSettings, type Cache, type UserSettings } from "@infera/shared";

/** Personal settings for every INFERA user. Cached briefly so the bot can read them on each message. */
export class UserSettingsService {
  constructor(
    private readonly db: PrismaClient,
    private readonly cache: Cache,
  ) {}

  private key(userId: string) {
    return `infera:usersettings:${userId}`;
  }

  async get(userId: string): Promise<UserSettings> {
    return this.cache.getOrSet(this.key(userId), 60, async () => {
      const row = await this.db.userPreference.findUnique({ where: { userId }, select: { settings: true } });
      return normalizeUserSettings(row?.settings ?? {});
    });
  }

  /** Merges a partial update. Unknown or invalid values are dropped. */
  async update(userId: string, patch: Partial<UserSettings>): Promise<UserSettings> {
    const row = await this.db.userPreference.findUnique({ where: { userId }, select: { settings: true } });
    const current = normalizeUserSettings(row?.settings ?? {});
    const next = normalizeUserSettings({ ...current, ...(patch && typeof patch === "object" ? patch : {}) });
    const json = next as unknown as Prisma.InputJsonValue;
    await this.db.userPreference.upsert({ where: { userId }, create: { userId, settings: json }, update: { settings: json } });
    await this.cache.del(this.key(userId));
    return next;
  }
}

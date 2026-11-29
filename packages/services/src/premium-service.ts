import type { PrismaClient } from "@infera/database";
import { ErrorCode, FREE_LIMITS, InferaError, PREMIUM_LIMITS, PREMIUM_MAX_SERVERS, isOperator, type Cache } from "@infera/shared";

export class PremiumService {
  constructor(
    private readonly db: PrismaClient,
    private readonly cache: Cache,
  ) {}

  async isUserPremium(userId: string): Promise<boolean> {
    // The INFERA operator always has Premium, free.
    if (isOperator(userId)) return true;
    const row = await this.db.premiumEntitlement.findUnique({ where: { userId } });
    return Boolean(row && !row.revokedAt);
  }

  /** A server is premium while the user who activated it still has premium. */
  async isGuildPremium(guildId: string): Promise<boolean> {
    return this.cache.getOrSet(`infera:premium:guild:${guildId}`, 120, async () => {
      const row = await this.db.premiumGuild.findUnique({ where: { guildId } });
      return row ? this.isUserPremium(row.userId) : false;
    });
  }

  async limits(guildId: string) {
    return (await this.isGuildPremium(guildId)) ? PREMIUM_LIMITS : FREE_LIMITS;
  }

  async requireGuildPremium(guildId: string, feature: string): Promise<void> {
    if (!(await this.isGuildPremium(guildId))) {
      throw new InferaError(`${feature} is a Premium feature. Activate INFERA Premium on this server to use it.`, { code: ErrorCode.FORBIDDEN, details: ["premium_required"] });
    }
  }

  async status(userId: string) {
    const [entitlement, guilds] = await Promise.all([
      this.db.premiumEntitlement.findUnique({ where: { userId } }),
      this.db.premiumGuild.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
    ]);
    const operator = isOperator(userId);
    const active = operator || Boolean(entitlement && !entitlement.revokedAt);
    return {
      active,
      since: entitlement && !entitlement.revokedAt ? entitlement.createdAt.toISOString() : null,
      source: operator ? "operator" : active ? entitlement!.source : null,
      // The operator isn't limited to 3 servers.
      maxServers: operator ? 1000 : PREMIUM_MAX_SERVERS,
      guildIds: guilds.map((row) => row.guildId),
    };
  }

  async grant(userId: string, source: string, opts: { orderId?: string; note?: string; grantedBy?: string } = {}) {
    await this.db.premiumEntitlement.upsert({
      where: { userId },
      create: { userId, source, orderId: opts.orderId ?? null, note: opts.note ?? null, grantedBy: opts.grantedBy ?? null },
      update: { source, orderId: opts.orderId ?? null, note: opts.note ?? null, grantedBy: opts.grantedBy ?? null, revokedAt: null },
    });
    await this.flushUser(userId);
  }

  async revoke(userId: string, note?: string) {
    await this.db.premiumEntitlement.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date(), ...(note ? { note } : {}) } });
    await this.flushUser(userId);
  }

  async activate(userId: string, guildId: string) {
    if (!(await this.isUserPremium(userId))) throw new InferaError("Get INFERA Premium first.", { code: ErrorCode.FORBIDDEN });
    const existing = await this.db.premiumGuild.findUnique({ where: { guildId } });
    if (existing && existing.userId !== userId && (await this.isUserPremium(existing.userId))) {
      throw new InferaError("Someone else already activated Premium on this server.", { code: ErrorCode.VALIDATION_ERROR });
    }
    if (!existing || existing.userId !== userId) {
      const count = await this.db.premiumGuild.count({ where: { userId } });
      if (!isOperator(userId) && count >= PREMIUM_MAX_SERVERS) throw new InferaError(`Premium is active on ${PREMIUM_MAX_SERVERS} servers already. Remove one first.`, { code: ErrorCode.VALIDATION_ERROR });
    }
    await this.db.premiumGuild.upsert({ where: { guildId }, create: { guildId, userId }, update: { userId, createdAt: new Date() } });
    await this.cache.del(`infera:premium:guild:${guildId}`);
  }

  async deactivate(userId: string, guildId: string, force = false) {
    await this.db.premiumGuild.deleteMany({ where: force ? { guildId } : { guildId, userId } });
    await this.cache.del(`infera:premium:guild:${guildId}`);
  }

  private async flushUser(userId: string) {
    const guilds = await this.db.premiumGuild.findMany({ where: { userId }, select: { guildId: true } });
    await Promise.all(guilds.map((row) => this.cache.del(`infera:premium:guild:${row.guildId}`)));
  }
}

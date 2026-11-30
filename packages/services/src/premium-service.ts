import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@infera/database";
import { ErrorCode, FREE_LIMITS, InferaError, PREMIUM_LIMITS, PREMIUM_MAX_SERVERS, isOperator, type Cache, type PremiumTier } from "@infera/shared";

const ULTRA_MAX_SERVERS = 1000;

export class PremiumService {
  constructor(
    private readonly db: PrismaClient,
    private readonly cache: Cache,
  ) {}

  /** "ultra", "premium" or null. The INFERA operator always has Ultra. */
  async tierOf(userId: string): Promise<PremiumTier | null> {
    if (isOperator(userId)) return "ultra";
    const row = await this.db.premiumEntitlement.findUnique({ where: { userId } });
    if (!row || row.revokedAt) return null;
    return row.tier === "ultra" ? "ultra" : "premium";
  }

  async isUserPremium(userId: string): Promise<boolean> {
    return (await this.tierOf(userId)) !== null;
  }

  /** Premium when someone activated it here, or the server's owner has Ultra. */
  async isGuildPremium(guildId: string): Promise<boolean> {
    return this.cache.getOrSet(`infera:premium:guild:${guildId}`, 120, async () => {
      const row = await this.db.premiumGuild.findUnique({ where: { guildId } });
      if (row && (await this.isUserPremium(row.userId))) return true;
      const guild = await this.db.guild.findUnique({ where: { id: guildId }, select: { ownerId: true } });
      return Boolean(guild?.ownerId && (await this.tierOf(guild.ownerId)) === "ultra");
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
    const [entitlement, guilds, tier] = await Promise.all([
      this.db.premiumEntitlement.findUnique({ where: { userId } }),
      this.db.premiumGuild.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
      this.tierOf(userId),
    ]);
    const operator = isOperator(userId);
    return {
      active: tier !== null,
      tier,
      since: entitlement && !entitlement.revokedAt ? entitlement.createdAt.toISOString() : null,
      source: operator ? "operator" : tier ? entitlement!.source : null,
      maxServers: tier === "ultra" ? ULTRA_MAX_SERVERS : PREMIUM_MAX_SERVERS,
      guildIds: guilds.map((row) => row.guildId),
    };
  }

  /** Grant or upgrade. Ultra is never downgraded to Premium by a later grant. */
  async grant(userId: string, source: string, opts: { orderId?: string; note?: string; grantedBy?: string; tier?: PremiumTier } = {}) {
    const tier: PremiumTier = opts.tier ?? "premium";
    const existing = await this.db.premiumEntitlement.findUnique({ where: { userId } });
    const finalTier = existing && !existing.revokedAt && existing.tier === "ultra" ? "ultra" : tier;
    await this.db.premiumEntitlement.upsert({
      where: { userId },
      create: { userId, tier: finalTier, source, orderId: opts.orderId ?? null, note: opts.note ?? null, grantedBy: opts.grantedBy ?? null },
      update: { tier: finalTier, source, orderId: opts.orderId ?? null, note: opts.note ?? null, grantedBy: opts.grantedBy ?? null, revokedAt: null },
    });
    await this.flushUser(userId);
  }

  async revoke(userId: string, note?: string) {
    await this.db.premiumEntitlement.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date(), ...(note ? { note } : {}) } });
    await this.flushUser(userId);
  }

  async activate(userId: string, guildId: string) {
    const tier = await this.tierOf(userId);
    if (!tier) throw new InferaError("Get INFERA Premium first.", { code: ErrorCode.FORBIDDEN });
    const existing = await this.db.premiumGuild.findUnique({ where: { guildId } });
    if (existing && existing.userId !== userId && (await this.isUserPremium(existing.userId))) {
      throw new InferaError("Someone else already activated Premium on this server.", { code: ErrorCode.VALIDATION_ERROR });
    }
    if (!existing || existing.userId !== userId) {
      const max = tier === "ultra" ? ULTRA_MAX_SERVERS : PREMIUM_MAX_SERVERS;
      const count = await this.db.premiumGuild.count({ where: { userId } });
      if (count >= max) throw new InferaError(`Premium is active on ${max} servers already. Remove one first, or upgrade to Ultra for every server.`, { code: ErrorCode.VALIDATION_ERROR });
    }
    await this.db.premiumGuild.upsert({ where: { guildId }, create: { guildId, userId }, update: { userId, createdAt: new Date() } });
    await this.cache.del(`infera:premium:guild:${guildId}`);
  }

  async deactivate(userId: string, guildId: string, force = false) {
    await this.db.premiumGuild.deleteMany({ where: force ? { guildId } : { guildId, userId } });
    await this.cache.del(`infera:premium:guild:${guildId}`);
  }

  /* ------------------------------------------------------------- codes */

  async createCodes(createdBy: string, input: { tier?: unknown; count?: unknown; maxUses?: unknown; days?: unknown; note?: unknown; code?: unknown }) {
    const tier: PremiumTier = input.tier === "ultra" ? "ultra" : "premium";
    const count = Math.max(1, Math.min(50, Math.round(Number(input.count) || 1)));
    const maxUses = Math.max(1, Math.min(10_000, Math.round(Number(input.maxUses) || 1)));
    const days = Math.max(0, Math.min(3650, Math.round(Number(input.days) || 0)));
    const note = typeof input.note === "string" && input.note.trim() ? input.note.trim().slice(0, 200) : null;
    const custom = typeof input.code === "string" ? input.code.trim().toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 32) : "";
    const codes: string[] = [];
    for (let i = 0; i < (custom ? 1 : count); i += 1) {
      const code = custom || `${tier === "ultra" ? "ULTRA" : "PREM"}-${randomBytes(6).toString("hex").toUpperCase().match(/.{4}/g)!.join("-")}`;
      await this.db.premiumCode.create({ data: { code, tier, maxUses, note, createdBy, expiresAt: days ? new Date(Date.now() + days * 86_400_000) : null } });
      codes.push(code);
    }
    return { codes, tier, maxUses, days };
  }

  listCodes() {
    return this.db.premiumCode.findMany({ orderBy: { createdAt: "desc" }, take: 200 });
  }

  async disableCode(code: string) {
    await this.db.premiumCode.updateMany({ where: { code: code.trim().toUpperCase() }, data: { disabled: true } });
  }

  async redeem(userId: string, rawCode: string) {
    const code = String(rawCode ?? "").trim().toUpperCase();
    if (!code) throw new InferaError("Enter a code.", { code: ErrorCode.VALIDATION_ERROR });
    const row = await this.db.premiumCode.findUnique({ where: { code } });
    if (!row || row.disabled) throw new InferaError("That code doesn't exist.", { code: ErrorCode.NOT_FOUND });
    if (row.expiresAt && row.expiresAt.getTime() < Date.now()) throw new InferaError("That code has expired.", { code: ErrorCode.VALIDATION_ERROR });
    if (await this.db.premiumRedemption.findUnique({ where: { code_userId: { code, userId } } })) throw new InferaError("You already redeemed this code.", { code: ErrorCode.VALIDATION_ERROR });
    // Atomic use counter: never more uses than allowed.
    const claimed = await this.db.premiumCode.updateMany({ where: { code, disabled: false, uses: { lt: row.maxUses } }, data: { uses: { increment: 1 } } });
    if (!claimed.count) throw new InferaError("That code has been fully used.", { code: ErrorCode.VALIDATION_ERROR });
    await this.db.premiumRedemption.create({ data: { code, userId } });
    const tier = row.tier === "ultra" ? "ultra" : "premium";
    await this.grant(userId, "code", { tier, note: `Code ${code}` });
    return { tier };
  }

  private async flushUser(userId: string) {
    const [guilds, owned] = await Promise.all([
      this.db.premiumGuild.findMany({ where: { userId }, select: { guildId: true } }),
      this.db.guild.findMany({ where: { ownerId: userId }, select: { id: true } }),
    ]);
    await Promise.all([...guilds.map((row) => row.guildId), ...owned.map((row) => row.id)].map((id) => this.cache.del(`infera:premium:guild:${id}`)));
  }
}

import { ErrorCode, InferaError, PREMIUM_FEATURES, PREMIUM_MAX_SERVERS, type PaymentMethod } from "@infera/shared";
import type { FastifyPluginAsync } from "fastify";
import { BASE_PATH, db, services } from "../lib/config";
import { assertGuildAccess, guildListForSession, requireConfigAccess } from "../lib/auth";
import { requireSession } from "../lib/session";
import { billingConfig, createOrder, handlePaypalIpn, handleStripeEvent, orderView, refreshOrder, verifyStripeSignature } from "../lib/billing";

const METHODS: PaymentMethod[] = ["stripe", "paypal", "btc", "eth", "ltc", "sol", "usdc"];

export const billingRoutes: FastifyPluginAsync = async (app) => {
  /* ------------------------------------------------------------ public */

  app.get(`${BASE_PATH}/billing/plans`, async () => ({ ...billingConfig(), features: PREMIUM_FEATURES, maxServers: PREMIUM_MAX_SERVERS }));

  /* --------------------------------------------------------- signed in */

  app.get(`${BASE_PATH}/billing/me`, async (request) => {
    const session = await requireSession(request);
    const [status, orders] = await Promise.all([
      services.premium.status(session.user.id),
      db.paymentOrder.findMany({ where: { userId: session.user.id }, orderBy: { createdAt: "desc" }, take: 20 }),
    ]);
    const list = await guildListForSession(session).catch(() => []);
    const manageable = list.filter((guild) => guild.botInstalled);
    const rows = await db.premiumGuild.findMany({ where: { guildId: { in: manageable.map((guild) => guild.id) } } });
    const owner = new Map(rows.map((row) => [row.guildId, row.userId]));
    const guilds = manageable.map((guild) => ({
      id: guild.id,
      name: guild.name,
      icon: guild.icon,
      premium: owner.has(guild.id),
      mine: owner.get(guild.id) === session.user.id,
      memberCount: guild.memberCount,
    }));
    return { status, orders: orders.map(orderView), guilds };
  });

  app.post(`${BASE_PATH}/billing/orders`, { config: { rateLimit: { max: 10, timeWindow: "10 minutes" } } }, async (request) => {
    const session = await requireSession(request);
    const { method, plan } = (request.body ?? {}) as { method?: string; plan?: string };
    if (!method || !METHODS.includes(method as PaymentMethod)) throw new InferaError("Pick a payment method", { code: ErrorCode.VALIDATION_ERROR });
    return createOrder(session.user.id, method as PaymentMethod, plan === "ultra" ? "ultra" : "premium");
  });

  app.get(`${BASE_PATH}/billing/orders/:orderId`, async (request) => {
    const session = await requireSession(request);
    const { orderId } = request.params as { orderId: string };
    let order = await db.paymentOrder.findUnique({ where: { id: orderId } });
    if (!order || order.userId !== session.user.id) throw new InferaError("Order not found", { code: ErrorCode.NOT_FOUND });
    if (order.status === "pending" || order.status === "expired") {
      await refreshOrder(order).catch(() => undefined);
      order = (await db.paymentOrder.findUnique({ where: { id: orderId } })) ?? order;
    }
    return { order: orderView(order), premium: await services.premium.isUserPremium(session.user.id) };
  });

  app.post(`${BASE_PATH}/billing/redeem`, { config: { rateLimit: { max: 10, timeWindow: "10 minutes" } } }, async (request) => {
    const session = await requireSession(request);
    const { code } = (request.body ?? {}) as { code?: string };
    const result = await services.premium.redeem(session.user.id, String(code ?? ""));
    await services.platform.audit(session.user.id, "premium.redeem", null, { tier: result.tier }).catch(() => undefined);
    return { ...result, status: await services.premium.status(session.user.id) };
  });

  app.post(`${BASE_PATH}/billing/servers/:guildId`, async (request) => {
    const session = await requireSession(request);
    const { guildId } = request.params as { guildId: string };
    const access = await assertGuildAccess(session, guildId, { requireBot: true });
    requireConfigAccess(access);
    await services.premium.activate(session.user.id, guildId);
    await services.audit.record({ guildId, actorId: session.user.id, action: "premium.activate" });
    return { status: await services.premium.status(session.user.id) };
  });

  app.delete(`${BASE_PATH}/billing/servers/:guildId`, async (request) => {
    const session = await requireSession(request);
    const { guildId } = request.params as { guildId: string };
    await services.premium.deactivate(session.user.id, guildId);
    await services.audit.record({ guildId, actorId: session.user.id, action: "premium.deactivate" });
    return { status: await services.premium.status(session.user.id) };
  });

  app.get(`${BASE_PATH}/guilds/:guildId/premium`, async (request) => {
    const session = await requireSession(request);
    const { guildId } = request.params as { guildId: string };
    await assertGuildAccess(session, guildId, { requireBot: true });
    const row = await db.premiumGuild.findUnique({ where: { guildId } });
    return {
      premium: await services.premium.isGuildPremium(guildId),
      activatedBy: row?.userId ?? null,
      limits: await services.premium.limits(guildId),
      userPremium: await services.premium.isUserPremium(session.user.id),
    };
  });

  /* ---------------------------------------------------- provider hooks */

  await app.register(async (hooks) => {
    // Signatures are computed over the exact bytes, so keep the raw body.
    hooks.addContentTypeParser("application/json", { parseAs: "string" }, (_request, body, done) => done(null, body));
    hooks.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_request, body, done) => done(null, body));

    hooks.post(`${BASE_PATH}/billing/stripe/webhook`, { config: { rateLimit: false } }, async (request, reply) => {
      const raw = typeof request.body === "string" ? request.body : "";
      if (!verifyStripeSignature(raw, request.headers["stripe-signature"] as string | undefined)) return reply.code(400).send({ ok: false });
      const event = JSON.parse(raw) as { type: string; livemode?: boolean; data: { object: Record<string, unknown> } };
      await handleStripeEvent(event);
      return { received: true };
    });

    hooks.post(`${BASE_PATH}/billing/paypal/ipn`, { config: { rateLimit: false } }, async (request, reply) => {
      const raw = typeof request.body === "string" ? request.body : "";
      // PayPal expects a fast 200; verification happens right after.
      void handlePaypalIpn(raw).catch((error: unknown) => request.log.warn({ err: error }, "paypal ipn failed"));
      return reply.code(200).send("");
    });
  });
};

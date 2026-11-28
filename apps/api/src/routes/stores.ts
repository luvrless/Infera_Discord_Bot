import { parseJson } from "@infera/database";
import { ErrorCode, InferaError, MAX_STORE_PANELS_PER_GUILD, normalizeStoreSettings, renderStorePanel, type StoreProvider } from "@infera/shared";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { BASE_PATH, db, env, services } from "../lib/config";
import { assertGuildAccess, requireConfigAccess } from "../lib/auth";
import { requireSession } from "../lib/session";

const SNOWFLAKE = /^\d{17,20}$/;

function webhookUrl(id: string): string {
  return `${env.API_PUBLIC_URL.replace(/\/$/, "")}${BASE_PATH}/webhooks/stores/${id}`;
}

async function assertChannel(guildId: string, channelId: unknown): Promise<string> {
  if (typeof channelId !== "string" || !SNOWFLAKE.test(channelId)) throw new InferaError("Pick a channel", { code: ErrorCode.VALIDATION_ERROR });
  const channels = await services.discord.getGuildChannels(guildId);
  if (!channels.some((channel) => channel.id === channelId)) throw new InferaError("That channel isn't in this server", { code: ErrorCode.VALIDATION_ERROR });
  return channelId;
}

export const storeRoutes: FastifyPluginAsync = async (app) => {
  const access = async (request: FastifyRequest, admin = true) => {
    const session = await requireSession(request);
    const { guildId } = request.params as { guildId: string };
    const guildAccess = await assertGuildAccess(session, guildId, { requireBot: true });
    if (admin) requireConfigAccess(guildAccess);
    return { guildId, guildAccess, userId: session.user.id };
  };

  const store = async (guildId: string, storeId: string) => {
    const row = await services.stores.get(guildId, storeId);
    if (!row) throw new InferaError("Store not found", { code: ErrorCode.NOT_FOUND });
    return row;
  };

  // ----------------------------------------------------------------- stores
  app.get(`${BASE_PATH}/guilds/:guildId/stores`, async (request) => {
    const { guildId } = await access(request);
    const [stores, panels, claimCount] = await Promise.all([
      services.stores.list(guildId),
      services.stores.panels(guildId),
      db.storeClaim.count({ where: { guildId } }),
    ]);
    return {
      stores: stores.map((entry) => ({ ...entry, webhookUrl: webhookUrl(entry.id) })),
      panels: panels.map((panel) => ({ ...panel, productIds: parseJson<string[]>(panel.productIds, []), createdAt: panel.createdAt.toISOString() })),
      claimCount,
    };
  });

  /** Look up the shops on a key (SellAuth) before connecting. Nothing is saved. */
  app.post(`${BASE_PATH}/guilds/:guildId/stores/shops`, { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (request) => {
    await access(request);
    const body = (request.body ?? {}) as { provider?: string; apiKey?: string };
    if (!services.stores.isProvider(body.provider)) throw new InferaError("Unknown store provider", { code: ErrorCode.VALIDATION_ERROR });
    if (typeof body.apiKey !== "string" || body.apiKey.trim().length < 8) throw new InferaError("Enter your API key", { code: ErrorCode.VALIDATION_ERROR });
    return { shops: await services.stores.shopsForKey(body.provider, body.apiKey) };
  });

  app.post(`${BASE_PATH}/guilds/:guildId/stores`, { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (request) => {
    const { guildId, userId } = await access(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (!services.stores.isProvider(body.provider)) throw new InferaError("Unknown store provider", { code: ErrorCode.VALIDATION_ERROR });
    if (typeof body.apiKey !== "string") throw new InferaError("Enter your API key", { code: ErrorCode.VALIDATION_ERROR });
    const created = await services.stores.create(guildId, userId, {
      provider: body.provider as StoreProvider,
      name: typeof body.name === "string" ? body.name : undefined,
      apiKey: body.apiKey,
      shopId: typeof body.shopId === "string" || typeof body.shopId === "number" ? String(body.shopId) : null,
      storeUrl: typeof body.storeUrl === "string" ? body.storeUrl : null,
      webhookSecret: typeof body.webhookSecret === "string" ? body.webhookSecret : null,
    });
    await services.audit.record({ guildId, actorId: userId, action: "store.connect", targetId: created.id, metadata: { provider: created.provider } });
    return { store: { ...created, webhookUrl: webhookUrl(created.id) } };
  });

  app.patch(`${BASE_PATH}/guilds/:guildId/stores/:storeId`, async (request) => {
    const { guildId, userId } = await access(request);
    const { storeId } = request.params as { storeId: string };
    const body = (request.body ?? {}) as Record<string, unknown>;
    const updated = await services.stores.update(guildId, storeId, {
      name: typeof body.name === "string" ? body.name : undefined,
      apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
      storeUrl: body.storeUrl === null || typeof body.storeUrl === "string" ? (body.storeUrl as string | null) : undefined,
      webhookSecret: body.webhookSecret === null || typeof body.webhookSecret === "string" ? (body.webhookSecret as string | null) : undefined,
      settings: body.settings && typeof body.settings === "object" ? body.settings : undefined,
    });
    await services.audit.record({ guildId, actorId: userId, action: "store.update", targetId: storeId, metadata: { fields: Object.keys(body).filter((key) => key !== "apiKey" && key !== "webhookSecret") } });
    return { store: { ...updated, webhookUrl: webhookUrl(updated.id) } };
  });

  app.delete(`${BASE_PATH}/guilds/:guildId/stores/:storeId`, async (request) => {
    const { guildId, userId } = await access(request);
    const { storeId } = request.params as { storeId: string };
    const panels = await db.storePanel.findMany({ where: { guildId, connectionId: storeId } });
    for (const panel of panels) await services.discord.deleteMessage(panel.channelId, panel.messageId).catch(() => undefined);
    await services.stores.remove(guildId, storeId);
    await services.audit.record({ guildId, actorId: userId, action: "store.disconnect", targetId: storeId });
    return { ok: true };
  });

  app.get(`${BASE_PATH}/guilds/:guildId/stores/:storeId/products`, async (request) => {
    const { guildId } = await access(request);
    const { storeId } = request.params as { storeId: string };
    const fresh = (request.query as Record<string, unknown>).fresh === "1";
    const row = await store(guildId, storeId);
    const products = await services.stores.products(row, { fresh });
    return { products, fetchedAt: new Date().toISOString() };
  });

  app.get(`${BASE_PATH}/guilds/:guildId/stores/claims`, async (request) => {
    const { guildId } = await access(request);
    const storeId = (request.query as Record<string, unknown>).storeId;
    const claims = await services.stores.claims(guildId, typeof storeId === "string" ? storeId : undefined, 100);
    return {
      claims: claims.map((claim) => ({
        id: claim.id,
        storeId: claim.connectionId,
        invoiceId: claim.invoiceId,
        userId: claim.userId,
        products: parseJson<string[]>(claim.products, []),
        roles: parseJson<string[]>(claim.rolesGranted, []),
        total: claim.total,
        currency: claim.currency,
        createdAt: claim.createdAt.toISOString(),
      })),
    };
  });

  /** Release a claim so the invoice can be claimed again (e.g. wrong account). */
  app.delete(`${BASE_PATH}/guilds/:guildId/stores/claims/:claimId`, async (request) => {
    const { guildId, userId } = await access(request);
    const { claimId } = request.params as { claimId: string };
    const claim = await db.storeClaim.findFirst({ where: { id: claimId, guildId } });
    if (!claim) throw new InferaError("Claim not found", { code: ErrorCode.NOT_FOUND });
    await db.storeClaim.delete({ where: { id: claim.id } });
    await services.audit.record({ guildId, actorId: userId, action: "store.claim.release", targetId: claim.invoiceId, metadata: { userId: claim.userId } });
    return { ok: true };
  });

  // ----------------------------------------------------------------- panels
  app.post(`${BASE_PATH}/guilds/:guildId/stores/:storeId/panels`, async (request) => {
    const { guildId, userId } = await access(request);
    const { storeId } = request.params as { storeId: string };
    const body = (request.body ?? {}) as Record<string, unknown>;
    const row = await store(guildId, storeId);
    if ((await db.storePanel.count({ where: { guildId } })) >= MAX_STORE_PANELS_PER_GUILD)
      throw new InferaError(`A server can have up to ${MAX_STORE_PANELS_PER_GUILD} stock panels.`, { code: ErrorCode.VALIDATION_ERROR });
    const channelId = await assertChannel(guildId, body.channelId);
    const productIds = Array.isArray(body.productIds) ? body.productIds.filter((id): id is string => typeof id === "string").slice(0, 25) : [];
    const refreshMinutes = Math.min(60, Math.max(2, Math.round(Number(body.refreshMinutes) || 5)));
    const products = await services.stores.publicProducts(row);
    const panel = await db.storePanel.create({
      data: { guildId, connectionId: row.id, channelId, messageId: "pending", productIds: JSON.stringify(productIds), refreshMinutes, createdBy: userId },
    });
    try {
      const message = await services.discord.sendMessage(
        channelId,
        renderStorePanel({ id: row.id, provider: row.provider as StoreProvider, name: row.name, storeUrl: row.storeUrl, settings: normalizeStoreSettings(parseJson(row.settings, {})) }, products, {
          panelId: panel.id,
          productIds,
        }),
      );
      await db.storePanel.update({ where: { id: panel.id }, data: { messageId: message.id } });
      await services.audit.record({ guildId, actorId: userId, action: "store.panel.publish", targetId: panel.id, metadata: { channelId } });
      return { panel: { ...panel, messageId: message.id, productIds } };
    } catch (error) {
      await db.storePanel.delete({ where: { id: panel.id } }).catch(() => undefined);
      throw new InferaError("Couldn't post in that channel. Check that INFERA can send messages and embeds there.", { code: ErrorCode.VALIDATION_ERROR });
      void error;
    }
  });

  app.delete(`${BASE_PATH}/guilds/:guildId/stores/panels/:panelId`, async (request) => {
    const { guildId, userId } = await access(request);
    const { panelId } = request.params as { panelId: string };
    const panel = await db.storePanel.findFirst({ where: { id: panelId, guildId } });
    if (!panel) throw new InferaError("Panel not found", { code: ErrorCode.NOT_FOUND });
    await services.discord.deleteMessage(panel.channelId, panel.messageId).catch(() => undefined);
    await db.storePanel.delete({ where: { id: panel.id } });
    await services.audit.record({ guildId, actorId: userId, action: "store.panel.delete", targetId: panel.id });
    return { ok: true };
  });

  // --------------------------------------------------------------- webhooks
  /** SellAuth HTTP notifications. Signed with HMAC-SHA256 (X-Signature). */
  app.post(`${BASE_PATH}/webhooks/stores/:storeId`, { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (request, reply) => {
    const { storeId } = request.params as { storeId: string };
    const row = await services.stores.findForWebhook(storeId);
    if (!row) return reply.code(404).send({ ok: false });
    const payload = JSON.stringify(request.body ?? {});
    const signature = request.headers["x-signature"];
    if (!services.stores.verifyWebhook(row, payload, typeof signature === "string" ? signature : undefined)) return reply.code(401).send({ ok: false });

    // Replays: SellAuth sends an Idempotency-Key header per event.
    const idem = request.headers["idempotency-key"];
    if (typeof idem === "string" && idem) {
      const seen = await services.cache.get<boolean>(`infera:store:idem:${idem}`);
      if (seen) return { ok: true };
      await services.cache.set(`infera:store:idem:${idem}`, true, 86_400);
    }

    const body = (request.body ?? {}) as { event?: string; data?: Record<string, unknown> };
    const settings = normalizeStoreSettings(parseJson(row.settings, {}));
    const event = String(body.event ?? "");
    try {
      if (event === "NOTIFICATION.SHOP_INVOICE_PROCESSED" && settings.salesChannelId && body.data?.invoice_id !== undefined) {
        const invoice = await services.stores.invoiceFor(row, String(body.data.invoice_id));
        if (invoice && invoice.status === "completed") {
          await services.discord.sendMessage(settings.salesChannelId, {
            embeds: [
              {
                title: "🛒 New sale",
                description: `**${invoice.productNames.join(", ").slice(0, 300) || "A product"}**\n${invoice.total} ${invoice.currency}`,
                color: 0x22c55e,
                footer: { text: row.name },
                timestamp: new Date().toISOString(),
              },
            ],
            allowed_mentions: { parse: [] },
          });
        }
      } else if (event === "NOTIFICATION.SHOP_PRODUCT_OUT_OF_STOCK" && settings.outOfStockAlerts && settings.alertChannelId) {
        const productId = String(body.data?.product_id ?? "");
        const products = await services.stores.products(row, { fresh: true }).catch(() => []);
        const product = products.find((entry) => entry.id === productId);
        await services.discord.sendMessage(settings.alertChannelId, {
          embeds: [{ title: "🔴 Out of stock", description: `**${product?.name ?? `Product ${productId}`}** just sold out.`, color: 0xef4444, footer: { text: row.name } }],
          allowed_mentions: { parse: [] },
        });
      }
    } catch (error) {
      request.log.warn({ err: error, storeId }, "store webhook handling failed");
    }
    return { ok: true };
  });
};

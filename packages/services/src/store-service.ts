import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { parseJson, toJson, type PrismaClient, type StoreConnection } from "@infera/database";
import {
  ErrorCode,
  InferaError,
  MAX_STORES_PER_GUILD,
  STORE_PROVIDERS,
  normalizeStoreSettings,
  type Cache,
  type StoreInvoice,
  type StoreInvoiceStatus,
  type StoreProduct,
  type StoreProvider,
  type StoreSettings,
} from "@infera/shared";

/* ------------------------------------------------------------------ crypto */

function cipherKey(): Buffer {
  const hex = process.env.ENCRYPTION_KEY ?? "";
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error("ENCRYPTION_KEY is not configured");
  return Buffer.from(hex, "hex");
}

function encrypt(value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", cipherKey(), iv);
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}

function decrypt(payload: string): string | null {
  const [iv, tag, data] = payload.split(".");
  if (!iv || !tag || !data) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", cipherKey(), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/* --------------------------------------------------------------- providers */

class StoreApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function call(url: string, headers: Record<string, string>): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url, { headers: { Accept: "application/json", ...headers }, signal: controller.signal });
    const text = await response.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!response.ok) {
      const message =
        (body && typeof body === "object" && ((body as Record<string, unknown>).message || (body as Record<string, unknown>).error)) ||
        `HTTP ${response.status}`;
      if (response.status === 401 || response.status === 403) throw new StoreApiError("The store rejected the API key.", response.status);
      if (response.status === 404) throw new StoreApiError("Not found in the store.", 404);
      if (response.status === 429) throw new StoreApiError("The store is rate limiting requests. Try again in a minute.", 429);
      throw new StoreApiError(String(message).slice(0, 200), response.status);
    }
    return body;
  } catch (error) {
    if (error instanceof StoreApiError) throw error;
    if ((error as Error).name === "AbortError") throw new StoreApiError("The store didn't answer in time.", 504);
    throw new StoreApiError("Couldn't reach the store.", 502);
  } finally {
    clearTimeout(timer);
  }
}

const str = (value: unknown, fallback = ""): string => (value === null || value === undefined ? fallback : String(value));
const num = (value: unknown): number | null => {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
};
const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

export interface StoreShop {
  id: string;
  name: string;
  url: string | null;
  currency: string | null;
}

interface ProviderAdapter {
  shops(apiKey: string): Promise<StoreShop[]>;
  products(apiKey: string, shopId: string | null, storeUrl: string | null): Promise<StoreProduct[]>;
  invoice(apiKey: string, shopId: string | null, invoiceId: string): Promise<StoreInvoice | null>;
}

/** SellAuth: https://api.sellauth.com/v1 (docs.sellauth.com/api-reference). */
const sellauth: ProviderAdapter = {
  async shops(apiKey) {
    const body = await call("https://api.sellauth.com/v1/shops", { Authorization: `Bearer ${apiKey}` });
    const list = Array.isArray(body) ? body : Array.isArray(record(body).data) ? (record(body).data as unknown[]) : [];
    return list.map((raw) => {
      const shop = record(raw);
      const subdomain = str(shop.subdomain);
      return {
        id: str(shop.id),
        name: str(shop.name, "Shop"),
        url: subdomain ? `https://${subdomain}.mysellauth.com` : null,
        currency: shop.currency ? str(shop.currency) : null,
      };
    });
  },

  async products(apiKey, shopId, storeUrl) {
    if (!shopId) throw new StoreApiError("A SellAuth shop ID is required.", 400);
    const products: StoreProduct[] = [];
    for (let page = 1; page <= 5; page += 1) {
      const body = record(
        await call(`https://api.sellauth.com/v1/shops/${encodeURIComponent(shopId)}/products?perPage=100&page=${page}`, {
          Authorization: `Bearer ${apiKey}`,
        }),
      );
      const data = Array.isArray(body.data) ? body.data : [];
      for (const raw of data) {
        const product = record(raw);
        const variants = (Array.isArray(product.variants) ? product.variants : []).map((rawVariant) => {
          const variant = record(rawVariant);
          const stock = num(variant.stock);
          return { id: str(variant.id), name: str(variant.name, "Default"), price: str(variant.price), stock: stock === null || stock < 0 ? null : stock };
        });
        let stock: number | null;
        if (variants.length) stock = variants.some((variant) => variant.stock === null) ? null : variants.reduce((sum, variant) => sum + (variant.stock ?? 0), 0);
        else {
          const count = num(product.stock_count) ?? num(product.stock);
          stock = count === null || count < 0 ? null : count;
        }
        const firstVariant = variants[0];
        const url =
          storeUrl && firstVariant
            ? `${storeUrl.replace(/\/$/, "")}/checkout-link?cart[0][productId]=${encodeURIComponent(str(product.id))}&cart[0][variantId]=${encodeURIComponent(firstVariant.id)}&cart[0][quantity]=1`
            : null;
        products.push({
          id: str(product.id),
          name: str(product.name, "Product"),
          price: firstVariant?.price || str(product.price),
          currency: str(product.currency, "USD"),
          stock,
          hideCount: product.hide_stock_count === true,
          visibility: str(product.visibility, "public"),
          url,
          sold: num(product.products_sold),
          variants,
        });
      }
      const lastPage = num(body.last_page) ?? 1;
      if (page >= lastPage) break;
    }
    return products;
  },

  async invoice(apiKey, shopId, invoiceId) {
    if (!shopId) throw new StoreApiError("A SellAuth shop ID is required.", 400);
    let body: Record<string, unknown>;
    try {
      body = record(
        await call(`https://api.sellauth.com/v1/shops/${encodeURIComponent(shopId)}/invoices/${encodeURIComponent(invoiceId)}`, {
          Authorization: `Bearer ${apiKey}`,
        }),
      );
    } catch (error) {
      if (error instanceof StoreApiError && error.status === 404) return null;
      throw error;
    }
    const invoice = record(body.data && !body.id ? body.data : body);
    if (!invoice.id) return null;
    const rawStatus = str(invoice.status);
    const map: Record<string, StoreInvoiceStatus> = {
      completed: "completed",
      partially_completed: "completed",
      pending: "pending",
      confirming: "pending",
      cancelled: "cancelled",
      expired: "cancelled",
      failed: "failed",
      refunded: "refunded",
      charged_back: "refunded",
    };
    const items = Array.isArray(invoice.items) ? invoice.items.map(record) : [];
    const productIds = items.map((item) => str(item.product_id)).filter(Boolean);
    const productNames = items.map((item) => str(record(item.product).name) || str(item.custom_name)).filter(Boolean);
    return {
      id: str(invoice.unique_id) || str(invoice.id),
      status: map[rawStatus] ?? "other",
      rawStatus,
      email: invoice.email ? str(invoice.email) : null,
      total: str(invoice.price),
      currency: str(invoice.currency, "USD"),
      productIds,
      productNames,
      createdAt: invoice.created_at ? str(invoice.created_at) : null,
    };
  },
};

/** Sellix (beta): https://dev.sellix.io/v1, official SDK @sellix/node-sdk. */
const sellix: ProviderAdapter = {
  async shops() {
    return [];
  },

  async products(apiKey, shopId, storeUrl) {
    const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}` };
    if (shopId) headers["X-Sellix-Merchant"] = shopId;
    const body = record(await call("https://dev.sellix.io/v1/products", headers));
    const list = Array.isArray(record(body.data).products) ? (record(body.data).products as unknown[]) : [];
    return list.map((raw) => {
      const product = record(raw);
      const stock = num(product.stock);
      const hidden = product.unlisted === 1 || product.unlisted === true || product.private === 1 || product.private === true;
      const id = str(product.uniqid) || str(product.id);
      return {
        id,
        name: str(product.title, "Product"),
        price: str(product.price_display ?? product.price),
        currency: str(product.currency, "USD"),
        stock: stock === null || stock < 0 ? null : stock,
        hideCount: false,
        visibility: hidden ? "unlisted" : "public",
        url: storeUrl && id ? `${storeUrl.replace(/\/$/, "")}/product/${encodeURIComponent(id)}` : null,
        sold: null,
        variants: [],
      };
    });
  },

  async invoice(apiKey, shopId, invoiceId) {
    const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}` };
    if (shopId) headers["X-Sellix-Merchant"] = shopId;
    let body: Record<string, unknown>;
    try {
      body = record(await call(`https://dev.sellix.io/v1/orders/${encodeURIComponent(invoiceId)}`, headers));
    } catch (error) {
      if (error instanceof StoreApiError && error.status === 404) return null;
      throw error;
    }
    const order = record(record(body.data).order);
    if (!order.uniqid) return null;
    const rawStatus = str(order.status).toUpperCase();
    const map: Record<string, StoreInvoiceStatus> = {
      COMPLETED: "completed",
      PENDING: "pending",
      WAITING_FOR_CONFIRMATIONS: "pending",
      PARTIAL: "pending",
      VOIDED: "cancelled",
      REFUNDED: "refunded",
      REVERSED: "refunded",
    };
    const created = num(order.created_at);
    return {
      id: str(order.uniqid),
      status: map[rawStatus] ?? "other",
      rawStatus: rawStatus.toLowerCase(),
      email: order.customer_email ? str(order.customer_email) : null,
      total: str(order.total_display ?? order.total),
      currency: str(order.currency, "USD"),
      productIds: order.product_id ? [str(order.product_id)] : [],
      productNames: order.product_title ? [str(order.product_title)] : [],
      createdAt: created ? new Date(created * 1000).toISOString() : null,
    };
  },
};

const ADAPTERS: Record<StoreProvider, ProviderAdapter> = { sellauth, sellix };

/* ----------------------------------------------------------------- service */

export interface PublicStore {
  id: string;
  provider: StoreProvider;
  name: string;
  shopId: string | null;
  storeUrl: string | null;
  keyHint: string;
  hasWebhookSecret: boolean;
  settings: StoreSettings;
  lastSyncAt: string | null;
  lastError: string | null;
  createdAt: string;
}

export interface ClaimResult {
  ok: boolean;
  reason?: "disabled" | "not_found" | "email" | "not_paid" | "claimed" | "claimed_by_you" | "error";
  message: string;
  invoice?: StoreInvoice;
  roles?: string[];
}

function toPublic(row: StoreConnection): PublicStore {
  return {
    id: row.id,
    provider: row.provider as StoreProvider,
    name: row.name,
    shopId: row.shopId,
    storeUrl: row.storeUrl,
    keyHint: row.keyHint,
    hasWebhookSecret: Boolean(row.webhookSecretEnc),
    settings: normalizeStoreSettings(parseJson(row.settings, {})),
    lastSyncAt: row.lastSyncAt?.toISOString() ?? null,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
  };
}

function cleanUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

function friendly(error: unknown): string {
  if (error instanceof StoreApiError) return error.message;
  return "Something went wrong talking to the store.";
}

export class StoreService {
  constructor(
    private readonly db: PrismaClient,
    private readonly cache: Cache,
  ) {}

  isProvider(value: unknown): value is StoreProvider {
    return typeof value === "string" && (STORE_PROVIDERS as string[]).includes(value);
  }

  async list(guildId: string): Promise<PublicStore[]> {
    const rows = await this.db.storeConnection.findMany({ where: { guildId }, orderBy: { createdAt: "asc" } });
    return rows.map(toPublic);
  }

  async get(guildId: string, id: string): Promise<StoreConnection | null> {
    return this.db.storeConnection.findFirst({ where: { id, guildId } });
  }

  async getPublic(guildId: string, id: string): Promise<PublicStore | null> {
    const row = await this.get(guildId, id);
    return row ? toPublic(row) : null;
  }

  /** List shops for a key (SellAuth) so the dashboard can offer a picker. */
  async shopsForKey(provider: StoreProvider, apiKey: string): Promise<StoreShop[]> {
    try {
      return await ADAPTERS[provider].shops(apiKey.trim());
    } catch (error) {
      throw new InferaError(friendly(error), { code: ErrorCode.VALIDATION_ERROR });
    }
  }

  /** Set by the container: how many stores this server may connect. */
  maxStores?: (guildId: string) => Promise<number>;

  async create(
    guildId: string,
    userId: string,
    input: { provider: StoreProvider; name?: string; apiKey: string; shopId?: string | null; storeUrl?: string | null; webhookSecret?: string | null },
  ): Promise<PublicStore> {
    const count = await this.db.storeConnection.count({ where: { guildId } });
    if (this.maxStores) {
      const max = await this.maxStores(guildId);
      if (count >= max) throw new InferaError(max === 0 ? "Store integrations are a Premium feature. Activate INFERA Premium on this server to connect a store." : `Your plan allows up to ${max} stores.`, { code: ErrorCode.FORBIDDEN, details: ["premium_required"] });
    }
    if (count >= MAX_STORES_PER_GUILD) throw new InferaError(`A server can connect up to ${MAX_STORES_PER_GUILD} stores.`, { code: ErrorCode.VALIDATION_ERROR });
    const apiKey = input.apiKey.trim();
    if (apiKey.length < 8 || apiKey.length > 500) throw new InferaError("That API key doesn't look right.", { code: ErrorCode.VALIDATION_ERROR });
    const shopId = input.shopId ? String(input.shopId).trim().slice(0, 100) : null;
    if (input.provider === "sellauth" && !/^\d{1,12}$/.test(shopId ?? "")) throw new InferaError("Pick your SellAuth shop.", { code: ErrorCode.VALIDATION_ERROR });
    let storeUrl = cleanUrl(input.storeUrl);
    let name = (input.name ?? "").trim().slice(0, 60);

    // Verify the key against the real store before saving anything.
    try {
      if (input.provider === "sellauth") {
        const shops = await sellauth.shops(apiKey);
        const shop = shops.find((entry) => entry.id === shopId);
        if (!shop) throw new StoreApiError("That shop isn't on this API key.", 400);
        storeUrl ??= shop.url;
        name ||= shop.name;
      }
      await ADAPTERS[input.provider].products(apiKey, shopId, storeUrl);
    } catch (error) {
      throw new InferaError(`Couldn't connect: ${friendly(error)}`, { code: ErrorCode.VALIDATION_ERROR });
    }

    const row = await this.db.storeConnection.create({
      data: {
        guildId,
        provider: input.provider,
        name: name || (input.provider === "sellauth" ? "SellAuth store" : "Sellix store"),
        shopId,
        apiKeyEnc: encrypt(apiKey),
        keyHint: apiKey.slice(-4),
        webhookSecretEnc: input.webhookSecret?.trim() ? encrypt(input.webhookSecret.trim()) : null,
        storeUrl,
        settings: toJson(normalizeStoreSettings({})),
        lastSyncAt: new Date(),
        createdBy: userId,
      },
    });
    return toPublic(row);
  }

  async update(
    guildId: string,
    id: string,
    input: { name?: string; apiKey?: string; storeUrl?: string | null; webhookSecret?: string | null; settings?: unknown },
  ): Promise<PublicStore> {
    const row = await this.get(guildId, id);
    if (!row) throw new InferaError("Store not found", { code: ErrorCode.NOT_FOUND });
    const data: Record<string, unknown> = {};
    if (typeof input.name === "string" && input.name.trim()) data.name = input.name.trim().slice(0, 60);
    if (input.storeUrl !== undefined) data.storeUrl = cleanUrl(input.storeUrl);
    if (input.webhookSecret !== undefined) data.webhookSecretEnc = input.webhookSecret?.trim() ? encrypt(input.webhookSecret.trim()) : null;
    if (input.settings !== undefined) data.settings = toJson(normalizeStoreSettings({ ...normalizeStoreSettings(parseJson(row.settings, {})), ...(input.settings as object) }));
    if (typeof input.apiKey === "string" && input.apiKey.trim()) {
      const apiKey = input.apiKey.trim();
      try {
        await ADAPTERS[row.provider as StoreProvider].products(apiKey, row.shopId, row.storeUrl);
      } catch (error) {
        throw new InferaError(`The new key didn't work: ${friendly(error)}`, { code: ErrorCode.VALIDATION_ERROR });
      }
      data.apiKeyEnc = encrypt(apiKey);
      data.keyHint = apiKey.slice(-4);
      data.lastError = null;
    }
    const updated = await this.db.storeConnection.update({ where: { id }, data });
    await this.cache.del(`infera:store:products:${id}`);
    return toPublic(updated);
  }

  async remove(guildId: string, id: string): Promise<void> {
    const row = await this.get(guildId, id);
    if (!row) return;
    await this.db.storePanel.deleteMany({ where: { connectionId: id } });
    await this.db.storeConnection.delete({ where: { id } });
    await this.cache.del(`infera:store:products:${id}`);
  }

  private key(row: StoreConnection): string {
    const key = decrypt(row.apiKeyEnc);
    if (!key) throw new InferaError("The saved API key can't be read. Enter it again in the dashboard.", { code: ErrorCode.VALIDATION_ERROR });
    return key;
  }

  /** Live products, cached for 60 seconds per store. */
  async products(row: StoreConnection, options: { fresh?: boolean } = {}): Promise<StoreProduct[]> {
    const cacheKey = `infera:store:products:${row.id}`;
    if (!options.fresh) {
      const cached = await this.cache.get<StoreProduct[]>(cacheKey);
      if (cached) return cached;
    }
    try {
      const products = await ADAPTERS[row.provider as StoreProvider].products(this.key(row), row.shopId, row.storeUrl);
      await this.cache.set(cacheKey, products, 60);
      await this.db.storeConnection.update({ where: { id: row.id }, data: { lastSyncAt: new Date(), lastError: null } }).catch(() => undefined);
      return products;
    } catch (error) {
      if (error instanceof InferaError) throw error;
      const message = friendly(error);
      await this.db.storeConnection.update({ where: { id: row.id }, data: { lastError: message } }).catch(() => undefined);
      throw new InferaError(message, { code: ErrorCode.VALIDATION_ERROR });
    }
  }

  /** Products that buyers can see (public), for panels and commands. */
  async publicProducts(row: StoreConnection): Promise<StoreProduct[]> {
    return (await this.products(row)).filter((product) => product.visibility === "public");
  }

  async claims(guildId: string, connectionId?: string, take = 50) {
    return this.db.storeClaim.findMany({
      where: { guildId, ...(connectionId ? { connectionId } : {}) },
      orderBy: { createdAt: "desc" },
      take: Math.min(200, take),
    });
  }

  /**
   * Verify a purchase. The buyer must give the invoice id AND the e-mail on the
   * invoice, so invoice ids (which can be sequential) can't be guessed.
   */
  async claim(row: StoreConnection, userId: string, invoiceId: string, email: string): Promise<ClaimResult> {
    const settings = normalizeStoreSettings(parseJson(row.settings, {}));
    if (!settings.claimEnabled) return { ok: false, reason: "disabled", message: "Purchase claiming is turned off for this store." };
    const id = invoiceId.trim().slice(0, 100);
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) return { ok: false, reason: "not_found", message: "That invoice ID isn't valid." };

    // Throttle guesses: 6 tries per user per 10 minutes.
    const attemptsKey = `infera:store:claimtries:${row.id}:${userId}`;
    const attempts = (await this.cache.get<number>(attemptsKey)) ?? 0;
    if (attempts >= 6) return { ok: false, reason: "error", message: "Too many attempts. Try again in a few minutes." };
    await this.cache.set(attemptsKey, attempts + 1, 600);

    let invoice: StoreInvoice | null;
    try {
      invoice = await ADAPTERS[row.provider as StoreProvider].invoice(this.key(row), row.shopId, id);
    } catch (error) {
      return { ok: false, reason: "error", message: friendly(error) };
    }
    if (!invoice) return { ok: false, reason: "not_found", message: "No invoice with that ID was found." };
    if (!invoice.email || invoice.email.trim().toLowerCase() !== email.trim().toLowerCase())
      return { ok: false, reason: "email", message: "The e-mail doesn't match that invoice." };
    if (invoice.status !== "completed") return { ok: false, reason: "not_paid", message: `That invoice isn't completed yet (status: ${invoice.rawStatus || "unknown"}).` };

    const existing = await this.db.storeClaim.findFirst({ where: { connectionId: row.id, invoiceId: { in: [id, invoice.id] } } });
    if (existing) {
      return existing.userId === userId
        ? { ok: false, reason: "claimed_by_you", message: "You already claimed this purchase.", invoice }
        : { ok: false, reason: "claimed", message: "This purchase was already claimed by another member." };
    }
    const roles = [...new Set([...settings.claimRoles, ...invoice.productIds.flatMap((productId) => settings.productRoles[productId] ?? [])])];
    try {
      await this.db.storeClaim.create({
        data: {
          guildId: row.guildId,
          connectionId: row.id,
          invoiceId: invoice.id,
          userId,
          products: toJson(invoice.productNames),
          rolesGranted: toJson(roles),
          total: invoice.total,
          currency: invoice.currency,
        },
      });
    } catch {
      return { ok: false, reason: "claimed", message: "This purchase was already claimed." };
    }
    await this.cache.del(attemptsKey);
    return { ok: true, message: "Purchase verified.", invoice, roles };
  }

  /* --------------------------------------------------------------- panels */

  async panels(guildId: string) {
    return this.db.storePanel.findMany({ where: { guildId }, orderBy: { createdAt: "asc" } });
  }

  /** Verify a SellAuth webhook (HMAC-SHA256 of the JSON body, X-Signature header). */
  verifyWebhook(row: StoreConnection, payload: string, signature: string | undefined): boolean {
    if (!row.webhookSecretEnc || !signature) return false;
    const secret = decrypt(row.webhookSecretEnc);
    if (!secret) return false;
    const expected = createHmac("sha256", secret).update(payload).digest("hex");
    const a = Buffer.from(expected);
    const b = Buffer.from(signature.trim().toLowerCase());
    return a.length === b.length && timingSafeEqual(a, b);
  }

  async findForWebhook(id: string): Promise<StoreConnection | null> {
    return this.db.storeConnection.findUnique({ where: { id } });
  }

  async invoiceFor(row: StoreConnection, invoiceId: string): Promise<StoreInvoice | null> {
    try {
      return await ADAPTERS[row.provider as StoreProvider].invoice(this.key(row), row.shopId, invoiceId);
    } catch {
      return null;
    }
  }
}

/**
 * Store integrations (SellAuth, Sellix). Shared by the API, the bot and the
 * dashboard mirror. Provider data is never invented: everything shown comes
 * from the store's own API.
 */

export type StoreProvider = "sellauth" | "sellix";
export const STORE_PROVIDERS: StoreProvider[] = ["sellauth", "sellix"];

export const STORE_PROVIDER_META: Record<StoreProvider, { label: string; beta: boolean; needsShopId: boolean; keyUrl: string }> = {
  sellauth: { label: "SellAuth", beta: false, needsShopId: true, keyUrl: "https://dash.sellauth.com/api" },
  sellix: { label: "Sellix", beta: true, needsShopId: false, keyUrl: "https://dashboard.sellix.io/settings/security" },
};

/** Max stores per server. */
export const MAX_STORES_PER_GUILD = 5;
/** Max live stock panels per server. */
export const MAX_STORE_PANELS_PER_GUILD = 10;

export interface StoreVariant {
  id: string;
  name: string;
  price: string;
  /** null = unlimited. */
  stock: number | null;
}

export interface StoreProduct {
  id: string;
  name: string;
  price: string;
  currency: string;
  /** Total stock. null = unlimited. */
  stock: number | null;
  /** The store hides the exact count; show only in/out of stock. */
  hideCount: boolean;
  visibility: string;
  url: string | null;
  sold: number | null;
  variants: StoreVariant[];
}

export type StoreInvoiceStatus = "completed" | "pending" | "cancelled" | "refunded" | "failed" | "other";

export interface StoreInvoice {
  id: string;
  status: StoreInvoiceStatus;
  rawStatus: string;
  email: string | null;
  total: string;
  currency: string;
  productIds: string[];
  productNames: string[];
  createdAt: string | null;
}

export interface StoreSettings {
  /** Roles every verified buyer gets on claim. */
  claimRoles: string[];
  /** Extra roles per product id. */
  productRoles: Record<string, string[]>;
  claimEnabled: boolean;
  /** Log channel for claims. */
  claimLogChannelId: string | null;
  /** Channel for restock / out-of-stock alerts. */
  alertChannelId: string | null;
  alertRoleId: string | null;
  restockAlerts: boolean;
  outOfStockAlerts: boolean;
  /** Channel for sale announcements (from the store webhook). */
  salesChannelId: string | null;
  /** Show buyer-facing panel buttons. */
  panelColor: string;
  panelTitle: string;
  panelDescription: string;
  showSold: boolean;
}

const SNOWFLAKE = /^\d{17,20}$/;
const HEX = /^#[0-9a-fA-F]{6}$/;
const ids = (value: unknown): string[] =>
  Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === "string" && SNOWFLAKE.test(id)))].slice(0, 10) : [];
const snowflake = (value: unknown): string | null => (typeof value === "string" && SNOWFLAKE.test(value) ? value : null);
const bool = (value: unknown, fallback: boolean): boolean => (typeof value === "boolean" ? value : fallback);
const text = (value: unknown, max: number, fallback: string): string => (typeof value === "string" ? value.slice(0, max) : fallback);

export function normalizeStoreSettings(raw: unknown): StoreSettings {
  const value = (raw ?? {}) as Record<string, unknown>;
  const productRoles: Record<string, string[]> = {};
  if (value.productRoles && typeof value.productRoles === "object") {
    for (const [productId, roles] of Object.entries(value.productRoles as Record<string, unknown>).slice(0, 100)) {
      const list = ids(roles);
      if (/^[A-Za-z0-9_-]{1,64}$/.test(productId) && list.length) productRoles[productId] = list;
    }
  }
  return {
    claimRoles: ids(value.claimRoles),
    productRoles,
    claimEnabled: bool(value.claimEnabled, true),
    claimLogChannelId: snowflake(value.claimLogChannelId),
    alertChannelId: snowflake(value.alertChannelId),
    alertRoleId: snowflake(value.alertRoleId),
    restockAlerts: bool(value.restockAlerts, true),
    outOfStockAlerts: bool(value.outOfStockAlerts, true),
    salesChannelId: snowflake(value.salesChannelId),
    panelColor: typeof value.panelColor === "string" && HEX.test(value.panelColor) ? value.panelColor : "#3B82F6",
    panelTitle: text(value.panelTitle, 100, "Live stock"),
    panelDescription: text(value.panelDescription, 500, ""),
    showSold: bool(value.showSold, false),
  };
}

/** Custom ids for store components. */
export const STORE_IDS = {
  claim: (connectionId: string) => `store:claim:${connectionId}`,
  claimModal: (connectionId: string) => `store:claimf:${connectionId}`,
  refresh: (panelId: string) => `store:refresh:${panelId}`,
};

export function formatStock(product: Pick<StoreProduct, "stock" | "hideCount">): string {
  if (product.stock === null) return "∞ Unlimited";
  if (product.stock <= 0) return "Out of stock";
  if (product.hideCount) return "In stock";
  return `${product.stock} in stock`;
}

export function stockEmoji(stock: number | null): string {
  if (stock === null) return "🟢";
  if (stock <= 0) return "🔴";
  if (stock <= 5) return "🟡";
  return "🟢";
}

export interface StorePanelStore {
  id: string;
  provider: StoreProvider;
  name: string;
  storeUrl: string | null;
  settings: StoreSettings;
}

/**
 * Raw Discord message body for a live stock panel. Used by the API (REST) and
 * by the bot when it refreshes the panel.
 */
export function renderStorePanel(
  store: StorePanelStore,
  products: StoreProduct[],
  options: { panelId: string; productIds?: string[]; error?: string | null },
): Record<string, unknown> {
  const { settings } = store;
  const wanted = options.productIds?.length ? products.filter((product) => options.productIds!.includes(product.id)) : products;
  const shown = wanted.slice(0, 25);
  const now = Math.floor(Date.now() / 1000);
  const fields = shown.map((product) => {
    const parts = [`${stockEmoji(product.stock)} **${formatStock(product)}**`];
    if (product.price) parts.push(`${product.price} ${product.currency}`);
    if (settings.showSold && product.sold !== null) parts.push(`${product.sold} sold`);
    let value = parts.join(" · ");
    const variants = product.variants.filter((variant) => variant.name && variant.name !== "Default");
    if (variants.length > 1)
      value +=
        "\n" +
        variants
          .slice(0, 6)
          .map((variant) => `└ ${variant.name}: ${variant.stock === null ? "∞" : product.hideCount ? (variant.stock > 0 ? "in stock" : "out") : variant.stock}${variant.price ? ` · ${variant.price}` : ""}`)
          .join("\n");
    return { name: product.name.slice(0, 256), value: value.slice(0, 1024), inline: variants.length <= 1 };
  });
  const inStock = shown.filter((product) => product.stock === null || product.stock > 0).length;
  const description = [
    settings.panelDescription,
    options.error
      ? `⚠️ ${options.error}`
      : shown.length
        ? `**${inStock}/${shown.length}** products in stock`
        : "No public products in this store yet.",
    `-# Live from ${STORE_PROVIDER_META[store.provider].label} · updated <t:${now}:R>`,
  ]
    .filter(Boolean)
    .join("\n");
  const color = Number.parseInt(settings.panelColor.slice(1), 16);

  const mainRow: Record<string, unknown>[] = [];
  if (settings.claimEnabled) mainRow.push({ type: 2, style: 1, label: "Claim purchase", emoji: { name: "🧾" }, custom_id: STORE_IDS.claim(store.id) });
  mainRow.push({ type: 2, style: 2, label: "Refresh", emoji: { name: "🔄" }, custom_id: STORE_IDS.refresh(options.panelId) });
  if (store.storeUrl) mainRow.push({ type: 2, style: 5, label: "Open store", emoji: { name: "🛒" }, url: store.storeUrl });

  const buy = shown.filter((product) => product.url && (product.stock === null || product.stock > 0)).slice(0, 10);
  const rows: Record<string, unknown>[] = [{ type: 1, components: mainRow }];
  for (let i = 0; i < buy.length; i += 5)
    rows.push({
      type: 1,
      components: buy.slice(i, i + 5).map((product) => ({ type: 2, style: 5, label: `Buy ${product.name}`.slice(0, 80), url: product.url })),
    });

  return {
    embeds: [{ title: settings.panelTitle || store.name, description, color, fields }],
    components: rows,
    allowed_mentions: { parse: [] },
  };
}

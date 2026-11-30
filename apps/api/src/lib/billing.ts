import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import type { PaymentOrder } from "@infera/database";
import {
  CRYPTO_ADDRESSES,
  CRYPTO_INFO,
  CRYPTO_METHODS,
  ErrorCode,
  IS_COMPONENTS_V2,
  InferaError,
  PREMIUM_CURRENCY,
  PREMIUM_PRICE_CENTS,
  PLAN_PRICES,
  ULTRA_FEATURES,
  type PremiumTier,
  createLogger,
  type CryptoMethod,
  type PaymentMethod,
} from "@infera/shared";
import { cache, db, env, services } from "./config";

/**
 * Premium payments. An order is only marked paid after the payment is proven:
 *  - Stripe: a webhook with a valid Stripe signature, payment_status "paid", the exact amount and currency;
 *  - PayPal: an IPN message PayPal itself confirms as VERIFIED, Completed, to our account, exact amount;
 *  - Crypto: an on-chain transfer to our address with the order's unique amount and enough confirmations.
 * Every transaction reference can pay one order only (unique txRef).
 */

const log = createLogger("billing");
const ORDER_TTL_MS = 60 * 60_000;
const CONFIRM_GRACE_MS = 6 * 60 * 60_000;
const API_ORIGIN = (process.env.API_PUBLIC_ORIGIN ?? "https://api.infera.wtf").replace(/\/$/, "");
const WEB = env.WEB_APP_ORIGIN.includes("localhost") ? "https://infera.wtf" : env.WEB_APP_ORIGIN.replace(/\/$/, "");
const STRIPE_LINK = process.env.STRIPE_PAYMENT_LINK ?? "";
const STRIPE_ULTRA_LINK = process.env.STRIPE_ULTRA_LINK ?? "";
const STRIPE_SECRET = process.env.STRIPE_WEBHOOK_SECRET ?? "";
const PAYPAL_EMAIL = (process.env.PAYPAL_RECEIVER_EMAIL ?? "").trim().toLowerCase();
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SOLANA_RPC = process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";

export const isCrypto = (method: string): method is CryptoMethod => (CRYPTO_METHODS as readonly string[]).includes(method);

export function billingConfig() {
  return {
    priceCents: PREMIUM_PRICE_CENTS,
    ultraPriceCents: PLAN_PRICES.ultra,
    ultraFeatures: ULTRA_FEATURES,
    currency: PREMIUM_CURRENCY,
    methods: {
      stripe: Boolean(STRIPE_LINK && STRIPE_SECRET),
      paypal: Boolean(PAYPAL_EMAIL),
      crypto: [...CRYPTO_METHODS],
    },
  };
}

/* ------------------------------------------------------------- amounts */

function toUnits(amount: string, decimals: number): bigint {
  const [whole = "0", frac = ""] = amount.split(".");
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt((frac + "0".repeat(decimals)).slice(0, decimals) || "0");
}

function fromUnits(units: bigint, decimals: number, display: number): string {
  const base = 10n ** BigInt(decimals);
  const whole = units / base;
  const frac = (units % base).toString().padStart(decimals, "0").slice(0, display).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

const COINGECKO_IDS: Record<CryptoMethod, string> = { btc: "bitcoin", eth: "ethereum", ltc: "litecoin", sol: "solana", usdc: "usd-coin" };

const UA = { "user-agent": "INFERA-Billing/1.0 (+https://infera.wtf)", accept: "application/json" };
const SYMBOLS: Record<CryptoMethod, string> = { btc: "BTC", eth: "ETH", ltc: "LTC", sol: "SOL", usdc: "USDC" };

async function fromCoinbase(): Promise<Record<CryptoMethod, number>> {
  const body = await getJson<{ data: { rates: Record<string, string> } }>("https://api.coinbase.com/v2/exchange-rates?currency=EUR", { headers: UA });
  const out = {} as Record<CryptoMethod, number>;
  for (const method of CRYPTO_METHODS) {
    const perEur = Number(body.data.rates[SYMBOLS[method]]);
    if (!perEur || perEur <= 0) throw new Error(`coinbase has no ${method} rate`);
    out[method] = 1 / perEur;
  }
  return out;
}

async function fromKraken(): Promise<Record<CryptoMethod, number>> {
  const body = await getJson<{ error: string[]; result: Record<string, { c: [string, string] }> }>("https://api.kraken.com/0/public/Ticker?pair=XBTEUR,ETHEUR,LTCEUR,SOLEUR,USDCEUR", { headers: UA });
  const find = (...names: string[]) => {
    const key = Object.keys(body.result ?? {}).find((name) => names.includes(name));
    const price = key ? Number(body.result[key]!.c[0]) : 0;
    if (!price) throw new Error(`kraken has no ${names[0]} price`);
    return price;
  };
  return { btc: find("XXBTZEUR", "XBTEUR"), eth: find("XETHZEUR", "ETHEUR"), ltc: find("XLTCZEUR", "LTCEUR"), sol: find("SOLEUR"), usdc: find("USDCEUR") };
}

async function fromCoingecko(): Promise<Record<CryptoMethod, number>> {
  const body = await getJson<Record<string, { eur?: number }>>(`https://api.coingecko.com/api/v3/simple/price?ids=${Object.values(COINGECKO_IDS).join(",")}&vs_currencies=eur`, { headers: UA });
  const out = {} as Record<CryptoMethod, number>;
  for (const method of CRYPTO_METHODS) {
    const price = body[COINGECKO_IDS[method]]?.eur;
    if (!price || price <= 0) throw new Error(`coingecko has no ${method} price`);
    out[method] = price;
  }
  return out;
}

/** EUR prices from the first source that answers; the last good prices are kept as a fallback. */
async function eurPrices(): Promise<Record<CryptoMethod, number>> {
  const fresh = await cache.get<Record<CryptoMethod, number>>("infera:billing:prices");
  if (fresh) return fresh;
  for (const source of [fromCoinbase, fromKraken, fromCoingecko]) {
    try {
      const prices = await source();
      await cache.set("infera:billing:prices", prices, 90);
      await cache.set("infera:billing:prices:last", prices, 6 * 3600);
      return prices;
    } catch (error) {
      log.warn({ err: error, source: source.name }, "price source failed");
    }
  }
  const last = await cache.get<Record<CryptoMethod, number>>("infera:billing:prices:last");
  if (last) return last;
  throw new InferaError("Crypto prices are unavailable right now. Try again in a minute or pick another method.", { code: ErrorCode.INTERNAL_ERROR });
}

/** Smallest step used to make each order's amount unique, and how many steps may be added. */
const UNIQUE_STEP: Record<CryptoMethod, { step: bigint; max: number }> = {
  btc: { step: 1n, max: 400 }, // sats
  ltc: { step: 1n, max: 99_999 },
  eth: { step: 10n ** 10n, max: 999 }, // 1e-8 ETH
  sol: { step: 10n, max: 9_999 }, // 1e-8 SOL
  usdc: { step: 1n, max: 9_999 }, // 1e-6 USDC
};

async function quote(method: CryptoMethod, cents: number): Promise<{ amount: string; rate: number }> {
  const info = CRYPTO_INFO[method];
  const rate = (await eurPrices())[method];
  const exact = cents / 100 / rate;
  // Round up at display precision, then add a unique offset.
  const displayUnits = BigInt(Math.ceil(exact * 10 ** info.display));
  const base = displayUnits * 10n ** BigInt(info.decimals - info.display);
  const pending = await db.paymentOrder.findMany({ where: { method, status: "pending", expiresAt: { gt: new Date() } }, select: { cryptoAmount: true } });
  const taken = new Set(pending.map((row) => row.cryptoAmount));
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const units = base + UNIQUE_STEP[method].step * BigInt(randomInt(1, UNIQUE_STEP[method].max + 1));
    const amount = fromUnits(units, info.decimals, info.decimals);
    if (!taken.has(amount)) return { amount, rate };
  }
  throw new InferaError("Too many open crypto checkouts right now. Try again in a minute.", { code: ErrorCode.RATE_LIMITED });
}

/* -------------------------------------------------------------- orders */

export interface OrderView {
  id: string;
  method: string;
  plan: string;
  status: string;
  amountCents: number;
  currency: string;
  crypto: { symbol: string; name: string; network: string; amount: string; address: string; confirmationsNeeded: number; uri: string } | null;
  detected: { tx: string; confirmations: number } | null;
  createdAt: string;
  expiresAt: string;
  paidAt: string | null;
}

export function orderView(order: PaymentOrder): OrderView {
  const meta = safeMeta(order.meta);
  let crypto: OrderView["crypto"] = null;
  if (isCrypto(order.method) && order.cryptoAmount && order.cryptoAddress) {
    const info = CRYPTO_INFO[order.method];
    const uri =
      order.method === "btc"
        ? `bitcoin:${order.cryptoAddress}?amount=${order.cryptoAmount}`
        : order.method === "ltc"
          ? `litecoin:${order.cryptoAddress}?amount=${order.cryptoAmount}`
          : order.method === "eth"
            ? `ethereum:${order.cryptoAddress}?value=${toUnits(order.cryptoAmount, 18).toString()}`
            : order.method === "sol"
              ? `solana:${order.cryptoAddress}?amount=${order.cryptoAmount}`
              : `solana:${order.cryptoAddress}?amount=${order.cryptoAmount}&spl-token=${USDC_MINT}`;
    crypto = { symbol: info.symbol, name: info.name, network: info.network, amount: order.cryptoAmount, address: order.cryptoAddress, confirmationsNeeded: info.confirmations, uri };
  }
  const detected = meta.detected as OrderView["detected"] | undefined;
  return {
    id: order.id,
    method: order.method,
    plan: order.plan,
    status: order.status,
    amountCents: order.amountCents,
    currency: order.currency,
    crypto,
    detected: detected ?? null,
    createdAt: order.createdAt.toISOString(),
    expiresAt: order.expiresAt.toISOString(),
    paidAt: order.paidAt?.toISOString() ?? null,
  };
}

function safeMeta(raw: string): Record<string, unknown> {
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function createOrder(userId: string, method: PaymentMethod, plan: PremiumTier = "premium") {
  const current = await services.premium.tierOf(userId);
  if (current === "ultra") throw new InferaError("You already own INFERA Ultra.", { code: ErrorCode.VALIDATION_ERROR });
  if (current === "premium" && plan === "premium") throw new InferaError("You already own INFERA Premium. You can upgrade to Ultra.", { code: ErrorCode.VALIDATION_ERROR });
  const cents = PLAN_PRICES[plan];
  const open = await db.paymentOrder.count({ where: { userId, status: "pending", expiresAt: { gt: new Date() } } });
  if (open >= 5) throw new InferaError("You have several open checkouts. Finish one or wait for them to expire.", { code: ErrorCode.RATE_LIMITED });
  const config = billingConfig();
  if (method === "stripe" && (!config.methods.stripe || (plan === "ultra" && !STRIPE_ULTRA_LINK))) throw new InferaError("Card payments aren't available right now.", { code: ErrorCode.VALIDATION_ERROR });
  if (method === "paypal" && !config.methods.paypal) throw new InferaError("PayPal isn't available right now.", { code: ErrorCode.VALIDATION_ERROR });
  if (method !== "stripe" && method !== "paypal" && !isCrypto(method)) throw new InferaError("Unknown payment method", { code: ErrorCode.VALIDATION_ERROR });

  let cryptoAmount: string | null = null;
  let cryptoAddress: string | null = null;
  let rate: string | null = null;
  if (isCrypto(method)) {
    const q = await quote(method, cents);
    cryptoAmount = q.amount;
    cryptoAddress = CRYPTO_ADDRESSES[method];
    rate = String(q.rate);
  }
  const order = await db.paymentOrder.create({
    data: { userId, method, plan, amountCents: cents, currency: PREMIUM_CURRENCY, cryptoAmount, cryptoAddress, rate, expiresAt: new Date(Date.now() + ORDER_TTL_MS) },
  });
  await services.platform.audit(userId, "billing.order.create", order.id, { method }).catch(() => undefined);

  if (method === "stripe") {
    return { order: orderView(order), redirect: `${plan === "ultra" ? STRIPE_ULTRA_LINK : STRIPE_LINK}?client_reference_id=${encodeURIComponent(order.id)}` };
  }
  if (method === "paypal") {
    return {
      order: orderView(order),
      form: {
        action: "https://www.paypal.com/cgi-bin/webscr",
        fields: {
          cmd: "_xclick",
          business: PAYPAL_EMAIL,
          item_name: plan === "ultra" ? "INFERA Ultra (lifetime)" : "INFERA Premium (lifetime)",
          item_number: `${plan}_lifetime`,
          amount: (cents / 100).toFixed(2),
          currency_code: PREMIUM_CURRENCY,
          quantity: "1",
          no_shipping: "1",
          no_note: "1",
          charset: "utf-8",
          custom: order.id,
          invoice: order.id,
          notify_url: `${API_ORIGIN}${env.API_BASE_PATH}/billing/paypal/ipn`,
          return: `${WEB}/premium/return?order=${order.id}`,
          cancel_return: `${WEB}/premium/checkout?cancelled=1`,
          rm: "1",
        },
      },
    };
  }
  return { order: orderView(order) };
}

/** Mark an order paid exactly once and grant Premium. */
async function markPaid(order: PaymentOrder, txRef: string, meta: Record<string, unknown>) {
  const previous = safeMeta(order.meta);
  const updated = await db.paymentOrder
    .updateMany({
      where: { id: order.id, status: { in: ["pending", "expired"] } },
      data: { status: "paid", paidAt: new Date(), txRef, meta: JSON.stringify({ ...previous, ...meta, detected: undefined }) },
    })
    .catch((error: unknown) => {
      log.warn({ err: error, orderId: order.id, txRef }, "payment reference already used");
      return { count: 0 };
    });
  if (!updated.count) return false;
  await services.premium.grant(order.userId, order.method, { orderId: order.id, tier: order.plan === "ultra" ? "ultra" : "premium" });
  await services.platform.audit(order.userId, "billing.order.paid", order.id, { method: order.method, txRef }).catch(() => undefined);
  log.info({ orderId: order.id, method: order.method }, "premium purchased");
  await services.discord
    .sendDm(order.userId, {
      flags: IS_COMPONENTS_V2,
      components: [
        {
          type: 17,
          accent_color: 0xf5b942,
          components: [
            { type: 10, content: `## 👑 INFERA ${order.plan === "ultra" ? "Ultra" : "Premium"} unlocked\nThank you for supporting INFERA! Your payment is confirmed and ${order.plan === "ultra" ? "Ultra" : "Premium"} is active on your account forever.` },
            { type: 14, divider: true, spacing: 1 },
            { type: 10, content: order.plan === "ultra" ? "**Ultra** covers every server you own automatically. You can also activate it on any other server you manage." : "**Next step:** activate Premium on up to 3 servers in your dashboard." },
            { type: 1, components: [{ type: 2, style: 5, label: "Open Premium settings", url: `${WEB}/dashboard/premium` }] },
            { type: 10, content: `-# Order ${order.id} · ${(order.amountCents / 100).toFixed(2)} ${order.currency}` },
          ],
        },
      ],
    })
    .catch(() => undefined);
  return true;
}

async function refund(txRef: string, reason: string) {
  const order = await db.paymentOrder.findUnique({ where: { txRef } });
  if (!order || order.status !== "paid") return;
  await db.paymentOrder.update({ where: { id: order.id }, data: { status: "refunded" } });
  // Only revoke when this order is what granted Premium.
  const entitlement = await db.premiumEntitlement.findUnique({ where: { userId: order.userId } });
  if (entitlement?.orderId === order.id) await services.premium.revoke(order.userId, reason);
  await services.platform.audit(order.userId, "billing.order.refunded", order.id, { reason }).catch(() => undefined);
}

/* -------------------------------------------------------------- stripe */

export function verifyStripeSignature(rawBody: string, header: string | undefined): boolean {
  if (!STRIPE_SECRET || !header) return false;
  const parts = Object.fromEntries(header.split(",").map((part) => part.split("=") as [string, string]).filter((pair) => pair.length === 2));
  const timestamp = Number(parts.t);
  if (!timestamp || Math.abs(Date.now() / 1000 - timestamp) > 300) return false;
  const expected = createHmac("sha256", STRIPE_SECRET).update(`${timestamp}.${rawBody}`).digest();
  return header
    .split(",")
    .filter((part) => part.startsWith("v1="))
    .some((part) => {
      const given = Buffer.from(part.slice(3), "hex");
      return given.length === expected.length && timingSafeEqual(given, expected);
    });
}

export async function handleStripeEvent(event: { type: string; data: { object: Record<string, unknown> } }) {
  const object = event.data.object;
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    const orderId = typeof object.client_reference_id === "string" ? object.client_reference_id : null;
    if (!orderId) return;
    if (object.payment_status !== "paid") return; // async methods confirm later
    const order = await db.paymentOrder.findUnique({ where: { id: orderId } });
    if (!order || order.method !== "stripe") return;
    if (object.amount_total !== order.amountCents || String(object.currency).toUpperCase() !== PREMIUM_CURRENCY) {
      log.warn({ orderId, amount: object.amount_total, currency: object.currency }, "stripe amount mismatch");
      return;
    }
    const txRef = typeof object.payment_intent === "string" ? object.payment_intent : String(object.id);
    await markPaid(order, txRef, { stripeSession: object.id, email: (object.customer_details as { email?: string } | undefined)?.email ?? null });
  } else if (event.type === "charge.refunded" && typeof object.payment_intent === "string") {
    await refund(object.payment_intent, "Stripe refund");
  }
}

/* -------------------------------------------------------------- paypal */

export async function handlePaypalIpn(rawBody: string) {
  // Ask PayPal whether this exact message is genuine.
  const response = await fetch("https://ipnpb.paypal.com/cgi-bin/webscr", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "INFERA-IPN" },
    body: `cmd=_notify-validate&${rawBody}`,
    signal: AbortSignal.timeout(15_000),
  });
  const verdict = (await response.text()).trim();
  if (verdict !== "VERIFIED") {
    log.warn({ verdict }, "paypal ipn not verified");
    return;
  }
  const data = new URLSearchParams(rawBody);
  const receiver = (data.get("receiver_email") ?? data.get("business") ?? "").toLowerCase();
  if (!PAYPAL_EMAIL || receiver !== PAYPAL_EMAIL) return;
  const status = data.get("payment_status");
  const txn = data.get("txn_id");
  if ((status === "Refunded" || status === "Reversed") && data.get("parent_txn_id")) {
    await refund(`paypal:${data.get("parent_txn_id")}`, `PayPal ${status.toLowerCase()}`);
    return;
  }
  if (status !== "Completed" || !txn) return;
  const orderId = data.get("custom") ?? data.get("invoice");
  if (!orderId) return;
  const order = await db.paymentOrder.findUnique({ where: { id: orderId } });
  if (!order || order.method !== "paypal") return;
  if (data.get("mc_gross") !== (order.amountCents / 100).toFixed(2) || data.get("mc_currency") !== PREMIUM_CURRENCY) {
    log.warn({ gross: data.get("mc_gross"), currency: data.get("mc_currency") }, "paypal amount mismatch");
    return;
  }
  await markPaid(order, `paypal:${txn}`, { payer: data.get("payer_email") ?? null });
}

/* -------------------------------------------------------------- crypto */

interface Incoming {
  ref: string;
  units: bigint;
  time: number; // ms, 0 when unknown (unconfirmed)
  confirmations: number;
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { ...UA, ...(init?.headers as Record<string, string> | undefined) }, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
  return (await response.json()) as T;
}

async function utxoIncoming(base: string, address: string): Promise<Incoming[]> {
  const [txs, tip] = await Promise.all([
    getJson<Array<{ txid: string; status: { confirmed: boolean; block_height?: number; block_time?: number }; vout: Array<{ scriptpubkey_address?: string; value: number }> }>>(`${base}/address/${address}/txs`),
    fetch(`${base}/blocks/tip/height`, { signal: AbortSignal.timeout(10_000) }).then((r) => r.text()).then(Number),
  ]);
  return txs
    .map((tx) => ({
      ref: tx.txid,
      units: BigInt(tx.vout.filter((out) => out.scriptpubkey_address === address).reduce((sum, out) => sum + out.value, 0)),
      time: tx.status.block_time ? tx.status.block_time * 1000 : 0,
      confirmations: tx.status.confirmed && tx.status.block_height ? tip - tx.status.block_height + 1 : 0,
    }))
    .filter((entry) => entry.units > 0n);
}

async function ethIncoming(address: string): Promise<Incoming[]> {
  const body = await getJson<{ items: Array<{ hash: string; value: string; confirmations: number; result: string; status: string; timestamp: string; to?: { hash?: string } }> }>(
    `https://eth.blockscout.com/api/v2/addresses/${address}/transactions?filter=to`,
  );
  return body.items
    .filter((tx) => tx.to?.hash?.toLowerCase() === address.toLowerCase() && tx.status === "ok" && tx.result === "success" && tx.value !== "0")
    .map((tx) => ({ ref: tx.hash, units: BigInt(tx.value), time: Date.parse(tx.timestamp) || 0, confirmations: tx.confirmations ?? 0 }));
}

const SOLANA_RPCS = [SOLANA_RPC, "https://solana-rpc.publicnode.com", "https://api.mainnet-beta.solana.com"].filter((url, index, list) => list.indexOf(url) === index);

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  let lastError: unknown = null;
  for (const url of SOLANA_RPCS) {
    try {
      const body = await getJson<{ result?: T; error?: { message: string } }>(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...UA },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      if (body.error) throw new Error(`solana rpc: ${body.error.message}`);
      return body.result as T;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("solana rpc failed");
}

interface TokenBalance {
  owner?: string;
  mint: string;
  uiTokenAmount: { amount: string };
}

interface SolTx {
  blockTime: number | null;
  meta: {
    err: unknown;
    preBalances: number[];
    postBalances: number[];
    preTokenBalances?: TokenBalance[];
    postTokenBalances?: TokenBalance[];
  } | null;
  transaction: { message: { accountKeys: Array<{ pubkey: string } | string> } };
}

const solTxCache = new Map<string, Incoming | null>();

async function solIncoming(address: string, usdc: boolean): Promise<Incoming[]> {
  const watched = usdc
    ? (await rpc<{ value: Array<{ pubkey: string }> }>("getTokenAccountsByOwner", [address, { mint: USDC_MINT }, { encoding: "jsonParsed", commitment: "finalized" }])).value.map((row) => row.pubkey)
    : [address];
  const out: Incoming[] = [];
  for (const account of watched) {
    const sigs = await rpc<Array<{ signature: string; err: unknown; blockTime: number | null; confirmationStatus?: string }>>("getSignaturesForAddress", [account, { limit: 25, commitment: "finalized" }]);
    for (const sig of sigs) {
      if (sig.err || sig.confirmationStatus !== "finalized") continue;
      const key = `${usdc ? "usdc" : "sol"}:${sig.signature}`;
      if (!solTxCache.has(key)) {
        const tx = await rpc<SolTx | null>("getTransaction", [sig.signature, { encoding: "jsonParsed", commitment: "finalized", maxSupportedTransactionVersion: 0 }]);
        let entry: Incoming | null = null;
        if (tx?.meta && !tx.meta.err) {
          let units = 0n;
          if (usdc) {
            const sum = (list: TokenBalance[] | undefined) =>
              (list ?? []).filter((row) => row.owner === address && row.mint === USDC_MINT).reduce((total, row) => total + BigInt(row.uiTokenAmount.amount), 0n);
            units = sum(tx.meta.postTokenBalances) - sum(tx.meta.preTokenBalances);
          } else {
            const index = tx.transaction.message.accountKeys.findIndex((keyEntry) => (typeof keyEntry === "string" ? keyEntry : keyEntry.pubkey) === address);
            if (index >= 0) units = BigInt(tx.meta.postBalances[index]! - tx.meta.preBalances[index]!);
          }
          if (units > 0n) entry = { ref: sig.signature, units, time: (tx.blockTime ?? sig.blockTime ?? 0) * 1000, confirmations: 1 };
        }
        solTxCache.set(key, entry);
        if (solTxCache.size > 5000) solTxCache.delete(solTxCache.keys().next().value!);
      }
      const cached = solTxCache.get(key);
      if (cached) out.push(cached);
    }
  }
  return out;
}

async function incomingFor(method: CryptoMethod): Promise<Incoming[]> {
  const address = CRYPTO_ADDRESSES[method];
  if (method === "btc") return utxoIncoming("https://mempool.space/api", address).catch(() => utxoIncoming("https://blockstream.info/api", address));
  if (method === "ltc") return utxoIncoming("https://litecoinspace.org/api", address);
  if (method === "eth") return ethIncoming(address);
  return solIncoming(address, method === "usdc");
}

/** Match on-chain payments to open orders of one coin. */
async function checkMethod(method: CryptoMethod) {
  const orders = await db.paymentOrder.findMany({
    where: { method, OR: [{ status: "pending" }, { status: "expired", createdAt: { gt: new Date(Date.now() - CONFIRM_GRACE_MS) } }] },
    orderBy: { createdAt: "asc" },
  });
  if (!orders.length) return;
  const info = CRYPTO_INFO[method];
  const payments = await incomingFor(method);
  const used = new Set((await db.paymentOrder.findMany({ where: { txRef: { in: payments.map((p) => `${method}:${p.ref}`) } }, select: { txRef: true } })).map((row) => row.txRef));
  const claimed = new Set<string>();
  const now = Date.now();

  for (const order of orders) {
    const expected = toUnits(order.cryptoAmount ?? "0", info.decimals);
    const meta = safeMeta(order.meta);
    const window = (p: Incoming) => !used.has(`${method}:${p.ref}`) && !claimed.has(p.ref) && (p.time === 0 || p.time >= order.createdAt.getTime() - 120_000);
    // Exact unique amount first; otherwise a small overpayment when no other open order could own it.
    let match = payments.find((p) => window(p) && p.units === expected);
    if (!match && orders.filter((o) => o.status === "pending").length === 1) {
      match = payments.find((p) => window(p) && p.units > expected && p.units <= (expected * 110n) / 100n);
    }
    if (!match) {
      if (order.status === "pending" && order.expiresAt.getTime() < now && !meta.detected) {
        await db.paymentOrder.update({ where: { id: order.id }, data: { status: "expired" } });
      }
      continue;
    }
    // A payment sent after the order expired still counts if it was sent before the deadline.
    if (match.time && match.time > order.expiresAt.getTime() + 5 * 60_000) continue;
    claimed.add(match.ref);
    if (match.confirmations >= info.confirmations) {
      await markPaid(order, `${method}:${match.ref}`, { tx: match.ref, units: match.units.toString() });
    } else {
      const detected = { tx: match.ref, confirmations: match.confirmations };
      if (JSON.stringify(meta.detected) !== JSON.stringify(detected)) {
        await db.paymentOrder.update({ where: { id: order.id }, data: { meta: JSON.stringify({ ...meta, detected }) } });
      }
    }
  }
}

export async function checkCryptoOrders(only?: CryptoMethod) {
  for (const method of only ? [only] : CRYPTO_METHODS) {
    try {
      await cache.withLock(`infera:billing:check:${method}`, 30_000, () => checkMethod(method));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.startsWith("Lock ")) log.warn({ err: error, method }, "crypto check failed");
    }
  }
}

/** A user-triggered refresh of one order (rate limited). */
export async function refreshOrder(order: PaymentOrder) {
  if (!isCrypto(order.method) || order.status === "paid") return;
  const key = `infera:billing:refresh:${order.method}`;
  if (await cache.get<boolean>(key)) return;
  await cache.set(key, true, 12);
  await checkCryptoOrders(order.method);
}

let timer: NodeJS.Timeout | null = null;
export function startBillingLoop() {
  if (timer) return;
  timer = setInterval(() => void checkCryptoOrders(), 45_000);
  timer.unref?.();
}
export const billingInternals = { incomingFor, toUnits, fromUnits, eurPrices };

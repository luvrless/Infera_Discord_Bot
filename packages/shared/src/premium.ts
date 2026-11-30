/** INFERA Premium: one-time purchase, unlocks premium features on up to 3 servers. */
export const PREMIUM_PRICE_CENTS = 499;
export const PREMIUM_CURRENCY = "EUR";
export const PREMIUM_MAX_SERVERS = 3;
export const ULTRA_PRICE_CENTS = 999;
export type PremiumTier = "premium" | "ultra";
export const PLAN_PRICES: Record<PremiumTier, number> = { premium: PREMIUM_PRICE_CENTS, ultra: ULTRA_PRICE_CENTS };

export const ULTRA_FEATURES: PremiumFeature[] = [
  { id: "everything", title: "Everything in Premium", description: "Every Premium feature included." },
  { id: "all_servers", title: "Every server you manage", description: "Premium is active on every server you own, automatically, plus unlimited manual activations." },
  { id: "limits", title: "Maximum limits", description: "The highest limits for stickies, timers and store connections." },
  { id: "priority", title: "Priority support", description: "Your tickets in the INFERA server are answered first." },
  { id: "badge", title: "Ultra badge", description: "An Ultra badge on your INFERA profile and dashboard." },
];

export const FREE_LIMITS = { stickies: 5, timers: 5, storeConnections: 0 } as const;
export const PREMIUM_LIMITS = { stickies: 25, timers: 25, storeConnections: 5 } as const;

/** Config keys that only premium servers can set to a non-empty value. */
export const PREMIUM_CONFIG_KEYS = ["security.verification_page_background", "security.verification_panel_image"] as const;

export interface PremiumFeature {
  id: string;
  title: string;
  description: string;
}

export const PREMIUM_FEATURES: PremiumFeature[] = [
  { id: "music", title: "Music & DJ panel", description: "INFERA plays music in your voice channels from Spotify, YouTube, SoundCloud and more, with a live DJ panel and dashboard player." },
  { id: "bot_profile", title: "Custom bot profile", description: "Give INFERA its own name, avatar, banner and bio in your server." },
  { id: "stores", title: "Store integrations", description: "Connect SellAuth and other stores: live stock panels, restock alerts and purchase claiming." },
  { id: "verify_branding", title: "Branded verification", description: "Your own background image on the verify page and a banner on the verification panel." },
  { id: "limits", title: "Higher limits", description: `Up to ${PREMIUM_LIMITS.stickies} sticky messages and ${PREMIUM_LIMITS.timers} timers instead of ${FREE_LIMITS.stickies}.` },
  { id: "servers", title: `${PREMIUM_MAX_SERVERS} servers`, description: `Activate premium on up to ${PREMIUM_MAX_SERVERS} servers you manage, and move it any time.` },
  { id: "badge", title: "Premium badge", description: "A premium badge on your INFERA profile and dashboard." },
];

export type PaymentMethod = "stripe" | "paypal" | "btc" | "eth" | "ltc" | "sol" | "usdc";
export const CRYPTO_METHODS = ["btc", "eth", "ltc", "sol", "usdc"] as const;
export type CryptoMethod = (typeof CRYPTO_METHODS)[number];

export const CRYPTO_INFO: Record<CryptoMethod, { name: string; symbol: string; network: string; decimals: number; display: number; confirmations: number }> = {
  btc: { name: "Bitcoin", symbol: "BTC", network: "Bitcoin", decimals: 8, display: 8, confirmations: 1 },
  eth: { name: "Ethereum", symbol: "ETH", network: "Ethereum (ERC-20 network)", decimals: 18, display: 8, confirmations: 12 },
  ltc: { name: "Litecoin", symbol: "LTC", network: "Litecoin", decimals: 8, display: 8, confirmations: 3 },
  sol: { name: "Solana", symbol: "SOL", network: "Solana", decimals: 9, display: 8, confirmations: 1 },
  usdc: { name: "USD Coin", symbol: "USDC", network: "Solana (SPL)", decimals: 6, display: 6, confirmations: 1 },
};

export const CRYPTO_ADDRESSES: Record<CryptoMethod, string> = {
  btc: "bc1qunk03tt4ghcgs63zx5uapgywghvzj9v895x0dx",
  eth: "0x67b65aFDE88daF796fb9d76D7A56DC7E499Ae973",
  ltc: "LZPimc4TpJ4G2DmCe77HvyBSAtCdZ6b1mj",
  sol: "Ar1qgnbCb9ehzFiHX6Las1QP6HdUdc7rwb4BCQnKykTz",
  usdc: "Ar1qgnbCb9ehzFiHX6Las1QP6HdUdc7rwb4BCQnKykTz",
};

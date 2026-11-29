/**
 * Verification: settings, the in-server panel and the captcha alphabet.
 * Pure helpers shared by the bot, the API and the services package.
 */
import { IS_COMPONENTS_V2 } from "./v2";

export type VerificationMode = "web" | "button" | "captcha" | "reaction";
export type VerificationTheme = "aurora" | "midnight" | "glass" | "minimal";

export interface VerificationSettings {
  enabled: boolean;
  mode: VerificationMode;
  roleId: string | null;
  unverifiedRoleId: string | null;
  logChannelId: string | null;
  minAccountAgeDays: number;
  dm: boolean;
  dmMessage: string;
  panel: { title: string; description: string; button: string; color: string; image: string };
  page: { title: string; description: string; button: string; success: string; accent: string; theme: VerificationTheme; background: string };
}

export const VERIFICATION_KEYS = [
  "security.verification_enabled",
  "security.verification_role",
  "security.verification_mode",
  "security.verification_unverified_role",
  "security.verification_log_channel",
  "security.verification_min_account_age_days",
  "security.verification_dm",
  "security.verification_dm_message",
  "security.verification_panel_title",
  "security.verification_panel_description",
  "security.verification_panel_button",
  "security.verification_panel_color",
  "security.verification_panel_image",
  "security.verification_page_title",
  "security.verification_page_description",
  "security.verification_page_button",
  "security.verification_page_success",
  "security.verification_page_accent",
  "security.verification_page_theme",
  "security.verification_page_background",
] as const;

const MODES: VerificationMode[] = ["web", "button", "captcha", "reaction"];
const THEMES: VerificationTheme[] = ["aurora", "midnight", "glass", "minimal"];
const HEX = /^#[0-9a-fA-F]{6}$/;

const str = (value: unknown, fallback: string) => (typeof value === "string" && value.trim() ? value : fallback);
const id = (value: unknown) => (typeof value === "string" && /^\d{17,20}$/.test(value) ? value : null);
const hex = (value: unknown, fallback: string) => (typeof value === "string" && HEX.test(value) ? value : fallback);
/** Only plain https image links are used; anything else is dropped. */
export const safeImageUrl = (value: unknown): string => {
  if (typeof value !== "string" || !value.trim()) return "";
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
};

export function verificationSettings(values: Record<string, unknown>): VerificationSettings {
  const mode = values["security.verification_mode"];
  const theme = values["security.verification_page_theme"];
  return {
    enabled: values["security.verification_enabled"] === true,
    mode: MODES.includes(mode as VerificationMode) ? (mode as VerificationMode) : "web",
    roleId: id(values["security.verification_role"]),
    unverifiedRoleId: id(values["security.verification_unverified_role"]),
    logChannelId: id(values["security.verification_log_channel"]),
    minAccountAgeDays: Math.max(0, Math.min(365, Number(values["security.verification_min_account_age_days"]) || 0)),
    dm: values["security.verification_dm"] === true,
    dmMessage: str(values["security.verification_dm_message"], "You're verified in **{server}**. Welcome in!"),
    panel: {
      title: str(values["security.verification_panel_title"], "Verify to unlock {server}"),
      description: str(values["security.verification_panel_description"], "To keep **{server}** safe, every member verifies once. It only takes a few seconds."),
      button: str(values["security.verification_panel_button"], "Verify").slice(0, 40),
      color: hex(values["security.verification_panel_color"], "#3B82F6"),
      image: safeImageUrl(values["security.verification_panel_image"]),
    },
    page: {
      title: str(values["security.verification_page_title"], "Welcome to {server}"),
      description: str(values["security.verification_page_description"], "Verify your Discord account to get access. It only takes a few seconds."),
      button: str(values["security.verification_page_button"], "Verify now").slice(0, 40),
      success: str(values["security.verification_page_success"], "You're verified. You can close this page and head back to {server}."),
      accent: hex(values["security.verification_page_accent"], "#3B82F6"),
      theme: THEMES.includes(theme as VerificationTheme) ? (theme as VerificationTheme) : "aurora",
      background: safeImageUrl(values["security.verification_page_background"]),
    },
  };
}

export function fillVerification(text: string, vars: { server: string; user?: string }): string {
  return text.replaceAll("{server}", vars.server).replaceAll("{user}", vars.user ?? "you");
}

export const VERIFY_REACTION = "✅";

const MODE_HINT: Record<VerificationMode, string> = {
  web: "🔐 Click below, sign in with Discord on the secure INFERA page, done.",
  button: "⚡ One click and you're in.",
  captcha: "🧩 Solve a short image code. Only you can see it.",
  reaction: `👆 React with ${VERIFY_REACTION} below this message.`,
};

/** The verification panel posted in the server (Components V2). */
export function renderVerificationPanel(
  settings: VerificationSettings,
  guild: { id: string; name: string; iconUrl?: string | null },
  webOrigin: string,
): { flags: number; components: Record<string, unknown>[] } {
  const vars = { server: guild.name };
  const color = Number.parseInt(settings.panel.color.slice(1), 16);
  const inner: Record<string, unknown>[] = [];
  if (settings.panel.image) inner.push({ type: 12, items: [{ media: { url: settings.panel.image } }] });
  const head = `## ${fillVerification(settings.panel.title, vars).slice(0, 200)}\n${fillVerification(settings.panel.description, vars).slice(0, 2000)}`;
  if (guild.iconUrl) inner.push({ type: 9, components: [{ type: 10, content: head }], accessory: { type: 11, media: { url: guild.iconUrl } } });
  else inner.push({ type: 10, content: head });
  inner.push({ type: 14, divider: true, spacing: 1 });
  const steps = [MODE_HINT[settings.mode]];
  if (settings.minAccountAgeDays > 0) steps.push(`🗓️ Accounts must be at least **${settings.minAccountAgeDays} day${settings.minAccountAgeDays === 1 ? "" : "s"}** old.`);
  inner.push({ type: 10, content: steps.join("\n") });
  if (settings.mode !== "reaction") {
    const button =
      settings.mode === "web"
        ? { type: 2, style: 5, label: settings.panel.button, emoji: { name: "🔐" }, url: `${webOrigin.replace(/\/$/, "")}/verify/${guild.id}` }
        : { type: 2, style: 3, label: settings.panel.button, emoji: { name: settings.mode === "captcha" ? "🧩" : "✅" }, custom_id: `verify:start:${settings.mode}` };
    inner.push({ type: 1, components: [button, { type: 2, style: 2, label: "Why verify?", emoji: { name: "❔" }, custom_id: "verify:why" }] });
  }
  inner.push({ type: 14, divider: false, spacing: 1 });
  inner.push({ type: 10, content: "-# 🛡️ Protected by INFERA · infera.wtf" });
  return { flags: IS_COMPONENTS_V2, components: [{ type: 17, accent_color: color, components: inner }] };
}

/** Characters that can't be confused with each other in the captcha image. */
export const CAPTCHA_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function captchaCode(length = 6, random: () => number = Math.random): string {
  let out = "";
  for (let i = 0; i < length; i += 1) out += CAPTCHA_ALPHABET[Math.floor(random() * CAPTCHA_ALPHABET.length)];
  return out;
}

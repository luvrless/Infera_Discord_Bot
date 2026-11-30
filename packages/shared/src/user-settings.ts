/** Personal settings every INFERA user can change on infera.wtf (Settings in the account menu). */

export type HelpStyle = "panel" | "list";
export type DashboardTheme = "default" | "deep_tide" | "ember" | "prism" | "custom";

export interface SavedEmbed {
  id: string;
  name: string;
  title: string;
  description: string;
  color: string;
  image: string;
  thumbnail: string;
  footer: string;
}

export interface UserSettings {
  language: "en";
  timezone: string | null;
  prefix: string | null;
  helpStyle: HelpStyle;
  snipeProtection: boolean;
  afkMessage: string | null;
  afkMentionsDm: boolean;
  afkAutoClear: boolean;
  theme: DashboardTheme;
  customAccent: string | null;
  rankColor: string | null;
  rankBackground: string | null;
  embeds: SavedEmbed[];
}

export const DEFAULT_USER_SETTINGS: UserSettings = {
  language: "en",
  timezone: null,
  prefix: null,
  helpStyle: "panel",
  snipeProtection: false,
  afkMessage: null,
  afkMentionsDm: false,
  afkAutoClear: true,
  theme: "default",
  customAccent: null,
  rankColor: null,
  rankBackground: null,
  embeds: [],
};

export const MAX_SAVED_EMBEDS = 25;

const HEX = /^#[0-9a-fA-F]{6}$/;
const str = (value: unknown, max: number): string => (typeof value === "string" ? value.trim().slice(0, max) : "");
const opt = (value: unknown, max: number): string | null => str(value, max) || null;

function validTimezone(value: unknown): string | null {
  const zone = opt(value, 64);
  if (!zone) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
}

/** Fills defaults and drops anything invalid. Never throws. */
export function normalizeUserSettings(raw: unknown): UserSettings {
  const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_USER_SETTINGS;
  const prefix = opt(input.prefix, 5);
  const bool = (key: keyof UserSettings) => (typeof input[key] === "boolean" ? (input[key] as boolean) : (d[key] as boolean));
  const embeds = Array.isArray(input.embeds)
    ? input.embeds.slice(0, MAX_SAVED_EMBEDS).flatMap((entry, index): SavedEmbed[] => {
        if (!entry || typeof entry !== "object") return [];
        const e = entry as Record<string, unknown>;
        const name = str(e.name, 40) || `Embed ${index + 1}`;
        const image = str(e.image, 500);
        const thumbnail = str(e.thumbnail, 500);
        return [
          {
            id: str(e.id, 40) || `e${Date.now().toString(36)}${index}`,
            name,
            title: str(e.title, 256),
            description: str(e.description, 4000),
            color: HEX.test(str(e.color, 7)) ? str(e.color, 7) : "#d6d6db",
            image: /^https:\/\//.test(image) ? image : "",
            thumbnail: /^https:\/\//.test(thumbnail) ? thumbnail : "",
            footer: str(e.footer, 2048),
          },
        ];
      })
    : [];
  const background = opt(input.rankBackground, 500);
  return {
    language: "en",
    timezone: validTimezone(input.timezone),
    prefix: prefix && !/\s/.test(prefix) ? prefix : null,
    helpStyle: input.helpStyle === "list" ? "list" : "panel",
    snipeProtection: bool("snipeProtection"),
    afkMessage: opt(input.afkMessage, 200),
    afkMentionsDm: bool("afkMentionsDm"),
    afkAutoClear: bool("afkAutoClear"),
    theme: (["default", "deep_tide", "ember", "prism", "custom"] as const).includes(input.theme as DashboardTheme) ? (input.theme as DashboardTheme) : "default",
    customAccent: HEX.test(str(input.customAccent, 7)) ? str(input.customAccent, 7) : null,
    rankColor: HEX.test(str(input.rankColor, 7)) ? str(input.rankColor, 7) : null,
    rankBackground: background && /^https:\/\//.test(background) ? background : null,
    embeds,
  };
}

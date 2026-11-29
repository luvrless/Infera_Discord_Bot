/**
 * The INFERA operator (platform owner). This is the ONLY account that can use
 * the operator panel and the /v1/operator API. Hard-coded on purpose so it
 * can't be changed by editing environment variables.
 */
export const OPERATOR_IDS: readonly string[] = Object.freeze(["409564774444171265"]);

export function isOperator(userId: string | null | undefined): boolean {
  return typeof userId === "string" && OPERATOR_IDS.includes(userId);
}

export type PresenceStatus = "online" | "idle" | "dnd" | "invisible";
export type PresenceActivity = "playing" | "watching" | "listening" | "competing" | "custom" | "none";

export interface PlatformState {
  /** `until`: optional ISO time after which maintenance ends by itself. */
  maintenance: { enabled: boolean; message: string; until: string | null };
  /** `expiresAt`: ISO time when the activity clears by itself (like a Discord status). */
  presence: { status: PresenceStatus; activity: PresenceActivity; text: string; expiresAt: string | null };
  /** Command names disabled in every server. */
  disabledCommands: string[];
  /** Banner shown at the top of every dashboard page (empty = hidden). */
  dashboardBanner: { text: string; tone: "info" | "warning" | "danger" };
  /** When off, the bot leaves new servers immediately. */
  allowNewServers: boolean;
  /** Dashboard read-only mode: nobody but the operator can change settings. */
  readOnly: boolean;
}

/** Blacklist entry kinds: bot ban, website/dashboard ban, blocked server, frozen server. */
export type PlatformListType = "user" | "dashboard" | "guild" | "frozen" | "customcode";

export const DEFAULT_PLATFORM_STATE: PlatformState = {
  maintenance: { enabled: false, message: "INFERA is under maintenance. Please try again in a few minutes.", until: null },
  presence: { status: "online", activity: "watching", text: "infera.wtf", expiresAt: null },
  disabledCommands: [],
  dashboardBanner: { text: "", tone: "info" },
  allowNewServers: true,
  readOnly: false,
};

const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(value as T) ? (value as T) : fallback);
const str = (value: unknown, max: number, fallback: string) => (typeof value === "string" ? value.slice(0, max) : fallback);

export function normalizePlatformState(raw: Partial<Record<keyof PlatformState, unknown>>): PlatformState {
  // Note: an expired timed maintenance window is reported as disabled.
  const d = DEFAULT_PLATFORM_STATE;
  const m = (raw.maintenance ?? {}) as Record<string, unknown>;
  const p = (raw.presence ?? {}) as Record<string, unknown>;
  const b = (raw.dashboardBanner ?? {}) as Record<string, unknown>;
  return {
    maintenance: (() => {
      const until = typeof m.until === "string" && !Number.isNaN(new Date(m.until).getTime()) ? new Date(m.until).toISOString() : null;
      const expired = until !== null && new Date(until).getTime() <= Date.now();
      return {
        enabled: (typeof m.enabled === "boolean" ? m.enabled : d.maintenance.enabled) && !expired,
        message: str(m.message, 500, d.maintenance.message) || d.maintenance.message,
        until: expired ? null : until,
      };
    })(),
    presence: {
      status: pick(p.status, ["online", "idle", "dnd", "invisible"] as const, d.presence.status),
      activity: pick(p.activity, ["playing", "watching", "listening", "competing", "custom", "none"] as const, d.presence.activity),
      text: str(p.text, 128, d.presence.text),
      expiresAt: typeof p.expiresAt === "string" && !Number.isNaN(new Date(p.expiresAt).getTime()) ? new Date(p.expiresAt).toISOString() : null,
    },
    disabledCommands: Array.isArray(raw.disabledCommands)
      ? [...new Set(raw.disabledCommands.filter((name): name is string => typeof name === "string" && /^[a-z0-9_-]{1,40}$/.test(name)))].slice(0, 300)
      : [],
    dashboardBanner: { text: str(b.text, 300, ""), tone: pick(b.tone, ["info", "warning", "danger"] as const, "info") },
    allowNewServers: typeof raw.allowNewServers === "boolean" ? raw.allowNewServers : d.allowNewServers,
    readOnly: typeof raw.readOnly === "boolean" ? raw.readOnly : d.readOnly,
  };
}

/** Website availability. Only the in-Discord operator panel can change this. */
export interface SiteState {
  disabled: boolean;
  message: string;
  since: string | null;
}

export const DEFAULT_SITE_STATE: SiteState = {
  disabled: false,
  message: "INFERA is currently unavailable. Please check again later.",
  since: null,
};

export function normalizeSiteState(raw: unknown): SiteState {
  const value = (raw ?? {}) as Record<string, unknown>;
  return {
    disabled: value.disabled === true,
    message: typeof value.message === "string" && value.message.trim() ? value.message.slice(0, 300) : DEFAULT_SITE_STATE.message,
    since: typeof value.since === "string" ? value.since : null,
  };
}

/** The presence to show right now: an expired custom activity falls back to the default. */
export function effectivePresence(presence: PlatformState["presence"]): PlatformState["presence"] {
  if (presence.expiresAt && new Date(presence.expiresAt).getTime() <= Date.now()) return DEFAULT_PLATFORM_STATE.presence;
  return presence;
}

/** "Clear after" choices, like Discord's custom status. */
export const PRESENCE_CLEAR_AFTER: Array<{ id: string; label: string; minutes: number | null }> = [
  { id: "never", label: "Don't clear", minutes: null },
  { id: "30m", label: "30 minutes", minutes: 30 },
  { id: "1h", label: "1 hour", minutes: 60 },
  { id: "4h", label: "4 hours", minutes: 240 },
  { id: "today", label: "Today", minutes: -1 },
  { id: "1w", label: "This week", minutes: 10_080 },
];

export function presenceExpiry(choice: string, now = new Date()): string | null {
  const entry = PRESENCE_CLEAR_AFTER.find((item) => item.id === choice);
  if (!entry || entry.minutes === null) return null;
  if (entry.minutes === -1) {
    const end = new Date(now);
    end.setUTCHours(23, 59, 59, 0);
    return end.toISOString();
  }
  return new Date(now.getTime() + entry.minutes * 60_000).toISOString();
}

/** "Listening to" status that loops a Spotify playlist. Operator-controlled, global. */
export interface MusicState {
  enabled: boolean;
  playlistId: string;
  shuffle: boolean;
  /**
   * When the loop started (ms). The current song and position are computed
   * from this, so restarts continue exactly where the playlist is.
   */
  anchorAt: number | null;
}

export const DEFAULT_MUSIC_STATE: MusicState = { enabled: false, playlistId: "1H8gKngWSkTYU9IiXrD64V", shuffle: false, anchorAt: null };

/** Accepts a playlist link, URI or bare id. */
export function spotifyPlaylistId(input: string): string | null {
  const match = input.trim().match(/(?:playlist[/:])?([A-Za-z0-9]{22})(?:\?|$|\b)/);
  return match ? match[1]! : null;
}

export function normalizeMusicState(raw: unknown): MusicState {
  const value = (raw ?? {}) as Record<string, unknown>;
  const id = typeof value.playlistId === "string" ? spotifyPlaylistId(value.playlistId) : null;
  return {
    enabled: typeof value.enabled === "boolean" ? value.enabled : DEFAULT_MUSIC_STATE.enabled,
    playlistId: id ?? DEFAULT_MUSIC_STATE.playlistId,
    shuffle: value.shuffle === true,
    anchorAt: typeof value.anchorAt === "number" && Number.isFinite(value.anchorAt) ? value.anchorAt : null,
  };
}

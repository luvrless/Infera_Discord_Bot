import { ActivityType } from "discord.js";
import { createLogger, effectivePresence } from "@infera/shared";
import type { InferaClient } from "../client";

const log = createLogger("bot:presence");

export interface Track {
  id: string | null;
  title: string;
  artist: string;
  durationMs: number;
}

export interface NowPlaying {
  trackId: string | null;
  title: string;
  artist: string;
  coverUrl: string | null;
  durationMs: number;
  startedAt: number;
  playlist: string;
  playlistId: string;
  index: number;
  total: number;
}

/** Album art from Spotify's public oEmbed endpoint (no key), cached for a week. */
export async function trackArtwork(client: InferaClient, trackId: string | null): Promise<string | null> {
  if (!trackId) return null;
  return client.services.cache
    .getOrSet(`infera:spotify:art:${trackId}`, 7 * 86_400, async () => {
      const response = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(`spotify:track:${trackId}`)}`, { signal: AbortSignal.timeout(8_000) });
      if (!response.ok) return null;
      const body = (await response.json()) as { thumbnail_url?: string };
      return typeof body.thumbnail_url === "string" && body.thumbnail_url.startsWith("https://") ? body.thumbnail_url : null;
    })
    .catch(() => null);
}

interface Playlist {
  id: string;
  name: string;
  tracks: Track[];
}

/**
 * Reads a public playlist from Spotify's embed page (no API key needed).
 * Bots can't use Spotify's own presence card, so INFERA shows
 * "Listening to <song> — <artist>" and moves on after each song's real length.
 */
async function fetchPlaylist(id: string): Promise<Playlist> {
  const response = await fetch(`https://open.spotify.com/embed/playlist/${encodeURIComponent(id)}`, {
    headers: { "user-agent": "Mozilla/5.0 (compatible; INFERA)", accept: "text/html" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Spotify answered ${response.status}`);
  const html = await response.text();
  const json = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/)?.[1];
  if (!json) throw new Error("Playlist data not found");
  const entity = JSON.parse(json)?.props?.pageProps?.state?.data?.entity as { name?: string; subtitle?: string; trackList?: Array<{ uri?: string; title?: string; subtitle?: string; duration?: number; isPlayable?: boolean }> } | undefined;
  const tracks = (entity?.trackList ?? [])
    .filter((track) => track.title && track.isPlayable !== false)
    .map((track) => ({ id: track.uri?.match(/spotify:track:([A-Za-z0-9]{22})/)?.[1] ?? null, title: String(track.title).slice(0, 100), artist: String(track.subtitle ?? "").replace(/ /g, " ").slice(0, 100), durationMs: Math.min(15 * 60_000, Math.max(30_000, Number(track.duration) || 180_000)) }));
  if (!tracks.length) throw new Error("Playlist has no playable tracks");
  // Some playlists are named with only an emoji; add the owner so it reads well everywhere.
  const rawName = (entity?.name ?? "").trim();
  const owner = (entity?.subtitle ?? "").replace(/\u00a0/g, " ").trim();
  const hasText = /[\p{L}\p{N}]/u.test(rawName);
  const name = hasText ? rawName : [rawName, owner].filter(Boolean).join(" ") || "Playlist";
  return { id, name, tracks };
}

/** Deterministic shuffle so every process and restart agrees on the order. */
function seededOrder(count: number, seed: number): number[] {
  const order = Array.from({ length: count }, (_, i) => i);
  let state = Math.floor(seed) % 2147483647 || 1;
  const rand = () => (state = (state * 48271) % 2147483647) / 2147483647;
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}

/**
 * Plays the playlist on a fixed timeline: song and position are computed from
 * the saved anchor time, so a restart continues mid-song instead of starting
 * over, and every view (status, /nowplaying, dashboard) agrees to the second.
 */
class PresenceController {
  private client: InferaClient | null = null;
  private playlist: Playlist | null = null;
  private order: number[] = [];
  private anchorAt = 0;
  private timer: NodeJS.Timeout | null = null;
  private lastKey = "";

  /** The song playing at `now` according to the timeline. */
  current(now = Date.now()): (Track & { playlist: string; index: number; total: number; startedAt: number }) | null {
    if (!this.playlist || !this.order.length || !this.anchorAt) return null;
    const tracks = this.order.map((i) => this.playlist!.tracks[i]!);
    const cycle = tracks.reduce((sum, track) => sum + track.durationMs, 0);
    if (!cycle) return null;
    let offset = (now - this.anchorAt) % cycle;
    if (offset < 0) offset += cycle;
    let start = now - offset;
    for (let i = 0; i < tracks.length; i++) {
      const track = tracks[i]!;
      if (offset < track.durationMs) return { ...track, playlist: this.playlist.name, index: i + 1, total: tracks.length, startedAt: start };
      offset -= track.durationMs;
      start += track.durationMs;
    }
    return null;
  }

  async start(client: InferaClient): Promise<void> {
    this.client = client;
    await this.refresh();
  }

  /** Reload settings and the playlist, then apply. Safe to call every minute. */
  async refresh(): Promise<void> {
    if (!this.client) return;
    let music = await this.client.services.platform.music();
    if (!music.enabled) {
      this.stopTimer();
      if (this.lastKey !== "off") {
        this.lastKey = "off";
        void this.publish().catch(() => undefined);
      }
      await this.apply();
      return;
    }
    if (!music.anchorAt) music = await this.client.services.platform.setMusic({ anchorAt: Date.now() }, "bot");
    if (!this.playlist || this.playlist.id !== music.playlistId) {
      try {
        this.playlist = await this.client.services.cache.getOrSet(`infera:spotify:playlist:v2:${music.playlistId}`, 6 * 3600, () => fetchPlaylist(music.playlistId));
        log.info({ playlist: this.playlist.name, tracks: this.playlist.tracks.length }, "music presence loaded");
      } catch (error) {
        log.warn({ err: error }, "couldn't load the Spotify playlist");
        this.playlist = null;
      }
    }
    this.anchorAt = music.anchorAt!;
    this.order = this.playlist ? (music.shuffle ? seededOrder(this.playlist.tracks.length, this.anchorAt) : this.playlist.tracks.map((_, i) => i)) : [];
    this.schedule();
    await this.apply();
  }

  /** Skip: move the timeline forward to the start of the next song. */
  async next(): Promise<void> {
    if (!this.client) return;
    const track = this.current();
    if (!track) return;
    const remaining = track.startedAt + track.durationMs - Date.now();
    const music = await this.client.services.platform.setMusic({ anchorAt: this.anchorAt - remaining }, "bot");
    this.anchorAt = music.anchorAt ?? this.anchorAt;
    this.schedule();
    await this.apply();
  }

  private stopTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Wake up exactly when the current song ends. */
  private schedule() {
    this.stopTimer();
    const track = this.current();
    if (!track) return;
    const key = `${this.playlist?.id}:${track.index}:${track.startedAt}`;
    if (key !== this.lastKey) {
      this.lastKey = key;
      void this.publish().catch(() => undefined);
    }
    const wait = Math.max(500, track.startedAt + track.durationMs - Date.now() + 50);
    this.timer = setTimeout(() => {
      this.schedule();
      void this.apply().catch(() => undefined);
    }, wait);
    this.timer.unref?.();
  }

  /** The exact song and timing, shared with the API for the website widget. */
  async nowPlaying(): Promise<NowPlaying | null> {
    const track = this.current();
    if (!track || !this.client || !this.playlist) return null;
    if (!(await this.client.services.platform.music()).enabled) return null;
    return {
      trackId: track.id,
      title: track.title,
      artist: track.artist,
      coverUrl: await trackArtwork(this.client, track.id),
      durationMs: track.durationMs,
      startedAt: track.startedAt,
      playlist: this.playlist.name,
      playlistId: this.playlist.id,
      index: track.index,
      total: track.total,
    };
  }

  private async publish(): Promise<void> {
    if (!this.client) return;
    const value = JSON.stringify((await this.nowPlaying()) ?? null);
    await this.client.services.db.platformSetting.upsert({ where: { key: "nowplaying" }, create: { key: "nowplaying", value, updatedBy: "bot" }, update: { value, updatedBy: "bot" } });
  }

  /** Custom status (with clear-after) > music > default status. */
  async apply(): Promise<void> {
    const client = this.client;
    if (!client?.user) return;
    const [state, music] = await Promise.all([client.services.platform.state(), client.services.platform.music()]);
    const presence = effectivePresence(state.presence);
    const customActive = Boolean(state.presence.expiresAt && presence === state.presence);
    const track = this.current();
    if (!customActive && music.enabled && track) {
      const minutes = Math.floor(track.durationMs / 60_000);
      const seconds = String(Math.floor((track.durationMs % 60_000) / 1000)).padStart(2, "0");
      client.user.setPresence({
        status: presence.status,
        activities: [
          {
            name: `${track.title} — ${track.artist}`.slice(0, 128),
            type: ActivityType.Listening,
            // Bots may only set name, state, type and url (Discord gateway docs).
            state: `${track.playlist} · ${minutes}:${seconds} · ${track.index}/${track.total}`.slice(0, 128),
          },
        ],
      });
      return;
    }
    const types = { playing: ActivityType.Playing, watching: ActivityType.Watching, listening: ActivityType.Listening, competing: ActivityType.Competing, custom: ActivityType.Custom } as const;
    client.user.setPresence({
      status: presence.status,
      activities: presence.activity === "none" || !presence.text ? [] : [{ name: presence.text, type: types[presence.activity], ...(presence.activity === "custom" ? { state: presence.text } : {}) }],
    });
  }
}

export const presenceController = new PresenceController();

/** Wire the now-playing card into the commands package. */
export async function installNowPlayingHook(): Promise<void> {
  const { botHooks } = await import("@infera/commands");
  const { renderNowPlayingCard, textProgress } = await import("./now-playing-card");
  botHooks.nowPlaying = async () => {
    const info = await presenceController.nowPlaying();
    if (!info) return null;
    const now = Date.now();
    return { info, image: await renderNowPlayingCard(info, now), progress: textProgress(info, now) };
  };
}

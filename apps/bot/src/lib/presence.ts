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

class PresenceController {
  private client: InferaClient | null = null;
  private playlist: Playlist | null = null;
  private order: number[] = [];
  private position = 0;
  private timer: NodeJS.Timeout | null = null;
  private trackStartedAt = 0;

  current(): (Track & { playlist: string; index: number; total: number; startedAt: number }) | null {
    if (!this.playlist || !this.order.length) return null;
    const track = this.playlist.tracks[this.order[this.position % this.order.length]!]!;
    return { ...track, playlist: this.playlist.name, index: (this.position % this.order.length) + 1, total: this.order.length, startedAt: this.trackStartedAt };
  }

  async start(client: InferaClient): Promise<void> {
    this.client = client;
    await this.refresh();
  }

  /** Reload settings (and the playlist if it changed), then apply. */
  async refresh(): Promise<void> {
    if (!this.client) return;
    const music = await this.client.services.platform.music();
    if (music.enabled && (!this.playlist || this.playlist.id !== music.playlistId)) {
      try {
        this.playlist = await this.client.services.cache.getOrSet(`infera:spotify:playlist:${music.playlistId}`, 6 * 3600, () => fetchPlaylist(music.playlistId));
        const indexes = this.playlist.tracks.map((_, i) => i);
        if (music.shuffle) for (let i = indexes.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [indexes[i], indexes[j]] = [indexes[j]!, indexes[i]!]; }
        this.order = indexes;
        this.position = 0;
        this.schedule();
        log.info({ playlist: this.playlist.name, tracks: this.playlist.tracks.length }, "music presence loaded");
      } catch (error) {
        log.warn({ err: error }, "couldn't load the Spotify playlist");
        this.playlist = null;
      }
    }
    if (!music.enabled && this.timer) {
      this.stopTimer();
      void this.publish().catch(() => undefined);
    }
    else if (this.playlist && !this.timer) this.schedule();
    await this.apply();
  }

  async next(): Promise<void> {
    this.position += 1;
    this.schedule();
    await this.apply();
  }

  private stopTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule() {
    this.stopTimer();
    const track = this.current();
    if (!track) return;
    this.trackStartedAt = Date.now();
    this.timer = setTimeout(() => void this.next().catch(() => undefined), track.durationMs);
    this.timer.unref?.();
    void this.publish().catch(() => undefined);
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
      startedAt: this.trackStartedAt,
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
      client.user.setPresence({
        status: presence.status,
        activities: [{ name: `${track.title} — ${track.artist}`.slice(0, 128), type: ActivityType.Listening }],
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

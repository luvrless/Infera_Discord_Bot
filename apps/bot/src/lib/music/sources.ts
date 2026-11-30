import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { writeFileSync } from "node:fs";
import { chmod, mkdir, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import ffmpegPath from "ffmpeg-static";
import { createLogger } from "@infera/shared";

const log = createLogger("music:sources");

export interface Track {
  title: string;
  /** Page link shown in the panel (YouTube, SoundCloud, Spotify...). */
  url: string;
  durationSec: number | null;
  thumbnail: string | null;
  source: string;
  requestedBy: string;
  /** Text to search for when the link itself can't be streamed (Spotify, Last.fm, blocked YouTube). */
  query?: string;
  /** Resolved audio, cached for a few minutes so the next song starts instantly. */
  stream?: Playable;
}

export interface Playable {
  url: string;
  headers: Record<string, string>;
  source: string;
  expiresAt: number;
  title?: string;
  durationSec?: number | null;
  thumbnail?: string | null;
  pageUrl?: string;
  /** yt-dlp's full info JSON, so the download can start without looking the song up again. */
  info?: string;
  formatId?: string;
}

/* ------------------------------------------------------------- yt-dlp */

const BIN_DIR = join(process.env.MUSIC_CACHE_DIR ?? tmpdir(), "infera-ytdlp");
const BIN = join(BIN_DIR, "yt-dlp");
let ready: Promise<string> | null = null;
/** Path of the yt-dlp binary once it's available (used synchronously when a song starts). */
let cachedBin: string | null = process.env.YTDLP_PATH ?? null;

/** yt-dlp standalone binary: downloaded once on first use and refreshed every 2 days. */
export function ytdlp(): Promise<string> {
  if (process.env.YTDLP_PATH) return Promise.resolve(process.env.YTDLP_PATH);
  ready ??= (async () => {
    const info = await stat(BIN).catch(() => null);
    if (info && Date.now() - info.mtimeMs < 2 * 86_400_000) return BIN;
    await mkdir(BIN_DIR, { recursive: true });
    const response = await fetch("https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux", { redirect: "follow" });
    if (!response.ok) {
      if (info) return BIN;
      throw new Error(`Couldn't download yt-dlp (${response.status})`);
    }
    await writeFile(BIN, Buffer.from(await response.arrayBuffer()));
    await chmod(BIN, 0o755);
    log.info("yt-dlp ready");
    return BIN;
  })()
    .then((bin) => {
      cachedBin = bin;
      return bin;
    })
    .catch((error) => {
    ready = null;
    throw error;
  });
  return ready;
}

/** Start downloading yt-dlp at boot so the first song doesn't wait for it. */
export function warmUp(): void {
  void ytdlp().catch((error) => log.warn({ err: error }, "yt-dlp warm-up failed"));
}

const COMMON = [
  "--no-warnings",
  "--ignore-config",
  "--no-cache-dir",
  "--socket-timeout",
  "10",
  "--js-runtimes",
  `node:${process.execPath}`,
  // Optional: a cookies.txt export lets YouTube play from servers it would otherwise block.
  ...(process.env.YTDLP_COOKIES_FILE ? ["--cookies", process.env.YTDLP_COOKIES_FILE] : []),
];

function run(args: string[], timeoutMs = 20_000): Promise<string> {
  return ytdlp().then(
    (bin) =>
      new Promise((resolve, reject) => {
        const child = spawn(bin, [...COMMON, ...args], { stdio: ["ignore", "pipe", "pipe"] });
        let out = "";
        let err = "";
        const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
        child.stdout.on("data", (chunk) => (out += chunk));
        child.stderr.on("data", (chunk) => (err += chunk));
        child.on("close", (code) => {
          clearTimeout(timer);
          if (code === 0 && out.trim()) return resolve(out);
          const message = err.split("\n").find((line) => line.startsWith("ERROR"))?.replace(/^ERROR:\s*/, "") || (code === null ? "timed out" : `yt-dlp exited with ${code}`);
          if (/sign in to confirm|not a bot|HTTP Error 403|HTTP Error 429|po.?token/i.test(message) && /youtube/i.test(message)) markYoutubeBlocked();
          reject(new Error(message));
        });
      }),
  );
}

/* ----------------------------------------------- YouTube availability */

// YouTube often refuses to stream to datacenter IPs. Once it does, go straight to
// SoundCloud for a while instead of failing on every song.
let youtubeBlockedUntil = 0;
function markYoutubeBlocked() {
  if (process.env.YTDLP_COOKIES_FILE) return;
  if (Date.now() > youtubeBlockedUntil) log.warn("YouTube is blocking this server, using SoundCloud for 30 minutes");
  youtubeBlockedUntil = Date.now() + 30 * 60_000;
}
export const youtubeBlocked = () => Date.now() < youtubeBlockedUntil;

interface YtEntry {
  title?: string;
  webpage_url?: string;
  url?: string;
  original_url?: string;
  duration?: number;
  thumbnail?: string;
  thumbnails?: Array<{ url: string }>;
  extractor_key?: string;
  ie_key?: string;
  entries?: YtEntry[];
  http_headers?: Record<string, string>;
  requested_downloads?: Array<{ url?: string; http_headers?: Record<string, string> }>;
}

const sourceOf = (entry: YtEntry, fallback = "web") => (entry.extractor_key ?? entry.ie_key ?? fallback).toLowerCase().replace("youtubetab", "youtube").replace(/search$/, "");

function toTrack(entry: YtEntry, requestedBy: string): Track | null {
  const url = entry.webpage_url ?? entry.original_url ?? entry.url;
  if (!url) return null;
  return {
    title: (entry.title ?? "Unknown title").slice(0, 200),
    url: url.startsWith("http") ? url : `https://www.youtube.com/watch?v=${url}`,
    durationSec: typeof entry.duration === "number" ? Math.round(entry.duration) : null,
    thumbnail: entry.thumbnail ?? entry.thumbnails?.at(-1)?.url ?? null,
    source: sourceOf(entry),
    requestedBy,
  };
}

interface ExtractedEntry extends YtEntry {
  format_id?: string;
}

function toPlayable(entry: ExtractedEntry, raw?: string): Playable | null {
  const direct = entry.requested_downloads?.[0]?.url ?? entry.url;
  if (!direct || !/^https?:\/\//.test(direct)) return null;
  return {
    url: direct,
    headers: entry.requested_downloads?.[0]?.http_headers ?? entry.http_headers ?? {},
    source: sourceOf(entry),
    expiresAt: Date.now() + 10 * 60_000,
    title: entry.title,
    durationSec: typeof entry.duration === "number" ? Math.round(entry.duration) : null,
    thumbnail: entry.thumbnail ?? entry.thumbnails?.at(-1)?.url ?? null,
    pageUrl: entry.webpage_url ?? entry.original_url,
    info: raw,
    formatId: entry.format_id,
  };
}

/**
 * One yt-dlp call that returns both the song info and its direct audio link.
 * Searches look at a few results and skip 30-second previews (SoundCloud Go+ tracks).
 */
async function extract(target: string): Promise<{ entry: YtEntry; playable: Playable }> {
  const searching = /^(yt|sc)search\d*:/.test(target);
  const query = searching ? target.replace(/^(yt|sc)search\d*:/, (match) => match.replace(/\d*:$/, target.startsWith("sc") ? "3:" : "1:")) : target;
  const out = await run(["-j", "-f", "bestaudio/best", "-S", "abr,asr", "--no-playlist", ...(searching ? ["--ignore-errors"] : []), query], 30_000);
  const raws = new Map<ExtractedEntry, string>();
  const entries = out
    .split("\n")
    .filter((line) => line.trim().startsWith("{"))
    .map((line) => {
      try {
        const parsed = JSON.parse(line) as ExtractedEntry;
        raws.set(parsed, line);
        return parsed;
      } catch {
        return null;
      }
    })
    .filter((entry): entry is ExtractedEntry => Boolean(entry));
  const full = (entry: ExtractedEntry) => !/preview/i.test(entry.format_id ?? "") && !(typeof entry.duration === "number" && entry.duration < 40);
  const entry = entries.find((candidate) => full(candidate) && toPlayable(candidate)) ?? (searching ? null : entries.find((candidate) => toPlayable(candidate)));
  const result = entry ? toPlayable(entry, raws.get(entry)) : null;
  if (!entry || !result) throw new Error(entries.length ? "Only previews were found for that song." : "No playable audio found.");
  return { entry, playable: result };
}

async function flatInfo(target: string, requestedBy: string, max: number): Promise<Track[]> {
  const out = await run(["-J", "--flat-playlist", "--playlist-end", String(max), target]);
  const data = JSON.parse(out) as YtEntry;
  if (data.entries?.length) return data.entries.slice(0, max).map((entry) => toTrack(entry, requestedBy)).filter((track): track is Track => Boolean(track));
  const one = toTrack(data, requestedBy);
  return one ? [one] : [];
}

/** Search by text. Returns the song with its audio already resolved, so it starts right away. */
async function search(query: string, requestedBy: string): Promise<Track> {
  const order = youtubeBlocked() ? ["scsearch1", "ytsearch1"] : ["ytsearch1", "scsearch1"];
  let lastError: unknown = null;
  for (const prefix of order) {
    try {
      const { entry, playable } = await extract(`${prefix}:${query}`);
      const track = toTrack(entry, requestedBy);
      if (track) return { ...track, query, stream: playable };
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(lastError instanceof Error ? `Couldn't find a playable version: ${lastError.message.slice(0, 120)}` : "Nothing found for that.");
}

/* ------------------------------------------------- metadata-only links */

const decode = (text: string) => text.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const meta = (html: string, name: string) => decode(new RegExp(`<meta[^>]+(?:property|name)="${name}"[^>]+content="([^"]*)"`, "i").exec(html)?.[1] ?? "");
const UA = { "user-agent": "Mozilla/5.0 (compatible; INFERA)" };

/** Spotify has no downloadable audio: read the track names and find them elsewhere. */
async function spotifyTracks(url: string, requestedBy: string, max: number): Promise<Track[]> {
  const response = await fetch(url, { headers: UA, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error("Couldn't read that Spotify link.");
  const html = await response.text();
  const describe = (page: string, link: string): Track | null => {
    const title = meta(page, "og:title");
    if (!title) return null;
    const artist = meta(page, "og:description").split("·")[0]?.trim();
    const query = [artist, title].filter(Boolean).join(" - ");
    return { title: query.slice(0, 200), url: link, durationSec: null, thumbnail: meta(page, "og:image") || null, source: "spotify", requestedBy, query };
  };
  if (/\/track\//.test(url)) {
    const one = describe(html, url);
    return one ? [one] : [];
  }
  // Playlists and albums list their tracks as music:song meta tags, read in parallel.
  const songs = [...html.matchAll(/<meta[^>]+name="music:song"[^>]+content="([^"]+)"/g)].map((match) => match[1]!).slice(0, Math.min(max, 25));
  const pages = await Promise.all(songs.map((song) => fetch(song, { headers: UA, signal: AbortSignal.timeout(8_000) }).then((r) => (r.ok ? r.text() : "")).catch(() => "")));
  return pages.map((page, index) => describe(page, songs[index]!)).filter((track): track is Track => Boolean(track));
}

function lastfmQuery(url: string): string | null {
  // last.fm/music/Artist/_/Track
  const match = /last\.fm\/(?:[a-z]{2}\/)?music\/([^/]+)\/_\/([^/?#]+)/i.exec(url);
  return match ? `${decodeURIComponent(match[1]!.replace(/\+/g, " "))} - ${decodeURIComponent(match[2]!.replace(/\+/g, " "))}` : null;
}

const YT_VIDEO = /^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?.*v=|shorts\/)|youtu\.be\/)/i;

/** Title and thumbnail of a YouTube video without touching the (possibly blocked) player. */
async function youtubeOembed(url: string, requestedBy: string): Promise<Track | null> {
  const response = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(6_000) }).catch(() => null);
  if (!response?.ok) return null;
  const data = (await response.json().catch(() => null)) as { title?: string; author_name?: string; thumbnail_url?: string } | null;
  if (!data?.title) return null;
  const query = data.author_name && !data.title.toLowerCase().includes(data.author_name.toLowerCase()) ? `${data.author_name} - ${data.title}` : data.title;
  return { title: data.title.slice(0, 200), url, durationSec: null, thumbnail: data.thumbnail_url ?? null, source: "youtube", requestedBy, query };
}

/** Turn a link or search text into tracks. The first one is ready to play straight away when possible. */
export async function resolve(input: string, requestedBy: string, max = 50): Promise<Track[]> {
  const query = input.trim();
  if (!query) return [];
  if (/^https?:\/\/(open\.)?spotify\.com\//i.test(query)) return spotifyTracks(query.split("?")[0]!, requestedBy, max);
  if (/last\.fm\//i.test(query)) {
    const q = lastfmQuery(query);
    if (!q) throw new Error("Use a Last.fm track link (last.fm/music/Artist/_/Track).");
    return [{ ...(await search(q, requestedBy)), source: "last.fm" }];
  }
  if (YT_VIDEO.test(query) && !/[?&]list=/.test(query)) {
    // Single YouTube video: try it directly; if YouTube blocks this server, play the same song from SoundCloud.
    if (!youtubeBlocked()) {
      try {
        const { entry, playable } = await extract(query);
        const track = toTrack(entry, requestedBy);
        if (track) return [{ ...track, stream: playable, query: entry.title }];
      } catch {
        // fall through to the title search
      }
    }
    const info = await youtubeOembed(query, requestedBy);
    if (!info) throw new Error("Couldn't read that YouTube link.");
    const found = await search(info.query!, requestedBy);
    return [{ ...found, title: info.title, url: query, thumbnail: info.thumbnail ?? found.thumbnail }];
  }
  if (/^https?:\/\//i.test(query)) {
    const tracks = await flatInfo(query, requestedBy, max);
    return tracks.map((track) => ({ ...track, query: track.title }));
  }
  return [await search(query, requestedBy)];
}

/** Direct audio for a queued track. Tries the original link, then a search on another platform. */
export async function playable(track: Track, skipOriginal = false): Promise<Playable> {
  if (track.stream && track.stream.expiresAt > Date.now() && !skipOriginal) return track.stream;
  const attempts: string[] = [];
  const direct = /^https?:\/\//.test(track.url) && !/spotify\.com|last\.fm/i.test(track.url);
  if (direct && !skipOriginal && !(YT_VIDEO.test(track.url) && youtubeBlocked())) attempts.push(track.url);
  const q = track.query ?? track.title;
  if (q) attempts.push(...(youtubeBlocked() ? [`scsearch1:${q}`, `ytsearch1:${q}`] : [`ytsearch1:${q}`, `scsearch1:${q}`]));
  let lastError: unknown = null;
  for (const target of attempts) {
    if (skipOriginal && track.stream && target === track.stream.pageUrl) continue;
    try {
      const { playable: result } = await extract(target);
      track.stream = result;
      return result;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("No playable source found.");
}

/** Encode straight to Ogg/Opus at a high bitrate: no JavaScript re-encoding, so the bot sounds clean. */
const opusArgs = (volume: number) => ["-vn", "-af", `volume=${(Math.max(0, Math.min(150, volume)) / 100).toFixed(2)}`, "-c:a", "libopus", "-b:a", "160k", "-vbr", "on", "-compression_level", "10", "-application", "audio", "-frame_duration", "20", "-ar", "48000", "-ac", "2", "-f", "ogg", "pipe:1"];

/**
 * Ogg/Opus audio for Discord.
 * yt-dlp downloads the audio itself (it handles SoundCloud/YouTube segmented streams and
 * their headers properly) and ffmpeg only decodes. Falls back to ffmpeg reading the link.
 */
export function openStream(source: Playable, seekSec = 0, volume = 100): { stream: Readable; process: ChildProcessWithoutNullStreams } {
  const seek = seekSec > 0 ? ["-ss", String(Math.floor(seekSec))] : [];
  const ffmpegBin = String(ffmpegPath ?? "ffmpeg");
  let downloader: ReturnType<typeof spawn> | null = null;
  let child: ChildProcessWithoutNullStreams;
  const stderr = { ffmpeg: "", ytdlp: "" };

  if (source.info && cachedBin) {
    const file = join(tmpdir(), `infera-info-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.json`);
    writeFileSync(file, source.info);
    downloader = spawn(cachedBin, [...COMMON, "--load-info-json", file, ...(source.formatId ? ["-f", source.formatId] : []), "--quiet", "--no-part", "-o", "-"], { stdio: ["ignore", "pipe", "pipe"] });
    downloader.stderr?.on("data", (chunk: Buffer) => (stderr.ytdlp = (stderr.ytdlp + chunk.toString()).slice(-600)));
    downloader.on("close", () => void unlink(file).catch(() => undefined));
    child = spawn(ffmpegBin, ["-hide_banner", "-loglevel", "warning", "-i", "pipe:0", ...seek, ...opusArgs(volume)], { stdio: ["pipe", "pipe", "pipe"] });
    downloader.stdout?.pipe(child.stdin);
    child.stdin.on("error", () => undefined);
  } else {
    const headers = Object.entries(source.headers)
      .filter(([key]) => !/^(accept-encoding|host)$/i.test(key))
      .map(([key, value]) => `${key}: ${value}\r\n`)
      .join("");
    child = spawn(
      ffmpegBin,
      ["-hide_banner", "-loglevel", "warning", "-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5", ...(headers ? ["-headers", headers] : []), ...seek, "-i", source.url, ...opusArgs(volume)],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
  }

  let bytes = 0;
  const started = Date.now();
  child.stdout.on("data", (chunk: Buffer) => (bytes += chunk.length));
  child.stderr.on("data", (chunk: Buffer) => (stderr.ffmpeg = (stderr.ffmpeg + chunk.toString()).slice(-600)));
  child.on("close", (code) => {
    downloader?.kill("SIGKILL");
    const seconds = bytes / (160_000 / 8);
    const info = { source: source.source, via: downloader ? "yt-dlp" : "direct", code, audioSeconds: Math.round(seconds), wallSeconds: Math.round((Date.now() - started) / 1000), ffmpeg: stderr.ffmpeg.trim().slice(-300) || undefined, ytdlp: stderr.ytdlp.trim().slice(-300) || undefined };
    if (seconds < 5) log.warn(info, "audio stream ended early");
    else log.info(info, "audio stream finished");
  });
  child.stdout.on("close", () => child.kill("SIGKILL"));
  return { stream: child.stdout, process: child };
}

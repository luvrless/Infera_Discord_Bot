import { spawn } from "node:child_process";
import { chmod, mkdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { createLogger } from "@infera/shared";

const log = createLogger("music:sources");

export interface Track {
  title: string;
  url: string;
  durationSec: number | null;
  thumbnail: string | null;
  source: string;
  requestedBy: string;
}

/* ------------------------------------------------------------- yt-dlp */

const BIN_DIR = join(process.env.MUSIC_CACHE_DIR ?? tmpdir(), "infera-ytdlp");
const BIN = join(BIN_DIR, "yt-dlp");
let ready: Promise<string> | null = null;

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
  })().catch((error) => {
    ready = null;
    throw error;
  });
  return ready;
}

const COMMON = [
  "--no-warnings",
  "--ignore-config",
  "--js-runtimes",
  `node:${process.execPath}`,
  // Optional: a cookies.txt export helps when YouTube asks the server to sign in.
  ...(process.env.YTDLP_COOKIES_FILE ? ["--cookies", process.env.YTDLP_COOKIES_FILE] : []),
];

function run(args: string[], timeoutMs = 25_000): Promise<string> {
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
          if (code === 0) resolve(out);
          else reject(new Error(err.split("\n").find((line) => line.startsWith("ERROR"))?.replace(/^ERROR:\s*/, "") || `yt-dlp exited with ${code}`));
        });
      }),
  );
}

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
}

function toTrack(entry: YtEntry, requestedBy: string, fallbackSource = "web"): Track | null {
  const url = entry.webpage_url ?? entry.original_url ?? entry.url;
  if (!url) return null;
  return {
    title: (entry.title ?? "Unknown title").slice(0, 200),
    url: url.startsWith("http") ? url : `https://www.youtube.com/watch?v=${url}`,
    durationSec: typeof entry.duration === "number" ? Math.round(entry.duration) : null,
    thumbnail: entry.thumbnail ?? entry.thumbnails?.at(-1)?.url ?? null,
    source: (entry.extractor_key ?? entry.ie_key ?? fallbackSource).toLowerCase().replace("youtubetab", "youtube"),
    requestedBy,
  };
}

async function ytInfo(target: string, requestedBy: string, max: number): Promise<Track[]> {
  const out = await run(["-J", "--flat-playlist", "--playlist-end", String(max), target]);
  const data = JSON.parse(out) as YtEntry;
  if (data.entries?.length) return data.entries.slice(0, max).map((entry) => toTrack(entry, requestedBy)).filter((track): track is Track => Boolean(track));
  const one = toTrack(data, requestedBy);
  return one ? [one] : [];
}

/* ------------------------------------------------- metadata-only links */

const decode = (text: string) => text.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const meta = (html: string, name: string) => decode(new RegExp(`<meta[^>]+(?:property|name)="${name}"[^>]+content="([^"]*)"`, "i").exec(html)?.[1] ?? "");

/** Spotify has no downloadable audio: read the track names and find them on YouTube. */
async function spotifyQueries(url: string): Promise<string[]> {
  const response = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (compatible; INFERA)" } });
  if (!response.ok) throw new Error("Couldn't read that Spotify link.");
  const html = await response.text();
  if (/\/track\//.test(url)) {
    const title = meta(html, "og:title");
    const description = meta(html, "og:description"); // "Artist · Album · Song · 2020"
    const artist = description.split("·")[0]?.trim();
    return [[artist, title].filter(Boolean).join(" - ")];
  }
  // Playlists and albums list their tracks as music:song meta tags.
  const songs = [...html.matchAll(/<meta[^>]+name="music:song"[^>]+content="([^"]+)"/g)].map((match) => match[1]!).slice(0, 25);
  const queries: string[] = [];
  for (const song of songs) {
    const page = await fetch(song, { headers: { "user-agent": "Mozilla/5.0 (compatible; INFERA)" } }).then((r) => (r.ok ? r.text() : "")).catch(() => "");
    const title = meta(page, "og:title");
    const artist = meta(page, "og:description").split("·")[0]?.trim();
    if (title) queries.push([artist, title].filter(Boolean).join(" - "));
  }
  return queries;
}

function lastfmQuery(url: string): string | null {
  // last.fm/music/Artist/_/Track
  const match = /last\.fm\/(?:[a-z]{2}\/)?music\/([^/]+)\/_\/([^/?#]+)/i.exec(url);
  return match ? `${decodeURIComponent(match[1]!.replace(/\+/g, " "))} - ${decodeURIComponent(match[2]!.replace(/\+/g, " "))}` : null;
}

/** Turn a link or search text into playable tracks. */
export async function resolve(input: string, requestedBy: string, max = 50): Promise<Track[]> {
  const query = input.trim();
  if (!query) return [];
  if (/^https?:\/\/(open\.)?spotify\.com\//i.test(query)) {
    const queries = await spotifyQueries(query.split("?")[0]!);
    const tracks: Track[] = [];
    for (const q of queries.slice(0, max)) {
      const found = await ytInfo(`ytsearch1:${q} audio`, requestedBy, 1).catch(() => []);
      if (found[0]) tracks.push({ ...found[0], source: "spotify" });
    }
    return tracks;
  }
  if (/last\.fm\//i.test(query)) {
    const q = lastfmQuery(query);
    if (!q) throw new Error("Use a Last.fm track link (last.fm/music/Artist/_/Track).");
    return (await ytInfo(`ytsearch1:${q} audio`, requestedBy, 1)).map((track) => ({ ...track, source: "last.fm" }));
  }
  if (/^https?:\/\//i.test(query)) return ytInfo(query, requestedBy, max);
  return ytInfo(`ytsearch1:${query}`, requestedBy, 1);
}

/** Audio stream for one track (best audio, piped from yt-dlp). */
export async function audioStream(url: string): Promise<Readable> {
  const bin = await ytdlp();
  const child = spawn(bin, [...COMMON, "-f", "bestaudio[acodec=opus]/bestaudio/best", "--no-playlist", "-o", "-", "--quiet", url], { stdio: ["ignore", "pipe", "pipe"] });
  child.stderr.on("data", (chunk: Buffer) => {
    const text = chunk.toString();
    if (text.includes("ERROR")) log.warn({ url, error: text.trim().slice(0, 300) }, "stream error");
  });
  child.stdout.on("close", () => child.kill("SIGKILL"));
  return child.stdout;
}

import { existsSync } from "node:fs";
import { join } from "node:path";
import { GlobalFonts, createCanvas, loadImage, type SKRSContext2D } from "@napi-rs/canvas";
import type { NowPlaying } from "./presence";

let fontsReady = false;
function ensureFonts() {
  if (fontsReady) return;
  fontsReady = true;
  // apps/bot/dist/lib -> apps/bot/assets/fonts
  for (const base of [join(__dirname, "../../assets/fonts"), join(process.cwd(), "apps/bot/assets/fonts"), join(process.cwd(), "assets/fonts")]) {
    if (!existsSync(join(base, "Inter_400Regular.ttf"))) continue;
    GlobalFonts.registerFromPath(join(base, "Inter_400Regular.ttf"), "Inter");
    GlobalFonts.registerFromPath(join(base, "Inter_700Bold.ttf"), "InterBold");
    return;
  }
}

export function formatTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function rounded(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** The bundled font has no emoji glyphs; drop them instead of drawing boxes. */
const plain = (text: string) => text.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "").replace(/\s+/g, " ").trim();

function fit(ctx: SKRSContext2D, text: string, max: number): string {
  text = plain(text);
  if (ctx.measureText(text).width <= max) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > max) out = out.slice(0, -1);
  return `${out}…`;
}

/** A Spotify-style "now playing" card with album art and an exact progress bar. */
export async function renderNowPlayingCard(np: NowPlaying, now = Date.now()): Promise<Buffer> {
  ensureFonts();
  const W = 960;
  const H = 320;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  const elapsed = Math.min(np.durationMs, Math.max(0, now - np.startedAt));
  const progress = np.durationMs ? elapsed / np.durationMs : 0;

  let cover: Awaited<ReturnType<typeof loadImage>> | null = null;
  if (np.coverUrl) {
    try {
      const response = await fetch(np.coverUrl, { signal: AbortSignal.timeout(8_000) });
      if (response.ok) cover = await loadImage(Buffer.from(await response.arrayBuffer()));
    } catch {
      cover = null;
    }
  }

  // Background: blurred, darkened album art (or a dark gradient).
  rounded(ctx, 0, 0, W, H, 28);
  ctx.save();
  ctx.clip();
  ctx.fillStyle = "#0b0d12";
  ctx.fillRect(0, 0, W, H);
  if (cover) {
    ctx.filter = "blur(40px) saturate(140%)";
    ctx.drawImage(cover, -80, -280, W + 160, W + 160);
    ctx.filter = "none";
  }
  const shade = ctx.createLinearGradient(0, 0, W, 0);
  shade.addColorStop(0, "rgba(8,10,16,0.55)");
  shade.addColorStop(1, "rgba(8,10,16,0.85)");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();

  // Album art.
  const art = 240;
  const ax = 40;
  const ay = (H - art) / 2;
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.55)";
  ctx.shadowBlur = 30;
  ctx.shadowOffsetY = 10;
  rounded(ctx, ax, ay, art, art, 16);
  ctx.fillStyle = "#1db954";
  ctx.fill();
  ctx.restore();
  ctx.save();
  rounded(ctx, ax, ay, art, art, 16);
  ctx.clip();
  if (cover) ctx.drawImage(cover, ax, ay, art, art);
  else {
    ctx.fillStyle = "#ffffff";
    ctx.font = "120px InterBold";
    ctx.textAlign = "center";
    ctx.fillText("♪", ax + art / 2, ay + art / 2 + 40);
    ctx.textAlign = "left";
  }
  ctx.restore();

  const tx = ax + art + 40;
  const tw = W - tx - 44;

  // Header: Spotify-green dot + playlist name.
  ctx.fillStyle = "#1db954";
  ctx.beginPath();
  ctx.arc(tx + 7, 66, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = "20px InterBold";
  ctx.fillStyle = "rgba(255,255,255,0.75)";
  ctx.fillText(fit(ctx, `LISTENING ON SPOTIFY · ${np.playlist.toUpperCase()}`, tw - 24), tx + 24, 73);

  // Title and artist.
  ctx.font = "44px InterBold";
  ctx.fillStyle = "#ffffff";
  ctx.fillText(fit(ctx, np.title, tw), tx, 140);
  ctx.font = "26px Inter";
  ctx.fillStyle = "rgba(255,255,255,0.72)";
  ctx.fillText(fit(ctx, np.artist, tw), tx, 180);

  // Progress bar.
  const by = 236;
  rounded(ctx, tx, by, tw, 8, 4);
  ctx.fillStyle = "rgba(255,255,255,0.18)";
  ctx.fill();
  if (progress > 0) {
    rounded(ctx, tx, by, Math.max(8, tw * progress), 8, 4);
    ctx.fillStyle = "#1db954";
    ctx.fill();
  }
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(tx + tw * progress, by + 4, 9, 0, Math.PI * 2);
  ctx.fill();

  ctx.font = "20px Inter";
  ctx.fillStyle = "rgba(255,255,255,0.7)";
  ctx.fillText(formatTime(elapsed), tx, by + 44);
  const total = formatTime(np.durationMs);
  ctx.textAlign = "right";
  ctx.fillText(total, tx + tw, by + 44);
  ctx.fillText(`${np.index}/${np.total}`, tx + tw, 73);
  ctx.textAlign = "left";

  return canvas.toBuffer("image/png");
}

/** A text progress bar for embeds, e.g. ▬▬▬▬🔘▬▬▬▬▬. */
export function textProgress(np: NowPlaying, now = Date.now(), width = 18): string {
  const elapsed = Math.min(np.durationMs, Math.max(0, now - np.startedAt));
  const pos = Math.min(width - 1, Math.floor((elapsed / np.durationMs) * width));
  return `${"▬".repeat(pos)}🔘${"▬".repeat(width - pos - 1)}`;
}

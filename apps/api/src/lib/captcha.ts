import { existsSync } from "node:fs";
import { join } from "node:path";
import { randomInt } from "node:crypto";
import { GlobalFonts, createCanvas } from "@napi-rs/canvas";

/** Same distorted code image the bot uses for its in-server captcha. */
let fontsReady = false;
function ensureFonts() {
  if (fontsReady) return;
  fontsReady = true;
  for (const base of [join(__dirname, "../../../bot/assets/fonts"), join(process.cwd(), "apps/bot/assets/fonts"), join(process.cwd(), "../bot/assets/fonts"), join(process.cwd(), "assets/fonts")]) {
    if (!existsSync(join(base, "Inter_700Bold.ttf"))) continue;
    GlobalFonts.registerFromPath(join(base, "Inter_700Bold.ttf"), "InterBold");
    return;
  }
}

const rnd = (min: number, max: number) => min + (randomInt(0, 1_000_000) / 1_000_000) * (max - min);

/** A distorted code image that's easy for people and annoying for bots. */
export function captchaImage(code: string, accent = "#3B82F6"): Buffer {
  ensureFonts();
  const width = 520;
  const height = 180;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, "#0b0d14");
  bg.addColorStop(1, "#151a2b");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // Soft glow and noise dots.
  const glow = ctx.createRadialGradient(width * 0.7, height * 0.2, 10, width * 0.7, height * 0.2, 260);
  glow.addColorStop(0, `${accent}55`);
  glow.addColorStop(1, "transparent");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);
  for (let i = 0; i < 380; i += 1) {
    ctx.fillStyle = `rgba(255,255,255,${rnd(0.03, 0.16)})`;
    ctx.fillRect(rnd(0, width), rnd(0, height), rnd(1, 2.5), rnd(1, 2.5));
  }

  // Interference curves behind the text.
  for (let i = 0; i < 5; i += 1) {
    ctx.strokeStyle = `rgba(${Math.round(rnd(120, 255))},${Math.round(rnd(140, 255))},255,${rnd(0.15, 0.35)})`;
    ctx.lineWidth = rnd(1.5, 3);
    ctx.beginPath();
    ctx.moveTo(0, rnd(20, height - 20));
    ctx.bezierCurveTo(rnd(100, 200), rnd(0, height), rnd(300, 420), rnd(0, height), width, rnd(20, height - 20));
    ctx.stroke();
  }

  const step = (width - 80) / code.length;
  for (let i = 0; i < code.length; i += 1) {
    ctx.save();
    const x = 40 + step * i + step / 2 + rnd(-6, 6);
    const y = height / 2 + rnd(-14, 14);
    ctx.translate(x, y);
    ctx.rotate(rnd(-0.45, 0.45));
    ctx.transform(1, rnd(-0.2, 0.2), rnd(-0.25, 0.25), 1, 0, 0);
    ctx.font = `${Math.round(rnd(64, 80))}px InterBold`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.shadowColor = accent;
    ctx.shadowBlur = 14;
    ctx.fillStyle = `hsl(${Math.round(rnd(200, 250))}, 90%, ${Math.round(rnd(78, 92))}%)`;
    ctx.fillText(code[i]!, 0, 0);
    ctx.restore();
  }

  // Strike line over the text.
  ctx.strokeStyle = "rgba(255,255,255,0.35)";
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(20, rnd(60, 120));
  ctx.quadraticCurveTo(width / 2, rnd(30, 150), width - 20, rnd(60, 120));
  ctx.stroke();
  return canvas.toBuffer("image/png");
}

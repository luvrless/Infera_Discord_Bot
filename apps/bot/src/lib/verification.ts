import { existsSync } from "node:fs";
import { join } from "node:path";
import { randomInt } from "node:crypto";
import { GlobalFonts, createCanvas } from "@napi-rs/canvas";
import {
  ActionRowBuilder,
  AttachmentBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type Interaction,
  type MessageReaction,
  type ModalSubmitInteraction,
  type PartialMessageReaction,
  type PartialUser,
  type User,
} from "discord.js";
import { IS_COMPONENTS_V2, VERIFY_REACTION, createLogger, fillVerification, getEnv } from "@infera/shared";
import type { InferaClient } from "../client";

const log = createLogger("verification");
const EPHEMERAL = MessageFlags.Ephemeral;

let fontsReady = false;
function ensureFonts() {
  if (fontsReady) return;
  fontsReady = true;
  for (const base of [join(__dirname, "../../assets/fonts"), join(process.cwd(), "apps/bot/assets/fonts"), join(process.cwd(), "assets/fonts")]) {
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

const panel = (color: number, parts: Record<string, unknown>[]) => ({ type: 17, accent_color: color, components: parts });
const text = (content: string) => ({ type: 10, content });
const ok = (title: string, body: string) => ({ flags: IS_COMPONENTS_V2 | EPHEMERAL, components: [panel(0x22c55e, [text(`### ✅ ${title}\n${body}`)])] });
const fail = (title: string, body: string) => ({ flags: IS_COMPONENTS_V2 | EPHEMERAL, components: [panel(0xef4444, [text(`### ${title}\n${body}`)])] });

async function finish(client: InferaClient, interaction: ButtonInteraction<"cached"> | ModalSubmitInteraction<"cached">, method: "button" | "captcha") {
  const outcome = await client.services.verification.complete(interaction.guildId, interaction.user.id, method, interaction.guild.name);
  if (outcome.status === "blocked") return fail("⛔ Can't verify yet", outcome.reason);
  return outcome.already ? ok("Already verified", "You already have access. Enjoy the server!") : ok("You're verified", `Welcome to **${interaction.guild.name}**. Every channel is unlocked for you now.`);
}

async function sendCaptcha(client: InferaClient, interaction: ButtonInteraction<"cached">, update: boolean) {
  const settings = await client.services.verification.settings(interaction.guildId);
  const code = await client.services.verification.newCaptcha(interaction.guildId, interaction.user.id);
  const file = new AttachmentBuilder(captchaImage(code, settings.panel.color), { name: "captcha.png" });
  const body = {
    flags: IS_COMPONENTS_V2 | EPHEMERAL,
    files: [file],
    components: [
      panel(Number.parseInt(settings.panel.color.slice(1), 16), [
        text("### 🧩 Type the code you see\nLetters and numbers only, case doesn't matter. You have **3 tries** and **5 minutes**."),
        { type: 12, items: [{ media: { url: "attachment://captcha.png" } }] },
        { type: 1, components: [
          { type: 2, style: 1, label: "Enter code", emoji: { name: "⌨️" }, custom_id: "verify:code" },
          { type: 2, style: 2, label: "New code", emoji: { name: "🔄" }, custom_id: "verify:newcode" },
        ] },
        text("-# Only you can see this · INFERA"),
      ]),
    ],
  };
  if (update) await interaction.update({ ...body, attachments: [] } as never);
  else await interaction.reply(body as never);
}

/** Buttons and the captcha form from verification panels. Returns true when handled. */
export async function handleVerificationInteraction(client: InferaClient, interaction: Interaction): Promise<boolean> {
  if (!(interaction.isButton() || interaction.isModalSubmit()) || !interaction.customId.startsWith("verify:")) return false;
  if (!interaction.inCachedGuild()) {
    await interaction.reply({ content: "This only works inside the server.", ephemeral: true }).catch(() => undefined);
    return true;
  }
  const [, action, mode] = interaction.customId.split(":");
  try {
    if (interaction.isButton()) {
      if (action === "why") {
        const settings = await client.services.verification.settings(interaction.guildId);
        const body = fillVerification(settings.panel.whyText, { server: interaction.guild.name, user: `<@${interaction.user.id}>` });
        await interaction.reply({
          flags: IS_COMPONENTS_V2 | EPHEMERAL,
          components: [panel(Number.parseInt(settings.panel.color.slice(1), 16), [text(`### ❔ ${settings.panel.whyLabel}\n${body}`.slice(0, 3900))])],
          allowedMentions: { parse: [] },
        } as never);
      } else if (action === "start" && mode === "captcha") {
        await sendCaptcha(client, interaction, false);
      } else if (action === "newcode") {
        await sendCaptcha(client, interaction, true);
      } else if (action === "code") {
        await interaction.showModal(
          new ModalBuilder()
            .setCustomId("verify:codef")
            .setTitle("Verification code")
            .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId("code").setLabel("Code from the image").setStyle(TextInputStyle.Short).setMinLength(4).setMaxLength(12).setRequired(true))),
        );
      } else if (action === "start") {
        await interaction.deferReply({ ephemeral: true });
        await interaction.editReply((await finish(client, interaction, "button")) as never);
      }
    } else if (action === "codef") {
      const check = await client.services.verification.checkCaptcha(interaction.guildId, interaction.user.id, interaction.fields.getTextInputValue("code"));
      if (check.result === "wrong") {
        await interaction.reply(fail("❌ Not quite", `That code doesn't match. **${check.left}** ${check.left === 1 ? "try" : "tries"} left. Use **Enter code** again.`) as never);
      } else if (check.result === "expired") {
        await interaction.reply(fail("⌛ Code expired", "Press **New code** or the panel button to get a fresh one.") as never);
      } else {
        await interaction.deferReply({ ephemeral: true });
        await interaction.editReply((await finish(client, interaction, "captcha")) as never);
      }
    }
  } catch (error) {
    log.warn({ err: error, customId: interaction.customId }, "verification interaction failed");
    if (!interaction.replied && !interaction.deferred) await interaction.reply({ content: "That didn't work. Try again in a moment.", ephemeral: true }).catch(() => undefined);
  }
  return true;
}

/** Reaction mode: reacting with ✅ on the panel verifies. */
export async function handleVerificationReaction(client: InferaClient, reaction: MessageReaction | PartialMessageReaction, user: User | PartialUser): Promise<void> {
  if (user.bot || reaction.emoji.name !== VERIFY_REACTION) return;
  const guildId = reaction.message.guildId;
  if (!guildId) return;
  if (!(await client.services.verification.isPanelMessage(guildId, reaction.message.id))) return;
  const settings = await client.services.verification.settings(guildId);
  if (settings.mode !== "reaction") return;
  const outcome = await client.services.verification.complete(guildId, user.id, "reaction", reaction.message.guild?.name);
  // Remove the reaction so the panel stays clean and the count isn't a member list.
  await reaction.users.remove(user.id).catch(() => undefined);
  if (outcome.status === "blocked") {
    await client.services.discord.sendDm(user.id, { flags: IS_COMPONENTS_V2, components: [panel(0xef4444, [text(`### ⛔ Couldn't verify you\n${outcome.reason}`)])] }).catch(() => undefined);
  }
}

export function webOrigin(): string {
  const origin = getEnv().WEB_APP_ORIGIN;
  return origin.includes("localhost") ? "https://infera.wtf" : origin;
}

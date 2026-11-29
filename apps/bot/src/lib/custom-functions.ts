import type { Message } from "discord.js";
import { createLogger } from "@infera/shared";
import type { InferaClient } from "../client";

const log = createLogger("bot:customfn");
/** Max sandbox runs per server per 10 seconds. */
const RUNS_PER_WINDOW = 10;

async function allowed(client: InferaClient, guildId: string): Promise<boolean> {
  const key = `infera:customfn:rate:${guildId}:${Math.floor(Date.now() / 10_000)}`;
  const used = (await client.services.cache.get<number>(key)) ?? 0;
  if (used >= RUNS_PER_WINDOW) return false;
  await client.services.cache.set(key, used + 1, 15);
  return true;
}

/** Run a custom function for this message. `name` set = command trigger; otherwise keyword triggers. */
export async function runCustomFunctions(client: InferaClient, message: Message<true>, name?: string, args: string[] = []): Promise<boolean> {
  const active = await client.services.customFunctions.active(message.guildId).catch(() => []);
  if (!active.length) return false;
  const content = message.content.toLowerCase();
  const fn = name ? active.find((entry) => entry.trigger === "command" && entry.match === name) : active.find((entry) => entry.trigger === "message" && content.includes(entry.match));
  if (!fn) return false;
  if (!(await allowed(client, message.guildId))) return true;
  const row = await client.services.customFunctions.get(message.guildId, fn.id);
  if (!row?.enabled) return false;
  const result = await client.services.customFunctions.run(row.code, {
    user: { id: message.author.id, name: message.member?.displayName ?? message.author.username, bot: message.author.bot },
    server: { id: message.guildId, name: message.guild.name, memberCount: message.guild.memberCount },
    channel: { id: message.channelId, name: "name" in message.channel ? String(message.channel.name) : "" },
    content: message.content.slice(0, 2000),
    args: args.slice(0, 50),
    now: Date.now(),
  });
  void client.services.customFunctions.recordRun(row.id, result.error);
  if (!result.ok || !result.output) return true;
  try {
    const { reply, embed, react } = result.output;
    if (reply || embed) {
      await message.reply({
        content: reply,
        embeds: embed ? [{ ...embed, footer: embed.footer ? { text: embed.footer } : undefined }] : [],
        allowedMentions: { parse: [], repliedUser: false },
      });
    }
    if (react) await message.react(react).catch(() => undefined);
  } catch (error) {
    log.warn({ err: error, guildId: message.guildId, fn: row.name }, "custom function output failed");
  }
  return true;
}

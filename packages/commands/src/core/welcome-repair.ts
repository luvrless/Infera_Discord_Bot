import { EmbedBuilder, type Collection, type Message } from "discord.js";

/** The parts of a sent message the repair looks at. */
export interface RepairableMessage {
  content: string;
  components: { length: number };
  embeds: Array<{ title?: string | null; description?: string | null; thumbnail?: { url: string } | null }>;
}

/**
 * Older welcome messages mention the new member only inside the embed, which
 * Discord often shows as a raw <@id>. Returns the member to add as a real
 * mention, or null when the message is fine or isn't a welcome message.
 */
export function missingWelcomeMention(message: RepairableMessage): string | null {
  if (message.content.trim() || message.components.length > 0) return null;
  const embed = message.embeds[0];
  // Welcome embeds always carry the member's avatar.
  if (!embed?.thumbnail) return null;
  return /<@!?(\d{17,20})>/.exec(`${embed.description ?? ""} ${embed.title ?? ""}`)?.[1] ?? null;
}

interface RepairChannel {
  messages: { fetch(options: { limit: number; before?: string }): Promise<Collection<string, Message>> };
}

export interface RepairResult {
  scanned: number;
  fixed: number;
  failed: number;
  /** Repaired messages for which Discord returned the real user. */
  resolved: number;
  /** True when Discord's edit limit for old messages stopped the run early. */
  limited: boolean;
}

const OLD_EDIT_LIMIT = 30046;
const MAX_SCAN = 10_000;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Add the missing mention to the bot's old welcome messages. Edits never ping
 * anyone and the embed itself stays exactly as it was. Discord only allows few
 * edits of messages older than an hour, so this runs slowly on purpose. Safe
 * to run again: repaired messages are skipped.
 */
export async function repairWelcomeMessages(channel: RepairChannel, botUserId: string, paceMs = 2_500, limitWaitMs = 60_000): Promise<RepairResult> {
  const result: RepairResult = { scanned: 0, fixed: 0, failed: 0, resolved: 0, limited: false };
  let before: string | undefined;
  while (result.scanned < MAX_SCAN) {
    const page = [...(await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) })).values()];
    for (const message of page) {
      result.scanned += 1;
      if (message.author.id !== botUserId) continue;
      const memberId = missingWelcomeMention(message);
      if (!memberId) continue;
      for (let attempt = 0; ; attempt += 1) {
        try {
          // Embed titles never show mentions, so a mention there becomes the name.
          const embed = message.embeds[0];
          const inTitle = /<@!?\d{17,20}>/.test(embed?.title ?? "");
          const user = inTitle ? await message.client.users.fetch(memberId).catch(() => null) : null;
          const embeds = user && embed ? [EmbedBuilder.from(embed).setTitle(embed.title!.replace(/<@!?\d{17,20}>/g, `@${user.username}`).slice(0, 256))] : undefined;
          const edited = await message.edit({ content: `<@${memberId}>`, allowedMentions: { users: [memberId] }, ...(embeds ? { embeds } : {}) });
          result.fixed += 1;
          if (edited.mentions.users.has(memberId)) result.resolved += 1;
          // The first edits must prove that this works before hundreds more are made.
          if (result.fixed === 5 && result.resolved === 0) throw new Error("Discord did not resolve the mentions, stopping");
          break;
        } catch (error) {
          if (result.fixed === 5 && result.resolved === 0) throw error;
          if ((error as { code?: unknown }).code !== OLD_EDIT_LIMIT) {
            result.failed += 1;
            break;
          }
          if (attempt >= 15) {
            result.limited = true;
            return result;
          }
          await wait(limitWaitMs);
        }
      }
      await wait(paceMs);
    }
    if (page.length < 100) break;
    before = page.at(-1)!.id;
  }
  return result;
}

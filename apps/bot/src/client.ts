import { Client, GatewayIntentBits, Partials } from "discord.js";
import type { RobloxServices } from "@infera/integrations";
import type { ServiceContainer } from "@infera/services";
import { installMentionNames, nameLookup, type Env } from "@infera/shared";

/**
 * Intents INFERA actually consumes. Presences and message content on other
 * bots' messages are never requested.
 */
const INTENTS = [
  GatewayIntentBits.Guilds,
  GatewayIntentBits.GuildMembers,
  GatewayIntentBits.GuildModeration,
  GatewayIntentBits.GuildMessages,
  GatewayIntentBits.MessageContent,
  GatewayIntentBits.GuildVoiceStates,
  GatewayIntentBits.GuildMessageReactions,
  GatewayIntentBits.GuildInvites,
  GatewayIntentBits.DirectMessages,
] as const;

function shardIds(env: Env): number[] | undefined {
  if (env.SHARD_COUNT === "auto") return undefined;
  const count = Number(env.SHARD_COUNT);
  if (!Number.isInteger(count) || count <= 1) return undefined;
  return Array.from({ length: count }, (_, index) => index);
}

export class InferaClient extends Client {
  readonly env: Env;
  readonly services: ServiceContainer;
  readonly roblox: RobloxServices;
  /** Music bridge, created right after the client (used by the music commands and DJ panel). */
  music: import("./lib/music").MusicBridge | null = null;

  constructor(env: Env, services: ServiceContainer, roblox: RobloxServices) {
    super({
      intents: [...INTENTS],
      partials: [Partials.Channel, Partials.GuildMember, Partials.Message, Partials.Reaction, Partials.User],
      // Always explicit: discord.js also reads SHARD_COUNT from the environment
      // and rejects the project's "auto" value.
      shards: shardIds(env) ?? "auto",
    });
    // Every message the bot sends shows names instead of "@unknown-user".
    installMentionNames(this.rest, nameLookup(async (id) => (this.users.cache.get(id) ?? (await this.users.fetch(id))).displayName));
    this.env = env;
    this.services = services;
    this.roblox = roblox;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    this.music = (require("./lib/music") as typeof import("./lib/music")).createMusicBridge(this);
  }
}

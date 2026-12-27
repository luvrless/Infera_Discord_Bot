import { repairWelcomeMessages } from "@infera/commands";
import { createLogger, isOperator } from "@infera/shared";
import type { InferaClient } from "../client";
import { resolveSendableChannel } from "./channels";

const log = createLogger("bot:welcome-repair");

/**
 * Repair the old welcome messages in the operator's own servers, as they asked.
 * Other servers decide for themselves with the `fixwelcomes` command. Continues
 * after a restart, because repaired messages are skipped.
 */
export async function repairOldWelcomes(client: InferaClient): Promise<void> {
  for (const guild of client.guilds.cache.values()) {
    if (!isOperator(guild.ownerId)) continue;
    const key = `infera:welcome:repair:v1:${guild.id}`;
    if (await client.services.cache.get<boolean>(key)) continue;
    const channelId = await client.services.config.getValue<string | null>(guild.id, "welcome.channel_id").catch(() => null);
    const channel = await resolveSendableChannel(guild, channelId);
    if (!channel) continue;
    log.info({ guildId: guild.id, channelId }, "repairing old welcome messages");
    try {
      const result = await repairWelcomeMessages(channel, client.user!.id);
      log.info({ guildId: guild.id, ...result }, "old welcome messages repaired");
      if (!result.limited) await client.services.cache.set(key, true, 60 * 60 * 24 * 365);
    } catch (error) {
      log.warn({ err: error, guildId: guild.id }, "old welcome messages could not be repaired");
    }
  }
}

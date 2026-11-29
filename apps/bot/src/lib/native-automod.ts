import { PermissionFlagsBits, type Guild } from "discord.js";
import { createLogger } from "@infera/shared";
import type { InferaClient } from "../client";

const log = createLogger("native-automod");

/**
 * Moves a server from INFERA's old message-deleting filters to Discord's native
 * AutoMod: the filters it had on become real AutoMod rules, then the old engine
 * stops for that server. Runs once per server; skipped while INFERA lacks the
 * Manage Server permission (the old engine keeps protecting it meanwhile).
 */
export async function migrateToNativeAutomod(client: InferaClient, guild: Guild): Promise<boolean> {
  const values = await client.services.config.getValues(guild.id);
  if (values["automod.engine"] === "native") return true;
  const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
  if (!me?.permissions.has(PermissionFlagsBits.ManageGuild)) return false;
  try {
    return await client.services.cache.withLock(`infera:automod:migrate:${guild.id}`, 60_000, async () => {
      const alert = typeof values["security.alert_channel"] === "string" ? (values["security.alert_channel"] as string) : null;
      const created = await client.services.automod.migrateLegacy(guild.id, values, alert);
      await client.services.config.update(guild.id, { "automod.engine": "native" }, null);
      log.info({ guildId: guild.id, created }, "moved to native AutoMod");
      return true;
    });
  } catch (error) {
    log.warn({ err: error, guildId: guild.id }, "native AutoMod migration failed; keeping the old engine for now");
    return false;
  }
}

let running = false;
export function startNativeAutomodMigration(client: InferaClient): void {
  if (running) return;
  running = true;
  void (async () => {
    for (const guild of client.guilds.cache.values()) {
      await migrateToNativeAutomod(client, guild).catch(() => false);
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    running = false;
  })();
}

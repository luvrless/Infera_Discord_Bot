import { startNativeAutomodMigration } from "../lib/native-automod";
import { refreshOldAppealPanels } from "../lib/appeal-panels";
import { createHash } from "node:crypto";
import { buildSlashData, registry } from "@infera/commands";
import { createLogger } from "@infera/shared";
import type { InferaClient } from "../client";
import { syncCommandDefinitions } from "../lib/command-sync";
import { ensureGuild } from "../lib/guilds";
import { startHeartbeat } from "../lib/heartbeat";
import { deliverUpdateNotices } from "../lib/update-notices";
import { primeInvites } from "../lib/invites";
import { startStoreLoop } from "../lib/stores";
import { startTimerLoop } from "../lib/posting";
import { presenceController } from "../lib/presence";
import { restoreMusic } from "../lib/music";
import { repairOldWelcomes } from "../lib/welcome-repair";

const log = createLogger("bot:ready");

export async function onReady(client: InferaClient): Promise<void> {
  const user = client.user;
  log.info(
    { user: user?.tag ?? null, guilds: client.guilds.cache.size, commands: registry.count() },
    "INFERA is online",
  );

  await Promise.allSettled(
    [...client.guilds.cache.values()].map((guild) => ensureGuild(client, guild)),
  );

  // Make sure people can add INFERA to their own account ("Add to My Apps") so it works in group chats.
  void ensureUserInstall(client).catch((error: unknown) => log.warn({ err: error }, "couldn't enable user install"));

  // Rejoin voice channels and keep playing what was playing before the restart.
  setTimeout(() => void restoreMusic(client).catch((error: unknown) => log.warn({ err: error }, "music restore failed")), 4_000).unref();

  await syncCommandDefinitions(client).catch((error: unknown) =>
    log.error({ err: error }, "could not sync command definitions"),
  );

  try {
    registry.validateSlash();
  } catch (error) {
    log.error({ err: error }, "slash command layout breaks a Discord limit");
  }

  // Global slash commands: re-register only when the set changed, so restarts
  // don't hit Discord's daily command-create limit.
  try {
    const globalSet = registry.slashCommands(100).map(buildSlashData);
    const hash = createHash("sha256").update(JSON.stringify(globalSet)).digest("hex");
    const key = "infera:slash:global:hash";
    if ((await client.services.cache.get<string>(key)) !== hash) {
      await client.application?.commands.set(globalSet);
      await client.services.cache.set(key, hash, 60 * 60 * 24 * 30);
      log.info({ count: globalSet.length }, "global slash commands registered");
    }
  } catch (error) {
    log.error({ err: error }, "could not register global slash commands");
  }

  // Discord caps global slash commands at 100. Register the overflow in each
  // guild scope so the full command set remains reachable from slash.
  // Always set (even an empty list) so removed commands disappear from servers.
  const overflow = registry.slashOverflow(100).map(buildSlashData);
  {
    await Promise.allSettled(
      [...client.guilds.cache.values()].map((guild) =>
        guild.commands
          .set(overflow)
          .catch((error: unknown) =>
            log.warn({ err: error, guildId: guild.id }, "could not register guild slash commands"),
          ),
      ),
    );
  }

  // One-time repair of apply panels overwritten by the old submit flow.
  void (async () => {
    const key = "infera:apps:panelrepair:v1";
    if (await client.services.cache.get<boolean>(key)) return;
    const repaired = await client.services.applications.repairPanels([...client.guilds.cache.keys()]);
    await client.services.cache.set(key, true, 60 * 60 * 24 * 365);
    log.info({ repaired }, "application panels repaired");
  })().catch((error: unknown) => log.warn({ err: error }, "application panel repair failed"));

  // Old welcome messages that show a raw ID instead of the member.
  setTimeout(() => void repairOldWelcomes(client).catch((error: unknown) => log.warn({ err: error }, "welcome repair failed")), 60_000).unref?.();

  startHeartbeat(client);
  startStoreLoop(client);
  startTimerLoop(client);
  // Give the gateway a moment, then move servers onto Discord's native AutoMod.
  setTimeout(() => startNativeAutomodMigration(client), 30_000).unref?.();
  // Old appeal review messages get the new panel (and "case solved" when decided).
  setTimeout(() => void refreshOldAppealPanels(client).catch(() => undefined), 45_000).unref?.();
  void presenceController.start(client).catch((error: unknown) => log.warn({ err: error }, "presence start failed"));
  void primeInvites(client).catch((error: unknown) => log.warn({ err: error }, "invite snapshot failed"));

  // Operator panel: presence and blacklisted servers, refreshed every minute.
  const applyPlatform = async () => {
    await presenceController.refresh();
    for (const guild of client.guilds.cache.values()) {
      if (await client.services.platform.isBlacklisted("guild", guild.id)) {
        log.warn({ guildId: guild.id }, "leaving blacklisted server");
        await guild.leave().catch(() => undefined);
      }
    }
  };
  await applyPlatform().catch((error: unknown) => log.warn({ err: error }, "platform state failed"));
  setInterval(() => void applyPlatform().catch(() => undefined), 60_000).unref();

  // Close tickets that went quiet (per-server "auto close after" setting).
  setInterval(() => {
    client.services.tickets.closeInactive().catch((error: unknown) => log.warn({ err: error }, "auto-close failed"));
  }, 10 * 60 * 1000).unref();

  // Release-note DMs to server owners run in the background and never block startup.
  setTimeout(() => {
    deliverUpdateNotices(client).catch((error: unknown) =>
      log.warn({ err: error }, "could not deliver update notices"),
    );
  }, 30_000);

  await client.services.realtime
    .publish(null, "bot.ready", {
      userId: user?.id ?? null,
      guilds: client.guilds.cache.size,
      commands: registry.count(),
    })
    .catch(() => undefined);
}


/** Turn on user installs for the application (guild install keeps its settings). */
async function ensureUserInstall(client: InferaClient): Promise<void> {
  const app = (await client.rest.get("/applications/@me")) as { integration_types_config?: Record<string, unknown>; install_params?: unknown };
  const config = app.integration_types_config ?? {};
  if (config["1"]) {
    log.info("user install already enabled");
    return;
  }
  const guildInstall = (config["0"] as Record<string, unknown> | undefined) ?? { oauth2_install_params: { scopes: ["bot", "applications.commands"], permissions: "8" } };
  await client.rest.patch("/applications/@me", {
    body: { integration_types_config: { "0": guildInstall, "1": { oauth2_install_params: { scopes: ["applications.commands"], permissions: "0" } } } },
  });
  log.info("user install enabled");
}

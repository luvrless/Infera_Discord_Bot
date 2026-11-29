import { ActivityType } from "discord.js";
import { effectivePresence } from "@infera/shared";
import type { InferaClient } from "../client";

/**
 * Applies INFERA's status from the operator setting. With activity "none"
 * (the default) the bot shows no activity line at all.
 */
class PresenceController {
  private client: InferaClient | null = null;

  async start(client: InferaClient): Promise<void> {
    this.client = client;
    await this.apply();
  }

  async refresh(): Promise<void> {
    await this.apply();
  }

  async apply(): Promise<void> {
    const client = this.client;
    if (!client?.user) return;
    const presence = effectivePresence((await client.services.platform.state()).presence);
    const types = { playing: ActivityType.Playing, watching: ActivityType.Watching, listening: ActivityType.Listening, competing: ActivityType.Competing, custom: ActivityType.Custom } as const;
    client.user.setPresence({
      status: presence.status,
      activities: presence.activity === "none" || !presence.text ? [] : [{ name: presence.text, type: types[presence.activity], ...(presence.activity === "custom" ? { state: presence.text } : {}) }],
    });
  }
}

export const presenceController = new PresenceController();

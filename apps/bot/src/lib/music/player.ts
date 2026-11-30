import {
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
  type AudioPlayer,
  type AudioResource,
  type VoiceConnection,
} from "@discordjs/voice";
import type { Guild, GuildMember, VoiceBasedChannel } from "discord.js";
import { createLogger } from "@infera/shared";
import { audioStream, resolve, type Track } from "./sources";

const log = createLogger("music");

export type LoopMode = "off" | "track" | "queue";

/** One server's music: connection, player, queue and the live DJ panel. */
export class GuildMusic {
  connection: VoiceConnection | null = null;
  readonly player: AudioPlayer;
  queue: Track[] = [];
  current: Track | null = null;
  resource: AudioResource<Track> | null = null;
  startedAt = 0;
  pausedAt = 0;
  pausedTotal = 0;
  volume: number;
  loop: LoopMode = "off";
  panel: { channelId: string; messageId: string } | null = null;
  textChannelId: string | null = null;
  onChange: () => void = () => undefined;
  private idleTimer: NodeJS.Timeout | null = null;
  private skipping = false;

  constructor(
    readonly guild: Guild,
    volume: number,
  ) {
    this.volume = volume;
    this.player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } });
    this.player.on(AudioPlayerStatus.Idle, () => {
      const skipped = this.skipping;
      this.skipping = false;
      void this.next(skipped);
    });
    this.player.on("error", (error) => {
      log.warn({ err: error, guildId: guild.id, track: this.current?.url }, "player error");
    });
  }

  get channelId(): string | null {
    return this.connection?.joinConfig.channelId ?? null;
  }

  get paused(): boolean {
    return this.player.state.status === AudioPlayerStatus.Paused || this.player.state.status === AudioPlayerStatus.AutoPaused;
  }

  /** Seconds into the current song. */
  get position(): number {
    if (!this.current || !this.startedAt) return 0;
    const now = this.paused && this.pausedAt ? this.pausedAt : Date.now();
    return Math.max(0, Math.floor((now - this.startedAt - this.pausedTotal) / 1000));
  }

  async join(channel: VoiceBasedChannel) {
    if (this.connection && this.channelId === channel.id && this.connection.state.status !== VoiceConnectionStatus.Destroyed) return;
    this.connection?.destroy();
    this.connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: true,
    });
    this.connection.subscribe(this.player);
    this.connection.on(VoiceConnectionStatus.Disconnected, async () => {
      // Moved to another channel → reconnects by itself; kicked → clean up.
      try {
        await Promise.race([
          entersState(this.connection!, VoiceConnectionStatus.Signalling, 5_000),
          entersState(this.connection!, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        this.destroy();
      }
    });
    await entersState(this.connection, VoiceConnectionStatus.Ready, 20_000);
  }

  async add(query: string, member: GuildMember, max: number): Promise<Track[]> {
    const room = Math.max(0, max - this.queue.length);
    if (!room) throw new Error(`The queue is full (${max} songs).`);
    const tracks = (await resolve(query, member.id, Math.min(50, room))).slice(0, room);
    if (!tracks.length) throw new Error("Nothing found for that. Try a different link or search.");
    this.queue.push(...tracks);
    if (!this.current) await this.next();
    else this.onChange();
    return tracks;
  }

  private async play(track: Track) {
    const stream = await audioStream(track.url);
    const resource = createAudioResource(stream, { inputType: StreamType.Arbitrary, inlineVolume: true, metadata: track });
    resource.volume?.setVolume(this.volume / 100);
    this.resource = resource;
    this.current = track;
    this.startedAt = Date.now();
    this.pausedAt = 0;
    this.pausedTotal = 0;
    this.player.play(resource);
  }

  async next(skip = false): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const finished = this.current;
    if (finished && !skip && this.loop === "track") this.queue.unshift(finished);
    else if (finished && this.loop === "queue") this.queue.push(finished);
    const upcoming = this.queue.shift() ?? null;
    if (!upcoming) {
      this.current = null;
      this.resource = null;
      this.onChange();
      // Stay a little, then leave quietly.
      this.idleTimer = setTimeout(() => this.destroy(), 3 * 60_000);
      this.idleTimer.unref?.();
      return;
    }
    try {
      await this.play(upcoming);
    } catch (error) {
      log.warn({ err: error, track: upcoming.url }, "couldn't play track");
      this.current = null;
      return this.next();
    }
    this.onChange();
  }

  pause() {
    if (this.player.pause()) this.pausedAt = Date.now();
    this.onChange();
  }

  resume() {
    if (this.player.unpause() && this.pausedAt) {
      this.pausedTotal += Date.now() - this.pausedAt;
      this.pausedAt = 0;
    }
    this.onChange();
  }

  skip() {
    this.skipping = true;
    this.player.stop(true); // Idle → next()
  }

  async previous() {
    // Restart the current song.
    if (this.current) this.queue.unshift(this.current);
    this.current = null;
    this.player.stop(true);
  }

  setVolume(value: number) {
    this.volume = Math.max(0, Math.min(150, Math.round(value)));
    this.resource?.volume?.setVolume(this.volume / 100);
    this.onChange();
  }

  shuffle() {
    for (let i = this.queue.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [this.queue[i], this.queue[j]] = [this.queue[j]!, this.queue[i]!];
    }
    this.onChange();
  }

  cycleLoop() {
    this.loop = this.loop === "off" ? "track" : this.loop === "track" ? "queue" : "off";
    this.onChange();
  }

  stop() {
    this.queue = [];
    this.loop = "off";
    this.current = null;
    this.skipping = true;
    this.player.stop(true);
    this.onChange();
  }

  destroy() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.queue = [];
    this.current = null;
    this.player.stop(true);
    try {
      this.connection?.destroy();
    } catch {
      // already gone
    }
    this.connection = null;
    this.onChange();
  }
}

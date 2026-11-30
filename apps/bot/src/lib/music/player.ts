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
import { openStream, playable, resolve, type Track } from "./sources";
import type { ChildProcessWithoutNullStreams } from "node:child_process";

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
  /** What the bot is looking up right now (shown on the panel). */
  loading: string | null = null;
  onChange: () => void = () => undefined;
  /** Tells the channel when a song can't be played. */
  onError: (track: Track, message: string) => void = () => undefined;
  /** Called when the session really ends (left, kicked). Not called on a restart. */
  onDestroy: () => void = () => undefined;
  /** Start the next song from this second (resuming after a restart). */
  resumeAt = 0;
  private idleTimer: NodeJS.Timeout | null = null;
  private skipping = false;
  private ffmpeg: ChildProcessWithoutNullStreams | null = null;
  private retried = new WeakSet<Track>();

  constructor(
    readonly guild: Guild,
    volume: number,
  ) {
    this.volume = volume;
    this.player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } });
    this.player.on(AudioPlayerStatus.Idle, () => {
      const skipped = this.skipping;
      this.skipping = false;
      const track = this.current;
      const playedMs = this.resource?.playbackDuration ?? 0;
      // The stream died right away (blocked or expired link): try another source once instead of dropping the song.
      if (!skipped && track && playedMs < 3_000 && !this.retried.has(track)) {
        this.retried.add(track);
        void this.start(track, true).catch((error: unknown) => {
          this.onError(track, error instanceof Error ? error.message : "Playback failed.");
          void this.next(true);
        });
        return;
      }
      void this.next(skipped);
    });
    this.player.on("stateChange", (from, to) => {
      if (from.status !== to.status) log.info({ guildId: guild.id, from: from.status, to: to.status, playedMs: this.resource?.playbackDuration ?? 0 }, "player state");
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
      selfDeaf: false,
    });
    this.connection.subscribe(this.player);
    this.connection.on("stateChange", (from, to) => {
      if (from.status !== to.status) log.info({ guildId: channel.guild.id, from: from.status, to: to.status }, "voice connection state");
    });
    this.connection.on("error", (error) => log.warn({ err: error, guildId: channel.guild.id }, "voice connection error"));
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
    this.loading = query.length > 80 ? `${query.slice(0, 77)}…` : query;
    this.onChange();
    let tracks: Track[];
    try {
      tracks = (await resolve(query, member.id, Math.min(50, room))).slice(0, room);
    } finally {
      this.loading = null;
    }
    if (!tracks.length) {
      this.onChange();
      throw new Error("Nothing found for that. Try a different link or search.");
    }
    this.queue.push(...tracks);
    if (!this.current) await this.next();
    else {
      this.onChange();
      this.prefetch();
    }
    return tracks;
  }

  /** Resolve the audio (or another source when fallback is set) and start it. */
  private async start(track: Track, fallback = false) {
    const source = await playable(track, fallback);
    const seek = this.resumeAt;
    this.resumeAt = 0;
    const previous = this.ffmpeg;
    const { stream, process } = openStream(source, seek, this.volume);
    this.ffmpeg = process;
    const resource = createAudioResource(stream, { inputType: StreamType.OggOpus, metadata: track });
    if (source.source && !track.source.includes(source.source)) track.source = /spotify|last\.fm/.test(track.source) ? `${track.source} · ${source.source}` : `${track.source} → ${source.source}`;
    if (!track.durationSec && source.durationSec) track.durationSec = source.durationSec;
    if (!track.thumbnail && source.thumbnail) track.thumbnail = source.thumbnail;
    this.resource = resource;
    this.current = track;
    this.startedAt = Date.now() - seek * 1000;
    this.pausedAt = 0;
    this.pausedTotal = 0;
    this.player.play(resource);
    previous?.kill("SIGKILL");
    log.info({ guildId: this.guild.id, title: track.title, via: source.source, fallback }, "now playing");
    this.onChange();
  }

  /** Look up the next song's audio in the background so it starts without a pause. */
  private prefetch() {
    const upcoming = this.queue[0];
    if (upcoming && !(upcoming.stream && upcoming.stream.expiresAt > Date.now() + 60_000)) void playable(upcoming).catch(() => undefined);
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
      // Stay in the channel until someone makes INFERA leave.
      this.onChange();
      return;
    }
    this.current = upcoming;
    this.onChange();
    try {
      await this.start(upcoming);
    } catch (error) {
      log.warn({ err: error, track: upcoming.url }, "couldn't play track");
      this.onError(upcoming, error instanceof Error ? error.message : "Playback failed.");
      this.current = null;
      return this.next(true);
    }
    this.prefetch();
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

  private volumeTimer: NodeJS.Timeout | null = null;
  setVolume(value: number) {
    this.volume = Math.max(0, Math.min(150, Math.round(value)));
    this.onChange();
    // Volume is applied by the encoder: restart the song at the same second once the clicks settle.
    if (this.volumeTimer) clearTimeout(this.volumeTimer);
    this.volumeTimer = setTimeout(() => void this.seek(this.position), 600);
  }

  /** Jump to a second in the current song. */
  async seek(seconds: number) {
    const track = this.current;
    if (!track) return;
    const wasPaused = this.paused;
    this.resumeAt = Math.max(0, Math.floor(track.durationSec ? Math.min(seconds, track.durationSec - 1) : seconds));
    await this.start(track).catch((error: unknown) => log.warn({ err: error }, "seek failed"));
    if (wasPaused) this.pause();
  }

  remove(index: number) {
    if (index < 0 || index >= this.queue.length) throw new Error("No song at that position.");
    const [removed] = this.queue.splice(index, 1);
    this.onChange();
    return removed!;
  }

  move(from: number, to: number) {
    if (from < 0 || from >= this.queue.length) throw new Error("No song at that position.");
    const [track] = this.queue.splice(from, 1);
    this.queue.splice(Math.max(0, Math.min(this.queue.length, to)), 0, track!);
    this.onChange();
  }

  jump(index: number) {
    if (index < 0 || index >= this.queue.length) throw new Error("No song at that position.");
    const [track] = this.queue.splice(index, 1);
    this.queue.unshift(track!);
    this.skip();
  }

  clearQueue() {
    this.queue = [];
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
    this.ffmpeg?.kill("SIGKILL");
    this.ffmpeg = null;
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
    this.onDestroy();
  }
}

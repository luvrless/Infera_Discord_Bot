import {
  ActionRowBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
  type Guild,
  type GuildMember,
  type Interaction,
} from "discord.js";
import { IS_COMPONENTS_V2, createLogger } from "@infera/shared";
import type { InferaClient } from "../../client";
import { GuildMusic } from "./player";
import { warmUp, type Track } from "./sources";

const log = createLogger("music:panel");
const sessions = new Map<string, GuildMusic>();
const EPHEMERAL = 1 << 6;

const fmt = (sec: number | null) => (sec === null || !Number.isFinite(sec) ? "live" : `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`);
const bar = (pos: number, total: number | null) => {
  const size = 18;
  if (!total) return "▬".repeat(size);
  const at = Math.min(size - 1, Math.floor((pos / total) * size));
  return `${"▬".repeat(at)}🔘${"▬".repeat(size - at - 1)}`;
};

async function settings(client: InferaClient, guildId: string) {
  const values = await client.services.config.getValues(guildId);
  return {
    enabled: values["music.enabled"] !== false,
    djRoles: Array.isArray(values["music.dj_roles"]) ? (values["music.dj_roles"] as string[]) : [],
    volume: Number(values["music.default_volume"] ?? 70) || 70,
    maxQueue: Number(values["music.max_queue"] ?? 200) || 200,
    leaveEmpty: values["music.leave_when_empty"] !== false,
  };
}

/* ------------------------------------------------- survive restarts */

let shuttingDown = false;
/** Called on SIGTERM: keep the saved sessions so the bot rejoins after the restart. */
export function prepareMusicShutdown(): void {
  shuttingDown = true;
  for (const music of sessions.values()) void persist(music, true);
}

const strip = (track: Track | null) => (track ? { ...track, stream: undefined } : null);
const saveTimers = new Map<string, NodeJS.Timeout>();

async function persist(music: GuildMusic, now = false): Promise<void> {
  const client = clientRef;
  if (!client || !music.channelId) return;
  const write = async () => {
    saveTimers.delete(music.guild.id);
    if (!music.channelId) return;
    const state = { queue: music.queue.slice(0, 500).map(strip), current: strip(music.current), position: music.position, volume: music.volume, loop: music.loop } as never;
    const data = { channelId: music.channelId, textChannelId: music.textChannelId, panelChannelId: music.panel?.channelId ?? null, panelMessageId: music.panel?.messageId ?? null, state };
    await client.services.db.musicSession.upsert({ where: { guildId: music.guild.id }, create: { guildId: music.guild.id, ...data }, update: data }).catch((error: unknown) => log.warn({ err: error }, "couldn't save music session"));
  };
  if (now) return write();
  if (!saveTimers.has(music.guild.id)) saveTimers.set(music.guild.id, setTimeout(() => void write(), 3_000));
}

async function forget(guildId: string): Promise<void> {
  const timer = saveTimers.get(guildId);
  if (timer) clearTimeout(timer);
  saveTimers.delete(guildId);
  await clientRef?.services.db.musicSession.deleteMany({ where: { guildId } }).catch(() => undefined);
}

/** After a restart: rejoin every voice channel INFERA was playing in and continue where it stopped. */
export async function restoreMusic(client: InferaClient): Promise<void> {
  clientRef = client;
  const rows = await client.services.db.musicSession.findMany().catch(() => []);
  for (const row of rows) {
    try {
      const guild = client.guilds.cache.get(row.guildId);
      const channel = guild?.channels.cache.get(row.channelId);
      if (!guild || !channel?.isVoiceBased()) {
        await forget(row.guildId);
        continue;
      }
      const state = (row.state ?? {}) as { queue?: Track[]; current?: Track | null; position?: number; volume?: number; loop?: GuildMusic["loop"] };
      const music = session(client, guild, typeof state.volume === "number" ? state.volume : 70);
      music.textChannelId = row.textChannelId;
      if (row.panelChannelId && row.panelMessageId) music.panel = { channelId: row.panelChannelId, messageId: row.panelMessageId };
      music.loop = state.loop ?? "off";
      music.queue = (state.queue ?? []).filter(Boolean);
      if (state.current) {
        music.queue.unshift(state.current);
        music.resumeAt = Math.max(0, Math.floor(state.position ?? 0) - 1);
      }
      await music.join(channel);
      if (music.queue.length) await music.next(true);
      else music.onChange();
      log.info({ guildId: guild.id, songs: music.queue.length + (music.current ? 1 : 0) }, "music session restored");
    } catch (error) {
      log.warn({ err: error, guildId: row.guildId }, "couldn't restore music session");
    }
  }
}

function session(client: InferaClient, guild: Guild, volume: number): GuildMusic {
  let music = sessions.get(guild.id);
  if (!music) {
    music = new GuildMusic(guild, volume);
    const m = music;
    m.onChange = () => {
      void renderPanel(client, m).catch(() => undefined);
      void persist(m);
      publishState(m, guild.id);
    };
    m.onDestroy = () => {
      sessions.delete(guild.id);
      publishState(undefined, guild.id);
      if (!shuttingDown) void forget(guild.id);
    };
    m.onError = (track, message) => {
      const channelId = m.panel?.channelId ?? m.textChannelId;
      if (!channelId) return;
      const channel = client.channels.cache.get(channelId);
      if (!channel?.isSendable()) return;
      void channel
        .send({ content: `⚠️ Couldn't play **${track.title.slice(0, 80)}**: ${message.slice(0, 180)}. Skipping to the next song.`, allowedMentions: { parse: [] } })
        .then((sent) => setTimeout(() => void sent.delete().catch(() => undefined), 20_000))
        .catch(() => undefined);
    };
    sessions.set(guild.id, music);
  }
  return music;
}

/** Admins always; otherwise a DJ role when set, else being in the bot's voice channel. */
async function assertControl(client: InferaClient, member: GuildMember, music: GuildMusic | undefined) {
  const { djRoles, enabled } = await settings(client, member.guild.id);
  if (!enabled) throw new Error("Music is turned off in this server.");
  if (member.permissions.has(PermissionFlagsBits.ManageGuild)) return;
  if (djRoles.length && !djRoles.some((id) => member.roles.cache.has(id))) throw new Error(`Only ${djRoles.map((id) => `<@&${id}>`).join(", ")} can control the music.`);
  if (music?.channelId && member.voice.channelId !== music.channelId) throw new Error("Join the voice channel INFERA is playing in first.");
}

/* -------------------------------------------------------------- panel */

function panelBody(music: GuildMusic) {
  const track = music.current;
  const parts: Array<Record<string, unknown>> = [];
  const header = `-# 🎧 INFERA DJ${music.channelId ? ` · <#${music.channelId}>` : ""}`;
  if (track) {
    const text = `${header}\n### [${track.title.replace(/[[\]]/g, "")}](${track.url})\n-# ${track.source} · requested by <@${track.requestedBy}>`;
    parts.push(track.thumbnail ? { type: 9, components: [{ type: 10, content: text }], accessory: { type: 11, media: { url: track.thumbnail } } } : { type: 10, content: text });
    parts.push({ type: 10, content: `\`${fmt(music.position)}\` ${bar(music.position, track.durationSec)} \`${fmt(track.durationSec)}\`` });
  } else if (music.loading) {
    parts.push({ type: 10, content: `${header}\n### 🔎 Finding your song…\n-# ${music.loading.replace(/[*_`~|]/g, "")}` });
  } else {
    parts.push({ type: 10, content: `${header}\n### Nothing playing\nPress **Add song** and paste a YouTube, Spotify, SoundCloud or Last.fm link, or a song name.` });
  }
  if (track && music.loading) parts.push({ type: 10, content: `-# 🔎 Adding ${music.loading.replace(/[*_`~|]/g, "")}…` });
  parts.push({
    type: 10,
    content: `${music.paused ? "⏸️ Paused" : track ? "▶️ Playing" : "⏹️ Idle"} · 🔊 ${music.volume}% · 🔁 ${music.loop === "off" ? "Loop off" : music.loop === "track" ? "Loop song" : "Loop queue"} · 📜 ${music.queue.length} in queue`,
  });
  if (music.queue.length) {
    parts.push({ type: 14, divider: true, spacing: 1 });
    parts.push({
      type: 10,
      content: `**Up next**\n${music.queue
        .slice(0, 5)
        .map((item, index) => `\`${index + 1}.\` ${item.title.slice(0, 60)} · ${fmt(item.durationSec)}`)
        .join("\n")}${music.queue.length > 5 ? `\n-# and ${music.queue.length - 5} more` : ""}`,
    });
  }
  const b = (id: string, emoji: string, style = 2, label?: string, disabled = false) => ({ type: 2, style, custom_id: `dj:${id}`, emoji: { name: emoji }, ...(label ? { label } : {}), disabled });
  const playing = Boolean(track);
  parts.push({ type: 1, components: [b("prev", "⏮️", 2, undefined, !playing), b("toggle", music.paused ? "▶️" : "⏸️", 1, undefined, !playing), b("skip", "⏭️", 2, undefined, !playing), b("stop", "⏹️", 4, undefined, !playing), b("loop", "🔁", music.loop === "off" ? 2 : 3)] });
  parts.push({ type: 1, components: [b("voldown", "🔉"), b("volup", "🔊"), b("shuffle", "🔀", 2, undefined, music.queue.length < 2), b("save", "❤️", 2, "Save", !playing), b("add", "➕", 3, "Add song")] });
  parts.push({ type: 1, components: [b("queue", "📜", 2, "Queue"), b("saved", "⭐", 2, "My saved songs"), b("leave", "👋", 2, "Leave")] });
  return { flags: IS_COMPONENTS_V2, components: [{ type: 17, accent_color: 0xd6d6db, components: parts }], allowed_mentions: { parse: [] } };
}

const lastRender = new Map<string, number>();
async function renderPanel(client: InferaClient, music: GuildMusic) {
  if (!music.panel) return;
  lastRender.set(music.guild.id, Date.now());
  await client.services.discord.editMessage(music.panel.channelId, music.panel.messageId, panelBody(music)).catch(() => {
    music.panel = null;
  });
}

// Keep the progress bar moving while something plays.
setInterval(() => {
  for (const music of sessions.values()) {
    if (music.current && !music.paused && music.panel && Date.now() - (lastRender.get(music.guild.id) ?? 0) > 9_000) void renderPanel(clientRef!, music).catch(() => undefined);
    if (music.current && !music.paused) {
      void persist(music);
      publishState(music, music.guild.id);
    }
  }
}, 10_000).unref();
let clientRef: InferaClient | null = null;

/* ----------------------------------------------- bridge for commands */

/* --------------------------------------------- premium + live state */

/** Music is a Premium feature. */
async function requirePremium(client: InferaClient, guildId: string) {
  if (!(await client.services.premium.isGuildPremium(guildId).catch(() => false))) {
    throw new Error("🎵 Music is an INFERA Premium feature. Activate Premium on this server at https://infera.wtf/premium to use it.");
  }
}

export interface MusicSnapshot {
  connected: boolean;
  channelId: string | null;
  channelName: string | null;
  current: Omit<Track, "stream"> | null;
  position: number;
  paused: boolean;
  volume: number;
  loop: GuildMusic["loop"];
  loading: string | null;
  queue: Array<Omit<Track, "stream">>;
  queueLength: number;
  updatedAt: number;
}

export function snapshot(music: GuildMusic | undefined): MusicSnapshot {
  const plain = (track: Track) => ({ title: track.title, url: track.url, durationSec: track.durationSec, thumbnail: track.thumbnail, source: track.source, requestedBy: track.requestedBy });
  const channel = music?.channelId ? music.guild.channels.cache.get(music.channelId) : null;
  return {
    connected: Boolean(music?.connection),
    channelId: music?.channelId ?? null,
    channelName: channel?.name ?? null,
    current: music?.current ? plain(music.current) : null,
    position: music?.position ?? 0,
    paused: music?.paused ?? false,
    volume: music?.volume ?? 70,
    loop: music?.loop ?? "off",
    loading: music?.loading ?? null,
    queue: (music?.queue ?? []).slice(0, 100).map(plain),
    queueLength: music?.queue.length ?? 0,
    updatedAt: Date.now(),
  };
}

const stateKey = (guildId: string) => `infera:music:state:${guildId}`;
function publishState(music: GuildMusic | undefined, guildId: string) {
  void clientRef?.services.cache.set(stateKey(guildId), snapshot(music), 6 * 3600).catch(() => undefined);
}

/** Commands from the web dashboard arrive over Redis; replies go back the same way. */
interface RemoteCommand {
  id: string;
  guildId: string;
  userId: string;
  action: string;
  arg?: number;
  query?: string;
  channelId?: string;
  index?: number;
  to?: number;
}

export function createMusicBridge(client: InferaClient) {
  clientRef = client;
  warmUp();
  const memberOf = async (guildId: string, userId: string) => {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) throw new Error("Server not available.");
    return { guild, member: await guild.members.fetch(userId) };
  };
  const bridge = {
    async play(guildId: string, userId: string, textChannelId: string | null, query: string, voiceChannelId?: string): Promise<string> {
      await requirePremium(client, guildId);
      const { guild, member } = await memberOf(guildId, userId);
      const cfg = await settings(client, guildId);
      if (!cfg.enabled) throw new Error("Music is turned off on this server.");
      const existing = sessions.get(guildId);
      await assertControl(client, member, existing);
      // From the dashboard: the bot's current channel, a picked channel, or wherever the user is.
      const picked = voiceChannelId ? guild.channels.cache.get(voiceChannelId) : null;
      const voice = existing?.connection && existing.channelId ? guild.channels.cache.get(existing.channelId) : picked?.isVoiceBased() ? picked : member.voice.channel;
      if (!voice?.isVoiceBased()) throw new Error("Join a voice channel first, then use play.");
      const music = session(client, guild, cfg.volume);
      if (textChannelId) music.textChannelId = textChannelId;
      await music.join(voice);
      const panelChannel = textChannelId ?? music.textChannelId;
      if (!music.panel && panelChannel) await bridge.panel(guildId, panelChannel, userId).catch(() => undefined);
      const added = await music.add(query, member, cfg.maxQueue);
      return added.length > 1 ? `Added **${added.length}** songs to the queue.` : `Added **${added[0]!.title}**${music.current?.url === added[0]!.url ? " · playing now" : ` · #${music.queue.length} in queue`}.`;
    },
    async action(guildId: string, userId: string, action: string, arg?: number, extra: { channelId?: string; index?: number; to?: number } = {}): Promise<string> {
      // Leaving and stopping always work, so a server that lost Premium can still get the bot out.
      if (!["leave", "stop", "nowplaying", "queue"].includes(action)) await requirePremium(client, guildId);
      const { member } = await memberOf(guildId, userId);
      const music = sessions.get(guildId);
      if (action === "join") {
        const picked = extra.channelId ? member.guild.channels.cache.get(extra.channelId) : null;
        const voice = picked?.isVoiceBased() ? picked : member.voice.channel;
        if (!voice) throw new Error("Join a voice channel first.");
        await assertControl(client, member, undefined);
        const cfg = await settings(client, guildId);
        await session(client, member.guild, cfg.volume).join(voice);
        return `Joined <#${voice.id}>.`;
      }
      if (!music || (!music.connection && action !== "nowplaying")) throw new Error("Nothing is playing right now.");
      if (action !== "nowplaying" && action !== "queue") await assertControl(client, member, music);
      switch (action) {
        case "pause": music.pause(); return "Paused.";
        case "resume": music.resume(); return "Resumed.";
        case "toggle": music.paused ? music.resume() : music.pause(); return music.paused ? "Paused." : "Resumed.";
        case "skip": music.skip(); return "Skipped.";
        case "prev": await music.previous(); return "Restarted the song.";
        case "stop": music.stop(); return "Stopped and cleared the queue.";
        case "leave": music.destroy(); sessions.delete(guildId); return "Left the voice channel.";
        case "seek": await music.seek(arg ?? 0); return `Jumped to ${fmt(arg ?? 0)}.`;
        case "remove": return `Removed **${music.remove(extra.index ?? -1).title}** from the queue.`;
        case "move": music.move(extra.index ?? -1, extra.to ?? 0); return "Moved.";
        case "jump": music.jump(extra.index ?? -1); return "Playing that song now.";
        case "clear": music.clearQueue(); return "Cleared the queue.";
        case "shuffle": music.shuffle(); return "Shuffled the queue.";
        case "loop": music.cycleLoop(); return `Loop: **${music.loop}**.`;
        case "volume": music.setVolume(arg ?? music.volume); return `Volume: **${music.volume}%**.`;
        case "volup": music.setVolume(music.volume + 10); return `Volume: **${music.volume}%**.`;
        case "voldown": music.setVolume(music.volume - 10); return `Volume: **${music.volume}%**.`;
        case "nowplaying": return music.current ? `Now playing **${music.current.title}** · ${fmt(music.position)} / ${fmt(music.current.durationSec)}` : "Nothing is playing.";
        case "queue": return music.queue.length ? music.queue.slice(0, 20).map((t, i) => `\`${i + 1}.\` ${t.title.slice(0, 70)} · ${fmt(t.durationSec)}`).join("\n") + (music.queue.length > 20 ? `\n…and ${music.queue.length - 20} more` : "") : "The queue is empty.";
        default: throw new Error("Unknown music action.");
      }
    },
    /** Post (or move) the live DJ panel to a channel. */
    async panel(guildId: string, textChannelId: string, _userId: string): Promise<void> {
      await requirePremium(client, guildId);
      const guild = client.guilds.cache.get(guildId);
      if (!guild) return;
      const cfg = await settings(client, guildId);
      const music = session(client, guild, cfg.volume);
      if (music.panel) await client.services.discord.deleteMessage(music.panel.channelId, music.panel.messageId).catch(() => undefined);
      const message = await client.services.discord.sendMessage(textChannelId, panelBody(music));
      music.panel = { channelId: textChannelId, messageId: message.id };
    },
    async save(userId: string, track: Track | null) {
      if (!track) throw new Error("Nothing is playing.");
      const count = await client.services.db.savedSong.count({ where: { userId } });
      if (count >= 100) throw new Error("You can save up to 100 songs.");
      await client.services.db.savedSong.create({ data: { userId, title: track.title, url: track.url, durationSec: track.durationSec, thumbnail: track.thumbnail } });
      return `Saved **${track.title}**. Find it under ⭐ My saved songs.`;
    },
    saved(userId: string) {
      return client.services.db.savedSong.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 25 });
    },
    current(guildId: string) {
      return sessions.get(guildId)?.current ?? null;
    },
  };
  // Dashboard → bot commands.
  void client.services.cache
    .subscribe("infera:music:cmd", (payload) => {
      let cmd: RemoteCommand;
      try {
        cmd = JSON.parse(payload) as RemoteCommand;
      } catch {
        return;
      }
      if (!client.guilds.cache.has(cmd.guildId)) return;
      const run = async (): Promise<string> => {
        if (cmd.action === "play") return bridge.play(cmd.guildId, cmd.userId, null, String(cmd.query ?? ""), cmd.channelId);
        return bridge.action(cmd.guildId, cmd.userId, cmd.action, cmd.arg, { channelId: cmd.channelId, index: cmd.index, to: cmd.to });
      };
      void run()
        .then((message) => ({ ok: true, message }))
        .catch((error: unknown) => ({ ok: false, message: error instanceof Error ? error.message : "Something went wrong." }))
        .then((reply) => {
          publishState(sessions.get(cmd.guildId), cmd.guildId);
          return client.services.cache.publish("infera:music:replies", JSON.stringify({ id: cmd.id, ...reply, state: snapshot(sessions.get(cmd.guildId)) }));
        })
        .catch(() => undefined);
    })
    .catch((error: unknown) => log.warn({ err: error }, "music command channel unavailable"));
  return bridge;
}
export type MusicBridge = ReturnType<typeof createMusicBridge>;

/* ------------------------------------------------- panel interactions */

const reply = (content: string, ok = true) => ({ flags: IS_COMPONENTS_V2 | EPHEMERAL, components: [{ type: 17, accent_color: ok ? 0xd6d6db : 0xef4444, components: [{ type: 10, content }] }], allowedMentions: { parse: [] } });

export async function handleMusicInteraction(client: InferaClient, bridge: MusicBridge, interaction: Interaction): Promise<boolean> {
  const id = "customId" in interaction ? String(interaction.customId) : "";
  if (!id.startsWith("dj:")) return false;
  if (!interaction.inCachedGuild()) return true;
  const action = id.slice(3);
  try {
    if (interaction.isButton()) {
      if (action === "add") {
        await interaction.showModal(
          new ModalBuilder()
            .setCustomId("dj:addf")
            .setTitle("Add a song")
            .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId("q").setLabel("Link or song name").setPlaceholder("YouTube, Spotify, SoundCloud, Last.fm link or search").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(400))),
        );
        return true;
      }
      if (action === "save") {
        await interaction.reply(reply(await bridge.save(interaction.user.id, bridge.current(interaction.guildId))) as never);
        return true;
      }
      if (action === "saved") {
        const songs = await bridge.saved(interaction.user.id);
        if (!songs.length) {
          await interaction.reply(reply("You haven't saved any songs yet. Press ❤️ Save while a song plays.") as never);
          return true;
        }
        await interaction.reply({
          flags: IS_COMPONENTS_V2 | EPHEMERAL,
          components: [
            {
              type: 17,
              accent_color: 0xd6d6db,
              components: [
                { type: 10, content: `### ⭐ Your saved songs · ${songs.length}` },
                { type: 1, components: [{ type: 3, custom_id: "dj:playsaved", placeholder: "Pick songs to add to the queue", min_values: 1, max_values: Math.min(10, songs.length), options: songs.map((song) => ({ label: song.title.slice(0, 100), value: song.id, description: song.url.slice(0, 100) })) }] },
              ],
            },
          ],
        } as never);
        return true;
      }
      if (action === "queue") {
        await interaction.reply(reply(`### 📜 Queue\n${await bridge.action(interaction.guildId, interaction.user.id, "queue")}`.slice(0, 3900)) as never);
        return true;
      }
      await interaction.deferUpdate();
      await bridge.action(interaction.guildId, interaction.user.id, action);
      return true;
    }
    if (interaction.isModalSubmit() && action === "addf") {
      await interaction.deferReply({ ephemeral: true });
      const text = await bridge.play(interaction.guildId, interaction.user.id, interaction.channelId ?? "", interaction.fields.getTextInputValue("q"));
      await interaction.editReply(reply(text) as never);
      return true;
    }
    if (interaction.isStringSelectMenu() && action === "playsaved") {
      await interaction.deferReply({ ephemeral: true });
      const songs = await client.services.db.savedSong.findMany({ where: { id: { in: interaction.values }, userId: interaction.user.id } });
      let added = 0;
      for (const song of songs) {
        await bridge.play(interaction.guildId, interaction.user.id, interaction.channelId ?? "", song.url);
        added += 1;
      }
      await interaction.editReply(reply(`Added **${added}** saved song${added === 1 ? "" : "s"} to the queue.`) as never);
      return true;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "That didn't work.";
    log.warn({ err: error, action }, "dj action failed");
    if (interaction.isRepliable()) {
      if (interaction.deferred || interaction.replied) await interaction.followUp(reply(message, false) as never).catch(() => undefined);
      else await interaction.reply(reply(message, false) as never).catch(() => undefined);
    }
  }
  return true;
}

/** Leave when everyone else left the channel (if enabled). */
export async function handleVoiceLeave(client: InferaClient, guildId: string) {
  const music = sessions.get(guildId);
  if (!music?.channelId) return;
  const channel = music.guild.channels.cache.get(music.channelId);
  if (!channel?.isVoiceBased()) return;
  const humans = channel.members.filter((member) => !member.user.bot).size;
  if (humans === 0 && (await settings(client, guildId)).leaveEmpty) {
    setTimeout(() => {
      const again = channel.members.filter((member) => !member.user.bot).size;
      if (again === 0) {
        music.destroy();
        sessions.delete(guildId);
      }
    }, 60_000).unref();
  }
}

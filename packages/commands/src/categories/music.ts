import type { CommandContextLike, CommandDefinition } from "../core/types";

interface MusicBridge {
  play(guildId: string, userId: string, textChannelId: string, query: string): Promise<string>;
  action(guildId: string, userId: string, action: string, arg?: number): Promise<string>;
  panel(guildId: string, textChannelId: string, userId: string): Promise<void>;
  save(userId: string, track: unknown): Promise<string>;
  saved(userId: string): Promise<Array<{ title: string; url: string }>>;
  current(guildId: string): unknown;
}

function bridge(ctx: CommandContextLike): MusicBridge {
  const music = (ctx.client as unknown as { music?: MusicBridge }).music;
  if (!music) throw new Error("Music isn't available right now.");
  return music;
}

const run = (action: string) => async (ctx: CommandContextLike) => {
  const guild = ctx.requireGuild();
  return ctx.ok(await bridge(ctx).action(guild.id, ctx.user.id, action));
};

const m = (def: Omit<CommandDefinition, "category" | "slash" | "slashGroup" | "slashName">, slashName?: string): CommandDefinition => ({
  ...def,
  category: "music",
  module: undefined,
  slash: true,
  slashGroup: "music",
  slashName: slashName ?? def.name,
});

const music: CommandDefinition[] = [
  m({
    name: "play",
    description: "Play a song or playlist: YouTube, Spotify, SoundCloud, Last.fm link or a search.",
    usage: "play <link or song name>",
    slashOptions: [{ name: "song", description: "Link or song name", type: "string", required: true }],
    async execute(ctx) {
      const guild = ctx.requireGuild();
      const query = ctx.rawArgs?.trim() || ctx.args.join(" ");
      if (!query) return ctx.error("Give a link or a song name.");
      if (ctx.isSlash) await ctx.defer();
      return ctx.ok(await bridge(ctx).play(guild.id, ctx.user.id, ctx.channelId ?? "", query), "🎧 Music");
    },
  }),
  m({ name: "pause", description: "Pause the music.", execute: run("pause") }),
  m({ name: "resume", description: "Resume the music.", execute: run("resume") }),
  m({ name: "skip", description: "Skip to the next song.", aliases: ["sk"], execute: run("skip") }),
  m({ name: "stop", description: "Stop the music and clear the queue.", execute: run("stop") }),
  m({ name: "leave", description: "Make INFERA leave the voice channel.", aliases: ["dc"], execute: run("leave") }),
  m({ name: "join", description: "Make INFERA join your voice channel.", execute: run("join") }),
  m({ name: "queue", description: "Show the music queue.", execute: run("queue") }),
  m({ name: "nowplaying", description: "Show the song that's playing.", aliases: ["np"], execute: run("nowplaying") }),
  m({ name: "loop", description: "Cycle loop: off → song → queue.", execute: run("loop") }),
  m({ name: "shufflequeue", description: "Shuffle the music queue.", aliases: ["sq"], execute: run("shuffle") }, "shuffle"),
  m(
    {
      name: "vol",
      description: "Set the music volume (0–150).",
      usage: "vol <percent>",
      slashOptions: [{ name: "percent", description: "Volume in percent", type: "integer", required: true, min: 0, max: 150 }],
      async execute(ctx) {
        const guild = ctx.requireGuild();
        const value = Number(ctx.args[0]);
        if (!Number.isFinite(value)) return ctx.error("Give a number from 0 to 150.");
        return ctx.ok(await bridge(ctx).action(guild.id, ctx.user.id, "volume", value));
      },
    },
    "volume",
  ),
  m({
    name: "dj",
    description: "Open the live DJ panel in this channel.",
    aliases: ["djpanel"],
    async execute(ctx) {
      const guild = ctx.requireGuild();
      await bridge(ctx).panel(guild.id, ctx.channelId ?? "", ctx.user.id);
      return ctx.ok("DJ panel posted. Use its buttons to control the music.", "🎧 DJ panel");
    },
  }),
  m({
    name: "savesong",
    description: "Save the song that's playing to your saved songs.",
    async execute(ctx) {
      const guild = ctx.requireGuild();
      return ctx.ok(await bridge(ctx).save(ctx.user.id, bridge(ctx).current(guild.id)));
    },
  }, "save"),
  m({
    name: "savedsongs",
    description: "List your saved songs (play them from the DJ panel).",
    async execute(ctx) {
      const songs = await bridge(ctx).saved(ctx.user.id);
      return ctx.ok(songs.length ? songs.map((song, index) => `\`${index + 1}.\` [${song.title.slice(0, 70)}](${song.url})`).join("\n") : "No saved songs yet. Press ❤️ Save on the DJ panel while a song plays.", "⭐ Your saved songs");
    },
  }, "saved"),
];

export default music;

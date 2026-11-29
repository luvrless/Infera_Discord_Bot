import type { CommandDefinition } from "../core/types";
import { botHooks } from "../hooks";

const fmt = (ms: number) => {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

/** Builds the now-playing message (also used by the Refresh button). */
export async function nowPlayingMessage(): Promise<Record<string, unknown> | null> {
  const result = await botHooks.nowPlaying?.();
  if (!result) return null;
  const { info, image, progress } = result;
  const elapsed = Math.min(info.durationMs, Date.now() - info.startedAt);
  const endsAt = Math.floor((info.startedAt + info.durationMs) / 1000);
  const trackUrl = info.trackId ? `https://open.spotify.com/track/${info.trackId}` : null;
  return {
    embeds: [
      {
        author: { name: `Listening on Spotify · ${info.playlist}` },
        title: info.title.slice(0, 256),
        ...(trackUrl ? { url: trackUrl } : {}),
        description: `by **${info.artist}**\n\n\`${fmt(elapsed)}\` ${progress} \`${fmt(info.durationMs)}\`\nNext song <t:${endsAt}:R> · ${info.index}/${info.total}`,
        color: 0x1db954,
        image: { url: "attachment://now-playing.png" },
      },
    ],
    files: [{ attachment: image, name: "now-playing.png" }],
    components: [
      {
        type: 1,
        components: [
          { type: 2, style: 2, label: "Refresh", emoji: { name: "🔄" }, custom_id: "np:refresh" },
          ...(trackUrl ? [{ type: 2, style: 5, label: "Play on Spotify", emoji: { name: "🎧" }, url: trackUrl }] : []),
          { type: 2, style: 5, label: "Open playlist", url: `https://open.spotify.com/playlist/${info.playlistId}` },
        ],
      },
    ],
  };
}

const music: CommandDefinition[] = [
  {
    name: "nowplaying",
    description: "What INFERA is listening to right now, with a live progress bar.",
    category: "fun",
    aliases: ["np", "song", "listening"],
    usage: "nowplaying",
    slash: true,
    guildOnly: false,
    cooldownMs: 5000,
    async execute(ctx) {
      await ctx.defer();
      const message = await nowPlayingMessage();
      if (!message) return ctx.ok("INFERA isn't listening to anything right now.");
      return ctx.reply(message as never);
    },
  },
];

export default music;

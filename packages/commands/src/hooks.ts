/**
 * Hooks the bot process fills in at startup for commands that need bot-only
 * state (the commands package can't import the bot).
 */
export interface NowPlayingInfo {
  trackId: string | null;
  title: string;
  artist: string;
  coverUrl: string | null;
  durationMs: number;
  startedAt: number;
  playlist: string;
  playlistId: string;
  index: number;
  total: number;
}

export const botHooks: {
  nowPlaying?: () => Promise<{ info: NowPlayingInfo; image: Buffer; progress: string } | null>;
} = {};

import community from "./categories/community";
import musicCommands from "./categories/music";
import configuration from "./categories/configuration";
import economy from "./categories/economy";
import extras from "./categories/extras";
import storeCommands from "./categories/stores";
import applicationCommands from "./categories/applications";
import postingCommands from "./categories/posting";
import textTools from "./categories/text-tools";
import mathTools from "./categories/math-tools";
import serverTools from "./categories/server-tools";
import funGames from "./categories/fun-games";
import memberTools from "./categories/member-tools";
import botProfile from "./categories/bot-profile";
import fun from "./categories/fun";
import general from "./categories/general";
import leveling from "./categories/leveling";
import moderation from "./categories/moderation";
import roblox from "./categories/roblox";
import security from "./categories/security";
import utility from "./categories/utility";
import voiceCommands from "./categories/voice";
import { registry } from "./core/registry";
export { repairWelcomeMessages } from "./core/welcome-repair";
import type { CommandDefinition } from "./core/types";

/**
 * Every canonical command. Aliases live on the definition and are never
 * registered as commands of their own.
 */
const ALL_COMMANDS: CommandDefinition[] = [
  ...general,
  ...musicCommands,
  ...moderation,
  ...leveling,
  ...security,
  ...configuration,
  ...economy,
  ...community,
  ...utility,
  ...roblox,
  ...fun,
  ...extras,
  ...storeCommands,
  ...applicationCommands,
  ...postingCommands,
  ...textTools,
  ...mathTools,
  ...serverTools,
  ...funGames,
  ...memberTools,
  ...botProfile,
  ...voiceCommands,
];

/**
 * Commands taken out of INFERA (owner decision). Their code stays in the repo
 * but they are no longer registered, listed or runnable.
 */
const REMOVED_COMMANDS = new Set([
  // bot status
  "ping", "uptime", "botinfo",
  // extra music controls
  "dj", "savesong", "savedsongs", "loop", "shufflequeue",
  // action GIFs
  "hug", "pat", "slap", "cuddle", "bonk", "highfive",
  // filler fun
  "choosemany", "lovemeter", "dicenotation", "fortune", "advice", "affirmation", "chatstarter", "yesno", "shuffle",
  "randomletter", "randommember", "randomemoji", "neverhaveiever", "riddle", "flipcoins", "drawcard", "rollstats", "rpsls", "teams", "minesweeper",
]);
/** Whole filler tool groups that are removed. */
const REMOVED_GROUPS = new Set(["text", "fonts", "encode", "math", "convert"]);

export const COMMANDS: CommandDefinition[] = ALL_COMMANDS.filter(
  (command) =>
    command.category !== "music" && // all music commands removed (owner decision)
    !REMOVED_COMMANDS.has(command.name) &&
    !(command.slashGroup && REMOVED_GROUPS.has(command.slashGroup)),
);

// Side-effect registration: importing this package populates the registry used
// by the bot, the slash-command deployer and the generated manifest.
/**
 * Existing commands whose slash version lives in a group. Their prefix
 * commands are unchanged (e.g. `.xpadd` and `/xp add`).
 */
const SLASH_GROUPING: Record<string, [string, string]> = {
  xpadd: ["xp", "add"],
  xpremove: ["xp", "remove"],
  xpset: ["xp", "set"],
  xpmultiplier: ["xp", "multiplier"],
  xpconfig: ["xp", "config"],
  xptoggle: ["xp", "toggle"],
  xpexclude: ["xp", "exclude"],
  xpinclude: ["xp", "include"],
  hug: ["action", "hug"],
  pat: ["action", "pat"],
  slap: ["action", "slap"],
  cuddle: ["action", "cuddle"],
  bonk: ["action", "bonk"],
  highfive: ["action", "highfive"],
  badwordadd: ["badword", "add"],
  badwordremove: ["badword", "remove"],
  badwordlist: ["badword", "list"],
  robloxuser: ["roblox", "user"],
  robloxavatar: ["roblox", "avatar"],
  robloxgame: ["roblox", "game"],
  robloxgroup: ["roblox", "group"],
  robloxsearch: ["roblox", "search"],
  robloxfriends: ["roblox", "friends"],
  robloxbadges: ["roblox", "badges"],
  robloxconfig: ["roblox", "config"],
  levelreward: ["levelreward", "add"],
  levelrewards: ["levelreward", "list"],
  levelrewardremove: ["levelreward", "remove"],
  timer: ["timer", "add"],
  timers: ["timer", "list"],
  timerdelete: ["timer", "delete"],
  timerpause: ["timer", "pause"],
};
for (const command of COMMANDS) {
  const grouping = SLASH_GROUPING[command.name];
  if (grouping && command.slash !== false) [command.slashGroup, command.slashName] = grouping;
}

/**
 * Short prefix versions (e.g. `.s` for `.snipe`) with the server's own prefix.
 * Added only where the short name isn't already a command or an alias.
 */
const SHORT_ALIASES: Record<string, string[]> = {
  snipe: ["s"],
  editsnipe: ["es"],
  ban: ["b"],
  kick: ["k"],
  timeout: ["to"],
  untimeout: ["uto"],
  warn: ["w"],
  unban: ["ub"],
  purge: ["p"],
  warnings: ["warns"],
  cases: ["cs"],
  slowmode: ["sm"],
  lock: ["lk"],
  unlock: ["ul"],
  nickname: ["nick"],
  roleinfo: ["ri"],
  channelinfo: ["ci"],
  banner: ["bnr"],
  rank: ["r"],
  daily: ["d"],
  remind: ["rm"],
  afk: ["away"],
  ping: ["pg"],
  poll: ["pl"],
  say: ["sy"],
  ticket: ["t"],
  stealemoji: ["se"],
  firstmessage: ["fm"],
  membercount: ["mc"],
  botinfo: ["bi"],
  reverse: ["rev"],
  "8ball": ["8b"],
  robloxuser: ["ru"],
};
{
  const taken = new Set<string>();
  for (const command of COMMANDS) {
    taken.add(command.name);
    for (const alias of command.aliases ?? []) taken.add(alias);
  }
  for (const command of COMMANDS) {
    for (const alias of SHORT_ALIASES[command.name] ?? []) {
      if (taken.has(alias)) continue;
      command.aliases = [...(command.aliases ?? []), alias];
      taken.add(alias);
    }
  }
}

registry.registerAll(COMMANDS);

export { CommandContext, embed, tokenize } from "./core/context";
export { helpCategory, helpHome } from "./help-panel";
export { voicePanel } from "./voice-panel";
export { CommandRegistry, SLASH_GROUPS, buildSlashData, registry } from "./core/registry";
export type { SlashEntry, SlashGroup } from "./core/registry";
export type { CommandManifestEntry } from "./core/registry";
export type {
  CommandCategory,
  CommandContextLike,
  CommandDefinition,
  ReplyPayload,
  SlashOption,
  SlashOptionType,
} from "./core/types";

export { runStoreClaim, pickStore } from "./store-claim";
export { tttBoard, tttWinner } from "./categories/fun-games";
export { afkKey, afkSetKey, snipeKey, editSnipeKey, type AfkEntry, type SnipeEntry } from "./categories/member-tools";

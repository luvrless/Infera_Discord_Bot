import { randomInt } from "node:crypto";
import type { CommandContextLike, CommandDefinition, SlashOption } from "../core/types";
import { textTool } from "./text-tools";

/** Fun and games. Prefix commands plus `/fun …` and `/game …`. */

const pick = <T>(list: readonly T[]): T => list[randomInt(list.length)]!;
const shuffle = <T>(list: T[]): T[] => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
};
const items = (input: string) => input.split(/\s*[|,;\n]\s*|\s+/).map((s) => s.trim()).filter(Boolean);

function simple(name: string, description: string, group: "fun" | "game", run: (ctx: CommandContextLike) => Promise<unknown>, options: { aliases?: string[]; usage?: string; slashOptions?: SlashOption[]; guildOnly?: boolean; slashName?: string } = {}): CommandDefinition {
  return {
    name,
    description,
    category: "fun",
    aliases: options.aliases,
    usage: options.usage ?? name,
    slash: true,
    slashGroup: group,
    slashName: options.slashName,
    slashOptions: options.slashOptions,
    guildOnly: options.guildOnly ?? false,
    cooldownMs: 2500,
    execute: run,
  };
}

const FORTUNES = [
  "A pleasant surprise is waiting for you.", "Your hard work is about to pay off.", "Now is a good time to try something new.", "A thrilling time is in your near future.",
  "You will make a new friend soon.", "Good news will come to you from far away.", "An old idea will come back with a new twist.", "Patience today saves you trouble tomorrow.",
  "Your kindness will be returned twice.", "Something you lost will turn up soon.", "Say yes to the next invitation you get.", "You are closer to your goal than you think.",
];
const ADVICE = [
  "Drink some water.", "Sleep on big decisions.", "Write it down before you forget it.", "Ask the question; the worst answer is no.", "Back up your files today.",
  "Take a short walk when you're stuck.", "Say thank you more often.", "Don't reply angry. Reply later.", "Finish one thing before starting the next.", "Read the error message twice.",
  "Stretch every hour you sit.", "Put your phone in another room when you need to focus.", "Learn one keyboard shortcut a week.", "Be kind to future you.",
];
const AFFIRMATIONS = [
  "You're doing better than you think.", "You are allowed to take up space.", "Small steps still count.", "You've survived every hard day so far.", "You deserve rest, not just results.",
  "Your effort matters even when nobody sees it.", "You can do hard things.", "Today is a fresh start.", "You bring something unique to every room.", "Progress, not perfection.",
];
const TRUTHS = [
  "What's the most embarrassing song you secretly love?", "What's a habit you're trying to break?", "What's the last thing you searched online?", "Who in this server would you trust with a secret?",
  "What's the weirdest food combo you enjoy?", "What's your biggest irrational fear?", "What's something you pretended to understand but didn't?", "What's the best compliment you've ever gotten?",
  "What's a skill you wish you had?", "What was your worst haircut?", "What's the most useless talent you have?", "What's your guilty-pleasure show?",
];
const DARES = [
  "Change your nickname to something the next person picks for 1 hour.", "Send the 5th photo in your gallery (if it's appropriate).", "Talk only in emojis for the next 10 minutes.",
  "Write a short poem about the person above you.", "Use a random word in every message for 15 minutes.", "Share your current screen time.", "Type the next message with your eyes closed.",
  "Compliment three people in chat.", "Set your status to something silly for an hour.", "Describe your day as a movie trailer.", "Send a voice message singing one line of a song.",
];
const NHIE = [
  "Never have I ever stayed up all night playing a game.", "Never have I ever fallen asleep in class or a meeting.", "Never have I ever sent a message to the wrong person.",
  "Never have I ever pretended to be busy to skip plans.", "Never have I ever forgotten someone's name right after hearing it.", "Never have I ever eaten food that fell on the floor.",
  "Never have I ever laughed so hard I cried.", "Never have I ever binge-watched a whole season in one day.", "Never have I ever lied about reading a book.", "Never have I ever broken a bone.",
];
const STARTERS = [
  "What's a game you could play forever?", "If you could live anywhere for a year, where would it be?", "What's the best thing that happened to you this week?", "What hobby would you start if time and money weren't a problem?",
  "Which fictional world would you want to live in?", "What's an underrated movie everyone should watch?", "What's your go-to comfort food?", "What's a song that always puts you in a good mood?",
  "What's the most interesting thing you learned recently?", "Cats, dogs, or something else?", "What would your perfect day look like?", "What's a skill you're learning right now?",
];
const RIDDLES: Array<[string, string]> = [
  ["What has keys but can't open locks?", "A piano."], ["What gets wetter the more it dries?", "A towel."], ["What has a neck but no head?", "A bottle."],
  ["What can travel around the world while staying in a corner?", "A stamp."], ["What has many teeth but can't bite?", "A comb."], ["What goes up but never comes down?", "Your age."],
  ["The more of this there is, the less you see. What is it?", "Darkness."], ["What has hands but can't clap?", "A clock."], ["What is full of holes but still holds water?", "A sponge."],
  ["What can you catch but not throw?", "A cold."], ["I speak without a mouth and hear without ears. What am I?", "An echo."], ["What has one eye but can't see?", "A needle."],
];
const SUITS = ["♠️", "♥️", "♦️", "♣️"];
const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
const RPSLS: Record<string, string[]> = { rock: ["scissors", "lizard"], paper: ["rock", "spock"], scissors: ["paper", "lizard"], lizard: ["spock", "paper"], spock: ["scissors", "rock"] };
const RPSLS_EMOJI: Record<string, string> = { rock: "🪨", paper: "📄", scissors: "✂️", lizard: "🦎", spock: "🖖" };

export function tttBoard(p1: string, p2: string, turn: 0 | 1, board: string, status?: string) {
  const mark = (c: string) => (c === "x" ? "❌" : c === "o" ? "⭕" : "▫️");
  const finished = Boolean(status);
  const rows = [0, 1, 2].map((r) => ({
    type: 1,
    components: [0, 1, 2].map((c) => {
      const i = r * 3 + c;
      const cell = board[i]!;
      return { type: 2, style: cell === "x" ? 4 : cell === "o" ? 1 : 2, emoji: { name: mark(cell) }, custom_id: `ttt:${p1}:${p2}:${turn}:${board}:${i}`, disabled: finished || cell !== "-" };
    }),
  }));
  return { content: status ?? `❌ <@${p1}> vs ⭕ <@${p2}>\nIt's <@${turn === 0 ? p1 : p2}>'s turn.`, components: rows, allowedMentions: { parse: [] } };
}

export function tttWinner(board: string): "x" | "o" | "draw" | null {
  const lines = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
  for (const [a, b, c] of lines) if (board[a!] !== "-" && board[a!] === board[b!] && board[a!] === board[c!]) return board[a!] as "x" | "o";
  return board.includes("-") ? null : "draw";
}

const funGames: CommandDefinition[] = [
  simple("fortune", "Open a fortune cookie. 🥠", "fun", (ctx) => ctx.ok(`🥠 ${pick(FORTUNES)}`), { aliases: ["fortunecookie"] }),
  simple("advice", "A small piece of everyday advice.", "fun", (ctx) => ctx.ok(`💡 ${pick(ADVICE)}`)),
  simple("affirmation", "A positive affirmation.", "fun", (ctx) => ctx.ok(`🌱 ${pick(AFFIRMATIONS)}`), { aliases: ["affirm"] }),
  simple("truth", "A truth question for truth or dare.", "game", (ctx) => ctx.ok(`🤔 **Truth:** ${pick(TRUTHS)}`)),
  simple("dare", "A dare for truth or dare.", "game", (ctx) => ctx.ok(`🔥 **Dare:** ${pick(DARES)}`)),
  simple("neverhaveiever", "A 'never have I ever' prompt.", "game", (ctx) => ctx.ok(`🙋 ${pick(NHIE)}`), { aliases: ["nhie"], slashName: "nhie" }),
  simple("chatstarter", "A question to get the conversation going.", "fun", (ctx) => ctx.ok(`💬 ${pick(STARTERS)}`), { aliases: ["icebreaker", "convo"] }),
  simple("riddle", "A riddle with the answer hidden in a spoiler.", "game", (ctx) => { const [q, a] = pick(RIDDLES); return ctx.ok(`🧩 ${q}\n\nAnswer: ||${a}||`); }),
  simple("yesno", "Ask a yes/no question and get an answer.", "fun", (ctx) => ctx.ok(pick(["✅ Yes.", "❌ No.", "✅ Definitely.", "❌ Nope.", "🤷 Maybe."])), { usage: "yesno <question>", slashOptions: [{ name: "question", description: "Your question", type: "string" }] }),
  simple("flipcoins", "Flip several coins at once.", "game", (ctx) => {
    const n = Math.min(1000, Math.max(1, Number(ctx.args[0]) || 10));
    let heads = 0;
    for (let i = 0; i < n; i++) heads += randomInt(2);
    return ctx.ok(`🪙 Flipped **${n}** coins: **${heads}** heads, **${n - heads}** tails.`);
  }, { usage: "flipcoins [amount]", slashOptions: [{ name: "amount", description: "1–1000 coins", type: "integer", min: 1, max: 1000 }] }),
  simple("drawcard", "Draw cards from a shuffled deck.", "game", (ctx) => {
    const n = Math.min(10, Math.max(1, Number(ctx.args[0]) || 1));
    const deck = shuffle(SUITS.flatMap((s) => RANKS.map((r) => `${r}${s}`)));
    return ctx.ok(`🃏 ${deck.slice(0, n).join("  ")}`);
  }, { aliases: ["card", "cards"], usage: "drawcard [1-10]", slashOptions: [{ name: "amount", description: "1–10 cards", type: "integer", min: 1, max: 10 }] }),
  simple("rollstats", "Roll tabletop RPG stats (4d6, drop the lowest, six times).", "game", (ctx) => {
    const rows = Array.from({ length: 6 }, () => {
      const dice = Array.from({ length: 4 }, () => randomInt(1, 7)).sort((a, b) => b - a);
      return { dice, total: dice[0]! + dice[1]! + dice[2]! };
    });
    return ctx.ok(rows.map((r) => `**${r.total}** (${r.dice.slice(0, 3).join(", ")}, ~~${r.dice[3]}~~)`).join("\n") + `\nTotal: **${rows.reduce((a, r) => a + r.total, 0)}**`);
  }, { aliases: ["dndstats"] }),
  simple("rpsls", "Rock, paper, scissors, lizard, Spock.", "game", (ctx) => {
    const choice = (ctx.args[0] ?? "").toLowerCase();
    if (!RPSLS[choice]) return ctx.error("Choose rock, paper, scissors, lizard or spock.");
    const bot = pick(Object.keys(RPSLS));
    const result = choice === bot ? "It's a tie!" : RPSLS[choice]!.includes(bot) ? "You win! 🎉" : "I win! 😎";
    return ctx.ok(`${RPSLS_EMOJI[choice]} vs ${RPSLS_EMOJI[bot]} · ${result}`);
  }, { usage: "rpsls <rock|paper|scissors|lizard|spock>", slashOptions: [{ name: "choice", description: "Your pick", type: "string", required: true, choices: Object.keys(RPSLS).map((k) => ({ name: k, value: k })) }] }),
  simple("teams", "Split names into random teams.", "game", (ctx) => {
    const count = Number(ctx.args[0]);
    const names = items(ctx.isSlash ? ctx.args.slice(1).join(" ") : ctx.args.slice(1).join(" "));
    if (!Number.isInteger(count) || count < 2 || count > 10 || names.length < count) return ctx.error("Give a team count (2–10) and at least that many names, like `teams 2 Ana Ben Cy Dee`.");
    const mixed = shuffle(names);
    return ctx.ok(Array.from({ length: count }, (_, i) => `**Team ${i + 1}:** ${mixed.filter((_, j) => j % count === i).join(", ")}`).join("\n"));
  }, { aliases: ["splitteams"], usage: "teams <count> <names…>", slashOptions: [{ name: "count", description: "Number of teams", type: "integer", required: true, min: 2, max: 10 }, { name: "names", description: "Names separated by spaces or commas", type: "string", required: true }] }),
  simple("shuffle", "Shuffle a list of items.", "fun", (ctx) => {
    const list = items(ctx.isSlash ? ctx.args.join(" ") : ctx.rawArgs);
    if (list.length < 2) return ctx.error("Give at least two items, separated by spaces or commas.");
    return ctx.ok(shuffle(list).map((item, i) => `${i + 1}. ${item}`).join("\n"));
  }, { aliases: ["randomorder"], usage: "shuffle <items…>", slashOptions: [{ name: "items", description: "Items separated by commas or spaces", type: "string", required: true }] }),
  simple("randomletter", "A random letter (great for word games).", "fun", (ctx) => ctx.ok(`🔤 **${String.fromCharCode(65 + randomInt(26))}**`)),
  simple("randommember", "Pick a random member of this server.", "fun", async (ctx) => {
    const guild = ctx.requireGuild();
    await guild.members.fetch().catch(() => undefined);
    const humans = [...guild.members.cache.values()].filter((m) => !m.user.bot);
    if (!humans.length) return ctx.error("No members found.");
    return ctx.reply({ content: `🎯 ${pick(humans)}`, allowedMentions: { parse: [] } });
  }, { aliases: ["randomuser"], guildOnly: true }),
  simple("randomemoji", "A random custom emoji from this server.", "fun", (ctx) => {
    const emojis = [...ctx.requireGuild().emojis.cache.values()].filter((e) => e.available);
    return emojis.length ? ctx.reply({ content: `${pick(emojis)}` }) : ctx.error("This server has no custom emojis.");
  }, { guildOnly: true }),
  simple("minesweeper", "A minesweeper board made of spoilers.", "game", (ctx) => {
    const size = Math.min(9, Math.max(4, Number(ctx.args[0]) || 7));
    const mines = Math.min(size * size - 1, Math.max(1, Number(ctx.args[1]) || Math.round(size * size * 0.15)));
    const grid: number[][] = Array.from({ length: size }, () => Array(size).fill(0));
    const cells = shuffle(Array.from({ length: size * size }, (_, i) => i)).slice(0, mines);
    for (const cell of cells) grid[Math.floor(cell / size)]![cell % size] = -1;
    const nums = ["0️⃣", "1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣"];
    const text = grid
      .map((row, r) => row.map((value, c) => {
        if (value === -1) return "||💣||";
        let n = 0;
        for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) if (grid[r + dr]?.[c + dc] === -1) n++;
        return `||${nums[n]}||`;
      }).join(""))
      .join("\n");
    return ctx.reply({ content: `💣 **Minesweeper** ${size}×${size} · ${mines} mines\n${text}` });
  }, { aliases: ["mines"], usage: "minesweeper [size 4-9] [mines]", slashOptions: [{ name: "size", description: "4–9", type: "integer", min: 4, max: 9 }, { name: "mines", description: "Number of mines", type: "integer", min: 1, max: 60 }] }),
  simple("tictactoe", "Play tic-tac-toe against another member.", "game", async (ctx) => {
    const guild = ctx.requireGuild();
    const opponent = await ctx.resolveUser(ctx.args[0]);
    if (opponent.id === ctx.user.id) return ctx.error("Pick someone else to play against.");
    if (opponent.bot) return ctx.error("Bots can't play.");
    void guild;
    return ctx.reply(tttBoard(ctx.user.id, opponent.id, 0, "---------") as never);
  }, { aliases: ["ttt"], usage: "tictactoe <member>", guildOnly: true, slashOptions: [{ name: "opponent", description: "Who to play against", type: "user", required: true }] }),
  textTool("choosemany", "Pick N random items from a list.", (input) => {
    const [n, ...rest] = input.split(/\s+/);
    const count = Number(n);
    const list = items(rest.join(" "));
    if (!Number.isInteger(count) || count < 1 || list.length < count) throw new Error("Use it like `choosemany 2 pizza tacos sushi`.");
    return `🎯 ${shuffle(list).slice(0, count).join(", ")}`;
  }, { group: "fun", usage: "choosemany <count> <items…>", optionName: "input", optionDescription: "count then items, e.g. 2 pizza tacos sushi" }),
  textTool("lovemeter", "How compatible are two names? (Just for fun, same names = same result.)", (input) => {
    const [a, b] = input.split(/\s*(?:&|\+|and|x)\s*|\s+/i).filter(Boolean);
    if (!a || !b) throw new Error("Give two names, like `lovemeter Ana Ben`.");
    const key = [a.toLowerCase(), b.toLowerCase()].sort().join("|");
    let hash = 0;
    for (const c of key) hash = (hash * 31 + c.charCodeAt(0)) % 101;
    return `💘 **${a}** + **${b}** = **${hash}%** ${"❤️".repeat(Math.round(hash / 20)) || "💔"}`;
  }, { group: "fun", aliases: ["lovecalc"], usage: "lovemeter <name> <name>", optionName: "names" }),
  textTool("dicenotation", "Roll dice with notation like 2d20+5 or 4d6.", (input) => {
    const m = input.replace(/\s+/g, "").toLowerCase().match(/^(\d{0,3})d(\d{1,4})([+-]\d{1,5})?$/);
    if (!m) throw new Error("Use dice notation like `2d20+5`.");
    const count = Math.min(100, Math.max(1, Number(m[1] || 1)));
    const sides = Math.min(1000, Math.max(2, Number(m[2])));
    const mod = Number(m[3] || 0);
    const rolls = Array.from({ length: count }, () => randomInt(1, sides + 1));
    const total = rolls.reduce((a, b) => a + b, 0) + mod;
    return `🎲 ${count}d${sides}${mod ? (mod > 0 ? `+${mod}` : mod) : ""}: [${rolls.join(", ")}]${mod ? ` ${mod > 0 ? "+" : "-"} ${Math.abs(mod)}` : ""} = **${total}**`;
  }, { group: "game", aliases: ["rolldice", "dnd"], slashName: "dice", optionName: "dice", optionDescription: "e.g. 2d20+5" }),
];

export default funGames;

import { createHash, randomUUID } from "node:crypto";
import type { CommandCategory, CommandContextLike, CommandDefinition } from "../core/types";

/**
 * Text tools. Prefix commands (the slash list is capped by Discord) that also
 * work in DMs and group chats. Every output is computed from the input.
 */

type Runner = (input: string, ctx: CommandContextLike) => string | Promise<string>;

export function textTool(
  name: string,
  description: string,
  run: Runner,
  options: { aliases?: string[]; usage?: string; category?: CommandCategory; needsInput?: boolean; code?: boolean; max?: number; group?: string; slashName?: string; optionName?: string; optionDescription?: string } = {},
): CommandDefinition {
  const usage = options.usage ?? `${name} <text>`;
  return {
    name,
    description,
    category: options.category ?? "utility",
    aliases: options.aliases,
    usage,
    slash: true,
    slashGroup: options.group ?? "text",
    slashName: options.slashName,
    slashOptions: [{ name: options.optionName ?? "text", description: options.optionDescription ?? (options.needsInput === false ? "Optional input" : "The text to use"), type: "string", required: options.needsInput !== false }],
    guildOnly: false,
    cooldownMs: 2000,
    async execute(ctx) {
      const input = (ctx.isSlash ? ctx.args.join(" ") : ctx.rawArgs).trim();
      if (!input && options.needsInput !== false) return ctx.error(`Usage: \`${ctx.prefix}${usage}\``);
      if (input.length > (options.max ?? 1500)) return ctx.error(`That's too long (max ${options.max ?? 1500} characters).`);
      let output: string;
      try {
        output = await run(input, ctx);
      } catch (error) {
        return ctx.error(error instanceof Error ? error.message : "That didn't work.");
      }
      if (!output) return ctx.error("Nothing to show.");
      const body = options.code ? `\`\`\`\n${output.replace(/```/g, "ˋˋˋ").slice(0, 1980)}\n\`\`\`` : output.slice(0, 2000);
      return ctx.reply({ content: body, allowedMentions: { parse: [] } });
    },
  };
}

const map = (input: string, from: string, to: string[]) => [...input].map((char) => { const i = from.indexOf(char); return i >= 0 ? to[i]! : char; }).join("");
const LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const styled = (start: { lower: number; upper: number; digit?: number }) =>
  [...LETTERS].map((char) => {
    if (char >= "a" && char <= "z") return String.fromCodePoint(start.lower + char.charCodeAt(0) - 97);
    if (char >= "A" && char <= "Z") return String.fromCodePoint(start.upper + char.charCodeAt(0) - 65);
    return start.digit !== undefined ? String.fromCodePoint(start.digit + char.charCodeAt(0) - 48) : char;
  });

const BOLD = styled({ lower: 0x1d41a, upper: 0x1d400, digit: 0x1d7ce });
const ITALIC = styled({ lower: 0x1d44e, upper: 0x1d434 }).map((c) => (c === String.fromCodePoint(0x1d455) ? "ℎ" : c));
const MONO = styled({ lower: 0x1d68a, upper: 0x1d670, digit: 0x1d7f6 });
const SCRIPT = styled({ lower: 0x1d4ea, upper: 0x1d4d0 });
const DOUBLE = styled({ lower: 0x1d552, upper: 0x1d538, digit: 0x1d7d8 }).map((c, i) => ({ 28: "ℂ", 33: "ℍ", 39: "ℕ", 41: "ℙ", 42: "ℚ", 43: "ℝ", 51: "ℤ" } as Record<number, string>)[i] ?? c);
const FULLWIDTH = [...LETTERS].map((char) => String.fromCharCode(char.charCodeAt(0) + 0xfee0));
const SMALLCAPS = "ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘǫʀꜱᴛᴜᴠᴡxʏᴢ";
const SUPERSCRIPT: Record<string, string> = { a: "ᵃ", b: "ᵇ", c: "ᶜ", d: "ᵈ", e: "ᵉ", f: "ᶠ", g: "ᵍ", h: "ʰ", i: "ⁱ", j: "ʲ", k: "ᵏ", l: "ˡ", m: "ᵐ", n: "ⁿ", o: "ᵒ", p: "ᵖ", r: "ʳ", s: "ˢ", t: "ᵗ", u: "ᵘ", v: "ᵛ", w: "ʷ", x: "ˣ", y: "ʸ", z: "ᶻ", "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹", "+": "⁺", "-": "⁻", "(": "⁽", ")": "⁾" };
const UPSIDE: Record<string, string> = { a: "ɐ", b: "q", c: "ɔ", d: "p", e: "ǝ", f: "ɟ", g: "ƃ", h: "ɥ", i: "ᴉ", j: "ɾ", k: "ʞ", l: "l", m: "ɯ", n: "u", o: "o", p: "d", q: "b", r: "ɹ", s: "s", t: "ʇ", u: "n", v: "ʌ", w: "ʍ", x: "x", y: "ʎ", z: "z", A: "∀", C: "Ɔ", E: "Ǝ", F: "Ⅎ", G: "פ", J: "ſ", L: "˥", M: "W", P: "Ԁ", T: "┴", U: "∩", V: "Λ", W: "M", Y: "⅄", "1": "Ɩ", "2": "ᄅ", "3": "Ɛ", "4": "ㄣ", "5": "ϛ", "6": "9", "7": "ㄥ", "8": "8", "9": "6", "0": "0", ".": "˙", ",": "'", "'": ",", "?": "¿", "!": "¡", "(": ")", ")": "(", "[": "]", "]": "[", "<": ">", ">": "<", _: "‾", "&": "⅋" };
const BUBBLE = [...LETTERS].map((char) => {
  if (char >= "a" && char <= "z") return String.fromCodePoint(0x24d0 + char.charCodeAt(0) - 97);
  if (char >= "A" && char <= "Z") return String.fromCodePoint(0x24b6 + char.charCodeAt(0) - 65);
  return char === "0" ? "⓪" : String.fromCodePoint(0x2460 + char.charCodeAt(0) - 49);
});
const MORSE: Record<string, string> = { a: ".-", b: "-...", c: "-.-.", d: "-..", e: ".", f: "..-.", g: "--.", h: "....", i: "..", j: ".---", k: "-.-", l: ".-..", m: "--", n: "-.", o: "---", p: ".--.", q: "--.-", r: ".-.", s: "...", t: "-", u: "..-", v: "...-", w: ".--", x: "-..-", y: "-.--", z: "--..", "0": "-----", "1": ".----", "2": "..---", "3": "...--", "4": "....-", "5": ".....", "6": "-....", "7": "--...", "8": "---..", "9": "----.", ".": ".-.-.-", ",": "--..--", "?": "..--..", "!": "-.-.--", "/": "-..-.", "@": ".--.-.", "'": ".----.", "-": "-....-", "(": "-.--.", ")": "-.--.-", ":": "---...", "=": "-...-", "+": ".-.-." };
const MORSE_BACK = Object.fromEntries(Object.entries(MORSE).map(([k, v]) => [v, k]));
const LEET: Record<string, string> = { a: "4", e: "3", i: "1", o: "0", s: "5", t: "7", b: "8", g: "9", l: "1", z: "2" };
const NATO: Record<string, string> = { a: "Alfa", b: "Bravo", c: "Charlie", d: "Delta", e: "Echo", f: "Foxtrot", g: "Golf", h: "Hotel", i: "India", j: "Juliett", k: "Kilo", l: "Lima", m: "Mike", n: "November", o: "Oscar", p: "Papa", q: "Quebec", r: "Romeo", s: "Sierra", t: "Tango", u: "Uniform", v: "Victor", w: "Whiskey", x: "X-ray", y: "Yankee", z: "Zulu", "0": "Zero", "1": "One", "2": "Two", "3": "Three", "4": "Four", "5": "Five", "6": "Six", "7": "Seven", "8": "Eight", "9": "Nine" };
const ZALGO_UP = ["̍", "̎", "̄", "̅", "̿", "̑", "̆", "̐", "͒", "͗", "͑", "̇", "̈", "̊", "͂", "̓", "̈́", "͊", "͋", "͌", "̃", "̂", "̌", "͐", "̀", "́", "̋", "̏", "̒", "̓", "̔", "̽", "̉", "ͣ", "ͤ", "ͥ", "ͦ", "ͧ", "ͨ", "ͩ", "ͪ", "ͫ", "ͬ", "ͭ", "ͮ", "ͯ", "̾", "͛", "͆", "̚"];
const ZALGO_DOWN = ["̖", "̗", "̘", "̙", "̜", "̝", "̞", "̟", "̠", "̤", "̥", "̦", "̩", "̪", "̫", "̬", "̭", "̮", "̯", "̰", "̱", "̲", "̳", "̹", "̺", "̻", "̼", "ͅ", "͇", "͈", "͉", "͍", "͎", "͓", "͔", "͕", "͖", "͙", "͚", "̣"];
const pick = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)]!;
const words = (input: string) => input.split(/\s+/).filter(Boolean);
const LOREM = "lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua ut enim ad minim veniam quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur excepteur sint occaecat cupidatat non proident sunt in culpa qui officia deserunt mollit anim id est laborum".split(" ");

const textTools: CommandDefinition[] = [
  textTool("reverse", "Reverse text.", (input) => [...input].reverse().join(""), { aliases: ["backwards"] }),
  textTool("upper", "Make text UPPERCASE.", (input) => input.toUpperCase(), { aliases: ["uppercase", "caps"] }),
  textTool("lower", "Make text lowercase.", (input) => input.toLowerCase(), { aliases: ["lowercase"] }),
  textTool("titlecase", "Capitalize Each Word.", (input) => input.toLowerCase().replace(/\b\p{L}/gu, (char) => char.toUpperCase()), { aliases: ["title"] }),
  textTool("swapcase", "sWAP the case of every letter.", (input) => [...input].map((c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())).join(""), { aliases: ["invertcase"] }),
  textTool("mock", "mOcKiNg SpOnGeBoB text.", (input) => { let up = false; return [...input].map((c) => (/\p{L}/u.test(c) ? ((up = !up) ? c.toLowerCase() : c.toUpperCase()) : c)).join(""); }, { aliases: ["spongebob"] }),
  textTool("clap", "Put 👏 between 👏 words.", (input) => words(input).join(" 👏 ")),
  textTool("vaporwave", "Ｗｉｄｅ　ａｅｓｔｈｅｔｉｃ text.", (input) => map(input, LETTERS, FULLWIDTH).replace(/ /g, "　"), { aliases: ["aesthetic", "wide", "fullwidth"] }),
  textTool("smallcaps", "Sᴍᴀʟʟ ᴄᴀᴘs text.", (input) => [...input.toLowerCase()].map((c) => (c >= "a" && c <= "z" ? SMALLCAPS[c.charCodeAt(0) - 97] : c)).join(""), { aliases: ["tinycaps"] }),
  textTool("superscript", "ˢᵘᵖᵉʳˢᶜʳⁱᵖᵗ text.", (input) => [...input.toLowerCase()].map((c) => SUPERSCRIPT[c] ?? c).join(""), { aliases: ["tiny", "sup"] }),
  textTool("upsidedown", "uʍop ǝpısdn text.", (input) => [...input].reverse().map((c) => UPSIDE[c] ?? UPSIDE[c.toLowerCase()] ?? c).join(""), { aliases: ["flip", "flipped"] }),
  textTool("bubble", "Ⓑⓤⓑⓑⓛⓔ letters.", (input) => map(input, LETTERS, BUBBLE), { aliases: ["circled"] }),
  textTool("boldtext", "𝐁𝐨𝐥𝐝 unicode text that works anywhere.", (input) => map(input, LETTERS, BOLD), { aliases: ["bolden"] }),
  textTool("italictext", "𝐼𝑡𝑎𝑙𝑖𝑐 unicode text.", (input) => map(input, LETTERS, ITALIC), { aliases: ["italicize"] }),
  textTool("monospace", "𝚖𝚘𝚗𝚘𝚜𝚙𝚊𝚌𝚎 unicode text.", (input) => map(input, LETTERS, MONO), { aliases: ["mono", "typewriter"] }),
  textTool("cursive", "𝓒𝓾𝓻𝓼𝓲𝓿𝓮 script text.", (input) => map(input, LETTERS, SCRIPT), { aliases: ["script", "fancy"] }),
  textTool("doublestruck", "𝔻𝕠𝕦𝕓𝕝𝕖-struck text.", (input) => map(input, LETTERS, DOUBLE), { aliases: ["outline", "blackboard"] }),
  textTool("strike", "S̶t̶r̶i̶k̶e̶ through text with unicode.", (input) => [...input].map((c) => (c === " " ? c : `${c}̶`)).join(""), { aliases: ["strikethrough"] }),
  textTool("underlinetext", "U̲n̲d̲e̲r̲l̲i̲n̲e̲ text with unicode.", (input) => [...input].map((c) => `${c}̲`).join(""), { aliases: ["underscore"] }),
  textTool("zalgo", "Z̷͖a̸͓l̴̠g̵̹o̷̙ glitch text.", (input) => [...input.slice(0, 200)].map((c) => c + Array.from({ length: 3 }, () => pick(ZALGO_UP)).join("") + Array.from({ length: 3 }, () => pick(ZALGO_DOWN)).join("")).join(""), { aliases: ["glitch", "cursed"], max: 200 }),
  textTool("leet", "Turn text into 1337 5p34k.", (input) => [...input].map((c) => LEET[c.toLowerCase()] ?? c).join(""), { aliases: ["1337", "leetspeak"] }),
  textTool("emojify", "Turn letters into 🇪 🇲 🇴 🇯 🇮.", (input) => [...input.toLowerCase().slice(0, 80)].map((c) => (c >= "a" && c <= "z" ? `:regional_indicator_${c}:` : /\d/.test(c) ? [":zero:", ":one:", ":two:", ":three:", ":four:", ":five:", ":six:", ":seven:", ":eight:", ":nine:"][Number(c)] : c === " " ? "   " : c)).join(" "), { aliases: ["regional", "bigletters"], max: 80 }),
  textTool("spoilerall", "||Spoiler|| ||every|| ||character||.", (input) => [...input.slice(0, 200)].map((c) => (c === " " ? " " : `||${c}||`)).join(""), { aliases: ["spoilerchars"], max: 200 }),
  textTool("piglatin", "Translate to Pig Latin.", (input) => words(input).map((word) => { const m = word.match(/^([^aeiouAEIOU]*)(.*)$/); return m && m[1] ? `${m[2]}${m[1]}ay` : `${word}way`; }).join(" "), { aliases: ["pig"] }),
  textTool("nato", "Spell text with the NATO alphabet.", (input) => [...input.toLowerCase().slice(0, 100)].map((c) => NATO[c] ?? (c === " " ? "/" : c)).join(" "), { aliases: ["phonetic"], max: 100 }),
  textTool("morse", "Encode text to Morse code.", (input) => [...input.toLowerCase()].map((c) => (c === " " ? "/" : MORSE[c] ?? "")).filter(Boolean).join(" "), { aliases: ["morseencode"], code: true }),
  textTool("unmorse", "Decode Morse code (use / between words).", (input) => input.trim().split(/\s*\/\s*|\s{3,}/).map((word) => word.split(/\s+/).map((code) => MORSE_BACK[code] ?? "?").join("")).join(" "), { aliases: ["morsedecode"], usage: "unmorse <.... ..>" }),
  textTool("binary", "Encode text to binary.", (input) => [...Buffer.from(input, "utf8")].map((byte) => byte.toString(2).padStart(8, "0")).join(" "), { aliases: ["tobinary"], code: true, max: 200 }),
  textTool("unbinary", "Decode binary to text.", (input) => { const bytes = input.replace(/[^01]/g, "").match(/.{8}/g); if (!bytes) throw new Error("That isn't binary (groups of 8 bits)."); return Buffer.from(bytes.map((b) => parseInt(b, 2))).toString("utf8"); }, { aliases: ["frombinary"] }),
  textTool("hexencode", "Encode text to hexadecimal.", (input) => Buffer.from(input, "utf8").toString("hex").replace(/(..)/g, "$1 ").trim(), { aliases: ["tohex"], code: true, max: 500 }),
  textTool("hexdecode", "Decode hexadecimal to text.", (input) => { const hex = input.replace(/[^0-9a-f]/gi, ""); if (!hex || hex.length % 2) throw new Error("That isn't valid hex."); return Buffer.from(hex, "hex").toString("utf8"); }, { aliases: ["fromhex"] }),
  textTool("base64", "Encode text to Base64.", (input) => Buffer.from(input, "utf8").toString("base64"), { aliases: ["b64", "b64encode"], code: true }),
  textTool("unbase64", "Decode Base64 to text.", (input) => { const out = Buffer.from(input.trim(), "base64").toString("utf8"); if (!out) throw new Error("That isn't valid Base64."); return out; }, { aliases: ["b64decode", "frombase64"], code: true }),
  textTool("rot13", "ROT13 a message (run it again to decode).", (input) => input.replace(/[a-z]/gi, (c) => String.fromCharCode(((c.toLowerCase().charCodeAt(0) - 97 + 13) % 26) + (c <= "Z" ? 65 : 97)))),
  textTool("caesar", "Caesar cipher: shift letters by N.", (input) => { const [n, ...rest] = input.split(/\s+/); const shift = Number(n); if (!Number.isInteger(shift)) throw new Error("Start with the shift, like `caesar 3 hello`."); const s = ((shift % 26) + 26) % 26; return rest.join(" ").replace(/[a-z]/gi, (c) => String.fromCharCode(((c.toLowerCase().charCodeAt(0) - 97 + s) % 26) + (c <= "Z" ? 65 : 97))); }, { usage: "caesar <shift> <text>" }),
  textTool("atbash", "Atbash cipher (a↔z).", (input) => input.replace(/[a-z]/gi, (c) => String.fromCharCode((c <= "Z" ? 155 : 219) - c.charCodeAt(0)))),
  textTool("urlencode", "URL-encode text.", (input) => encodeURIComponent(input), { code: true }),
  textTool("urldecode", "Decode URL-encoded text.", (input) => { try { return decodeURIComponent(input); } catch { throw new Error("That isn't valid URL encoding."); } }, { code: true }),
  textTool("md5", "MD5 hash of text.", (input) => createHash("md5").update(input).digest("hex"), { code: true, category: "utility" }),
  textTool("sha1", "SHA-1 hash of text.", (input) => createHash("sha1").update(input).digest("hex"), { code: true }),
  textTool("sha256", "SHA-256 hash of text.", (input) => createHash("sha256").update(input).digest("hex"), { aliases: ["hash"], code: true }),
  textTool("sha512", "SHA-512 hash of text.", (input) => createHash("sha512").update(input).digest("hex"), { code: true }),
  textTool("charcount", "Count characters, letters and spaces.", (input) => { const letters = (input.match(/\p{L}/gu) ?? []).length; const digits = (input.match(/\d/g) ?? []).length; return `**${[...input].length}** characters · ${letters} letters · ${digits} digits · ${(input.match(/\s/g) ?? []).length} spaces`; }, { aliases: ["chars", "len"] }),
  textTool("wordcount", "Count words, sentences and reading time.", (input) => { const count = words(input).length; const sentences = (input.match(/[.!?]+(\s|$)/g) ?? []).length || 1; return `**${count}** words · ${sentences} sentence${sentences === 1 ? "" : "s"} · ~${Math.max(1, Math.round(count / 230))} min read`; }, { aliases: ["words", "wc"] }),
  textTool("vowels", "Count vowels and consonants.", (input) => { const v = (input.match(/[aeiou]/gi) ?? []).length; const c = (input.match(/[b-df-hj-np-tv-z]/gi) ?? []).length; return `**${v}** vowels · **${c}** consonants`; }),
  textTool("slugify", "Make a URL slug.", (input) => input.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "-", { aliases: ["slug"], code: true }),
  textTool("acronym", "Make an acronym from words.", (input) => words(input).map((w) => w[0]!.toUpperCase()).join("")),
  textTool("palindrome", "Check if text is a palindrome.", (input) => { const clean = input.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""); return clean && clean === [...clean].reverse().join("") ? `✅ **Yes**, that's a palindrome.` : `❌ **No**, that's not a palindrome.`; }),
  textTool("anagram", "Check if two words are anagrams.", (input) => { const [a, b] = input.split(/\s*[|,]\s*|\s+/); if (!a || !b) throw new Error("Give two words, like `anagram listen silent`."); const norm = (s: string) => [...s.toLowerCase().replace(/[^\p{L}]/gu, "")].sort().join(""); return norm(a) === norm(b) ? `✅ **${a}** and **${b}** are anagrams.` : `❌ **${a}** and **${b}** aren't anagrams.`; }, { usage: "anagram <word> <word>" }),
  textTool("shufflewords", "Shuffle the order of words.", (input) => { const list = words(input); for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [list[i], list[j]] = [list[j]!, list[i]!]; } return list.join(" "); }, { aliases: ["scramblewords"] }),
  textTool("sortwords", "Sort words alphabetically.", (input) => words(input).sort((a, b) => a.localeCompare(b)).join(" "), { aliases: ["alphabetize"] }),
  textTool("uniquewords", "Remove duplicate words.", (input) => [...new Set(words(input))].join(" "), { aliases: ["dedupe"] }),
  textTool("nospaces", "Remove all spaces.", (input) => input.replace(/\s+/g, ""), { aliases: ["removespaces"] }),
  textTool("repeattext", "Repeat text N times (max 2000 characters).", (input) => { const [n, ...rest] = input.split(/\s+/); const count = Math.min(50, Math.max(1, Number(n) || 0)); if (!Number(n)) throw new Error("Start with a number, like `repeattext 3 hi`."); return Array.from({ length: count }, () => rest.join(" ")).join(" "); }, { usage: "repeattext <times> <text>" }),
  textTool("codeblock", "Wrap text in a code block (optionally with a language).", (input) => { const [lang, ...rest] = input.split(/\s+/); const known = /^(js|ts|py|json|css|html|bash|sh|java|c|cpp|cs|go|rs|lua|sql|yaml|xml|md|diff)$/i.test(lang ?? ""); return `\`\`\`${known ? lang : ""}\n${(known ? rest.join(" ") : input).replace(/```/g, "ˋˋˋ")}\n\`\`\``; }, { aliases: ["code"], usage: "codeblock [language] <text>" }),
  textTool("lorem", "Generate lorem ipsum filler (number of words).", (input) => { const count = Math.min(300, Math.max(5, Number(input) || 50)); const out = Array.from({ length: count }, (_, i) => LOREM[i % LOREM.length]!).join(" "); return `${out[0]!.toUpperCase()}${out.slice(1)}.`; }, { aliases: ["loremipsum", "filler"], needsInput: false, usage: "lorem [words]" }),
  textTool("uuid", "Generate a random UUID.", () => randomUUID(), { aliases: ["guid"], needsInput: false, usage: "uuid", code: true }),
  textTool("password", "Generate a strong random password (sent privately in DMs if used in a server).", async (input, ctx) => {
    const length = Math.min(64, Math.max(8, Number(input) || 20));
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*-_=+?";
    const { randomInt } = await import("node:crypto");
    const value = Array.from({ length }, () => chars[randomInt(chars.length)]).join("");
    if (ctx.guild) {
      await ctx.user.send(`Your password: \`${value}\``).catch(() => { throw new Error("Open your DMs so I can send it privately."); });
      return "🔐 Sent to your DMs.";
    }
    return `\`${value}\``;
  }, { aliases: ["passgen", "genpass"], needsInput: false, usage: "password [length]" }),
  textTool("charinfo", "Show the Unicode code points of characters.", (input) => [...input.slice(0, 20)].map((c) => `\`${c}\` U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`).join("\n"), { aliases: ["unicode", "codepoint"], max: 20 }),
  textTool("firstletters", "Keep only the first letter of each word.", (input) => words(input).map((w) => w[0]).join("")),
  textTool("wordfreq", "Most used words in a text.", (input) => { const counts = new Map<string, number>(); for (const w of words(input.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ""))) counts.set(w, (counts.get(w) ?? 0) + 1); return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([w, n], i) => `${i + 1}. **${w}** ×${n}`).join("\n"); }, { aliases: ["frequency"] }),
];

const FONTS = ["vaporwave", "smallcaps", "superscript", "upsidedown", "bubble", "boldtext", "italictext", "monospace", "cursive", "doublestruck", "strike", "underlinetext", "zalgo", "leet", "emojify", "spoilerall"];
const ENCODE = ["morse", "unmorse", "binary", "unbinary", "hexencode", "hexdecode", "base64", "unbase64", "rot13", "caesar", "atbash", "urlencode", "urldecode", "md5", "sha1", "sha256", "sha512", "uuid", "password", "nato", "piglatin"];
for (const command of textTools) {
  if (FONTS.includes(command.name)) command.slashGroup = "fonts";
  else if (ENCODE.includes(command.name)) command.slashGroup = "encode";
}

export default textTools;

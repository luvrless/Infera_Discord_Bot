/** Text-to-uwu with a few randomised styles so locked messages don't all look alike. */
const FACES = ["uwu", "owo", "UwU", "OwO", ">w<", "^w^", "(・`ω´・)", "(◕ᴥ◕)", "ʕ•ᴥ•ʔ", "x3", ":3", "rawr", "nya~", "(*^ω^)", "(｡♥‿♥｡)"];
const pick = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)]!;

function base(text: string): string {
  return text
    .replace(/(?:r|l)/g, "w")
    .replace(/(?:R|L)/g, "W")
    .replace(/n([aeiou])/g, "ny$1")
    .replace(/N([aeiou])/g, "Ny$1")
    .replace(/N([AEIOU])/g, "NY$1")
    .replace(/ove/g, "uv")
    .replace(/th(?=[aeiou])/gi, "d");
}

function stutter(word: string): string {
  return /^[a-z]/i.test(word) && word.length > 2 && Math.random() < 0.25 ? `${word[0]}-${word}` : word;
}

/** Returns an uwu version of the text in one of several random styles. */
export function uwuify(input: string): string {
  // Keep mentions, emojis and links intact.
  const parts = input.split(/(<a?:\w+:\d+>|<[@#][!&]?\d+>|https?:\/\/\S+)/g);
  const style = Math.floor(Math.random() * 4);
  const converted = parts
    .map((part, index) => {
      if (index % 2 === 1) return part;
      let out = base(part);
      if (style === 1 || style === 3) out = out.split(" ").map(stutter).join(" ");
      if (style === 2) out = out.replace(/([.!?])(\s|$)/g, (_m, p: string, s: string) => `${p} ${pick(FACES)}${s}`);
      if (style === 3) out = out.replace(/!/g, "!!").replace(/\?/g, "?? ");
      return out;
    })
    .join("");
  const suffix = style === 0 || style === 3 ? ` ${pick(FACES)}` : "";
  const prefix = style === 1 && Math.random() < 0.5 ? `*${pick(["blushes", "nuzzles you", "notices you", "wags tail", "hides face"])}* ` : "";
  return `${prefix}${converted}${suffix}`.slice(0, 2000);
}

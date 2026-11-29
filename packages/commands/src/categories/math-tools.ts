import type { CommandDefinition } from "../core/types";
import { textTool } from "./text-tools";

/**
 * Math and conversion tools. Prefix: `.c2f 20`; slash: `/math …` and `/convert …`.
 * All values are computed; nothing is looked up or invented.
 */

const num = (value: string | undefined, label = "a number"): number => {
  const parsed = Number(String(value ?? "").replace(/,/g, "").replace(/_/g, ""));
  if (!Number.isFinite(parsed)) throw new Error(`Give ${label}.`);
  return parsed;
};
const fmt = (value: number, digits = 6) => (Number.isInteger(value) ? value.toLocaleString("en-US") : Number(value.toPrecision(digits)).toLocaleString("en-US", { maximumFractionDigits: 10 }));
const nums = (input: string) => input.split(/[\s,;]+/).filter(Boolean).map((part) => num(part, "numbers separated by spaces"));

function gcd(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b) [a, b] = [b, a % b];
  return a;
}
const big = (value: string | undefined) => {
  if (!value || !/^-?\d{1,30}$/.test(value.trim())) throw new Error("Give whole numbers (up to 30 digits).");
  return BigInt(value.trim());
};
function isPrime(n: bigint): boolean {
  if (n < 2n) return false;
  for (const p of [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n]) {
    if (n === p) return true;
    if (n % p === 0n) return false;
  }
  // Deterministic Miller-Rabin for n < 3.3e24 with these bases.
  let d = n - 1n;
  let r = 0;
  while (d % 2n === 0n) { d /= 2n; r += 1; }
  const pow = (b: bigint, e: bigint, m: bigint) => { let result = 1n; b %= m; while (e > 0n) { if (e & 1n) result = (result * b) % m; b = (b * b) % m; e >>= 1n; } return result; };
  outer: for (const a of [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n, 41n]) {
    let x = pow(a, d, n);
    if (x === 1n || x === n - 1n) continue;
    for (let i = 1; i < r; i++) { x = (x * x) % n; if (x === n - 1n) continue outer; }
    return false;
  }
  return true;
}
const ROMAN: Array<[number, string]> = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];

const LENGTH: Record<string, number> = { mm: 0.001, cm: 0.01, m: 1, km: 1000, in: 0.0254, inch: 0.0254, ft: 0.3048, foot: 0.3048, feet: 0.3048, yd: 0.9144, mi: 1609.344, mile: 1609.344, miles: 1609.344, nmi: 1852 };
const MASS: Record<string, number> = { mg: 0.000001, g: 0.001, kg: 1, t: 1000, tonne: 1000, oz: 0.028349523125, lb: 0.45359237, lbs: 0.45359237, st: 6.35029318 };
const VOLUME: Record<string, number> = { ml: 0.001, l: 1, cl: 0.01, dl: 0.1, m3: 1000, tsp: 0.00492892, tbsp: 0.0147868, floz: 0.0295735, cup: 0.236588, pt: 0.473176, qt: 0.946353, gal: 3.78541 };
const SPEED: Record<string, number> = { "m/s": 1, mps: 1, "km/h": 1 / 3.6, kmh: 1 / 3.6, kph: 1 / 3.6, mph: 0.44704, kn: 0.514444, knots: 0.514444, "ft/s": 0.3048 };
const DATA: Record<string, number> = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, pb: 1e15, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4, bit: 0.125, kbit: 125, mbit: 125_000, gbit: 125_000_000 };
const TIME: Record<string, number> = { ms: 0.001, s: 1, sec: 1, min: 60, h: 3600, hr: 3600, d: 86400, day: 86400, days: 86400, wk: 604800, week: 604800, weeks: 604800, mo: 2629746, month: 2629746, y: 31556952, yr: 31556952, year: 31556952, years: 31556952 };
const AREA: Record<string, number> = { mm2: 1e-6, cm2: 1e-4, m2: 1, km2: 1e6, ha: 1e4, acre: 4046.8564224, acres: 4046.8564224, ft2: 0.09290304, in2: 0.00064516, mi2: 2589988.110336 };

function unitConverter(name: string, description: string, table: Record<string, number>, label: string, aliases: string[] = []): CommandDefinition {
  const units = Object.keys(table).join(", ");
  return textTool(
    name,
    description,
    (input) => {
      const match = input.toLowerCase().match(/^(-?[\d.,_]+)\s*([a-z0-9/]+)\s+(?:to|in|->)?\s*([a-z0-9/]+)$/);
      if (!match) throw new Error(`Use it like \`${name} 5 km to mi\`. Units: ${units}`);
      const value = num(match[1]);
      const from = table[match[2]!];
      const to = table[match[3]!];
      if (from === undefined || to === undefined) throw new Error(`Unknown ${label} unit. Use: ${units}`);
      return `**${fmt(value)} ${match[2]}** = **${fmt((value * from) / to)} ${match[3]}**`;
    },
    { aliases, group: "convert", usage: `${name} <value> <from> to <to>`, optionName: "conversion", optionDescription: "e.g. 5 km to mi" },
  );
}

const mathTools: CommandDefinition[] = [
  // ------------------------------------------------------------------ math
  textTool("percent", "What is X% of Y, and what % X is of Y.", (input) => {
    const [a, b] = nums(input.replace(/%|of/gi, " "));
    if (a === undefined || b === undefined) throw new Error("Give two numbers, like `percent 15 200`.");
    return `**${fmt(a)}%** of ${fmt(b)} = **${fmt((a / 100) * b)}**\n${fmt(a)} is **${fmt((a / b) * 100)}%** of ${fmt(b)}`;
  }, { aliases: ["percentage", "pct"], group: "math", usage: "percent <x> <y>", optionName: "numbers" }),
  textTool("percentchange", "Percentage change from one value to another.", (input) => {
    const [a, b] = nums(input.replace(/to|->/gi, " "));
    if (a === undefined || b === undefined || a === 0) throw new Error("Give a start and end value, like `percentchange 80 100`.");
    const change = ((b - a) / Math.abs(a)) * 100;
    return `${fmt(a)} → ${fmt(b)}: **${change >= 0 ? "+" : ""}${fmt(change, 4)}%**`;
  }, { aliases: ["pctchange"], group: "math", slashName: "change", usage: "percentchange <from> <to>", optionName: "numbers" }),
  textTool("average", "Average, median, min, max and sum of numbers.", (input) => {
    const list = nums(input);
    if (!list.length) throw new Error("Give some numbers.");
    const sorted = [...list].sort((a, b) => a - b);
    const sum = list.reduce((a, b) => a + b, 0);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
    const mean = sum / list.length;
    const sd = Math.sqrt(list.reduce((acc, value) => acc + (value - mean) ** 2, 0) / list.length);
    return [`**Count:** ${list.length}`, `**Sum:** ${fmt(sum)}`, `**Mean:** ${fmt(mean)}`, `**Median:** ${fmt(median)}`, `**Min / Max:** ${fmt(sorted[0]!)} / ${fmt(sorted[sorted.length - 1]!)}`, `**Std. deviation:** ${fmt(sd, 5)}`].join("\n");
  }, { aliases: ["mean", "median"], group: "math", usage: "average <numbers…>", optionName: "numbers" }),
  textTool("gcd", "Greatest common divisor of two or more whole numbers.", (input) => {
    const list = input.split(/[\s,]+/).filter(Boolean).map(big);
    if (list.length < 2) throw new Error("Give at least two whole numbers.");
    return `GCD = **${list.reduce(gcd)}**`;
  }, { aliases: ["hcf"], group: "math", optionName: "numbers" }),
  textTool("lcm", "Least common multiple of two or more whole numbers.", (input) => {
    const list = input.split(/[\s,]+/).filter(Boolean).map(big);
    if (list.length < 2) throw new Error("Give at least two whole numbers.");
    const result = list.reduce((a, b) => (a === 0n || b === 0n ? 0n : ((a < 0n ? -a : a) / gcd(a, b)) * (b < 0n ? -b : b)));
    return `LCM = **${result}**`;
  }, { group: "math", optionName: "numbers" }),
  textTool("isprime", "Check whether a number is prime.", (input) => {
    const n = big(input);
    return isPrime(n) ? `✅ **${n}** is prime.` : `❌ **${n}** is not prime.`;
  }, { aliases: ["prime"], group: "math", slashName: "prime", optionName: "number" }),
  textTool("factors", "Prime factorization of a whole number.", (input) => {
    let n = big(input);
    if (n < 2n) throw new Error("Give a whole number of 2 or more.");
    if (n > 10n ** 15n) throw new Error("That number is too big to factor quickly (max 10^15).");
    const out: string[] = [];
    for (let p = 2n; p * p <= n; p += p === 2n ? 1n : 2n) {
      let count = 0;
      while (n % p === 0n) { n /= p; count++; }
      if (count) out.push(count > 1 ? `${p}^${count}` : `${p}`);
    }
    if (n > 1n) out.push(`${n}`);
    return `**${input.trim()}** = ${out.join(" × ")}`;
  }, { aliases: ["factorize", "primefactors"], group: "math", optionName: "number" }),
  textTool("factorial", "n! for whole numbers up to 500.", (input) => {
    const n = Number(input);
    if (!Number.isInteger(n) || n < 0 || n > 500) throw new Error("Give a whole number from 0 to 500.");
    let result = 1n;
    for (let i = 2n; i <= BigInt(n); i++) result *= i;
    const text = result.toString();
    return `**${n}!** = ${text.length > 1800 ? `${text.slice(0, 40)}… (${text.length} digits)` : text}`;
  }, { group: "math", optionName: "number" }),
  textTool("fibonacci", "The Nth Fibonacci number (up to 1000).", (input) => {
    const n = Number(input);
    if (!Number.isInteger(n) || n < 0 || n > 1000) throw new Error("Give a whole number from 0 to 1000.");
    let [a, b] = [0n, 1n];
    for (let i = 0; i < n; i++) [a, b] = [b, a + b];
    const text = a.toString();
    return `**F(${n})** = ${text.length > 1800 ? `${text.slice(0, 40)}… (${text.length} digits)` : text}`;
  }, { aliases: ["fib"], group: "math", optionName: "n" }),
  textTool("sqrt", "Square root (and cube root) of a number.", (input) => {
    const n = num(input);
    return `√${fmt(n)} = **${n < 0 ? "not a real number" : fmt(Math.sqrt(n), 10)}**\n∛${fmt(n)} = **${fmt(Math.cbrt(n), 10)}**`;
  }, { aliases: ["root"], group: "math", optionName: "number" }),
  textTool("power", "Raise a number to a power.", (input) => {
    const [a, b] = nums(input.replace(/\^|\*\*/g, " "));
    if (a === undefined || b === undefined) throw new Error("Give a base and exponent, like `power 2 10`.");
    if (Number.isInteger(a) && Number.isInteger(b) && b >= 0 && b <= 2000 && Math.abs(a) < 1e15) {
      const text = (BigInt(a) ** BigInt(b)).toString();
      return `${fmt(a)}^${b} = **${text.length > 1800 ? `${text.slice(0, 40)}… (${text.length} digits)` : text}**`;
    }
    return `${fmt(a)}^${fmt(b)} = **${fmt(a ** b, 10)}**`;
  }, { aliases: ["pow", "exponent"], group: "math", usage: "power <base> <exponent>", optionName: "numbers" }),
  textTool("roman", "Convert between numbers and Roman numerals.", (input) => {
    const value = input.trim().toUpperCase();
    if (/^\d+$/.test(value)) {
      let n = Number(value);
      if (n < 1 || n > 3999) throw new Error("Roman numerals go from 1 to 3999.");
      let out = "";
      for (const [v, s] of ROMAN) while (n >= v) { out += s; n -= v; }
      return `**${value}** = **${out}**`;
    }
    if (!/^[MDCLXVI]+$/.test(value)) throw new Error("Give a number or a Roman numeral.");
    let total = 0;
    for (let i = 0; i < value.length; i++) {
      const cur = ROMAN.find(([, s]) => s === value[i])![0];
      const next = value[i + 1] ? ROMAN.find(([, s]) => s === value[i + 1])![0] : 0;
      total += cur < next ? -cur : cur;
    }
    return `**${value}** = **${total}**`;
  }, { aliases: ["romannumeral"], group: "math", optionName: "value" }),
  textTool("base", "Convert a number between bases (2–36).", (input) => {
    const [value, from, to] = input.split(/\s+/);
    const f = Number(from);
    const t = Number(to);
    if (!value || !(f >= 2 && f <= 36) || !(t >= 2 && t <= 36)) throw new Error("Use it like `base ff 16 2`.");
    const digits = "0123456789abcdefghijklmnopqrstuvwxyz".slice(0, f);
    const clean = value.toLowerCase().replace(/^-/, "");
    if (![...clean].every((c) => digits.includes(c))) throw new Error(`That isn't a valid base-${f} number.`);
    let n = 0n;
    for (const c of clean) n = n * BigInt(f) + BigInt(digits.indexOf(c));
    let out = n === 0n ? "0" : "";
    while (n > 0n) { out = "0123456789abcdefghijklmnopqrstuvwxyz"[Number(n % BigInt(t))] + out; n /= BigInt(t); }
    return `**${value}** (base ${f}) = **${value.startsWith("-") ? "-" : ""}${out}** (base ${t})`;
  }, { aliases: ["baseconvert", "radix"], group: "convert", usage: "base <number> <from base> <to base>", optionName: "input", optionDescription: "e.g. ff 16 2" }),
  textTool("bmi", "Body mass index from weight (kg) and height (cm).", (input) => {
    const [kg, cm] = nums(input.replace(/kg|cm/gi, " "));
    if (!kg || !cm) throw new Error("Give weight in kg and height in cm, like `bmi 70 175`.");
    const bmi = kg / (cm / 100) ** 2;
    const label = bmi < 18.5 ? "underweight" : bmi < 25 ? "healthy weight" : bmi < 30 ? "overweight" : "obese";
    return `BMI **${bmi.toFixed(1)}** (${label} range by the WHO scale). Not medical advice.`;
  }, { group: "math", usage: "bmi <kg> <cm>", optionName: "values", optionDescription: "weight in kg and height in cm" }),
  textTool("tip", "Split a bill with tip.", (input) => {
    const [bill, pct = 15, people = 1] = nums(input.replace(/%/g, " "));
    if (!bill || people < 1) throw new Error("Use it like `tip 80 18 4` (bill, tip %, people).");
    const tip = (bill * pct) / 100;
    return `Tip (${fmt(pct)}%): **${(tip).toFixed(2)}** · Total: **${(bill + tip).toFixed(2)}**${people > 1 ? ` · Each of ${people}: **${((bill + tip) / people).toFixed(2)}**` : ""}`;
  }, { aliases: ["splitbill"], group: "math", usage: "tip <bill> [tip %] [people]", optionName: "values" }),
  textTool("interest", "Compound interest: principal, yearly rate %, years.", (input) => {
    const [p, r, y, n = 12] = nums(input.replace(/%/g, " "));
    if (p === undefined || r === undefined || y === undefined) throw new Error("Use it like `interest 1000 5 10` (principal, rate %, years).");
    const total = p * (1 + r / 100 / n) ** (n * y);
    return `After **${fmt(y)}** years at **${fmt(r)}%** (compounded ${n}×/year): **${total.toFixed(2)}** (+${(total - p).toFixed(2)})`;
  }, { aliases: ["compound"], group: "math", usage: "interest <principal> <rate %> <years> [times per year]", optionName: "values" }),
  textTool("randomint", "A random whole number between two values.", (input) => {
    const [a = 1, b = 100] = nums(input || "1 100");
    const lo = Math.ceil(Math.min(a, b));
    const hi = Math.floor(Math.max(a, b));
    return `🎲 **${lo + Math.floor(Math.random() * (hi - lo + 1))}** (${lo}–${hi})`;
  }, { aliases: ["rng"], group: "math", slashName: "random", needsInput: false, usage: "randomint [min] [max]", optionName: "range" }),
  textTool("round", "Round a number to N decimals.", (input) => {
    const [n, d = 0] = nums(input);
    if (n === undefined) throw new Error("Give a number.");
    const places = Math.min(15, Math.max(0, Math.round(d)));
    return `**${n.toFixed(places)}**`;
  }, { group: "math", usage: "round <number> [decimals]", optionName: "values" }),
  textTool("hypotenuse", "Hypotenuse of a right triangle from two sides.", (input) => {
    const [a, b] = nums(input);
    if (!a || !b) throw new Error("Give two side lengths.");
    return `c = √(${fmt(a)}² + ${fmt(b)}²) = **${fmt(Math.hypot(a, b), 8)}**`;
  }, { aliases: ["pythagoras"], group: "math", optionName: "sides" }),
  textTool("circle", "Area and circumference of a circle from its radius.", (input) => {
    const r = num(input, "a radius");
    return `Radius ${fmt(r)} → area **${fmt(Math.PI * r * r, 8)}**, circumference **${fmt(2 * Math.PI * r, 8)}**`;
  }, { group: "math", optionName: "radius" }),

  // --------------------------------------------------------------- convert
  textTool("celsius", "Convert Celsius to Fahrenheit and Kelvin.", (input) => { const c = num(input); return `**${fmt(c)}°C** = **${fmt(c * 9 / 5 + 32, 5)}°F** = **${fmt(c + 273.15, 6)} K**`; }, { aliases: ["c2f", "ctof"], group: "convert", optionName: "degrees" }),
  textTool("fahrenheit", "Convert Fahrenheit to Celsius and Kelvin.", (input) => { const f = num(input); const c = (f - 32) * 5 / 9; return `**${fmt(f)}°F** = **${fmt(c, 5)}°C** = **${fmt(c + 273.15, 6)} K**`; }, { aliases: ["f2c", "ftoc"], group: "convert", optionName: "degrees" }),
  textTool("kelvin", "Convert Kelvin to Celsius and Fahrenheit.", (input) => { const k = num(input); if (k < 0) throw new Error("Kelvin can't be negative."); const c = k - 273.15; return `**${fmt(k)} K** = **${fmt(c, 6)}°C** = **${fmt(c * 9 / 5 + 32, 6)}°F**`; }, { group: "convert", optionName: "kelvin" }),
  unitConverter("length", "Convert lengths (mm, cm, m, km, in, ft, yd, mi, nmi).", LENGTH, "length", ["distance"]),
  unitConverter("weight", "Convert weights (mg, g, kg, t, oz, lb, st).", MASS, "weight", ["mass"]),
  unitConverter("volume", "Convert volumes (ml, l, tsp, tbsp, cup, pt, qt, gal…).", VOLUME, "volume"),
  unitConverter("speed", "Convert speeds (m/s, km/h, mph, knots, ft/s).", SPEED, "speed"),
  unitConverter("datasize", "Convert data sizes (b, kb, mb, gb, tb, kib, mib, gib, mbit…).", DATA, "data", ["bytes", "filesize"]),
  unitConverter("timeconvert", "Convert time units (ms, s, min, h, d, week, month, year).", TIME, "time", ["timeunits"]),
  unitConverter("area", "Convert areas (m2, km2, ha, acre, ft2, mi2…).", AREA, "area"),
  textTool("unix", "Convert a Unix timestamp to a date, or a date to Unix.", (input) => {
    const value = input.trim();
    if (/^\d{9,13}$/.test(value)) {
      const ms = value.length > 11 ? Number(value) : Number(value) * 1000;
      const date = new Date(ms);
      return `**${value}** = ${date.toUTCString()}\n<t:${Math.floor(ms / 1000)}:F> (<t:${Math.floor(ms / 1000)}:R>)`;
    }
    const date = value.toLowerCase() === "now" ? new Date() : new Date(value);
    if (Number.isNaN(date.getTime())) throw new Error("Give a Unix timestamp or a date like 2026-12-31 18:00.");
    return `**${date.toISOString()}** = Unix **${Math.floor(date.getTime() / 1000)}**`;
  }, { aliases: ["epoch", "unixtime"], group: "convert", needsInput: false, optionName: "value", optionDescription: "Unix seconds, a date, or now" }),
  textTool("timein", "Current time in a timezone (IANA name, e.g. Europe/Berlin).", (input) => {
    const zone = input.trim() || "UTC";
    try {
      const now = new Date();
      const text = new Intl.DateTimeFormat("en-GB", { timeZone: zone, dateStyle: "full", timeStyle: "long" }).format(now);
      return `🕒 **${zone}**: ${text}`;
    } catch {
      throw new Error("Unknown timezone. Use an IANA name like `America/New_York` or `Asia/Tokyo`.");
    }
  }, { aliases: ["time", "tz", "worldtime"], group: "convert", needsInput: false, optionName: "timezone", optionDescription: "IANA timezone, e.g. Europe/Berlin" }),
  textTool("daysuntil", "Days until (or since) a date.", (input) => {
    const target = new Date(input.trim());
    if (Number.isNaN(target.getTime())) throw new Error("Give a date like 2026-12-25.");
    const days = Math.ceil((target.getTime() - Date.now()) / 86_400_000);
    return days >= 0 ? `**${days}** day${days === 1 ? "" : "s"} until ${target.toDateString()} (<t:${Math.floor(target.getTime() / 1000)}:R>)` : `${target.toDateString()} was **${-days}** day${days === -1 ? "" : "s"} ago`;
  }, { aliases: ["countdown", "until"], group: "convert", optionName: "date" }),
  textTool("age", "Exact age from a birth date.", (input) => {
    const born = new Date(input.trim());
    if (Number.isNaN(born.getTime()) || born.getTime() > Date.now()) throw new Error("Give a past date like 2000-05-17.");
    const now = new Date();
    let years = now.getFullYear() - born.getFullYear();
    if (now.getMonth() < born.getMonth() || (now.getMonth() === born.getMonth() && now.getDate() < born.getDate())) years--;
    const days = Math.floor((now.getTime() - born.getTime()) / 86_400_000);
    return `**${years}** years old (${days.toLocaleString("en-US")} days)`;
  }, { group: "convert", slashName: "age", optionName: "birthdate", optionDescription: "e.g. 2000-05-17" }),
  textTool("color", "Show a color in HEX, RGB and HSL.", (input) => {
    let hex = input.trim().replace(/^#/, "");
    const rgbMatch = input.match(/(\d{1,3})\D+(\d{1,3})\D+(\d{1,3})/);
    if (rgbMatch && !/^[0-9a-f]{6}$/i.test(hex)) hex = rgbMatch.slice(1, 4).map((v) => Math.min(255, Number(v)).toString(16).padStart(2, "0")).join("");
    if (/^[0-9a-f]{3}$/i.test(hex)) hex = [...hex].map((c) => c + c).join("");
    if (!/^[0-9a-f]{6}$/i.test(hex)) throw new Error("Give a hex color like #3B82F6 or RGB like 59 130 246.");
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
    const [rn, gn, bn] = [r / 255, g / 255, b / 255];
    const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), l = (max + min) / 2;
    let h = 0, s = 0;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      h = max === rn ? (gn - bn) / d + (gn < bn ? 6 : 0) : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
      h *= 60;
    }
    return `**#${hex.toUpperCase()}** · rgb(${r}, ${g}, ${b}) · hsl(${Math.round(h)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%) · decimal ${parseInt(hex, 16)}`;
  }, { aliases: ["colour", "hex"], group: "convert", optionName: "color", optionDescription: "#RRGGBB or R G B" }),
  textTool("snowflake", "When a Discord ID (snowflake) was created.", (input) => {
    const id = input.trim().match(/\d{17,20}/)?.[0];
    if (!id) throw new Error("Give a Discord ID.");
    const ms = Number((BigInt(id) >> 22n) + 1420070400000n);
    return `\`${id}\` was created <t:${Math.floor(ms / 1000)}:F> (<t:${Math.floor(ms / 1000)}:R>)`;
  }, { aliases: ["idtime", "snowflakeinfo"], group: "convert", optionName: "id" }),
];

export default mathTools;

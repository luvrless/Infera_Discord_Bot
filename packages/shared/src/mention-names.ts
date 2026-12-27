/**
 * Readable user mentions. Discord only sends a user's name along when a message
 * is allowed to ping them. A mention inside an embed, or one that must not ping,
 * shows as "@unknown-user" or a raw <@id> to everyone whose app hasn't loaded
 * that user. Those mentions are replaced with the name, linked to the profile.
 * Mentions that really ping are left alone.
 */

type Json = Record<string, unknown>;
type Mode = "link" | "name";
const MENTION = /<@!?(\d{17,20})>/g;
const MAX_LOOKUPS = 100;

interface AllowedMentions {
  parse?: string[];
  users?: string[];
}

/** One text of a message, with how to write it back and how long it may get. */
interface Slot {
  text: string;
  write: (text: string) => void;
  limit: number;
  kind: "content" | "panel" | "embed" | "label";
}

function slotsOf(message: Json): Slot[] {
  const slots: Slot[] = [];
  const add = (target: Json, key: string, limit: number, kind: Slot["kind"]) => {
    const text = target[key];
    if (typeof text === "string") slots.push({ text, limit, kind, write: (value) => void (target[key] = value) });
  };
  add(message, "content", 2000, "content");
  const walk = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const component of list as Json[]) {
      if (component?.type === 10) add(component, "content", 4000, "panel");
      walk(component?.components);
    }
  };
  walk(message.components);
  for (const embed of Array.isArray(message.embeds) ? (message.embeds as Json[]) : []) {
    if (!embed) continue;
    // Titles, authors, footers and field names never show mentions or links.
    add(embed, "title", 256, "label");
    add(embed, "description", 4096, "embed");
    if (embed.author) add(embed.author as Json, "name", 256, "label");
    if (embed.footer) add(embed.footer as Json, "text", 2048, "label");
    for (const field of Array.isArray(embed.fields) ? (embed.fields as Json[]) : []) {
      add(field, "name", 256, "label");
      add(field, "value", 1024, "embed");
    }
  }
  return slots;
}

const idsIn = (text: string) => [...text.matchAll(MENTION)].map((match) => match[1]!);

function pings(message: Json, id: string): boolean {
  const allowed = message.allowed_mentions as AllowedMentions | null | undefined;
  if (!allowed) return true;
  return Boolean(allowed.parse?.includes("users") || allowed.users?.includes(id));
}

/** Users Discord will send along, because the visible text really mentions them. */
function resolvedIds(message: Json, slots: Slot[]): Set<string> {
  return new Set(slots.filter((slot) => slot.kind === "content" || slot.kind === "panel").flatMap((slot) => idsIn(slot.text)).filter((id) => pings(message, id)));
}

function format(name: string, id: string, kind: Slot["kind"], mode: Mode): string {
  // Never let a name ping everyone or break the link.
  const clean = name.replace(/[\r\n]+/g, " ").replace(/:\/\//g, ":").replace(/^(everyone|here)\b/i, "\u200b$1").slice(0, 32) || "user";
  if (kind === "label") return `@${clean}`;
  const text = `@${clean.replace(/([\\_*~`|[\]()<>#])/g, "\\$1")}`;
  if (mode === "name") return text;
  const url = `https://discord.com/users/${id}`;
  return `[${text}](${kind === "content" ? `<${url}>` : url})`;
}

function fits(slots: Slot[], texts: string[]): boolean {
  const total = (kinds: Array<Slot["kind"]>) => slots.reduce((sum, slot, index) => sum + (kinds.includes(slot.kind) ? texts[index]!.length : 0), 0);
  return texts.every((text, index) => text.length <= slots[index]!.limit) && total(["panel"]) <= 4000 && total(["embed", "label"]) <= 6000;
}

/** Returns the message with readable names, or the same object when nothing needs to change. */
export async function nameMentions<T>(message: T, lookup: (ids: string[]) => Promise<Map<string, string>>): Promise<T> {
  if (!message || typeof message !== "object" || Array.isArray(message)) return message;
  // Work on a copy of the text parts: callers may reuse their objects.
  const source = message as unknown as Json;
  if (!JSON.stringify([source.content, source.embeds, source.components] as unknown[])?.includes("<@")) return message;
  const copy: Json = { ...source };
  if (source.embeds) copy.embeds = JSON.parse(JSON.stringify(source.embeds)) as unknown;
  if (source.components) copy.components = JSON.parse(JSON.stringify(source.components)) as unknown;

  const slots = slotsOf(copy);
  const resolved = resolvedIds(copy, slots);
  const needs = (slot: Slot, id: string) => slot.kind === "label" || !resolved.has(id);
  const wanted = [...new Set(slots.flatMap((slot) => idsIn(slot.text).filter((id) => needs(slot, id))))].slice(0, MAX_LOOKUPS);
  if (!wanted.length) return message;
  const names = await lookup(wanted);
  if (!names.size) return message;

  for (const mode of ["link", "name"] as const) {
    const texts = slots.map((slot) => slot.text.replace(MENTION, (raw, id: string) => (needs(slot, id) && names.has(id) ? format(names.get(id)!, id, slot.kind, mode) : raw)));
    if (!fits(slots, texts)) continue;
    slots.forEach((slot, index) => slot.write(texts[index]!));
    return copy as unknown as T;
  }
  return message;
}

/**
 * Turns "find one user's name" into a cached lookup for many. It never holds a
 * message back for long: names that aren't there in time stay normal mentions.
 */
export function nameLookup(find: (id: string) => Promise<string | null>, waitMs = 1_200): (ids: string[]) => Promise<Map<string, string>> {
  const cache = new Map<string, { name: string; until: number }>();
  return async (ids) => {
    const names = new Map<string, string>();
    const missing: string[] = [];
    for (const id of ids) {
      const hit = cache.get(id);
      if (hit && hit.until > Date.now()) names.set(id, hit.name);
      else missing.push(id);
    }
    if (!missing.length) return names;
    const all = Promise.all(
      missing.map(async (id) => {
        const name = await find(id).catch(() => null);
        if (!name) return;
        if (cache.size > 10_000) cache.clear();
        cache.set(id, { name, until: Date.now() + 30 * 60_000 });
        names.set(id, name);
      }),
    );
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([all, new Promise<void>((resolve) => (timer = setTimeout(resolve, waitMs)))]);
    clearTimeout(timer);
    // A copy: late answers only go to the cache.
    return new Map(names);
  };
}

const MESSAGE_ROUTE = /^\/(channels\/\d+\/messages(\/\d+)?$|webhooks\/|interactions\/\d+\/[^/]+\/callback)/;

/** Apply it to everything a Discord REST client sends. */
export function installMentionNames(rest: object, lookup: (ids: string[]) => Promise<Map<string, string>>): void {
  const client = rest as { request(options: { fullRoute: string; method: string; body?: unknown }): Promise<unknown> };
  const original = client.request.bind(client);
  client.request = async (options) => {
    if (!options.body || !/^(POST|PATCH)$/i.test(options.method) || !MESSAGE_ROUTE.test(options.fullRoute)) return original(options);
    let body = options.body;
    try {
      const callback = body as { type?: unknown; data?: unknown };
      // Interaction answers carry the message in `data`: 4 = reply, 7 = update.
      if (options.fullRoute.startsWith("/interactions/")) {
        if (callback.data && (callback.type === 4 || callback.type === 7)) body = { ...callback, data: await nameMentions(callback.data, lookup) };
      } else body = await nameMentions(body, lookup);
    } catch {
      body = options.body;
    }
    return original({ ...options, body });
  };
}

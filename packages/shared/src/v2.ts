/**
 * Discord "Components V2" panels. Converts classic embed messages into V2
 * layout (container with accent color, sections, text, separators, media
 * gallery) so INFERA's own messages look like panels instead of embeds.
 *
 * Pure JSON in, JSON out. Returns null when a message can't be expressed as
 * V2 (callers then send the original embed version).
 */

export const IS_COMPONENTS_V2 = 1 << 15;
const EPHEMERAL = 1 << 6;
const MAX_TEXT = 4000;
const MAX_COMPONENTS = 40;

interface EmbedLike {
  title?: string;
  url?: string;
  description?: string;
  color?: number;
  author?: { name?: string; url?: string; icon_url?: string };
  fields?: Array<{ name: string; value: string; inline?: boolean }>;
  thumbnail?: { url?: string };
  image?: { url?: string };
  footer?: { text?: string };
  timestamp?: string | number | Date;
}

type Json = Record<string, unknown>;
const toJson = <T>(value: unknown): T => (value && typeof (value as { toJSON?: () => unknown }).toJSON === "function" ? ((value as { toJSON: () => unknown }).toJSON() as T) : (value as T));

function countComponents(list: Json[]): number {
  let total = 0;
  for (const component of list) {
    total += 1;
    if (Array.isArray(component.components)) total += countComponents(component.components as Json[]);
    if (component.accessory) total += 1;
  }
  return total;
}

function embedToContainer(embed: EmbedLike, budget: { left: number }): Json[] {
  const take = (text: string) => {
    const out = text.slice(0, Math.max(0, budget.left));
    budget.left -= out.length;
    return out;
  };
  const parts: Json[] = [];
  const head: string[] = [];
  if (embed.author?.name) head.push(`-# ${embed.author.url ? `[${embed.author.name}](${embed.author.url})` : embed.author.name}`);
  if (embed.title) head.push(`### ${embed.url ? `[${embed.title}](${embed.url})` : embed.title}`);
  if (embed.description) head.push(embed.description);
  const headText = take(head.join("\n"));
  const thumb = embed.thumbnail?.url;
  if (headText) {
    if (thumb) parts.push({ type: 9, components: [{ type: 10, content: headText }], accessory: { type: 11, media: { url: thumb } } });
    else parts.push({ type: 10, content: headText });
  } else if (thumb) {
    parts.push({ type: 12, items: [{ media: { url: thumb } }] });
  }

  const fields = embed.fields ?? [];
  if (fields.length) {
    if (parts.length) parts.push({ type: 14, divider: true, spacing: 1 });
    const blocks: string[] = [];
    let inline: string[] = [];
    const flush = () => {
      if (inline.length) blocks.push(inline.join("\n"));
      inline = [];
    };
    for (const field of fields) {
      const value = field.value?.trim() || "—";
      if (field.inline && !value.includes("\n") && value.length <= 60) inline.push(`**${field.name}:** ${value}`);
      else {
        flush();
        blocks.push(`**${field.name}**\n${value}`);
      }
    }
    flush();
    const text = take(blocks.join("\n\n"));
    if (text) parts.push({ type: 10, content: text });
  }

  if (embed.image?.url) parts.push({ type: 12, items: [{ media: { url: embed.image.url } }] });

  const footer: string[] = [];
  if (embed.footer?.text) footer.push(embed.footer.text);
  if (embed.timestamp) {
    const time = new Date(embed.timestamp).getTime();
    if (Number.isFinite(time)) footer.push(`<t:${Math.floor(time / 1000)}:f>`);
  }
  if (footer.length) {
    const text = take(`-# ${footer.join(" · ")}`);
    if (text.length > 3) parts.push({ type: 10, content: text });
  }
  if (!parts.length) parts.push({ type: 10, content: take("​") || "​" });
  return parts;
}

export interface V2Input {
  content?: string | null;
  embeds?: unknown[] | null;
  components?: unknown[] | null;
  files?: unknown[] | null;
  flags?: number | null;
}

/**
 * Convert `{ content, embeds, components }` to a V2 body
 * `{ flags, components }`. Other keys (allowed_mentions, files...) are kept by
 * the caller. Returns null when conversion isn't possible or not needed.
 */
export function toComponentsV2(input: V2Input): { flags: number; components: Json[] } | null {
  const embeds = (input.embeds ?? []).map((embed) => toJson<EmbedLike>(embed)).filter(Boolean);
  if (!embeds.length) return null;
  // Uploaded files must be shown by a component; only convert when every file is an image used by an embed.
  const referenced = new Set(embeds.flatMap((embed) => [embed.image?.url, embed.thumbnail?.url]).filter((url): url is string => Boolean(url?.startsWith("attachment://"))).map((url) => url.slice(13)));
  for (const file of input.files ?? []) {
    const name = (file as { name?: string })?.name ?? (file as { data?: { name?: string } })?.data?.name;
    if (!name || !referenced.has(name)) return null;
  }

  const budget = { left: MAX_TEXT };
  const out: Json[] = [];
  if (input.content?.trim()) {
    const text = input.content.slice(0, Math.min(2000, budget.left));
    budget.left -= text.length;
    out.push({ type: 10, content: text });
  }
  const rows = (input.components ?? []).map((row) => toJson<Json>(row)).filter((row) => row && row.type === 1);
  embeds.slice(0, 10).forEach((embed, index) => {
    const inner = embedToContainer(embed, budget);
    // Buttons and menus live inside the last panel.
    if (index === Math.min(embeds.length, 10) - 1 && rows.length) inner.push({ type: 14, divider: false, spacing: 1 }, ...rows);
    out.push({ type: 17, ...(typeof embed.color === "number" ? { accent_color: embed.color } : {}), components: inner });
  });
  if (countComponents(out) > MAX_COMPONENTS) return null;
  return { flags: IS_COMPONENTS_V2 | ((input.flags ?? 0) & EPHEMERAL), components: out };
}

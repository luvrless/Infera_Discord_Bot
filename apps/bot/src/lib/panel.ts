import { toComponentsV2 } from "@infera/shared";

type Body = Record<string, unknown>;

/**
 * Send INFERA's own messages as Components V2 panels. Falls back to the
 * classic embed body if Discord rejects the panel (nothing is ever lost).
 * `editing` clears old text/embeds when an existing message becomes a panel.
 */
export async function asPanel<T>(send: (body: never) => Promise<T>, body: Body, editing = false): Promise<T> {
  const converted = toComponentsV2({
    content: body.content as string | undefined,
    embeds: body.embeds as unknown[] | undefined,
    components: body.components as unknown[] | undefined,
    files: body.files as unknown[] | undefined,
    flags: typeof body.flags === "number" ? body.flags : 0,
  });
  if (!converted) return send(body as never);
  const { content: _c, embeds: _e, components: _x, flags: _f, ...rest } = body;
  try {
    return await send({ ...rest, ...(editing ? { content: "", embeds: [] } : {}), components: converted.components, flags: converted.flags } as never);
  } catch {
    return send(body as never);
  }
}

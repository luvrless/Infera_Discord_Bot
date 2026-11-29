import { createHmac } from "node:crypto";
import {
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import { loadEnv } from "@infera/shared";
import type { InferaClient } from "../client";

interface ActionParam {
  key: string;
  label: string;
  type: "text" | "textarea" | "number" | "boolean" | "snowflake" | "select" | "url";
  required?: boolean;
  placeholder?: string;
  options?: Array<{ value: string; label: string }>;
}
interface ActionDef {
  id: string;
  group: "moderation" | "normal" | "exclusive";
  scope: "server" | "member" | "user" | "channel" | "platform";
  label: string;
  description: string;
  danger: 0 | 1 | 2;
  params: ActionParam[];
}

const env = loadEnv();
const base = `${env.API_PUBLIC_URL.replace(/\/$/, "")}${env.API_BASE_PATH}`;
const apiPath = (path: string) => `${new URL(base).pathname.replace(/\/$/, "")}/internal/operator${path}`;
const ID = "opx";

/** Signed call to the API's internal operator routes (same actions as the website). */
async function internal<T>(method: "GET" | "POST", path: string, actorId: string, body?: Record<string, unknown>): Promise<T> {
  const fullPath = apiPath(path);
  const payload = method === "GET" ? "" : JSON.stringify({ ...body, actorId });
  const ts = String(Date.now());
  const sig = createHmac("sha256", env.WEBHOOK_SIGNING_SECRET).update(`${ts}.${method}.${fullPath}.${payload}`).digest("hex");
  const origins = [...new Set([new URL(base).origin, "https://api.infera.wtf"])];
  let response: Response | null = null;
  let lastError: unknown = null;
  for (const origin of origins) {
    try {
      response = await fetch(`${origin}${fullPath}`, {
        method,
        headers: { "x-infera-ts": ts, "x-infera-sig": sig, ...(method === "GET" ? { "x-infera-actor": actorId } : { "content-type": "application/json" }) },
        body: method === "GET" ? undefined : payload,
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status !== 404 || origin === origins[origins.length - 1]) break;
    } catch (error) {
      lastError = error;
      response = null;
    }
  }
  if (!response) throw new Error(lastError instanceof Error ? `Couldn't reach the API: ${lastError.message}` : "Couldn't reach the API.");
  const data = (await response.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
  if (!response.ok) throw new Error(data?.error?.message ?? `The API answered ${response.status}`);
  return data as T;
}

let catalog: { at: number; actions: ActionDef[] } | null = null;
async function actions(actorId: string): Promise<ActionDef[]> {
  if (catalog && Date.now() - catalog.at < 10 * 60_000) return catalog.actions;
  const data = await internal<{ actions: ActionDef[] }>("GET", "/actions", actorId);
  catalog = { at: Date.now(), actions: data.actions };
  return data.actions;
}

const GROUP_LABEL = { moderation: "Moderation", normal: "Normal", exclusive: "Exclusive" } as const;
const SCOPE_LABEL = { server: "Servers", member: "Members", user: "Users", channel: "Channels", platform: "Platform" } as const;

/** Category pages of at most 25 actions (Discord's select limit). */
function categories(list: ActionDef[]) {
  const buckets = new Map<string, ActionDef[]>();
  for (const action of list) {
    const key = `${action.group}.${action.scope}`;
    buckets.set(key, [...(buckets.get(key) ?? []), action]);
  }
  const out: Array<{ key: string; label: string; actions: ActionDef[] }> = [];
  for (const [key, items] of buckets) {
    const [group, scope] = key.split(".") as [ActionDef["group"], ActionDef["scope"]];
    const pages = Math.ceil(items.length / 25);
    for (let page = 0; page < pages; page++) {
      out.push({ key: `${key}.${page}`, label: `${GROUP_LABEL[group]} · ${SCOPE_LABEL[scope]}${pages > 1 ? ` (${page + 1}/${pages})` : ""}`, actions: items.slice(page * 25, page * 25 + 25) });
    }
  }
  return out;
}

function categoryMenu(list: ActionDef[], selected?: string) {
  return {
    type: 1,
    components: [
      new StringSelectMenuBuilder()
        .setCustomId(`${ID}:cat`)
        .setPlaceholder(`Choose a category (${list.length} actions)`)
        .addOptions(categories(list).map((cat) => new StringSelectMenuOptionBuilder().setLabel(cat.label).setValue(cat.key).setDescription(`${cat.actions.length} actions`).setDefault(cat.key === selected)))
        .toJSON(),
    ],
  };
}

/** "All actions" button: the full operator catalog, private to you. */
export async function openAllActions(interaction: ButtonInteraction) {
  await interaction.deferReply({ ephemeral: true });
  const list = await actions(interaction.user.id);
  await interaction.editReply({
    content: `**All operator actions** (${list.length}) · the same actions as the website panel. Pick a category, then an action.`,
    components: [categoryMenu(list)] as never,
  });
}

export async function onActionSelect(interaction: StringSelectMenuInteraction) {
  const list = await actions(interaction.user.id);
  if (interaction.customId === `${ID}:cat`) {
    const cat = categories(list).find((entry) => entry.key === interaction.values[0]);
    if (!cat) return interaction.update({ content: "That category is gone. Open All actions again.", components: [] });
    const menu = new StringSelectMenuBuilder()
      .setCustomId(`${ID}:act`)
      .setPlaceholder("Choose an action")
      .addOptions(
        cat.actions.map((action) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(`${action.danger === 2 ? "⚠️ " : action.danger === 1 ? "• " : ""}${action.label}`.slice(0, 100))
            .setValue(action.id)
            .setDescription(action.description.slice(0, 100)),
        ),
      );
    return interaction.update({ content: `**${cat.label}** · ${cat.actions.length} actions. ⚠️ = needs typed confirmation.`, components: [categoryMenu(list, cat.key), { type: 1, components: [menu.toJSON()] }] as never });
  }
  // `${ID}:act`
  const action = list.find((entry) => entry.id === interaction.values[0]);
  if (!action) return interaction.reply({ content: "Unknown action.", ephemeral: true });
  if (!action.params.length && action.danger === 0) return runAction(interaction, action, {}, undefined);
  return interaction.showModal(actionModal(action));
}

function actionModal(action: ActionDef) {
  const modal = new ModalBuilder().setCustomId(`${ID}:m:run:${action.id}`).setTitle(action.label.slice(0, 45));
  for (const param of action.params.slice(0, 4)) {
    const label = new LabelBuilder().setLabel(param.label.slice(0, 45));
    if (param.placeholder) label.setDescription(param.placeholder.slice(0, 100));
    const choices = param.type === "boolean" ? [{ value: "true", label: "Yes" }, { value: "false", label: "No" }] : param.type === "select" ? param.options ?? [] : [];
    if (choices.length && choices.length <= 25) {
      label.setStringSelectMenuComponent(
        new StringSelectMenuBuilder()
          .setCustomId(param.key)
          .setRequired(Boolean(param.required))
          .setMinValues(param.required ? 1 : 0)
          .setMaxValues(1)
          .addOptions(choices.map((choice) => new StringSelectMenuOptionBuilder().setLabel(choice.label.slice(0, 100)).setValue(choice.value))),
      );
    } else {
      label.setTextInputComponent(
        new TextInputBuilder()
          .setCustomId(param.key)
          .setStyle(param.type === "textarea" ? TextInputStyle.Paragraph : TextInputStyle.Short)
          .setRequired(Boolean(param.required))
          .setMaxLength(param.type === "snowflake" ? 20 : param.type === "textarea" ? 4000 : 1000),
      );
    }
    modal.addLabelComponents(label);
  }
  if (action.danger >= 1) {
    modal.addLabelComponents(
      new LabelBuilder()
        .setLabel(action.danger === 2 ? `Type ${action.id} to confirm`.slice(0, 45) : "Type yes to confirm")
        .setTextInputComponent(new TextInputBuilder().setCustomId("__confirm").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(100)),
    );
  }
  return modal;
}

export async function onActionModal(interaction: ModalSubmitInteraction, actionId: string) {
  const list = await actions(interaction.user.id);
  const action = list.find((entry) => entry.id === actionId);
  if (!action) return interaction.reply({ content: "Unknown action.", ephemeral: true });
  const params: Record<string, unknown> = {};
  for (const param of action.params) {
    let raw = "";
    try {
      raw = param.type === "boolean" || (param.type === "select" && (param.options?.length ?? 0) <= 25) ? interaction.fields.getStringSelectValues(param.key)[0] ?? "" : interaction.fields.getTextInputValue(param.key);
    } catch {
      raw = "";
    }
    if (raw === "") continue;
    params[param.key] = param.type === "number" ? Number(raw) : param.type === "boolean" ? raw === "true" : raw.trim();
  }
  let confirm: string | undefined;
  if (action.danger >= 1) {
    confirm = interaction.fields.getTextInputValue("__confirm").trim();
    if (action.danger === 1 && confirm.toLowerCase() !== "yes") return interaction.reply({ content: "Not confirmed. Type yes to run it.", ephemeral: true });
  }
  return runAction(interaction, action, params, confirm);
}

async function runAction(interaction: ModalSubmitInteraction | StringSelectMenuInteraction, action: ActionDef, params: Record<string, unknown>, confirm: string | undefined) {
  await interaction.deferReply({ ephemeral: true });
  try {
    const result = await internal<{ message: string; data?: unknown }>("POST", `/actions/${encodeURIComponent(action.id)}`, interaction.user.id, { params, ...(confirm ? { confirm } : {}) });
    const data = result.data === undefined ? "" : `\n\`\`\`json\n${JSON.stringify(result.data, null, 1).slice(0, 1500)}\n\`\`\``;
    await interaction.editReply({ content: `✅ **${action.label}**\n${result.message}${data}`.slice(0, 2000) });
  } catch (error) {
    await interaction.editReply({ content: `❌ **${action.label}** failed: ${error instanceof Error ? error.message : "unknown error"}` });
  }
}

export type { InferaClient };

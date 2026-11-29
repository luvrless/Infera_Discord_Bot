import { ErrorCode, InferaError } from "@infera/shared";
import type { DiscordApi, DiscordAutoModRule } from "./discord-api";

/**
 * INFERA on top of Discord's native AutoMod. Every section below is one real
 * AutoMod rule in the server (named "INFERA · …"). Discord enforces it: messages
 * are blocked before anyone sees them, members can get timed out, alerts go to a
 * channel. INFERA only creates, edits and deletes those rules.
 */

export const AUTOMOD_SECTIONS = ["words", "links", "invites", "presets", "spam", "mentions", "names"] as const;
export type AutomodSection = (typeof AUTOMOD_SECTIONS)[number];

const TRIGGER = { keyword: 1, spam: 3, preset: 4, mention: 5, profile: 6 } as const;
const ACTION = { block: 1, alert: 2, timeout: 3, blockInteraction: 4 } as const;

const NAMES: Record<AutomodSection, string> = {
  words: "INFERA · Blocked words",
  links: "INFERA · Anti-link",
  invites: "INFERA · Anti-invite",
  presets: "INFERA · Discord word filters",
  spam: "INFERA · Spam filter",
  mentions: "INFERA · Mention spam",
  names: "INFERA · Name filter",
};

const LINK_KEYWORDS = ["*http://*", "*https://*", "*www.*"];
const INVITE_KEYWORDS = ["*discord.gg/*", "*discord.com/invite/*", "*discordapp.com/invite/*", "*dsc.gg/*", "*discord.me/*", "*discord.io/*"];

export interface AutomodSectionConfig {
  enabled: boolean;
  exemptRoles: string[];
  exemptChannels: string[];
  block: boolean;
  blockMessage: string;
  alertChannelId: string | null;
  timeoutSeconds: number;
  keywords: string[];
  regex: string[];
  allow: string[];
  presets: { profanity: boolean; sexual: boolean; slurs: boolean };
  mentionLimit: number;
  raidProtection: boolean;
}

export interface AutomodOverview {
  sections: Record<AutomodSection, AutomodSectionConfig & { ruleId: string | null }>;
  otherRules: Array<{ id: string; name: string; enabled: boolean; trigger: string }>;
  keywordRules: number;
}

const TRIGGER_LABEL: Record<number, string> = { 1: "Keywords", 3: "Spam", 4: "Word presets", 5: "Mention spam", 6: "Member profile" };

function defaults(section: AutomodSection): AutomodSectionConfig {
  return {
    enabled: false,
    exemptRoles: [],
    exemptChannels: [],
    block: true,
    blockMessage: "",
    alertChannelId: null,
    timeoutSeconds: 0,
    keywords: [],
    regex: [],
    allow: [],
    presets: { profanity: true, sexual: true, slurs: true },
    mentionLimit: 6,
    raidProtection: section === "mentions",
  };
}

const SNOWFLAKE = /^\d{17,20}$/;
const ids = (value: unknown, max: number) => (Array.isArray(value) ? [...new Set(value.filter((entry): entry is string => typeof entry === "string" && SNOWFLAKE.test(entry)))].slice(0, max) : []);
const words = (value: unknown, max: number, len: number) =>
  Array.isArray(value)
    ? [...new Set(value.map((entry) => String(entry ?? "").trim()).filter(Boolean))].map((entry) => entry.slice(0, len)).slice(0, max)
    : [];

function fromRule(section: AutomodSection, rule: DiscordAutoModRule): AutomodSectionConfig {
  const base = defaults(section);
  const meta = rule.trigger_metadata ?? {};
  const block = rule.actions.find((action) => action.type === ACTION.block || action.type === ACTION.blockInteraction);
  const alert = rule.actions.find((action) => action.type === ACTION.alert);
  const timeout = rule.actions.find((action) => action.type === ACTION.timeout);
  const keywords = meta.keyword_filter ?? [];
  return {
    ...base,
    enabled: rule.enabled,
    exemptRoles: rule.exempt_roles ?? [],
    exemptChannels: rule.exempt_channels ?? [],
    block: Boolean(block),
    blockMessage: block?.metadata?.custom_message ?? "",
    alertChannelId: alert?.metadata?.channel_id ?? null,
    timeoutSeconds: timeout?.metadata?.duration_seconds ?? 0,
    // Built-in link/invite patterns aren't shown as user keywords.
    keywords: section === "links" || section === "invites" ? [] : keywords,
    regex: meta.regex_patterns ?? [],
    allow: meta.allow_list ?? [],
    presets: { profanity: (meta.presets ?? []).includes(1), sexual: (meta.presets ?? []).includes(2), slurs: (meta.presets ?? []).includes(3) },
    mentionLimit: meta.mention_total_limit ?? base.mentionLimit,
    raidProtection: meta.mention_raid_protection_enabled ?? base.raidProtection,
  };
}

function clean(section: AutomodSection, input: Partial<AutomodSectionConfig>): AutomodSectionConfig {
  const base = defaults(section);
  const out: AutomodSectionConfig = {
    enabled: input.enabled === true,
    exemptRoles: ids(input.exemptRoles, 20),
    exemptChannels: ids(input.exemptChannels, 50),
    block: input.block !== false,
    blockMessage: typeof input.blockMessage === "string" ? input.blockMessage.trim().slice(0, 150) : "",
    alertChannelId: typeof input.alertChannelId === "string" && SNOWFLAKE.test(input.alertChannelId) ? input.alertChannelId : null,
    timeoutSeconds: Math.max(0, Math.min(2_419_200, Math.round(Number(input.timeoutSeconds) || 0))),
    keywords: words(input.keywords, 1000, 60),
    regex: words(input.regex, 10, 260),
    allow: words(input.allow, section === "presets" ? 1000 : 100, 60),
    presets: {
      profanity: input.presets?.profanity !== false,
      sexual: input.presets?.sexual !== false,
      slurs: input.presets?.slurs !== false,
    },
    mentionLimit: Math.max(1, Math.min(50, Math.round(Number(input.mentionLimit) || base.mentionLimit))),
    raidProtection: input.raidProtection === true,
  };
  // Discord only allows timeouts on keyword and mention rules, and only blocking/alerts on the others.
  if (section === "spam" || section === "presets" || section === "names") out.timeoutSeconds = 0;
  if (out.enabled) {
    if (!out.block && !out.alertChannelId && !out.timeoutSeconds) throw new InferaError("Choose at least one action: block, alert or timeout.", { code: ErrorCode.VALIDATION_ERROR });
    if (section === "words" && !out.keywords.length && !out.regex.length) throw new InferaError("Add at least one word or pattern to block.", { code: ErrorCode.VALIDATION_ERROR });
    if (section === "names" && !out.keywords.length) throw new InferaError("Add at least one word for the name filter.", { code: ErrorCode.VALIDATION_ERROR });
    if (section === "presets" && !out.presets.profanity && !out.presets.sexual && !out.presets.slurs) throw new InferaError("Pick at least one Discord word list.", { code: ErrorCode.VALIDATION_ERROR });
  }
  return out;
}

function ruleBody(section: AutomodSection, config: AutomodSectionConfig): Record<string, unknown> {
  const actions: Array<Record<string, unknown>> = [];
  if (section === "names") {
    if (config.block) actions.push({ type: ACTION.blockInteraction });
  } else if (config.block) {
    actions.push({ type: ACTION.block, metadata: config.blockMessage ? { custom_message: config.blockMessage } : {} });
  }
  if (config.alertChannelId) actions.push({ type: ACTION.alert, metadata: { channel_id: config.alertChannelId } });
  if (config.timeoutSeconds > 0) actions.push({ type: ACTION.timeout, metadata: { duration_seconds: config.timeoutSeconds } });

  let trigger_type: number = TRIGGER.keyword;
  let trigger_metadata: Record<string, unknown> = {};
  let event_type = 1;
  switch (section) {
    case "words":
      trigger_metadata = { keyword_filter: config.keywords, regex_patterns: config.regex, allow_list: config.allow };
      break;
    case "links":
      trigger_metadata = { keyword_filter: LINK_KEYWORDS, allow_list: config.allow.map((domain) => (domain.includes("*") ? domain : `*${domain}*`)) };
      break;
    case "invites":
      trigger_metadata = { keyword_filter: INVITE_KEYWORDS, allow_list: config.allow.map((code) => (code.includes("*") ? code : `*${code}*`)) };
      break;
    case "presets":
      trigger_type = TRIGGER.preset;
      trigger_metadata = {
        presets: [config.presets.profanity ? 1 : 0, config.presets.sexual ? 2 : 0, config.presets.slurs ? 3 : 0].filter(Boolean),
        allow_list: config.allow,
      };
      break;
    case "spam":
      trigger_type = TRIGGER.spam;
      break;
    case "mentions":
      trigger_type = TRIGGER.mention;
      trigger_metadata = { mention_total_limit: config.mentionLimit, mention_raid_protection_enabled: config.raidProtection };
      break;
    case "names":
      trigger_type = TRIGGER.profile;
      event_type = 2;
      trigger_metadata = { keyword_filter: config.keywords, regex_patterns: config.regex, allow_list: config.allow };
      break;
  }
  return {
    name: NAMES[section],
    event_type,
    trigger_type,
    trigger_metadata,
    actions,
    enabled: config.enabled,
    exempt_roles: config.exemptRoles,
    exempt_channels: config.exemptChannels,
  };
}

export class AutomodService {
  constructor(private readonly discord: DiscordApi) {}

  private sectionOf(rule: DiscordAutoModRule): AutomodSection | null {
    const entry = (Object.entries(NAMES) as Array<[AutomodSection, string]>).find(([, name]) => name === rule.name);
    return entry ? entry[0] : null;
  }

  async overview(guildId: string): Promise<AutomodOverview> {
    const rules = await this.discord.listAutoModRules(guildId);
    const sections = Object.fromEntries(AUTOMOD_SECTIONS.map((section) => [section, { ...defaults(section), ruleId: null }])) as AutomodOverview["sections"];
    const otherRules: AutomodOverview["otherRules"] = [];
    for (const rule of rules) {
      const section = this.sectionOf(rule);
      if (section) sections[section] = { ...fromRule(section, rule), ruleId: rule.id };
      else otherRules.push({ id: rule.id, name: rule.name, enabled: rule.enabled, trigger: TRIGGER_LABEL[rule.trigger_type] ?? "Other" });
    }
    return { sections, otherRules, keywordRules: rules.filter((rule) => rule.trigger_type === TRIGGER.keyword).length };
  }

  /** Create, update or (when turned off and never created) skip the section's AutoMod rule. */
  async save(guildId: string, section: AutomodSection, input: Partial<AutomodSectionConfig>, actorTag: string) {
    const config = clean(section, input);
    const rules = await this.discord.listAutoModRules(guildId);
    const existing = rules.find((rule) => rule.name === NAMES[section]);
    const reason = `INFERA AutoMod updated by ${actorTag}`;
    if (!existing && !config.enabled) return { ...config, ruleId: null };
    const body = ruleBody(section, config);
    if (existing) {
      // event and trigger type can't change on an existing rule.
      const { event_type: _event, trigger_type: _trigger, ...patch } = body;
      const rule = await this.discord.editAutoModRule(guildId, existing.id, patch, reason);
      return { ...fromRule(section, rule), ruleId: rule.id };
    }
    const rule = await this.discord.createAutoModRule(guildId, body, reason);
    return { ...fromRule(section, rule), ruleId: rule.id };
  }

  async remove(guildId: string, section: AutomodSection, actorTag: string) {
    const rules = await this.discord.listAutoModRules(guildId);
    const existing = rules.find((rule) => rule.name === NAMES[section]);
    if (existing) await this.discord.deleteAutoModRule(guildId, existing.id, `INFERA AutoMod removed by ${actorTag}`);
  }

  async toggleOther(guildId: string, ruleId: string, enabled: boolean, actorTag: string) {
    await this.discord.editAutoModRule(guildId, ruleId, { enabled }, `AutoMod rule ${enabled ? "enabled" : "disabled"} by ${actorTag}`);
  }

  /**
   * Turn the old message-deleting filters of a server into native AutoMod rules.
   * Only what the server actually had on is created. Returns the sections created.
   */
  async migrateLegacy(guildId: string, values: Record<string, unknown>, alertChannelId: string | null): Promise<AutomodSection[]> {
    const on = (key: string) => values[key] === true;
    const list = (key: string) => (Array.isArray(values[key]) ? (values[key] as unknown[]).map(String) : []);
    if (values["automod.enabled"] === false) return [];
    const exemptRoles = list("automod.exempt_roles");
    const exemptChannels = list("automod.exempt_channels");
    const timeoutFor = (key: string) => (values[key] === "timeout" ? 600 : 0);
    const alertFor = (key: string) => (["warn", "kick", "ban"].includes(String(values[key])) ? alertChannelId : null);
    const plan: Array<[AutomodSection, Partial<AutomodSectionConfig>]> = [];
    if (on("automod.bad_words.enabled") || on("automod.regex.enabled")) {
      const keywords = on("automod.bad_words.enabled") ? list("automod.bad_words.list").map((word) => `*${word}*`) : [];
      const regex = on("automod.regex.enabled") ? list("automod.regex.patterns") : [];
      if (keywords.length || regex.length) plan.push(["words", { enabled: true, keywords, regex }]);
    }
    if (on("automod.anti_link.enabled")) plan.push(["links", { enabled: true, timeoutSeconds: timeoutFor("automod.anti_link.action"), alertChannelId: alertFor("automod.anti_link.action") }]);
    if (on("automod.anti_invite.enabled")) plan.push(["invites", { enabled: true, timeoutSeconds: timeoutFor("automod.anti_invite.action"), alertChannelId: alertFor("automod.anti_invite.action") }]);
    if (on("automod.anti_spam.enabled")) plan.push(["spam", { enabled: true, alertChannelId: alertFor("automod.anti_spam.action") }]);
    if (on("automod.anti_mention.enabled")) plan.push(["mentions", { enabled: true, mentionLimit: 6, raidProtection: true }]);
    const done: AutomodSection[] = [];
    for (const [section, config] of plan) {
      await this.save(guildId, section, { ...config, exemptRoles, exemptChannels, block: true }, "INFERA (switch to Discord AutoMod)");
      done.push(section);
    }
    return done;
  }
}

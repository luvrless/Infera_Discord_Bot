#!/usr/bin/env node
/**
 * Writes commands-manifest.json (every command incl. slash paths) for the
 * dashboard docs: `npm run build && node scripts/export-commands.cjs`.
 * Dummy env values are only used to load the registry; nothing connects.
 */
const fs = require("node:fs");
const path = require("node:path");
const dummy = { DATABASE_URL: "postgres://localhost/x", DISCORD_TOKEN: "x".repeat(30), DISCORD_CLIENT_ID: "100000000000000000", DISCORD_CLIENT_SECRET: "x".repeat(20), SESSION_SECRET: "x".repeat(32), JWT_SECRET: "x".repeat(32), WEBHOOK_SIGNING_SECRET: "x".repeat(20), ENCRYPTION_KEY: "a".repeat(64), LOG_LEVEL: "silent" };
for (const [key, value] of Object.entries(dummy)) process.env[key] ??= value;
const { registry } = require("../packages/commands/dist/index.js");
const { PermissionsBitField } = require("discord.js");
const perms = (list) => (list ?? []).flatMap((bit) => new PermissionsBitField(bit).toArray());
const out = registry
  .all()
  .filter((c) => !c.ownerOnly)
  .map((c) => ({
    name: c.name, description: c.description, category: c.category, aliases: c.aliases ?? [], usage: c.usage ?? null, examples: c.examples ?? [],
    level: c.level ?? 0, cooldownMs: c.cooldownMs ?? 3000, guildOnly: c.guildOnly ?? true, slash: c.slash !== false, slashPath: registry.slashPath(c), module: c.module ?? null,
    userPermissions: perms(c.userPermissions), botPermissions: perms(c.botPermissions),
    options: (c.slashOptions ?? []).map((o) => ({ name: o.name, description: o.description, type: o.type, required: Boolean(o.required) })),
  }))
  .sort((a, b) => a.name.localeCompare(b.name));
fs.writeFileSync(path.join(__dirname, "../commands-manifest.json"), JSON.stringify(out, null, 1) + "\n");
console.log(`commands-manifest.json: ${out.length} commands`);

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { REST } from "discord.js";
import { installMentionNames, nameLookup, nameMentions } from "@infera/shared";

const A = "135531000000000001";
const B = "135531000000000002";
const names = async (ids: string[]) => new Map(ids.map((id) => [id, id === A ? "vi_sion" : "x"] as [string, string]));
const link = (text: string, id: string) => `[${text}](https://discord.com/users/${id})`;

describe("Readable mentions", () => {
  it("names users in panels that don't ping, like the giveaway participants", async () => {
    const body = { flags: 1 << 15, allowed_mentions: { parse: [] }, components: [{ type: 17, components: [{ type: 10, content: `1. <@${A}>\n2. <@${B}>` }] }] };
    const result = await nameMentions(body, names);
    assert.equal(result.components[0]!.components[0]!.content, `1. ${link("@vi\\_sion", A)}\n2. ${link("@x", B)}`);
    assert.match(body.components[0]!.components[0]!.content, /<@/, "the caller's object stays untouched");
  });

  it("keeps mentions that really ping", async () => {
    const body = { content: `Hi <@${A}>`, embeds: [{ title: `Hey <@${A}>`, description: `Welcome <@${A}>, from <@${B}>` }], allowed_mentions: { users: [A] } };
    const result = await nameMentions(body, names);
    assert.equal(result.content, `Hi <@${A}>`);
    assert.equal(result.embeds[0]!.title, "Hey @vi_sion");
    assert.equal(result.embeds[0]!.description, `Welcome <@${A}>, from ${link("@x", B)}`);
    const free = { content: `<@${A}>` };
    assert.equal(await nameMentions(free, names), free);
  });

  it("names users that only appear in an embed, and in quiet text", async () => {
    assert.equal((await nameMentions({ embeds: [{ description: `<@${A}>` }] }, names)).embeds[0]!.description, link("@vi\\_sion", A));
    const quiet = await nameMentions({ content: `<@${B}>`, allowed_mentions: { replied_user: false } }, names);
    assert.equal(quiet.content, `[@x](<https://discord.com/users/${B}>)`);
  });

  it("stays within Discord's limits and leaves unknown users alone", async () => {
    const many = Array.from({ length: 80 }, (_, index) => `<@${BigInt(A) + BigInt(index)}>`).join("\n");
    const panel = await nameMentions({ allowed_mentions: { parse: [] }, components: [{ type: 10, content: many }] }, names);
    assert.ok(panel.components[0]!.content.length <= 4000);
    assert.doesNotMatch(panel.components[0]!.content, /<@|discord\.com/);
    const body = { embeds: [{ description: `<@${A}>` }] };
    assert.equal(await nameMentions(body, async () => new Map()), body);
  });

  it("can't be abused with a name", async () => {
    const evil = async (ids: string[]) => new Map(ids.map((id) => [id, "everyone](https://evil.example)"] as [string, string]));
    const { content } = await nameMentions({ content: `<@${A}>`, allowed_mentions: { parse: ["everyone"] } }, evil);
    assert.doesNotMatch(content, /@everyone|[^\\]\]\(https/);
  });

  it("doesn't wait for slow names", async () => {
    const lookup = nameLookup((id) => (id === A ? Promise.resolve("a") : new Promise(() => undefined)), 20);
    assert.deepEqual([...(await lookup([A, B]))], [[A, "a"]]);
  });

  it("covers messages, interaction replies and edits sent through discord.js", async () => {
    const rest = new REST();
    const sent: any[] = [];
    (rest as any).request = async (options: any) => void sent.push(options.body);
    installMentionNames(rest, names);
    const message = { embeds: [{ description: `<@${B}>` }] };
    await rest.post("/channels/1/messages", { body: message });
    await rest.patch("/webhooks/1/token/messages/@original", { body: message });
    await rest.post("/interactions/1/token/callback", { body: { type: 4, data: message } });
    await rest.patch("/channels/1", { body: { topic: `<@${B}>` } });
    const expected = { embeds: [{ description: link("@x", B) }] };
    assert.deepEqual(sent, [expected, expected, { type: 4, data: expected }, { topic: `<@${B}>` }]);
  });
});

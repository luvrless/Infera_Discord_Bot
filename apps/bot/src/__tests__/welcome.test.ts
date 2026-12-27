import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Values } from "../lib/values";
import { sendGoodbye, sendWelcome } from "../lib/welcome";

const ID = "135531000000000000";

function member(sent: any[]) {
  const channel = { isTextBased: () => true, send: async (body: any) => void sent.push(body) };
  return {
    id: ID,
    user: { id: ID, username: "some_user", tag: "some_user", createdAt: new Date(0) },
    joinedAt: new Date(0),
    guild: { id: "1", name: "Server", memberCount: 5, channels: { cache: new Map([["222222222222222222", channel]]) } },
    displayAvatarURL: () => "https://cdn.discordapp.com/a.png",
  } as never;
}

const values = (prefix: string, embed: boolean) =>
  new Values({
    [`${prefix}.enabled`]: true,
    [`${prefix}.channel_id`]: "222222222222222222",
    [`${prefix}.message`]: "Hi {user}",
    [`${prefix}.embed.enabled`]: embed,
    [`${prefix}.embed.title`]: "Hey {user}",
    [`${prefix}.embed.description`]: "Welcome {user} to {server}",
  } as never);

describe("Welcome messages", () => {
  it("mentions the member in the text as well as in the embed", async () => {
    const sent: any[] = [];
    await sendWelcome({} as never, member(sent), values("welcome", true));
    assert.equal(sent[0].content, `<@${ID}>`);
    assert.deepEqual(sent[0].allowedMentions, { users: [ID] });
    const embed = sent[0].embeds[0].data ?? sent[0].embeds[0];
    assert.equal(embed.description, `Welcome <@${ID}> to Server`);
    assert.equal(embed.title, "Hey @some\\_user");
  });

  it("keeps plain welcome messages as they are", async () => {
    const sent: any[] = [];
    await sendWelcome({} as never, member(sent), values("welcome", false));
    assert.deepEqual(sent, [{ content: `Hi <@${ID}>` }]);
  });

  it("uses the name for members who left", async () => {
    const sent: any[] = [];
    await sendGoodbye({} as never, member(sent), values("goodbye", true));
    assert.equal(sent[0].content, undefined);
    assert.match((sent[0].embeds[0].data ?? sent[0].embeds[0]).description, /@some\\_user/);
  });
});

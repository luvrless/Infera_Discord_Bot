import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { missingWelcomeMention, repairWelcomeMessages } from "../core/welcome-repair";

const BOT = "999999999999999999";
const USER = "135531000000000000";
const STAFF = "222222222222222222";

describe("Welcome repair", () => {
  const embed = { description: `Welcome <@${USER}>!`, thumbnail: { url: "https://cdn.discordapp.com/a.png" } };

  it("only picks welcome embeds that miss the mention", () => {
    assert.equal(missingWelcomeMention({ content: "", components: [], embeds: [embed] }), USER);
    assert.equal(missingWelcomeMention({ content: `<@${USER}>`, components: [], embeds: [embed] }), null);
    assert.equal(missingWelcomeMention({ content: "", components: [{}], embeds: [embed] }), null);
    assert.equal(missingWelcomeMention({ content: "", components: [], embeds: [{ ...embed, thumbnail: null }] }), null);
    assert.equal(missingWelcomeMention({ content: "", components: [], embeds: [] }), null);
  });

  it("waits for Discord's edit limit, skips others' messages and pages through the channel", async () => {
    const edits: string[] = [];
    let limited = true;
    const make = (id: number, authorId: string) => ({
      id: String(id),
      author: { id: authorId },
      content: "",
      components: [],
      embeds: [embed],
      edit: async (body: { content: string }) => {
        if (limited) {
          limited = false;
          throw Object.assign(new Error("limit"), { code: 30046 });
        }
        edits.push(body.content);
        return { mentions: { users: new Set([USER]) } };
      },
    });
    const all = Array.from({ length: 150 }, (_, index) => make(1000 - index, index % 50 === 0 ? BOT : STAFF));
    const channel = {
      messages: {
        fetch: async ({ limit, before }: { limit: number; before?: string }) => {
          const page = all.filter((message) => !before || Number(message.id) < Number(before)).slice(0, limit);
          return new Map(page.map((message) => [message.id, message]));
        },
      },
    };
    const result = await repairWelcomeMessages(channel as never, BOT, 0, 0);
    assert.deepEqual(result, { scanned: 150, fixed: 3, failed: 0, resolved: 3, limited: false });
    assert.deepEqual(edits, Array(3).fill(`<@${USER}>`));
  });
});

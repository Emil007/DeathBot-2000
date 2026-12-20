const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
Object.assign(process.env, { TOKEN: "x", ADMIN_ID: "1", DISCORD_GUILD_ID: "g", DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "deathbot-test-embed-")) });
const { draftEmbed } = require("../src/discord/pick-assistant");

function entries(n) {
  return Array.from({ length: n }, (_, i) => ({
    raw_name: `Person Number ${i + 1}`,
    resolved_name: `Person Number ${i + 1} (very long disambiguation)`,
    link_status: "linked",
    wiki_url: `https://en.wikipedia.org/wiki/Person_Number_${i + 1}_(very_long_disambiguation_title)`,
    proposed_age: 40 + i,
    is_alive: 1,
  }));
}

test("50 entries: every number 1..50 appears exactly once, in order", () => {
  const e = draftEmbed(entries(50), { year: 2027, start_date: "2027-01-01" }).toJSON();
  const text = [e.description, ...(e.fields || []).map((f) => f.value)].join("\n");
  const nums = [...text.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
  assert.deepStrictEqual(nums, Array.from({ length: 50 }, (_, i) => i + 1));
  for (const f of e.fields) {
    const [a, b] = f.name.match(/(\d+)–(\d+)/).slice(1).map(Number);
    const inField = [...f.value.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
    assert.deepStrictEqual([inField[0], inField[inField.length - 1]], [a, b], f.name);
  }
});

test("50 long entries stay under Discord's 6000-character embed limit", () => {
  const e = draftEmbed(entries(50), { year: 2027, start_date: "2027-01-01" }).toJSON();
  const total =
    (e.title || "").length + (e.description || "").length + (e.fields || []).reduce((n, f) => n + f.name.length + f.value.length, 0);
  assert.ok(total < 6000, `embed is ${total} chars`);
});

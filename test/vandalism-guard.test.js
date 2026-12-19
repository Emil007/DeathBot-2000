const { test, before, after } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const os = require("os");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "deathbot-test-vandal-"));
Object.assign(process.env, { TOKEN: "x", ADMIN_ID: "1", DISCORD_GUILD_ID: "g", DATA_DIR: tmp });
const db = require("../src/db");
const announce = require("../src/discord/announce");
const { splitBySettleTime, retractVanishedCards } = require("../src/jobs/wiki-poll");

let config;
before(() => {
  config = { ...require("../src/config").loadConfig(), channelLog: "" };
  db.openDb(config);
});
after(() => {
  db.closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("new entries wait until they were seen in an earlier poll", () => {
  const d = db.getDb();
  d.prepare("INSERT INTO wiki_seen (entry_id, text, first_seen_at) VALUES ('en:/wiki/Old', 'Old, 80', '2026-12-19 10:00:00')").run();
  d.prepare("INSERT INTO wiki_seen (entry_id, text, first_seen_at) VALUES ('en:/wiki/New', 'New, 30', '2026-12-19 10:55:00')").run();
  const now = new Date("2026-12-19T11:00:00Z");
  const { ready, waiting } = splitBySettleTime(d, [{ id: "en:/wiki/Old" }, { id: "en:/wiki/New" }], { allDeathsDelayMinutes: 20 }, now);
  assert.deepStrictEqual(ready.map((e) => e.id), ["en:/wiki/Old"]);
  assert.deepStrictEqual(waiting.map((e) => e.id), ["en:/wiki/New"]);
  const off = splitBySettleTime(d, [{ id: "en:/wiki/New" }], { allDeathsDelayMinutes: 0 }, now);
  assert.strictEqual(off.ready.length, 1);
});

function postedCard(id, name) {
  db.getDb()
    .prepare(
      `INSERT INTO announced_deaths (entry_id, name, lang, announced_at, card_channel_id, card_message_id)
       VALUES (?, ?, 'en', datetime('now', '-1 day'), 'chan', ?)`
    )
    .run(id, name, `msg-${id}`);
}

test("a card whose entry vanished from the lists gets struck through", async () => {
  postedCard("en:/wiki/Lucas_ivkovic", "Lucas Ivkovic, 26, Australian YouTuber");
  postedCard("en:/wiki/Real_Person", "Real Person, 90, actor.");
  const edited = [];
  const orig = announce.retractAllDeathCard;
  announce.retractAllDeathCard = async (_c, _cfg, args) => {
    edited.push(args.messageId);
    return true;
  };
  try {
    const pool = [{ id: "en:/wiki/Real_Person_(actor)", text: "Real Person, 90, actor." }];
    const n = await retractVanishedCards({}, { ...config, allDeathsRetractDays: 7 }, pool);
    assert.strictEqual(n, 1);
    assert.deepStrictEqual(edited, ["msg-en:/wiki/Lucas_ivkovic"]);
    const row = db.getDb().prepare("SELECT card_retracted_at FROM announced_deaths WHERE entry_id='en:/wiki/Lucas_ivkovic'").get();
    assert.ok(row.card_retracted_at);
  } finally {
    announce.retractAllDeathCard = orig;
  }
});

test("too many missing cards at once = broken scrape, nothing is retracted", async () => {
  for (let i = 0; i < 7; i++) postedCard(`en:/wiki/P${i}`, `Person ${i}, 70, singer.`);
  let calls = 0;
  const orig = announce.retractAllDeathCard;
  announce.retractAllDeathCard = async () => {
    calls++;
    return true;
  };
  try {
    const n = await retractVanishedCards({}, { ...config, allDeathsRetractDays: 7 }, [{ id: "x", text: "Someone Else, 1" }]);
    assert.strictEqual(n, 0);
    assert.strictEqual(calls, 0);
  } finally {
    announce.retractAllDeathCard = orig;
  }
});

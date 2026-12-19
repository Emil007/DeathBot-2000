const { test, before, after } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const os = require("os");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "deathbot-test-alter-"));
Object.assign(process.env, { TOKEN: "x", ADMIN_ID: "1", DISCORD_GUILD_ID: "g", DATA_DIR: tmp });
const db = require("../src/db");
const alter = require("../src/discord/commands/alter");

before(() => db.openDb(require("../src/config").loadConfig()));
after(() => {
  db.closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("/alter fills missing ages per season and the warning disappears", async () => {
  const d = db.getDb();
  d.prepare("UPDATE seasons SET year=2026, start_date='2026-01-01', live=1, phase='running' WHERE active=1").run();
  const s26 = db.getActiveSeason();
  const s27 = db.openAnnouncedSeason({ year: 2027, startDate: "2027-01-01", channelId: "1" }).season;
  const p = db.upsertPlayer({ displayName: "Emil", discordUserId: "7" });
  const c = d
    .prepare("INSERT INTO celebs (name, name_key, is_alive, wiki_confirmed) VALUES ('Emma Vulin', 'emma vulin', 1, 1)")
    .run().lastInsertRowid;
  d.prepare("INSERT INTO picks (player_id, celeb_id, season_id) VALUES (?, ?, ?)").run(p.id, c, s26.id);
  d.prepare("INSERT INTO picks (player_id, celeb_id, season_id) VALUES (?, ?, ?)").run(p.id, c, s27.id);

  assert.strictEqual(alter.picksWithoutAge().length, 2);
  let reply = "";
  await alter.run({ config: { prefix: "!" } }, ["31", "Emma", "Vulin"], { reply: async (m) => (reply = m.content ?? m) });
  assert.match(reply, /2 Tipps aktualisiert/);
  const ages = d.prepare("SELECT season_id, age_at_pick FROM picks WHERE celeb_id = ? ORDER BY season_id").all(c);
  assert.deepStrictEqual(ages.map((r) => r.age_at_pick), [30, 31]);
  assert.strictEqual(alter.picksWithoutAge().length, 0);
});

test("/alter understands every reasonable argument order", () => {
  const { parseAlterArgs } = alter;
  const want = { age: 53, name: "Emily Larson" };
  for (const input of [
    "53 Emily Larson",
    "Emily Larson 53",
    "Emily Larson alter:53",
    "name:Emily Larson alter:53",
    "alter:53 name:Emily Larson",
  ]) {
    assert.deepStrictEqual(parseAlterArgs(input.split(" ")), want, input);
  }
  assert.deepStrictEqual(parseAlterArgs(["Emily", "Larson"]), { age: null, name: "Emily Larson" });
});

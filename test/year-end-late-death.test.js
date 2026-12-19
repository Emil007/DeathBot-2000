// Tod am 31.12., den Wikipedia erst nach dem Jahreswechsel meldet: Die Punkte
// gehören der archivierten Saison (Snapshot), nicht der neuen.
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const os = require("os");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "deathbot-test-lateyear-"));
Object.assign(process.env, { TOKEN: "x", ADMIN_ID: "1", DISCORD_GUILD_ID: "g", DATA_DIR: tmp });
delete process.env.TZ;

const { loadConfig } = require("../src/config");
const db = require("../src/db");
let d;
let s26;
let anna;
let ben;

function celeb(name, age) {
  const info = d
    .prepare(
      `INSERT INTO celebs (name, name_key, age_at_pick, is_alive, wiki_confirmed, wiki_url)
       VALUES (?, ?, ?, 1, 1, ?)`
    )
    .run(name, name.toLowerCase(), age, `https://en.wikipedia.org/wiki/${name.replace(/ /g, "_")}`);
  return info.lastInsertRowid;
}

before(() => {
  db.openDb(loadConfig());
  d = db.getDb();
  d.prepare("UPDATE seasons SET year=2026, start_date='2026-01-01', live=1, phase='running' WHERE active=1").run();
  s26 = db.getActiveSeason();
  anna = db.upsertPlayer({ displayName: "Anna", discordUserId: "42" });
  ben = db.upsertPlayer({ displayName: "Ben", discordUserId: "43" });
});

after(() => {
  db.closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("late December death is scored for the archived season", () => {
  const c = celeb("Old Star", 90);
  d.prepare("INSERT INTO picks (player_id, celeb_id, season_id) VALUES (?, ?, ?)").run(anna.id, c, s26.id);
  db.addPoints(anna.id, 25);
  db.openAnnouncedSeason({ year: 2027, startDate: "2027-01-01", channelId: "1" });
  db.activateAnnouncedSeason();

  const r = db.applyDeath(c, { confirmed: true, source: "wiki", diedAt: "2026-12-31" });
  assert.strictEqual(r.lateForArchivedSeason, true);
  assert.deepStrictEqual(r.awards.map((a) => a.points), [10]);
  assert.strictEqual(r.awards[0].seasonYear, 2026);
  const snap = d.prepare("SELECT total FROM season_point_snapshots WHERE season_id=? AND player_id=?").get(s26.id, anna.id);
  assert.strictEqual(snap.total, 35);
  // Die neue Saison bleibt unberührt.
  assert.strictEqual(d.prepare("SELECT base_points FROM players WHERE id=?").get(anna.id).base_points, 0);
});

test("retracting a late death reverses the archived snapshot", () => {
  const c = d.prepare("SELECT id FROM celebs WHERE name='Old Star'").get().id;
  db.retractDeath(c);
  const snap = d.prepare("SELECT total FROM season_point_snapshots WHERE season_id=? AND player_id=?").get(s26.id, anna.id);
  assert.strictEqual(snap.total, 25);
  assert.strictEqual(d.prepare("SELECT COUNT(*) c FROM death_awards").get().c, 0);
});

test("a death in the new season still scores for the new season", () => {
  const c = celeb("New Star", 80);
  const active = db.getActiveSeason();
  d.prepare("INSERT INTO picks (player_id, celeb_id, season_id) VALUES (?, ?, ?)").run(ben.id, c, active.id);
  const r = db.applyDeath(c, { confirmed: true, source: "wiki", diedAt: "2027-01-02" });
  assert.strictEqual(r.lateForArchivedSeason, false);
  assert.deepStrictEqual(r.awards.map((a) => a.points), [20]);
  assert.strictEqual(db.playerTotal(ben.id), 20);
});

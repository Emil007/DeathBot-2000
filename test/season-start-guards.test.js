const { test, before, after } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const os = require("os");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "deathbot-test-guards-"));
Object.assign(process.env, { TOKEN: "x", ADMIN_ID: "1", DISCORD_GUILD_ID: "g", DATA_DIR: tmp });
const db = require("../src/db");
const { rolloverDue } = require("../src/jobs/year-rollover");

before(() => {
  db.openDb(require("../src/config").loadConfig());
  db.getDb().prepare("UPDATE seasons SET year=2026, start_date='2026-01-01', live=1, phase='running' WHERE active=1").run();
  db.openAnnouncedSeason({ year: 2027, startDate: "2027-01-01", channelId: "1" });
});
after(() => {
  db.closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("rollover retry is due only from the start day on", () => {
  const cfg = { tz: "Europe/Vienna" };
  assert.strictEqual(rolloverDue(cfg, new Date("2026-12-31T22:30:00Z")), false, "23:30 Vienna on 31.12.");
  assert.strictEqual(rolloverDue(cfg, new Date("2026-12-31T23:30:00Z")), true, "00:30 Vienna on 1.1.");
});

test("a death dated in the next season waits for the rollover instead of scoring for the old one", () => {
  const d = db.getDb();
  const c = d
    .prepare("INSERT INTO celebs (name, name_key, age_at_pick, is_alive, wiki_confirmed) VALUES ('Late Star', 'late star', 70, 1, 1)")
    .run().lastInsertRowid;
  const p = db.upsertPlayer({ displayName: "Anna", discordUserId: "42" });
  d.prepare("INSERT INTO picks (player_id, celeb_id, season_id) VALUES (?, ?, ?)").run(p.id, c, db.getActiveSeason().id);
  const r = db.applyDeath(c, { source: "wiki", diedAt: "2027-01-02" });
  assert.strictEqual(r.reason, "awaiting-rollover");
  assert.strictEqual(d.prepare("SELECT is_alive FROM celebs WHERE id = ?").get(c).is_alive, 1);
  assert.strictEqual(db.playerTotal(p.id), 0);
  // Ein Dezember-Tod zählt weiterhin für die laufende Saison.
  const r2 = db.applyDeath(c, { source: "wiki", diedAt: "2026-12-30" });
  assert.deepStrictEqual(r2.awards.map((a) => a.points), [30]);
});

test("January full scrape also reads December of the previous year", async () => {
  const axios = require("axios");
  const urls = [];
  const origCreate = axios.create;
  axios.create = () => ({
    get: async (u) => {
      urls.push(decodeURIComponent(u));
      if (/Deaths_in_2027$/.test(u)) {
        const e = new Error("404");
        e.response = { status: 404 };
        throw e;
      }
      return { data: "<div class='mw-parser-output'></div>" };
    },
  });
  try {
    const { scrapeEn } = require("../src/wiki/scraper-en");
    const entries = await scrapeEn("ua", { now: new Date("2027-01-01T10:00:00Z"), tz: "Europe/Vienna", scope: "full" });
    assert.ok(Array.isArray(entries), "a missing page does not fail the whole scrape");
    assert.ok(urls.some((u) => /Deaths_in_December_2026/.test(u)), urls.join("\n"));
  } finally {
    axios.create = origCreate;
  }
});

test("Saisonwechsel: vollständig zugeordnete Liste ohne fertig wird abgeschlossen, unfertige nicht", () => {
  const { autoFinalizeCompleteDrafts } = require("../src/jobs/year-rollover");
  const ann = db.getAnnouncedSeason();
  const a = db.upsertPlayer({ displayName: "Komplett", discordUserId: "501" });
  const b = db.upsertPlayer({ displayName: "Halb", discordUserId: "502" });
  const da = db.getOrCreateDraft(a.id, ann.id);
  const dbb = db.getOrCreateDraft(b.id, ann.id);
  db.addDraftNames(da.id, ["Auto One"]);
  db.addDraftNames(dbb.id, ["Half One", "Half Two"]);
  const ea = db.listDraftEntries(da.id)[0];
  db.setDraftEntryLinked(ea.id, { wikiUrl: "https://en.wikipedia.org/wiki/Auto_One", wikiNorm: "en:auto_one", qid: "QAUTO1", linkStatus: "linked" });
  const eb = db.listDraftEntries(dbb.id)[0];
  db.setDraftEntryLinked(eb.id, { wikiUrl: "https://en.wikipedia.org/wiki/Half_One", wikiNorm: "en:half_one", qid: "QHALF1", linkStatus: "linked" });
  const done = autoFinalizeCompleteDrafts(ann);
  assert.deepStrictEqual(done.map((r) => r.display_name), ["Komplett"]);
  assert.strictEqual(db.getDraftForPlayer(a.id, ann.id).status, "finalized");
  assert.notStrictEqual(db.getDraftForPlayer(b.id, ann.id).status, "finalized");
});

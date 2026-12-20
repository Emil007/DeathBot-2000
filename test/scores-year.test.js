const { test, before, after } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const os = require("os");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "deathbot-test-scores-"));
Object.assign(process.env, { TOKEN: "x", ADMIN_ID: "1", DISCORD_GUILD_ID: "g", DATA_DIR: tmp });
const db = require("../src/db");
const scores = require("../src/discord/commands/scores");

before(() => db.openDb(require("../src/config").loadConfig()));
after(() => {
  db.closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("/scores jahr: zeigt den Endstand einer archivierten Saison", async () => {
  const d = db.getDb();
  const active = db.getActiveSeason();
  const oldYear = Number(active.year) - 5;
  const sid = d.prepare("INSERT INTO seasons (year, start_date, active, live, phase) VALUES (?, ?, 0, 1, 'archived')").run(oldYear, `${oldYear}-01-01`).lastInsertRowid;
  const p = db.upsertPlayer({ displayName: "Altmeister", discordUserId: "777000111" });
  d.prepare("INSERT INTO season_point_snapshots (season_id, player_id, total) VALUES (?, ?, 223)").run(sid, p.id);
  const c = d.prepare("INSERT INTO celebs (name, name_key, is_alive) VALUES ('Old Hit', 'old hit', 0)").run().lastInsertRowid;
  d.prepare("INSERT INTO death_awards (celeb_id, player_id, points, awarded_at, season_id) VALUES (?, ?, 14, datetime('now'), ?)").run(c, p.id, sid);
  const out = [];
  const msg = { reply: async (x) => out.push(typeof x === "string" ? x : x.content), channel: { send: async (x) => out.push(typeof x === "string" ? x : x.content) } };
  await scores.run({ config: { prefix: "!" } }, [String(oldYear)], msg);
  const text = out.join("\n");
  assert.match(text, new RegExp(`Endstand ${oldYear}`));
  assert.match(text, /<@777000111> — \*\*223\*\* Punkte \(1 Treffer/);
});

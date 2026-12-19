const { test, before, after } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const os = require("os");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "deathbot-test-tipps-"));
Object.assign(process.env, { TOKEN: "x", ADMIN_ID: "1", DISCORD_GUILD_ID: "g", DATA_DIR: tmp });
const db = require("../src/db");
const tipps = require("../src/discord/commands/tipps");

before(() => db.openDb(require("../src/config").loadConfig()));
after(() => {
  db.closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("/tipps lists finished, draft and missing players and reminds the open ones", async () => {
  const d = db.getDb();
  d.prepare("UPDATE seasons SET live=1, phase='running' WHERE active=1").run();
  const season = db.openAnnouncedSeason({ year: 2099, startDate: "2099-01-01", channelId: "1" }).season;
  const done = db.upsertPlayer({ displayName: "Done", discordUserId: "11" });
  const draft = db.upsertPlayer({ displayName: "Draft", discordUserId: "12" });
  db.upsertPlayer({ displayName: "Nobody", discordUserId: "13" });
  d.prepare("INSERT INTO pick_drafts (player_id, season_id, status) VALUES (?, ?, 'finalized')").run(done.id, season.id);
  d.prepare("INSERT INTO pick_drafts (player_id, season_id, status) VALUES (?, ?, 'open')").run(draft.id, season.id);

  const dms = [];
  let reply = "";
  const client = { users: { fetch: async (id) => ({ send: async (m) => dms.push([id, m.content]) }) } };
  await tipps.run({ client, config: { prefix: "!" } }, ["erinnern"], { reply: async (p) => (reply = p.content) });

  assert.match(reply, /1\/3 fertig/);
  assert.match(reply, /✅ \*\*Done\*\*/);
  assert.match(reply, /✏️ \*\*Draft\*\*/);
  assert.match(reply, /⬜ \*\*Nobody\*\*/);
  assert.deepStrictEqual(dms.map((x) => x[0]).sort(), ["12", "13"]);
  assert.match(dms[0][1], /2099-01-01/);
});

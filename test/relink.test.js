const { test, before, after } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const os = require("os");

// Netz-freier Relink-Test: /relink korrigiert eine fälschlich als tot
// markierte Person auf den richtigen Artikel + macht den Todesfall rückgängig.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "deathbot-test-relink-"));
process.env.TOKEN = "x";
process.env.ADMIN_ID = "1";
process.env.DISCORD_GUILD_ID = "guild-test";
process.env.CHANNEL_DEATHPOOL = "100";
process.env.DATA_DIR = tmp;

const { loadConfig } = require("../src/config");
const db = require("../src/db");
const { loadCommands } = require("../src/discord/commands");
const pageLookup = require("../src/wiki/page-lookup");

let config;
before(() => {
  config = loadConfig();
  db.openDb(config);
  db.setSeasonLive(true);
  db.getDb().prepare("UPDATE seasons SET phase = 'running' WHERE active = 1").run();
  // Deathpool-Kanal der aktiven Saison setzen (announceRetraction braucht ihn)
  db.getDb()
    .prepare("UPDATE seasons SET deathpool_channel_id = '100' WHERE active = 1")
    .run();
  db.openAnnouncedSeason({ year: 2027, startDate: "2027-01-01", channelId: "cT1", note: null });
});

after(() => {
  try {
    db.closeDb();
  } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
});

function setupPlayerAndPick() {
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('RelinkPlayer','rl-user','0')")
    .run().lastInsertRowid;
  // Falsch-toter Celeb X (Bot hat Fehl-Match auf einen toten Namensvetter):
  const xid = db
    .getDb()
    .prepare(
      "INSERT INTO celebs (name, name_key, wiki_url, wiki_url_norm, wikidata_id, is_alive, died_at, death_confirmed, wiki_confirmed, exclude_from_auto) VALUES ('John Style','john style','https://en.wikipedia.org/wiki/John_Style_(dead)','en:john_style_(dead)','QXwrong',0,'2026-11-15',1,1,0)"
    )
    .run().lastInsertRowid;
  // Richtige Person Y existiert bereits in der DB (anders gemeint, echter Künstler-Name):
  const yid = db
    .getDb()
    .prepare(
      "INSERT INTO celebs (name, name_key, wiki_url, wiki_url_norm, wikidata_id, is_alive, wiki_confirmed, exclude_from_auto) VALUES ('John Sebastian','john sebastian','https://en.wikipedia.org/wiki/John_Style_(musician)','en:john_style_(musician)','QXright',1,1,0)"
    )
    .run().lastInsertRowid;
  db.getDb()
    .prepare("INSERT INTO picks (player_id, celeb_id, season_id, age_at_pick) VALUES (?, ?, ?, 50)")
    .run(pid, xid, db.getActiveSeason().id);
  // Punkte wurden für den (falschen) Tod gutgeschrieben:
  db.getDb()
    .prepare("INSERT INTO death_awards (celeb_id, player_id, points, awarded_at, season_id) VALUES (?, ?, ?, datetime('now'), ?)")
    .run(xid, pid, 50, db.getActiveSeason().id);
  db.getDb().prepare("UPDATE players SET base_points = 50 WHERE id = ?").run(pid);
  return { pid, xid, yid };
}

// lookupUrl stubb: gibt die "richtige" Person zurück
pageLookup.lookupUrl = async (_ua, url) => {
  if (url.includes("John_Style_(musician)")) {
    return {
      wikiUrl: "https://en.wikipedia.org/wiki/John_Style_(musician)",
      wikiNorm: "en:john_style_(musician)",
      qid: "QXright",
      proposedAge: 50,
      candidates: [],
      wikiUrlDe: null,
    };
  }
  if (url.includes("John_Tune_(musician)")) {
    return {
      wikiUrl: "https://en.wikipedia.org/wiki/John_Tune_(musician)",
      wikiNorm: "en:john_tune_(musician)",
      qid: "QTuneRight",
      proposedAge: 51,
      candidates: [],
      wikiUrlDe: null,
    };
  }
  throw new Error("unexpected url " + url);
};

test("/relink mergt falsch toten Celeb auf die richtige Person + macht Tod rückgängig", async () => {
  const { pid, xid, yid } = setupPlayerAndPick();

  const cmd = loadCommands().get("relink");
  assert.ok(cmd, "relink command registered");
  assert.strictEqual(cmd.admin, true, "admin only");

  const sent = [];
  const announced = [];
  const ctx = {
    config,
    client: {
      // announceRetraction ruft den channel auf
      channels: {
        fetch: async () => ({
          isTextBased: () => true,
          send: async (payload) => {
            sent.push(typeof payload === "string" ? payload : payload.content);
            return { id: "m1" };
          },
        }),
      },
      guilds: { fetch: async (id) => ({ id }) },
    },
  };
  const replies = [];
  const msg = { reply: async (p) => replies.push(typeof p === "string" ? p : (p.content || "")) };

  await cmd.run(ctx, ["John Style", "https://en.wikipedia.org/wiki/John_Style_(musician)"], msg);

  const reply = replies.join("\n");
  assert.match(reply, /John Style/i, "nennt den Namen");

  // Der Tote X darf nicht mehr existieren, der Merge lief auf Y um
  const yAfter = db.getDb().prepare("SELECT * FROM celebs WHERE id = ?").get(yid);
  assert.ok(yAfter, "Y existiert");
  assert.strictEqual(yAfter.is_alive, 1, "Y lebt");
  assert.strictEqual(yAfter.wikidata_id, "QXright", "QID = richtige Person");

  const xAfter = db.getDb().prepare("SELECT * FROM celebs WHERE id = ?").get(xid);
  assert.strictEqual(xAfter, undefined, "falsche X-Zeile ist nach Merge weg");

  // Picks hängen jetzt an Y
  const picks = db.getDb().prepare("SELECT * FROM picks WHERE celeb_id = ?").all(yid);
  assert.strictEqual(picks.length, 1, "Pick umgehängt auf Y");

  // Awards sind zurückgebucht (base_points zurück auf 0)
  const p = db.getDb().prepare("SELECT * FROM players WHERE id = ?").get(pid);
  assert.strictEqual(p.base_points, 0, "Punkte zurückgebucht");

  // Widerruf wurde in den Channel gemeldet (announceRetraction)
  assert.ok(sent.some((s) => /lebt|zurück|wider|irrtum/i.test(s)), "Widerrufs-Nachricht gepostet");
});

test("/relink auf Lebensenden mit falschem Artikel → korrigiert, kein Revive", async () => {
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('RLive','rlive-user','0')")
    .run().lastInsertRowid;
  const xid = db
    .getDb()
    .prepare(
      "INSERT INTO celebs (name, name_key, wiki_url, wiki_url_norm, wikidata_id, is_alive, wiki_confirmed) VALUES ('John Tune','john tune','https://en.wikipedia.org/wiki/John_Tune_(dead)','en:john_tune_(dead)','QTuneWrong',1,1)"
    )
    .run().lastInsertRowid;
  db.getDb()
    .prepare("INSERT INTO picks (player_id, celeb_id, season_id, age_at_pick) VALUES (?, ?, ?, 51)")
    .run(pid, xid, db.getActiveSeason().id);

  const cmd = loadCommands().get("relink");
  const ctx = {
    config,
    client: {
      channels: { fetch: async () => ({ send: async () => ({ id: "m" }) }) },
      guilds: { fetch: async (id) => ({ id }) },
    },
  };
  const replies = [];
  const msg = { reply: async (p) => replies.push(typeof p === "string" ? p : (p.content || "")) };
  await cmd.run(ctx, ["John Tune", "https://en.wikipedia.org/wiki/John_Tune_(musician)"], msg);

  const reply = replies.join("\n");
  assert.match(reply, /neuen Artikel|ist jetzt/i, "Relink meldet neuen Artikel");
  const after = db.getDb().prepare("SELECT * FROM celebs WHERE id = ?").get(xid);
  assert.ok(after, "Celeb existiert weiter");
  assert.strictEqual(after.wikidata_id, "QTuneRight", "QID auf richtige Person korrigiert");
  assert.strictEqual(after.is_alive, 1, "lebt weiter");

  // kein Todesfall-Rücktritt nötig in Antwort
  assert.ok(!/Punkte-Buchung.*rückgängig/.test(reply), "kein Revive-Text für lebende Person");
});

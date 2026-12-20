const { test, before, after } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const os = require("os");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "deathbot-test-pickflow-"));
process.env.TOKEN = "x";
process.env.ADMIN_ID = "1";
process.env.DISCORD_GUILD_ID = process.env.DISCORD_GUILD_ID || "guild-test";
process.env.CHANNEL_DEATHPOOL = "1";
process.env.DATA_DIR = tmp;

const { loadConfig } = require("../src/config");
const db = require("../src/db");
const { parsePickList } = require("../src/discord/pick-parse");

let config;
// canParticipate wird für die Flow-Tests auf einen announced-Test-Spieler
// gestubbt (kein echter Discord-Fetch) — Membership-Modul VOR pick-assistant
// laden, damit dessen Destructuring die Stub-Referenz erwischt.
const membership = require("../src/discord/membership");
membership.canParticipate = async () => {
  const g = db.getAnnouncedSeason();
  return g ? { ok: true, season: g } : { ok: false, reason: "closed" };
};
before(() => {
  config = loadConfig();
  db.openDb(config);
  db.setSeasonLive(true);
  db.getDb().prepare("UPDATE seasons SET phase = 'running' WHERE active = 1").run();
  db.openAnnouncedSeason({ year: 2027, startDate: "2027-01-01", channelId: "cT1", note: null });
});

after(() => {
  try {
    db.closeDb();
  } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("parser: huge paste is truncated at 50 names", () => {
  const many = Array.from({ length: 70 }, (_, i) => `Name ${i + 1}`).join("; ");
  const res = parsePickList(many);
  assert.strictEqual(res.truncated, true);
  assert.strictEqual(res.names.length, 50);
});

test("parser: normal list not truncated", () => {
  const res = parsePickList("Keanu Reeves; Viggo Mortensen\nBill Murray");
  assert.strictEqual(res.truncated, undefined);
  assert.strictEqual(res.names.length, 3);
});

test("global draft cap: addDraftNames across DMs never exceeds maxNames", () => {
  db.openAnnouncedSeason({
    year: 2027,
    startDate: "2027-01-01",
    channelId: "777",
    note: null,
  });
  const season = db.getAnnouncedSeason();
  const pid = db.getDb().prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('Capper','654','0')").run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);

  // ein Limit von 3: drei DMs à 2 Namen -> nur 3 landen im Draft
  const names = Array.from({ length: 6 }, (_, i) => `Name ${i + 1}`);
  const cap = 3;
  const r1 = db.addDraftNames(draft.id, names.slice(0, 2), { maxNames: cap });
  const r2 = db.addDraftNames(draft.id, names.slice(2, 5), { maxNames: cap });
  const r3 = db.addDraftNames(draft.id, names.slice(5), { maxNames: cap });
  assert.strictEqual(r1.added, 2);
  assert.strictEqual(r2.added, 1, "second DM only fills up to cap");
  assert.strictEqual(r2.truncated, true, "excess reported");
  assert.strictEqual(r3.added, 0, "draft full -> nothing added");
  assert.strictEqual(db.listDraftEntries(draft.id).length, cap);
  assert.strictEqual(r3.limit, cap);
});

test("unlock: draft -> finalize -> unlock -> draft again", () => {
  db.openAnnouncedSeason({
    year: 2027,
    startDate: "2027-01-01",
    channelId: "777",
    note: null,
  });
  const season = db.getAnnouncedSeason();
  const pid = db.getDb().prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('Tester','655','0')").run().lastInsertRowid;

  const draft = db.getOrCreateDraft(pid, season.id);
  db.addDraftNames(draft.id, ["Keanu Reeves", "Bill Murray"]);
  // wiki_resolution direkt simulieren (kein Netz): als linked markieren
  const entries = db.listDraftEntries(draft.id);
  entries.forEach((e) =>
    db.setDraftEntryLinked(e.id, {
      wikiUrl: `https://en.wikipedia.org/wiki/${e.raw_name.replace(/ /g, "_")}`,
      wikiNorm: e.raw_name.toLowerCase(),
      qid: "Q" + e.id,
      proposedAge: 60,
      linkStatus: "linked",
    })
  );

  const fin = db.finalizeDraft(pid, season.id);
  assert.strictEqual(fin.error, undefined);
  assert.ok(fin.added === 2);

  // Nach Lock: finale picks vorhanden
  const picks = db.getAnnouncedSeasonPicksForPlayer(pid, season.id);
  assert.strictEqual(picks.length, 2);

  // Unlock -> darf wieder editieren
  const un = db.unlockDraftForPlayer(pid, season.id);
  assert.strictEqual(un.unlocked, true);
  const after = db.getDraftForPlayer(pid, season.id);
  assert.strictEqual(after.status, "draft");
  // picks entfernt -> erneutes finalize erzeugt sie neu
  assert.strictEqual(db.getAnnouncedSeasonPicksForPlayer(pid, season.id).length, 0);
});

test("pre-start death warning rows", () => {
  const season = db.getAnnouncedSeason();
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('Tester2','656','0')")
    .run().lastInsertRowid;
  const cid = db
    .getDb()
    .prepare(
      "INSERT INTO celebs (name, name_key, wiki_url, wikidata_id, is_alive, died_at, wiki_confirmed) VALUES ('Xy Test','xytest','https://en.wikipedia.org/wiki/Xy_Test','QXy',0,'2026-11-10',1)"
    )
    .run().lastInsertRowid;
  db.getDb()
    .prepare("INSERT INTO picks (player_id, celeb_id, season_id) VALUES (?, ?, ?)")
    .run(pid, cid, season.id);

  const rows = db.getAnnouncedPreStartDeathsUnwarned(season.id);
  assert.ok(rows.some((r) => r.celeb_id === cid), "dead celeb in announced picks must be found");
  assert.strictEqual(String(rows[0].celeb_died_at) <= String(season.start_date), true);

  // einmal gewarnt -> nicht mehr geliefert
  db.markAnnouncedDeathWarned(season.id, pid, cid);
  const again = db.getAnnouncedPreStartDeathsUnwarned(season.id);
  assert.ok(!again.some((r) => r.celeb_id === cid), "warned rows must not repeat");
});

// Netz-unabhängig testen: die page-lookup-Modulexporte werden VOR dem Laden von
// pick-assistant überschrieben (dessen Destructuring fängt die Referenzen beim
// eigenen Modul-Load ein). So laufen die DM-Flow-Tests ohne Wikipedia-Aufrufe.
const pageLookup = require("../src/wiki/page-lookup");
pageLookup.proposeWikiForName = async () => ({
  wikiUrl: null,
  wikiNorm: null,
  qid: null,
  proposedAge: null,
  candidates: [],
});
pageLookup.lookupUrl = async () => {
  throw new Error("network stubbed out — no lookup in tests");
};
test("F14: wiki death date (entry) before start, detected after start → warned", () => {
  const season = db.getAnnouncedSeason();
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('DecDead','659d','0')")
    .run().lastInsertRowid;

  // Echter Todesfall: Gestorben am 20.12.2026, aber erst am 02.01.2027 erkannt.
  // start_date der announced-Saison ist 2027-01-01 → died_at (2026-12-20) liegt
  // VOR dem Start, detection liegt NACH dem Start.
  const cid = db
    .getDb()
    .prepare(
      `INSERT INTO celebs (name, name_key, wiki_url, wikidata_id, is_alive,
         died_at, death_detected_at, death_confirmed, wiki_confirmed)
       VALUES ('Dec Corpse','deccorpse','https://en.wikipedia.org/wiki/Dec_Corpse','QDec',
         0, '2026-12-20', '2027-01-02 06:00:00', 0, 1)`
    )
    .run().lastInsertRowid;
  db.getDb()
    .prepare("INSERT INTO picks (player_id, celeb_id, season_id) VALUES (?, ?, ?)")
    .run(pid, cid, season.id);

  // F14b: ein Wiki-Todestag vor dem Start muss gewarnt werden, obwohl die
  // Erkennung nach dem Start liegt.
  const rows = db.getAnnouncedPreStartDeathsUnwarned(season.id);
  const mine = rows.find((r) => r.celeb_id === cid);
  assert.ok(mine, "died_at < start_date must warn even when detected after start");
  assert.strictEqual(mine.celeb_died_at, "2026-12-20");

  // Gegenprobe (F14b): KEIN Wiki-Datum + Erkennung NACH dem Start -> KEINE Warnung.
  const lateNoDate = db
    .getDb()
    .prepare(
      `INSERT INTO celebs (name, name_key, wiki_url, wikidata_id, is_alive,
         died_at, death_detected_at, death_confirmed, wiki_confirmed)
       VALUES ('Late Unknown','lateunknown','https://en.wikipedia.org/wiki/Late_Unknown','QLate',
         0, NULL, '2027-01-05 10:00:00', 0, 1)`
    )
    .run().lastInsertRowid;
  db.getDb()
    .prepare("INSERT INTO picks (player_id, celeb_id, season_id) VALUES (?, ?, ?)")
    .run(pid, lateNoDate, season.id);
  const rows2 = db.getAnnouncedPreStartDeathsUnwarned(season.id);
  assert.ok(
    !rows2.some((r) => r.celeb_id === lateNoDate),
    "detected-after-start without a wiki date must NOT count as pre-start"
  );

  // Positive Kontrolle: gleiche datumslose Zeile, aber erkannnt VOR dem Start.
  const earlyNoDate = db
    .getDb()
    .prepare(
      `INSERT INTO celebs (name, name_key, wiki_url, wikidata_id, is_alive,
         died_at, death_detected_at, death_confirmed, wiki_confirmed)
       VALUES ('Early Unknown','earlyunknown','https://en.wikipedia.org/wiki/Early_Unknown','QEarly',
         0, NULL, '2026-12-28 02:00:00', 0, 1)`
    )
    .run().lastInsertRowid;
  db.getDb()
    .prepare("INSERT INTO picks (player_id, celeb_id, season_id) VALUES (?, ?, ?)")
    .run(pid, earlyNoDate, season.id);
  const rows3 = db.getAnnouncedPreStartDeathsUnwarned(season.id);
  assert.ok(
    rows3.some((r) => r.celeb_id === earlyNoDate),
    "detected-before-start without a wiki date still warns"
  );
});

const assistant = require("../src/discord/pick-assistant");

test("url-target: Link geht an den passenden Namen, sonst nur eindeutig", () => {
  const entries = [
    { id: 1, raw_name: "Bill Murray", link_status: "linked" },
    { id: 2, raw_name: "Chris Evans", link_status: "ambiguous" },
    { id: 3, raw_name: "Tom Hanks", link_status: "pending" },
  ];
  // Name passt: auch ein schon verknüpfter Eintrag (Korrektur)
  assert.strictEqual(assistant.targetForUrlPaste(entries, "https://en.wikipedia.org/wiki/Bill_Murray").id, 1);
  assert.strictEqual(assistant.targetForUrlPaste(entries, "https://en.wikipedia.org/wiki/Chris_Evans_(actor)").id, 2);
  // kein Name passt, zwei offen -> nachfragen
  assert.strictEqual(typeof assistant.targetForUrlPaste(entries, "https://en.wikipedia.org/wiki/X"), "symbol");
  // genau einer offen
  assert.strictEqual(assistant.targetForUrlPaste(entries.slice(0, 2), "https://en.wikipedia.org/wiki/X").id, 2);
  // nichts offen -> neuer Name
  assert.strictEqual(assistant.targetForUrlPaste(entries.slice(0, 1), "https://en.wikipedia.org/wiki/X"), null);
});

test("command regexes match user input", () => {
  assert.ok(assistant.WIKI_URL_RE.test("https://en.wikipedia.org/wiki/Keanu_Reeves"));
  assert.ok(assistant.WIKI_URL_RE.test("de.wikipedia.org/wiki/Karl_Lagerfeld"));
  assert.ok(!assistant.WIKI_URL_RE.test("Keanu Reeves"));
  assert.ok(assistant.LINK_URL_RE.test("link 3 https://en.wikipedia.org/wiki/X"));
  assert.ok(assistant.LINK_URL_RE.test("link 2 de.wikipedia.org/wiki/X"));
  assert.ok(assistant.WRONG_RE.test("falsch"));
  assert.ok(assistant.WRONG_RE.test("falsch 3"));
  assert.ok(assistant.WRONG_RE.test("nein 2"));
});

test("R2-2: relink ohne qid löscht das alte qid (kein COALESCE-Stale)", () => {
  const season = db.getAnnouncedSeason();
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('R2T','657','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);
  db.addDraftNames(draft.id, ["Alpha Test"]);
  const e = db.listDraftEntries(draft.id)[0];

  // erst Person A mit qid QA verlinken
  db.setDraftEntryLinked(e.id, {
    wikiUrl: "https://en.wikipedia.org/wiki/Alpha_Test",
    wikiNorm: "alpha test",
    qid: "QA",
    linkStatus: "linked",
  });
  assert.strictEqual(db.listDraftEntries(draft.id)[0].qid, "QA");

  // relink auf Person B OHNE qid (Seite hat keine Wikidata) → QA muss weg
  db.setDraftEntryLinked(e.id, {
    wikiUrl: "https://en.wikipedia.org/wiki/Beta_Test",
    wikiNorm: "beta test",
    qid: null,
    linkStatus: "linked",
  });
  const after = db.listDraftEntries(draft.id)[0];
  assert.strictEqual(after.qid, null, "stale qid must be cleared on relink");
  assert.strictEqual(after.wiki_norm, "beta test");

  // qid undefined = Teil nicht angefasst (z.B. nur linkStatus-Update)
  db.setDraftEntryLinked(e.id, { wikiUrl: "https://en.wikipedia.org/wiki/Beta_Test", wikiNorm: "beta test", qid: "QB", linkStatus: "linked" });
  db.setDraftEntryLinked(e.id, { linkStatus: "linked" });
  assert.strictEqual(db.listDraftEntries(draft.id)[0].qid, "QB", "undefined qid keeps existing");
});

test("R2-3: Confirm (ohne Alter-Button) übernimmt Alter auf picks.age_at_pick", () => {
  db.openAnnouncedSeason({ year: 2027, startDate: "2027-01-01", channelId: "c1", note: null });
  const season = db.getAnnouncedSeason();
  assert.ok(season, "announced season must exist");
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('R2A','658','0')")
    .run().lastInsertRowid;
  const c = db.findOrCreateCeleb({ name: "Aged Person", age: null });
  db.getDb()
    .prepare("INSERT INTO picks (player_id, celeb_id, season_id, age_at_pick) VALUES (?, ?, ?, NULL)")
    .run(pid, c.celeb.id, season.id);
  // Die Queue-Zeile MUSS die announced-Saison tragen, damit applyWikiConfirm
  // in den announced-Zweig läuft (sonst läuft der 2026er-Branch).
  db.enqueueReview(c.celeb.id, {
    wikiUrl: "https://en.wikipedia.org/wiki/Aged_Person",
    wikiNorm: "en:aged_person",
    proposedAge: 67,
  }, { seasonId: season.id });

  db.applyWikiConfirm(c.celeb.id, {
    wikiUrl: "https://en.wikipedia.org/wiki/Aged_Person",
    wikiNorm: "en:aged_person",
    age: 67,
    manualOnly: false,
  });

  const pick = db
    .getDb()
    .prepare("SELECT age_at_pick FROM picks WHERE celeb_id = ? AND season_id = ?")
    .get(c.celeb.id, season.id);
  assert.strictEqual(pick.age_at_pick, 67, "confirm alone must fill picks.age_at_pick");
});

// ---- Tipp-Assistent DM-Flow-Tests (F09/F10/F19a) ----

/** Baut eine Fake-DM (ctx + msg + author) für tryConsumePickMessage. */
function fakeCtx(authorId, displayName, opts = {}) {
  const replies = [];
  const sends = [];
  const chan = {
    id: "chan",
    replies,
    sends,
    async reply(...args) {
      replies.push(args);
      return null;
    },
    async send(...args) {
      sends.push(args);
      return { edit: async () => {} };
    },
  };
  const client = {
    channels: { fetch: async () => null },
    users: { fetch: async () => null },
  };
  const ctx = {
    client,
    config: {
      ...loadConfig(),
      maxPicksPerPlayer: opts.maxPicksPerPlayer ?? 50,
      minPicksPerPlayer: opts.minPicksPerPlayer ?? loadConfig().minPicksPerPlayer ?? 3,
      channelLog: "",
    },
  };
  const msg = {
    guildId: null,
    channel: chan,
    author: { id: String(authorId), username: displayName || String(authorId) },
    content: "",
    reply: (...args) => chan.reply(...args),
  };
  return { ctx, msg };
}

function lastReply(replies) {
  return replies.length ? String(replies[replies.length - 1][0]?.content ?? replies[replies.length - 1][0]) : "";
}

async function sendPick(ctx, msg, text) {
  msg.content = String(text);
  return assistant.tryConsumePickMessage(ctx, msg);
}

function playerId(authorId) {
  return db
    .getDb()
    .prepare("SELECT id FROM players WHERE discord_user_id = ?")
    .get(String(authorId))?.id || null;
}

function draftFor(authorId, seasonId) {
  const pid = playerId(authorId);
  return pid ? db.getDraftForPlayer(pid, seasonId) : null;
}

/** Laufender Auto-Resolver ist fire-and-forget — in Tests nachlaufen lassen. */
const settle = () => new Promise((r) => setTimeout(r, 20));

test("F10: second paste of same name does not add a second line and reports Duplikat", async () => {
  const season = db.getAnnouncedSeason();
  const { ctx, msg } = fakeCtx("F10user", "F10 User");
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('F10 User','F10user','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);

  // erste DM: Merkel
  await sendPick(ctx, msg, "Merkel");
  await settle();
  let entries = db.listDraftEntries(draft.id);
  assert.strictEqual(entries.length, 1, "first Merkel lands in draft");
  const firstId = entries[0].id;

  // zweite DM: Merkel erneut -> KEINE neue Zeile, Doppel-Meldung
  const res = await sendPick(ctx, msg, "Merkel");
  assert.strictEqual(res, true, "message consumed");
  await settle();
  entries = db.listDraftEntries(draft.id);
  assert.strictEqual(entries.length, 1, "second Merkel must not add a line");
  assert.strictEqual(entries[0].id, firstId, "original line untouched");
  const text = msg.channel.replies.map((r) => String(r[0]?.content ?? r[0])).join("\n");
  assert.match(text, /Doppelt/i, "DM names the duplicate");
});

test("F10: different accent case is still the same name across DMs", async () => {
  const season = db.getAnnouncedSeason();
  const { ctx, msg } = fakeCtx("F10buser", "F10b User");
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('F10b','F10buser','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);
  await sendPick(ctx, msg, "Jürgen Müller");
  await settle();
  await sendPick(ctx, msg, "Jurgen Muller");
  await settle();
  assert.strictEqual(db.listDraftEntries(draft.id).length, 1, "accent-normalized duplicate must fold");
});

test("F09: `ändern 3 Neuer Name` changes line 3 and adds NO new name", async () => {
  const season = db.getAnnouncedSeason();
  const { ctx, msg } = fakeCtx("F09user", "F09 User");
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('F09 User','F09user','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);
  db.addDraftNames(draft.id, ["Person A", "Person B", "Person C"]);

  const res = await sendPick(ctx, msg, "ändern 3 Neuer Name");
  assert.strictEqual(res, true, "CHANGE command consumed");
  await settle();
  const entries = db.listDraftEntries(draft.id);
  assert.strictEqual(entries.length, 3, "no new name appended");
  assert.strictEqual(entries[2].raw_name, "Neuer Name", "line 3 replaced");
});

test("F09: regex also matches aendere/ändere/change variants", () => {
  for (const cmd of ["aendere 2 X", "ändere 1 Y", "aendern 2 Z", "change 1 Foo", "ändern 2 Bar"]) {
    assert.ok(assistant.CHANGE_RE.test(cmd), `CHANGE_RE must match: ${cmd}`);
  }
  assert.ok(!assistant.CHANGE_RE.test("ändern Foo"), "no number -> no match");
});

test("F09/F26: command-like typo is rejected with a sentence, not imported as a name", async () => {
  const season = db.getAnnouncedSeason();
  const { ctx, msg } = fakeCtx("F09cuser", "F09c");
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('F09c','F09cuser','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);

  const res = await sendPick(ctx, msg, "aendrn 3 Jemand");
  // F26: eine unbekannte Befehlzeile wird NICHT mehr still verworfen (keine
  // „false ohne Antwort“) — sie wird mit einem Satz abgelehnt und verbraucht.
  assert.strictEqual(res, true, "command-like line consumed (F26, not silent)");
  assert.match(lastReply(msg.channel.replies), /unbekannten Befehl/i, "rejected with a sentence");
  assert.strictEqual(db.listDraftEntries(draft.id).length, 0, "no draft entry created");
});

test("F19a: fertig on empty draft says names missing, not unknown name", async () => {
  const season = db.getAnnouncedSeason();
  const { ctx, msg } = fakeCtx("F19auser", "F19a");
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('F19a','F19auser','0')")
    .run().lastInsertRowid;
  db.getOrCreateDraft(pid, season.id);

  const res = await sendPick(ctx, msg, "fertig");
  assert.strictEqual(res, true);
  const text = lastReply(msg.channel.replies);
  assert.match(text, /noch keine Namen/i, "empty draft gets its own message");
  assert.ok(!/unklar/i.test(text), "must not say 'unklar'");
});

test("F10: truncation text no longer suggests splitting into multiple DMs", async () => {
  const season = db.getAnnouncedSeason();
  const { ctx, msg } = fakeCtx("F10tuser", "F10t", { maxPicksPerPlayer: 5 });
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('F10t','F10tuser','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);
  db.addDraftNames(draft.id, ["Keep A", "Keep B", "Keep C", "Keep D"], { maxNames: 5 });

  const res = await sendPick(ctx, msg, "A; B; C; D; E; F; G; H");
  assert.strictEqual(res, true);
  await settle();
  const text = lastReply(msg.channel.replies);
  assert.match(text, /erkannt/i, "recognized count mentioned");
  assert.ok(!/mehrere Meldungen/i.test(text), "splitting hint removed");
  assert.match(text, /entfernen/i, "only 'removing' frees space");
  assert.strictEqual(db.listDraftEntries(draft.id).length, 5, "cap reached");
});

// ---- F08: Wiki-URL-Auflösung und Race-Schutz ----

function rawEntry(authorId, seasonId, index = 0) {
  const pid = playerId(authorId);
  const draft = db.getDraftForPlayer(pid, seasonId);
  return db.listDraftEntries(draft.id)[index];
}

test("F08: bare URL binds to the entry, claim survives until lookup resolves", async () => {
  const season = db.getAnnouncedSeason();
  const { ctx, msg } = fakeCtx("F08user", "F08 User");
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('F08 User','F08user','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);
  db.addDraftNames(draft.id, ["Manuel Person"]);

  // lookupUrl auf „Erfolg” schalten, damit der Link-Pfad durchläuft
  const origLookup = pageLookup.lookupUrl;
  pageLookup.lookupUrl = async (ua, url) => ({
    wikiUrl: "https://en.wikipedia.org/wiki/Resolved_Page",
    wikiNorm: "en:resolved_page",
    qid: "QR",
    proposedAge: 42,
    title: "Resolved Page",
    candidates: [],
  });
  try {
    const res = await sendPick(ctx, msg, "https://de.wikipedia.org/wiki/Manuel_Person");
    assert.strictEqual(res, true, "bare URL consumed");
    await settle();
    const e = rawEntry("F08user", season.id);
    assert.strictEqual(e.link_status, "linked", "URL resolved the entry");
    assert.strictEqual(e.wiki_norm, "en:resolved_page");
  } finally {
    pageLookup.lookupUrl = origLookup;
  }
});

test("F08: failed URL leaves the entry NOT pending (no fertig deadlock)", async () => {
  const season = db.getAnnouncedSeason();
  const { ctx, msg } = fakeCtx("F08buser", "F08b");
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('F08b','F08buser','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);
  db.addDraftNames(draft.id, ["Mister Fail"]);

  // lookupUrl bleibt der Stub, der WIRFT -> Link-Pfad fängt, markiert unlinked
  const res = await sendPick(ctx, msg, "https://en.wikipedia.org/wiki/Nope");
  assert.strictEqual(res, true);
  await settle();
  const e = rawEntry("F08buser", season.id);
  assert.strictEqual(e.link_status, "unlinked", "failed URL must not stay pending (F8/F08a)");
});

test("F08: link N <url> while a resolver run is active is NOT ignored (rerun + interrupt)", async () => {
  const season = db.getAnnouncedSeason();
  const { ctx, msg } = fakeCtx("F08cuser", "F08c");
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('F08c','F08cuser','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);
  db.addDraftNames(draft.id, ["Ziel Person", "Andere Person"]);
  const entries = db.listDraftEntries(draft.id);

  // laufenden Auto-Lauf simulieren und `link 1 <url>` schicken
  const origLookup = pageLookup.lookupUrl;
  pageLookup.lookupUrl = async () => {
    await new Promise((r) => setTimeout(r, 5));
    return { wikiUrl: "https://en.wikipedia.org/wiki/Keanu_Reeves", wikiNorm: "en:keanu_reeves", qid: "Q1", proposedAge: 60, title: "Keanu Reeves", candidates: [] };
  };
  try {
    await assistant.resolvePendingSynchronous(ctx, msg.channel, "F08cuser", season, draft.id, "add");
    assert.strictEqual(assistant.busyUsers.has("F08cuser"), false, "run must clear busyUsers in finally");
    assert.strictEqual(assistant.interruptUsers.has("F08cuser"), false, "interrupt cleared after real run");

    // jetzt eine DM während eines laufenden Runs (busyUsers set) -> wird NICHT drippt
    assistant.busyUsers.add("F08cuser");
    try {
      const res = await sendPick(ctx, msg, "link 1 https://en.wikipedia.org/wiki/Keanu_Reeves");
      assert.strictEqual(res, true, "link DM consumed even while busy");
      assert.strictEqual(assistant.rerunUsers.has("F08cuser"), true, "rerun requested so the link is applied");
      assert.strictEqual(assistant.interruptUsers.has("F08cuser"), true, "running resolver interrupted");
      // Claim ist bereits in der Zeile gespeichert
      const e = db.listDraftEntries(draft.id)[0];
      assert.strictEqual(e.link_status, "pending", "entry claimed pending");
      assert.ok(/keanu/i.test(String(e.wiki_url)), "URL stored in draft line before async");
    } finally {
      assistant.busyUsers.delete("F08cuser");
      assistant.interruptUsers.delete("F08cuser");
      assistant.rerunUsers.delete("F08cuser");
    }
  } finally {
    pageLookup.lookupUrl = origLookup;
  }
});

// ---- F22: Interrupt während der Auflösung darf pendings NICHT hängen lassen ----

/**
 * F22: Eine `link N <url>`-DM während eines laufenden Auto-Resolvers muss am
 * Ende die geclaimte Zeile abschließen (linked/unlinked) — und die übrigen
 * pending-Zeilen müssen trotz Interrupt weiter aufgelöst werden, damit `fertig`
 * nicht mehr „Ein Name ist noch unklar“ sagt.
 */
test("F22: link N while busy -> claimed URL resolved, all entries finalized (no pending left)", async () => {
  const season = db.getAnnouncedSeason();
  const { ctx, msg } = fakeCtx("F22user", "F22");
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('F22','F22user','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);
  db.addDraftNames(draft.id, ["Ziel F22", "Nebenperson Two"]);

  let lookupCalls = 0;
  let proposeCalls = 0;
  const origLookup = pageLookup.lookupUrl;
  const origPropose = pageLookup.proposeWikiForName;
  // Auto-Propose für „Nebenperson Two“ braucht etwas Zeit, damit die link-DM
  // während des laufenden Laufs eintrifft; liefert eine sauber linkbare Proposal.
  pageLookup.proposeWikiForName = async (ua, name) => {
    proposeCalls++;
    await new Promise((r) => setTimeout(r, 15));
    return {
      wikiUrl: `https://en.wikipedia.org/wiki/${name.replace(/ /g, "_")}`,
      wikiNorm: `en:${name.toLowerCase().replace(/ /g, "_")}`,
      qid: "Q" + name.length,
      proposedAge: 30,
      title: name,
      candidates: [],
    };
  };
  pageLookup.lookupUrl = async () => {
    lookupCalls++;
    await new Promise((r) => setTimeout(r, 4));
    return { wikiUrl: "https://en.wikipedia.org/wiki/Ziel_F22", wikiNorm: "en:ziel_f22", qid: "QZ", proposedAge: 44, title: "Ziel F22", candidates: [] };
  };
  try {
    // Echten Auto-Lauf starten (fire-and-forget wie in Produktion).
    const started = (async () => {
      await assistant.resolvePendingSynchronous(ctx, msg.channel, "F22user", season, draft.id, "add");
    })();
    // Kurz warten, bis der Lauf die erste Zeile IN Bearbeitung hat (15ms-Propose).
    await new Promise((r) => setTimeout(r, 5));
    // Jetzt die link-DM während busy: Claim wird gespeichert, rerun+interrupt.
    const res = await sendPick(ctx, msg, "link 1 https://en.wikipedia.org/wiki/Ziel_F22");
    assert.strictEqual(res, true, "link DM consumed while busy");
    const claimed = db.listDraftEntries(draft.id).find((e) => e.raw_name === "Ziel F22");
    assert.strictEqual(claimed.link_status, "pending", "entry claimed pending");
    assert.match(String(claimed.wiki_url), /Ziel_F22/, "URL stored as claim");

    // Lauf + Nachlauf abschließen lassen.
    await started;
    await settle();

    assert.strictEqual(assistant.busyUsers.has("F22user"), false, "busyUsers cleared after all runs");
    assert.strictEqual(assistant.interruptUsers.has("F22user"), false, "interrupt cleared");
    assert.strictEqual(assistant.rerunUsers.has("F22user"), false, "rerun drained after finally rerun");

    const entries = db.listDraftEntries(draft.id);
    assert.strictEqual(entries.length, 2, "two draft entries");
    const linkEntry = entries.find((e) => e.raw_name === "Ziel F22");
    const other = entries.find((e) => e.raw_name === "Nebenperson Two");
    // Erster Eintrag: der gesperrte Claim wurde über lookupUrl aufgelöst.
    assert.strictEqual(linkEntry.link_status, "linked", "claimed URL entry ends linked");
    assert.strictEqual(linkEntry.wiki_norm, "en:ziel_f22", "URL lookup applied");
    // Zweiter Eintrag: Auto-Propose darf trotz Interrupt weiterlaufen.
    assert.strictEqual(other.link_status, "linked", "second pending entry also resolved (kein pending-Falle)");
    assert.ok(lookupCalls >= 1, "lookupUrl called for the claimed URL");
    assert.ok(proposeCalls >= 1, "proposeWikiForName called for the second entry");

    // `fertig` muss ohne „unklar“ durchgehen und die Picks anlegen.
    const fin = db.finalizeDraft(pid, season.id);
    assert.strictEqual(fin.blocked, undefined, "no pending blocks finalize (F22)");
    assert.ok(fin.added === 2, "both entries become picks");
  } finally {
    assistant.busyUsers.delete("F22user");
    assistant.interruptUsers.delete("F22user");
    assistant.rerunUsers.delete("F22user");
    pageLookup.lookupUrl = origLookup;
    pageLookup.proposeWikiForName = origPropose;
  }
});

/**
 * Paste im respondPick-Fenster, solange busyUsers den User noch hat:
 * die Zeile wird nicht gespeichert (M12). Die Namen, die der Lauf schon
 * hatte, werden trotzdem zu Ende zugeordnet.
 */
test("F22: paste while busy is not stored; in-flight names still resolve", async () => {
  const season = db.getAnnouncedSeason();
  const { ctx, msg } = fakeCtx("F22buser", "F22b");
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('F22b','F22buser','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);
  db.addDraftNames(draft.id, ["Erste F22b", "Zweite F22b"]);

  const origPropose = pageLookup.proposeWikiForName;
  const origLookup = pageLookup.lookupUrl;
  pageLookup.proposeWikiForName = async (ua, name) => ({
    wikiUrl: `https://en.wikipedia.org/wiki/${name.replace(/ /g, "_")}`,
    wikiNorm: `en:${name.toLowerCase().replace(/ /g, "_")}`,
    qid: "Q" + name.length,
    proposedAge: 30,
    title: name,
    candidates: [],
  });
  pageLookup.lookupUrl = async () => ({ wikiUrl: "https://en.wikipedia.org/wiki/X", wikiNorm: "en:x", qid: "QX", proposedAge: 30, title: "X", candidates: [] });
  try {
    // Channel mit verzögertem/beobachtetem respondPick-Send (F22-Fenster).
    const enteredRespondPick = gate();
    const originalSend = msg.channel.send.bind(msg.channel);
    msg.channel.send = async (...args) => {
      // respondPick sendet ein Embed — das ist das Fenster nach der Schleife.
      // Fortschritt heißt seit M12 „Ordne zu…“ / „Zuordnung fertig.“, nicht „Auflösung“.
      const content = String(args[0]?.content ?? "");
      const progress =
        content.startsWith("Ordne zu") ||
        content.startsWith("Zuordnung") ||
        content.startsWith("Auflösung");
      if (!progress) {
        enteredRespondPick.open();
      }
      await new Promise((r) => setTimeout(r, 8));
      return originalSend(...args);
    };

    // Noch nicht künstlich busy setzen — der echte Lauf soll selbst busy setzen.
    const started = (async () => {
      await assistant.resolvePendingSynchronous(ctx, msg.channel, "F22buser", season, draft.id, "add");
    })();
    // Warten, bis der Lauf die Schleife beendet hat und bei respondPick ist.
    await enteredRespondPick.promise;

    // Namen-Paste, während der Lauf noch busy ist: nicht speichern (M12).
    const addRes = await sendPick(ctx, msg, "Dritte F22b");
    assert.strictEqual(addRes, true);
    const busyText = msg.channel.replies.map((r) => String(r[0]?.content ?? r[0])).join("\n");
    assert.match(busyText, /Zuordnung fertig/);

    // Rest des Laufs abschließen. Die schon im Draft stehenden Namen werden fertig.
    await started;
    await settle();

    const entries = db.listDraftEntries(draft.id);
    const rest = entries.filter((e) => e.link_status === "pending");
    assert.strictEqual(rest.length, 0, "no entry stays pending after the in-flight run");
    assert.strictEqual(entries.length, 2, "paste while busy is not stored");
    assert.ok(!entries.some((e) => e.raw_name === "Dritte F22b"));
    assert.strictEqual(assistant.busyUsers.has("F22buser"), false, "busy cleared after finally rerun");
    assert.strictEqual(assistant.rerunUsers.has("F22buser"), false, "rerun drained");
  } finally {
    assistant.busyUsers.delete("F22buser");
    assistant.interruptUsers.delete("F22buser");
    assistant.rerunUsers.delete("F22buser");
    pageLookup.lookupUrl = origLookup;
    pageLookup.proposeWikiForName = origPropose;
  }
});

/** Baut eine Fake-pka:pick-Interaktion auf msg.channel für handlePickInteraction. */
function fakePickSelectInteraction(ctx, msg, entryId, valueIndex = 0) {
  return {
    isStringSelectMenu: () => true,
    customId: `pka:pick:${entryId}`,
    deferred: false,
    deferUpdate: async () => {},
    editReply: async () => {},
    followUp: async () => {},
    channel: msg.channel,
    user: { id: msg.author.id },
    values: [String(valueIndex)],
  };
}

/**
 * F22: Ein pka:pick-Select während eines laufenden Auto-Laufs muss denselben
 * Nachlauf anstoßen wie die URL-Pfade — sonst bleiben übrige pending-Namen
 * liegen (REVIEW-4: „Select muss denselben Nachlauf anstoßen“).
 */
test("F22: select while busy triggers finally rerun, leftover entries resolved", async () => {
  const season = db.getAnnouncedSeason();
  const { ctx, msg } = fakeCtx("F22suser", "F22s");
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('F22s','F22suser','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);

  // Eintrag 1: bereits ambiguous (mit Kandidaten) — der wird per Select gewählt.
  const ambiguous = db
    .getDb()
    .prepare(
      `INSERT INTO pick_draft_entries (draft_id, position, raw_name, link_status, candidates_json)
       VALUES (?, 1, 'Ambigu F22s', 'ambiguous', ?)`
    )
    .run(
      draft.id,
      JSON.stringify([
        { title: "Kandidat A", url: "https://en.wikipedia.org/wiki/Kandidat_A", norm: "en:kandidat_a", qid: "QA", proposedAge: 50 },
        { title: "Kandidat B", url: "https://en.wikipedia.org/wiki/Kandidat_B", norm: "en:kandidat_b", qid: "QB", proposedAge: 51 },
      ])
    ).lastInsertRowid;
  // Eintrag 2: pending, muss vom Nachlauf aufgelöst werden.
  db.getDb()
    .prepare(
      `INSERT INTO pick_draft_entries (draft_id, position, raw_name, link_status)
       VALUES (?, 2, 'Rest F22s', 'pending')`
    )
    .run(draft.id);

  const origLookup = pageLookup.lookupUrl;
  const origPropose = pageLookup.proposeWikiForName;
  pageLookup.proposeWikiForName = async (ua, name) => {
    await new Promise((r) => setTimeout(r, 15)); // laufender Lauf bleibt offen
    return {
      wikiUrl: `https://en.wikipedia.org/wiki/${name.replace(/ /g, "_")}`,
      wikiNorm: `en:${name.toLowerCase().replace(/ /g, "_")}`,
      qid: "Q" + name.length,
      proposedAge: 30,
      title: name,
      candidates: [],
    };
  };
  pageLookup.lookupUrl = async () => ({ wikiUrl: "https://en.wikipedia.org/wiki/X", wikiNorm: "en:x", qid: "QX", proposedAge: 30, title: "X", candidates: [] });
  try {
    const started = (async () => {
      await assistant.resolvePendingSynchronous(ctx, msg.channel, "F22suser", season, draft.id, "add");
    })();
    await new Promise((r) => setTimeout(r, 5));
    // Sicherstellen, dass der Lauf wirklich noch läuft (busy gesetzt).
    assert.strictEqual(assistant.busyUsers.has("F22suser"), true, "resolver run still in flight");
    // Select während des Laufs: wählt Kandidat A für den ambiguous Eintrag.
    const interaction = fakePickSelectInteraction(ctx, msg, ambiguous, 0);
    const didPick = await assistant.handlePickInteraction(ctx, interaction);
    assert.strictEqual(didPick, true, "select handled");
    assert.strictEqual(assistant.rerunUsers.has("F22suser"), true, "select requests rerun while busy (F22)");

    await started;
    await settle();

    assert.strictEqual(assistant.busyUsers.has("F22suser"), false, "busy cleared after finally rerun");
    assert.strictEqual(assistant.rerunUsers.has("F22suser"), false, "rerun drained");
    const entries = db.listDraftEntries(draft.id);
    assert.strictEqual(entries.length, 2, "two entries");
    const a = entries.find((e) => e.raw_name === "Ambigu F22s");
    const r = entries.find((e) => e.raw_name === "Rest F22s");
    assert.strictEqual(a.link_status, "linked", "selected entry linked");
    assert.strictEqual(a.wiki_norm, "en:kandidat_a", "chosen candidate applied");
    assert.strictEqual(r.link_status, "linked", "leftover pending resolved by finally rerun (F22 select path)");
  } finally {
    assistant.busyUsers.delete("F22suser");
    assistant.interruptUsers.delete("F22suser");
    assistant.rerunUsers.delete("F22suser");
    pageLookup.lookupUrl = origLookup;
    pageLookup.proposeWikiForName = origPropose;
  }
});

/** Kleiner Gate-Helfer: await gate.promise; gate.open() setzt ihn frei. */
function gate() {
  let open;
  const promise = new Promise((r) => {
    open = r;
  });
  return { promise, open };
}

test("F26: names containing a number are stored (Boeing 737 Max / Apollo 13 Crew)", async () => {
  const season = db.getAnnouncedSeason();
  const { ctx, msg } = fakeCtx("F26user", "F26");
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('F26','F26user','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);

  const res = await sendPick(ctx, msg, "Boeing 737 Max; Apollo 13 Crew");
  await settle();
  assert.strictEqual(res, true, "names with numbers consumed");
  const entries = db.listDraftEntries(draft.id);
  assert.strictEqual(entries.length, 2, "both numbered names stored");
  assert.strictEqual(entries[0].raw_name, "Boeing 737 Max");
  assert.strictEqual(entries[1].raw_name, "Apollo 13 Crew");
});

test("F26: command-line inside a multi-line DM is rejected loudly, peers still stored", async () => {
  const season = db.getAnnouncedSeason();
  const { ctx, msg } = fakeCtx("F26buser", "F26b");
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('F26b','F26buser','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);

  const res = await sendPick(ctx, msg, "Keanu Reeves\nändern 3 Neuer Name");
  await settle();
  assert.strictEqual(res, true, "DM consumed");
  const entries = db.listDraftEntries(draft.id);
  const names = entries.map((e) => e.raw_name);
  assert.ok(names.includes("Keanu Reeves"), "real name still stored");
  assert.ok(!names.includes("ändern 3 Neuer Name"), "command line not stored as name");
  const text = msg.channel.replies.map((r) => String(r[0]?.content ?? r[0])).join("\n");
  assert.match(text, /Befehl/i, "command line named in the reply, not silently swallowed");
});

function replyText(msg) {
  return msg.channel.replies.map((r) => String(r[0]?.content ?? r[0])).join("\n");
}

test("closed, not-open and channel-missing get their sentence and do not add names", async () => {
  const origPart = membership.canParticipate;
  const origAdd = db.addDraftNames;
  let adds = 0;
  db.addDraftNames = (...args) => {
    adds += 1;
    return origAdd(...args);
  };
  const season = db.getAnnouncedSeason();
  const cases = [
    [{ ok: false, reason: "closed", season: { year: 2026 } }, "Die Tippzeit für 2026 ist vorbei, deine Liste ist zu."],
    [{ ok: false, reason: "not-open" }, "Die Anmeldung ist noch nicht offen. Sobald sie aufgeht, schreibst du die Namen hierher."],
    [{ ok: false, reason: "channel-missing" }, "Den Anmeldekanal gibt es nicht mehr. Sag einem Admin Bescheid, ich habe nichts gespeichert."],
  ];
  try {
    for (const [part, sentence] of cases) {
      adds = 0;
      const { ctx, msg } = fakeCtx("gate-" + part.reason, "Gate");
      membership.canParticipate = async () => part;
      const res = await sendPick(ctx, msg, "Angela Merkel");
      assert.strictEqual(res, true, part.reason);
      assert.strictEqual(adds, 0, part.reason + " must not add names");
      assert.ok(replyText(msg).includes(sentence), replyText(msg));
    }
    assert.ok(season);
  } finally {
    membership.canParticipate = origPart;
    db.addDraftNames = origAdd;
  }
});

test("hallo is small talk; Merkel, Angela is stored as Angela Merkel", async () => {
  const origAdd = db.addDraftNames;
  const added = [];
  db.addDraftNames = (...args) => {
    added.push(args[1]);
    return origAdd(...args);
  };
  try {
    const { ctx, msg } = fakeCtx("smalltalk-m12", "Small");
    const hallo = await sendPick(ctx, msg, "hallo");
    assert.strictEqual(hallo, true);
    assert.match(replyText(msg), /nicht als Namen gelesen/);
    assert.strictEqual(added.length, 0);
    const comma = await sendPick(ctx, msg, "Merkel, Angela\nRobert Downey, Jr.");
    assert.strictEqual(comma, true);
    assert.deepStrictEqual(added.flat(), ["Angela Merkel", "Robert Downey, Jr."]);
  } finally {
    db.addDraftNames = origAdd;
  }
});

test("öffnen alone does not change a finalized draft", async () => {
  const season = db.getAnnouncedSeason();
  const { ctx, msg } = fakeCtx("offen-m12", "Offen");
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('Offen','offen-m12','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);
  db.addDraftNames(draft.id, ["Bleibt So"]);
  const entry = db.listDraftEntries(draft.id)[0];
  db.setDraftEntryLinked(entry.id, {
    wikiUrl: "https://en.wikipedia.org/wiki/Bleibt_So",
    wikiNorm: "en:bleibt_so",
    qid: "QBLEIBT",
    proposedAge: 40,
    linkStatus: "linked",
  });
  const fin = db.finalizeDraft(pid, season.id);
  assert.ok(fin.added === 1);
  const picksBefore = db.getAnnouncedSeasonPicksForPlayer(pid, season.id).length;
  const res = await sendPick(ctx, msg, "öffnen");
  assert.strictEqual(res, true);
  assert.strictEqual(db.getDraftForPlayer(pid, season.id).status, "finalized");
  assert.strictEqual(db.getAnnouncedSeasonPicksForPlayer(pid, season.id).length, picksBefore);
  assert.ok(!/ohne Tipps/.test(replyText(msg)));
});

test("first fertig with unlinked names the person and does not freeze; second fertig does", async () => {
  const season = db.getAnnouncedSeason();
  const active = db.getActiveSeason();
  // minPicks=1, damit der unlinked-Flow im Vordergrund bleibt (F26-Warnung ist eigener Test).
  const { ctx, msg } = fakeCtx("unlink-m12", "Unlink", { minPicksPerPlayer: 1 });
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('Unlink','unlink-m12','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);
  db.addDraftNames(draft.id, ["Angela Merkel"]);
  const entry = db.listDraftEntries(draft.id)[0];
  db.setDraftEntryLinked(entry.id, {
    linkStatus: "unlinked",
    qid: null,
    wikiNorm: "",
    wikiUrl: "",
  });
  // Laufender Pick, damit der zweite fertig keine Wiki-Suche in der Review anstößt.
  const cid = db
    .getDb()
    .prepare(
      `INSERT INTO celebs (name, name_key, is_alive, wiki_confirmed, exclude_from_auto)
       VALUES ('Angela Merkel', 'angela merkel', 1, 0, 0)`
    )
    .run().lastInsertRowid;
  const holder = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('Holder','holder-m12','0')")
    .run().lastInsertRowid;
  db.getDb().prepare("INSERT INTO picks (player_id, celeb_id, season_id) VALUES (?, ?, ?)").run(holder, cid, active.id);

  const first = await sendPick(ctx, msg, "fertig");
  assert.strictEqual(first, true);
  const firstText = replyText(msg);
  assert.match(firstText, /Angela Merkel/);
  assert.ok(!/eingefroren/i.test(firstText), firstText);
  assert.strictEqual(db.getDraftForPlayer(pid, season.id).status, "draft");

  msg.channel.replies.length = 0;
  const second = await sendPick(ctx, msg, "fertig");
  assert.strictEqual(second, true);
  assert.strictEqual(db.getDraftForPlayer(pid, season.id).status, "finalized");
});

test("fertig with too few names warns once, second fertig confirms", async () => {
  const season = db.getAnnouncedSeason();
  // minPicks=3: genau die Warnung, die der User mit 3 statt 50 erwartet.
  const { ctx, msg } = fakeCtx("few-m13", "Few", { minPicksPerPlayer: 3 });
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('Few','few-m13','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);
  db.addDraftNames(draft.id, ["Michael Douglas"]);
  const entry = db.listDraftEntries(draft.id)[0];
  db.setDraftEntryLinked(entry.id, {
    linkStatus: "linked",
    qid: "QM",
    wikiNorm: "en:michael_douglas",
    wikiUrl: "https://en.wikipedia.org/wiki/Michael_Douglas",
    resolvedName: "Michael Douglas",
  });
  db.getDb().prepare("UPDATE celebs SET wiki_confirmed = 0 WHERE id = ?").run(entry.celeb_id);

  const first = await sendPick(ctx, msg, "fertig");
  assert.strictEqual(first, true);
  const warn = lastReply(msg.channel.replies);
  assert.match(warn, /Nur \*\*1\*\* Namen auf der Liste \(erlaubt sind bis zu 50\)/);
  assert.match(warn, /Nochmal `fertig`/);
  assert.strictEqual(db.getDraftForPlayer(pid, season.id).status, "draft", "not frozen after warning");

  msg.channel.replies.length = 0;
  const second = await sendPick(ctx, msg, "fertig");
  assert.strictEqual(second, true);
  assert.strictEqual(db.getDraftForPlayer(pid, season.id).status, "finalized", "second fertig confirms");
});

test("worst case: foreign draft rowid and select index 9 do not write", async () => {
  const season = db.getAnnouncedSeason();
  const owner = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('Owner','owner-m12','0')")
    .run().lastInsertRowid;
  db.getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('Stranger','stranger-m12','0')")
    .run();
  const draft = db.getOrCreateDraft(owner, season.id);
  const candidates = [
    { title: "Kandidat A", url: "https://en.wikipedia.org/wiki/Kandidat_A", norm: "en:kandidat_a", qid: "QA", proposedAge: 50 },
    { title: "Kandidat B", url: "https://en.wikipedia.org/wiki/Kandidat_B", norm: "en:kandidat_b", qid: "QB", proposedAge: 51 },
  ];
  const entryId = db
    .getDb()
    .prepare(
      `INSERT INTO pick_draft_entries
         (draft_id, position, raw_name, link_status, wiki_url, candidates_json)
       VALUES (?, 1, 'Gleicher Name', 'ambiguous', 'https://en.wikipedia.org/wiki/Do_Not_Touch', ?)`
    )
    .run(draft.id, JSON.stringify(candidates)).lastInsertRowid;

  function rowSnapshot() {
    return db.getDb().prepare("SELECT wiki_url, wiki_norm, qid, link_status, candidates_json FROM pick_draft_entries WHERE id = ?").get(entryId);
  }
  function interaction(userId, value) {
    const notes = [];
    return {
      notes,
      isStringSelectMenu: () => true,
      customId: `pka:pick:${entryId}`,
      deferred: false,
      deferUpdate: async () => {},
      editReply: async () => {},
      followUp: async (payload) => {
        notes.push(payload);
      },
      channel: { async send() { return { edit: async () => {} }; }, async reply() {} },
      user: { id: String(userId) },
      values: [String(value)],
    };
  }

  const before = rowSnapshot();
  const { ctx } = fakeCtx("owner-m12", "Owner");
  const foreign = interaction("stranger-m12", 0);
  const handled = await assistant.handlePickInteraction(ctx, foreign);
  assert.strictEqual(handled, true);
  assert.deepStrictEqual(rowSnapshot(), before, "foreign user must not write the row");
  assert.match(String(foreign.notes[0]?.content || ""), /nicht deine offene Auswahl/);

  const outOfRange = interaction("owner-m12", 9);
  const handledRange = await assistant.handlePickInteraction(ctx, outOfRange);
  assert.strictEqual(handledRange, true);
  assert.deepStrictEqual(rowSnapshot(), before, "index 9 with two candidates must not write");
  assert.match(String(outOfRange.notes[0]?.content || ""), /nicht deine offene Auswahl/);

  db.getDb()
    .prepare("UPDATE pick_draft_entries SET link_status = 'linked', qid = 'QA', wiki_norm = 'en:kandidat_a' WHERE id = ?")
    .run(entryId);
  const linked = rowSnapshot();
  const again = interaction("owner-m12", 0);
  const handledAgain = await assistant.handlePickInteraction(ctx, again);
  assert.strictEqual(handledAgain, true);
  assert.deepStrictEqual(rowSnapshot(), linked, "second click must not write");
  assert.match(String(again.notes[0]?.content || ""), /Schon gewählt: Kandidat A/);
});

test("announce channel warns only on a REPLY to the announcement, ignores normal chat", async () => {
  const season = db.getAnnouncedSeason();
  const msgId = "m-announce-2027";
  db.setSeasonAnnounceMessage(season.id, msgId);

  // Fall 1: normale Kanalnachricht (kein Reply auf die Ankündigung) → KEIN Hinweis.
  const { ctx, msg } = fakeCtx("chan-m12", "Chan");
  msg.guildId = "guild-test";
  msg.channelId = season.announce_channel_id;
  msg.reference = undefined;
  const normal = await sendPick(ctx, msg, "Angela Merkel");
  assert.strictEqual(normal, false, "normal chat in announce channel is NOT claimed");
  assert.strictEqual(msg.channel.replies.length, 0, "no DM hint for normal chat");
  assert.strictEqual(playerId("chan-m12"), null);

  // Fall 2: Reply auf das Ankündigungs-Embed → Hinweis „Namen nur per DM“.
  msg.channel.replies.length = 0;
  msg.reference = { messageId: msgId };
  const replyRes = await sendPick(ctx, msg, "Angela Merkel");
  assert.strictEqual(replyRes, true, "reply to announcement is claimed");
  assert.match(replyText(msg), /Namen nur per DM/);
  assert.strictEqual(playerId("chan-m12"), null);

  // Fall 3: Reply auf eine ANDERE Nachricht → kein Hinweis.
  msg.channel.replies.length = 0;
  msg.reference = { messageId: "m-some-other" };
  const foreign = await sendPick(ctx, msg, "Angela Merkel");
  assert.strictEqual(foreign, false, "reply to another message is not claimed");
  assert.strictEqual(msg.channel.replies.length, 0);

  // Fall 4: anderer Kanal → immer false.
  msg.channel.replies.length = 0;
  msg.channelId = "some-other-channel";
  msg.reference = { messageId: msgId };
  const other = await sendPick(ctx, msg, "Angela Merkel");
  assert.strictEqual(other, false);
  assert.strictEqual(msg.channel.replies.length, 0);

  // Fall 5: Präfix-Nachricht im Anmeldekanal → false (Befehl, kein Tipp).
  msg.channelId = season.announce_channel_id;
  msg.content = "!picks";
  msg.reference = { messageId: msgId };
  const prefixed = await assistant.tryConsumePickMessage(ctx, msg);
  assert.strictEqual(prefixed, false);
});

test("announce channel legacy: reply to announce embed warns even without stored message id", async () => {
  const season = db.getAnnouncedSeason();
  db.setSeasonAnnounceMessage(season.id, null); // Altsystem: keine Embed-ID gespeichert

  // Reply auf das Ankündigungs-Embed: der Fallback-Fetch erkennt es am Titel.
  const announceCtx = fakeCtx("legacy-reply", "LegacyReply");
  announceCtx.ctx.client.channels.fetch = async () => ({
    messages: {
      fetch: async () => ({ embeds: [{ title: "Ich weiß, wer stirbt. Du tippst." }] }),
    },
  });
  const msg = announceCtx.msg;
  msg.guildId = "guild-test";
  msg.channelId = season.announce_channel_id;
  msg.reference = { messageId: "m-legacy-announce" };
  const warned = await sendPick(announceCtx.ctx, msg, "Angela Merkel");
  assert.strictEqual(warned, true, "legacy reply to announce embed must warn");
  assert.match(replyText(msg), /Namen nur per DM/);
  assert.strictEqual(playerId("legacy-reply"), null);

  // Reply auf eine fremde Nachricht OHNE gespeicherte Embed-ID: der Fetch zeigt
  // ein Nicht-Embed → kein Hinweis.
  const plainCtx = fakeCtx("legacy-plain", "LegacyPlain");
  plainCtx.ctx.client.channels.fetch = async () => ({
    messages: {
      fetch: async () => ({ embeds: [] }),
    },
  });
  const m2 = plainCtx.msg;
  m2.guildId = "guild-test";
  m2.channelId = season.announce_channel_id;
  m2.reference = { messageId: "m-some-other-msg" };
  const notWarned = await sendPick(plainCtx.ctx, m2, "Angela Merkel");
  assert.strictEqual(notWarned, false, "reply to non-announce message must not warn");
  assert.strictEqual(m2.channel.replies.length, 0);
});

test("unavailable keeps the line and replays it once participation works", async () => {
  const origPart = membership.canParticipate;
  const season = db.getAnnouncedSeason();
  try {
    const { ctx, msg } = fakeCtx("replay-m12", "Replay");
    membership.canParticipate = async () => ({ ok: false, reason: "unavailable" });
    const blocked = await sendPick(ctx, msg, "Replay Person");
    assert.strictEqual(blocked, true);
    assert.match(replyText(msg), /Zeile behalten/);
    assert.strictEqual(playerId("replay-m12"), null);

    membership.canParticipate = async () => ({ ok: true, season });
    msg.channel.replies.length = 0;
    const again = await sendPick(ctx, msg, "hallo");
    assert.strictEqual(again, true);
    const pid = playerId("replay-m12");
    const draft = db.getDraftForPlayer(pid, season.id);
    const names = db.listDraftEntries(draft.id).map((e) => e.raw_name);
    assert.ok(names.includes("Replay Person"), names.join(","));
    assert.ok(!names.includes("hallo"));
  } finally {
    membership.canParticipate = origPart;
    assistant.busyUsers.delete("replay-m12");
    assistant.rerunUsers.delete("replay-m12");
    assistant.interruptUsers.delete("replay-m12");
  }
});

test("linked draft entry with redirect resolves to canonical celeb name on finalize", () => {
  // Simuliert den echten Fall: raw_name "Ron killings", die Wiki-Suche löst
  // den Redirect auf R-Truth (proposal.title). resolved_name wird gespeichert.
  const season = db.getAnnouncedSeason();
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('NormTest','8991','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);
  db.addDraftNames(draft.id, ["Ron killings"]);

  const entry = db.listDraftEntries(draft.id)[0];
  db.setDraftEntryLinked(entry.id, {
    wikiUrl: "https://en.wikipedia.org/wiki/R-Truth",
    wikiNorm: "en:r-truth",
    qid: "Q310690",
    proposedAge: 54,
    linkStatus: "linked",
    resolvedName: "R-Truth",
  });

  // Der Draft-Eintrag führt den kanonischen Namen.
  const linked = db.listDraftEntries(draft.id)[0];
  assert.strictEqual(linked.resolved_name, "R-Truth");

  const fin = db.finalizeDraft(pid, season.id);
  assert.strictEqual(fin.error, undefined);
  assert.ok(fin.added === 1);

  const picks = db.getAnnouncedSeasonPicksForPlayer(pid, season.id);
  assert.strictEqual(picks.length, 1);
  // Der Celeb heißt R-Truth, NICHT "Ron killings".
  assert.strictEqual(picks[0].celeb_name, "R-Truth");
  const celeb = db.getDb().prepare("SELECT * FROM celebs WHERE id = ?").get(picks[0].celeb_id);
  assert.strictEqual(celeb.name_key, "r truth");
  // Wiki-Identität (wiki_url_norm/qid) wird beim Admin-Confirm angehängt —
  // hier zählt nur, dass der kanonische Name sofort stimmt.
  assert.ok(celeb.wiki_confirmed === 0);

  // Aufräumen: Draft/Picks löschen, damit andere Tests nicht stören.
  db.getDb().prepare("DELETE FROM picks WHERE player_id = ? AND season_id = ?").run(pid, season.id);
  db.getDb().prepare("DELETE FROM pick_drafts WHERE player_id = ? AND season_id = ?").run(pid, season.id);
  db.getDb().prepare("DELETE FROM players WHERE id = ?").run(pid);
});

test("DM: `!hilfe` ist kein Name — fällt auf den Prefix-Befehl durch", async () => {
  const { ctx, msg } = fakeCtx("hilfe-prefix", "HilfeTester");
  msg.content = "!hilfe";
  const res = await assistant.tryConsumePickMessage(ctx, msg);
  assert.strictEqual(res, false, "Prefix-Nachricht wird nicht als Pick konsumiert");
  assert.strictEqual(playerId("hilfe-prefix"), null, "kein Spieler angelegt");
});

test("DM: `hilfe`/`help` bekommt eine Hilf-Antwort statt Smalltalk-Platzhalter", async () => {
  const { ctx, msg } = fakeCtx("hilfe-word", "HilfeWord");
  for (const word of ["hilfe", "help", "Hilfe"]) {
    msg.content = word;
    msg.channel.replies.length = 0;
    const res = await assistant.tryConsumePickMessage(ctx, msg);
    assert.strictEqual(res, true, `${word} wird konsumiert und beantwortet`);
    const text = replyText(msg);
    assert.match(text, /hilfe|help/i, `${word} verweist auf Hilfe`);
    assert.ok(!/mit dem Prä/.test(text), `${word} sagt nicht mehr \`mit dem Präfix\``);
    assert.strictEqual(playerId("hilfe-word"), null, `kein Spieler durch ${word}`);
  }
});

test("DM: `/celebs` als Text (nicht ausgewählt) ist kein Name — wird nicht geaddet", async () => {
  const { ctx, msg } = fakeCtx("slash-text", "SlashText");
  ctx.commands = new Map([["celebs", { name: "celebs" }]]);
  msg.content = "/celebs";
  const res = await assistant.tryConsumePickMessage(ctx, msg);
  assert.strictEqual(res, true, "wird konsumiert und beantwortet");
  const text = replyText(msg);
  assert.match(text, /Slash|Vorschlagsliste|Prefix/i);
  assert.strictEqual(playerId("slash-text"), null, "kein Spieler durch /celebs");
  // bekannte Commands werden mit Prefix-Hinweis beantwortet, unbekannte mit Hilfe-Hinweis
  msg.content = "/gibtesnicht123";
  ctx.commands = new Map();
  msg.channel.replies.length = 0;
  const res2 = await assistant.tryConsumePickMessage(ctx, msg);
  assert.strictEqual(res2, true);
  assert.match(replyText(msg), /kein bekannter Befehl|hilfe/i);
});

// ---- DM: mehrere Namen auf einmal entfernen (entfernen 12 24) ----

test("DM: `entfernen 12 24` entfernt mehrere Einträge auf einmal", async () => {
  const season = db.getAnnouncedSeason();
  const { ctx, msg } = fakeCtx("multi-remove", "MultiRemove");
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('MultiRemove','multi-remove','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);
  db.addDraftNames(draft.id, Array.from({ length: 5 }, (_, i) => `Person ${i + 1}`));
  const entries = db.listDraftEntries(draft.id);
  assert.strictEqual(entries.length, 5);

  const res = await sendPick(ctx, msg, "entfernen 2 4");
  assert.strictEqual(res, true, "mehrfaches entfernen wird konsumiert");

  const after = db.listDraftEntries(draft.id).map((e) => e.raw_name);
  assert.strictEqual(after.length, 3, "2 und 4 raus, Rest bleibt in Reihenfolge");
  assert.deepStrictEqual(after, ["Person 1", "Person 3", "Person 5"]);
  assert.match(lastReply(msg.channel.replies), /entfernt/i, "Bestätigung erwähnt entfernt");
});

test("DM: `entfernen` mit nicht existierender Nummer meldet nur fehlende", async () => {
  const season = db.getAnnouncedSeason();
  const { ctx, msg } = fakeCtx("remove-missing", "RemoveMissing");
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('RemoveMissing','remove-missing','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);
  db.addDraftNames(draft.id, ["Person A", "Person B"]);

  const res = await sendPick(ctx, msg, "entfernen 1 99");
  assert.strictEqual(res, true);
  const after = db.listDraftEntries(draft.id).map((e) => e.raw_name);
  assert.deepStrictEqual(after, ["Person B"], "nur 1 raus, 99 übersprungen");
  assert.match(lastReply(msg.channel.replies), /Kein Eintrag Nr\. 99/, "fehlende Nummer gemeldet");
});

test("DM: `entfernen 1 1` entfernt durch Dedup nicht doppelt", async () => {
  const season = db.getAnnouncedSeason();
  const { ctx, msg } = fakeCtx("remove-dup", "RemoveDup");
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('RemoveDup','remove-dup','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);
  db.addDraftNames(draft.id, ["Nur Einer"]);

  const res = await sendPick(ctx, msg, "entfernen 1 1");
  assert.strictEqual(res, true);
  assert.strictEqual(db.listDraftEntries(draft.id).length, 0, "eindeutige Einträge einmal entfernt");
});

// ---- Vor-Start-Tod im offenen Draft: löschen + DM ----

test("Pre-Start-Tod im offenen Draft -> Eintrag wird gelöscht + User per DM informiert", async () => {
  const season = db.getAnnouncedSeason();
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('DraftDead','draftdead-user','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);
  db.addDraftNames(draft.id, ["Gestorben Frueh", "Lebendiger Typ"]);
  const entries = db.listDraftEntries(draft.id);
  const todEntry = entries.find((e) => e.raw_name === "Gestorben Frueh");
  // Celeb ist längst tot (vor 2027-Start) und mit dem Eintrag verknüpft:
  const cid = db
    .getDb()
    .prepare(
      "INSERT INTO celebs (name, name_key, wikidata_id, wiki_url, wiki_url_norm, is_alive, died_at, wiki_confirmed) VALUES ('Gestorben Frueh','gestorbenfrueh','QGest','https://en.wikipedia.org/wiki/Gestorben_Frueh','en:gestorben_frueh',0,'2026-11-01',1)"
    )
    .run().lastInsertRowid;
  db.setDraftEntryLinked(todEntry.id, {
    wikiUrl: "https://en.wikipedia.org/wiki/Gestorben_Frueh",
    wikiNorm: "en:gestorben_frueh",
    qid: "QGest",
    proposedAge: null,
    linkStatus: "linked",
    resolvedName: "Gestorben Frueh",
  });

  const dms = [];
  const ctx = {
    config: { ...loadConfig(), channelLog: "" },
    client: {
      users: {
        fetch: async (id) => ({
          id,
          send: async (payload) => { if (String(id) === "draftdead-user") dms.push(payload); return null; },
        }),
      },
    },
  };
  const sent = await assistant.warnAnnouncedPreStartDeaths(ctx);
  assert.strictEqual(dms.length, 1, "genau eine DM an den Draft-Spieler");

  const after = db.listDraftEntries(draft.id).map((e) => e.raw_name);
  assert.ok(!after.includes("Gestorben Frueh"), "toter Eintrag wurde aus dem Draft entfernt");
  assert.ok(after.includes("Lebendiger Typ"), "lebender Eintrag bleibt stehen");
  assert.match(String(dms[0].content ?? ""), /löscht|gelöscht/i, "DM sagt, dass gelöscht wurde");
  assert.match(String(dms[0].content ?? ""), /Gestorben Frueh/i, "DM nennt den Namen");

  // Idempotenz: erneuter Aufruf liefert nichts (Warn-Marke gesetzt)
  const again = await assistant.warnAnnouncedPreStartDeaths(ctx);
  assert.strictEqual(again, 0, "keine zweite DM/kein erneutes Löschen");
});

test("deadCelebForDraftIdentity findet toten Celeb über qid", () => {
  const dead = db.deadCelebForDraftIdentity("QGest", null);
  assert.ok(dead, "toter Celeb über qid gefunden");
  assert.strictEqual(String(dead.died_at).length >= 10, true, "died_at vorhanden");
  const alive = db.deadCelebForDraftIdentity("QSparkles", null);
  assert.strictEqual(alive, null, "unbekannter/lebender qid -> null");
});

test("removeDraftEntryByDeath markiert Warnung und löscht Eintrag", () => {
  const season = db.getAnnouncedSeason();
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('RmDead','rmdead-user','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);
  db.addDraftNames(draft.id, ["Zu Entfernender"]);
  const entry = db.listDraftEntries(draft.id)[0];
  const cid = db
    .getDb()
    .prepare("INSERT INTO celebs (name, name_key, wikidata_id, is_alive, died_at, wiki_confirmed) VALUES ('Zu Entfernender','zuentfernender','QZu',0,'2026-10-10',1)")
    .run().lastInsertRowid;

  const ok = db.removeDraftEntryByDeath(entry.id, season.id, pid, cid);
  assert.strictEqual(ok, true, "Eintrag gelöscht");
  assert.strictEqual(db.listDraftEntries(draft.id).length, 0, "Draft leer");
  // Warn-Marke gesetzt -> Pre-Start-Query liefert nichts mehr
  const still = db.getAnnouncedDraftPreStartDeathsUnwarned(season.id);
  assert.ok(!still.some((r) => r.celeb_id === cid), "gewarnt/toter Draft-Eintrag kommt nicht erneut");
});

test("already dead person (Wikidata death date) is rejected and removed", async () => {
  const season = db.getAnnouncedSeason();
  const { ctx, msg } = fakeCtx("deadUser", "Dead User");
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('Dead User','deadUser','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);
  const orig = pageLookup.proposeWikiForName;
  pageLookup.proposeWikiForName = async () => ({
    wikiUrl: "https://en.wikipedia.org/wiki/Elvis_Presley",
    wikiNorm: "en:elvis presley",
    qid: "Q303",
    title: "Elvis Presley",
    proposedAge: null,
    deathDate: "1977-08-16",
    candidates: [{ title: "Elvis Presley", url: "https://en.wikipedia.org/wiki/Elvis_Presley", qid: "Q303", deathDate: "1977-08-16" }],
  });
  try {
    await sendPick(ctx, msg, "Elvis Presley");
    await settle();
    await settle();
    assert.strictEqual(db.listDraftEntries(draft.id).length, 0, "dead pick removed");
    const text = [...msg.channel.replies, ...msg.channel.sends].map((r) => String(r[0]?.content ?? r[0])).join("\n");
    assert.match(text, /bereits verstorben/);
    assert.match(text, /1977-08-16/);
  } finally {
    pageLookup.proposeWikiForName = orig;
  }
});

test("dead namesake among candidates is dropped, the living one is linked", async () => {
  const season = db.getAnnouncedSeason();
  const { ctx, msg } = fakeCtx("namesakeUser", "Namesake User");
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES ('Namesake User','namesakeUser','0')")
    .run().lastInsertRowid;
  const draft = db.getOrCreateDraft(pid, season.id);
  const orig = pageLookup.proposeWikiForName;
  pageLookup.proposeWikiForName = async () => ({
    wikiUrl: "https://en.wikipedia.org/wiki/John_Smith_(singer)",
    wikiNorm: "en:john smith (singer)",
    qid: "Q1",
    title: "John Smith (singer)",
    deathDate: "1990-01-01",
    candidates: [
      { title: "John Smith (singer)", url: "https://en.wikipedia.org/wiki/John_Smith_(singer)", norm: "en:john smith (singer)", qid: "Q1", deathDate: "1990-01-01" },
      { title: "John Smith (actor)", url: "https://en.wikipedia.org/wiki/John_Smith_(actor)", norm: "en:john smith (actor)", qid: "Q2", proposedAge: 60 },
    ],
  });
  try {
    await sendPick(ctx, msg, "John Smith");
    await settle();
    await settle();
    const entries = db.listDraftEntries(draft.id);
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0].link_status, "linked");
    assert.match(entries[0].wiki_url, /John_Smith_\(actor\)/);
  } finally {
    pageLookup.proposeWikiForName = orig;
  }
});

function newPlayer(uid) {
  const season = db.getAnnouncedSeason();
  const pid = db
    .getDb()
    .prepare("INSERT INTO players (display_name, discord_user_id, base_points) VALUES (?, ?, 0)")
    .run(uid, uid).lastInsertRowid;
  return { season, draft: db.getOrCreateDraft(pid, season.id) };
}
const allText = (chan) => [...chan.replies, ...chan.sends].map((a) => String(a[0]?.content ?? a[0] ?? "")).join("\n");

test("DM: Befehls- und Fragezeilen werden nicht als Namen gespeichert", async () => {
  const { draft } = newPlayer("cmdish");
  const { ctx, msg } = fakeCtx("cmdish", "cmdish");
  await sendPick(ctx, msg, "entferne Keanu Reeves\nwas muss ich machen?\nmeine liste\nHallo Gregg");
  await settle();
  assert.strictEqual(db.listDraftEntries(draft.id).length, 0);
  assert.match(allText(msg.channel), /speichere ich nicht als Namen/);
});

test("DM: falsch N bietet die übrigen Kandidaten statt dieselbe Person neu zu suchen", async () => {
  const { draft } = newPlayer("wrongN");
  db.addDraftNames(draft.id, ["Chris Evans"]);
  const e = db.listDraftEntries(draft.id)[0];
  db.setDraftEntryLinked(e.id, {
    wikiUrl: "https://en.wikipedia.org/wiki/Chris_Evans_(presenter)",
    wikiNorm: "en:chris_evans_(presenter)",
    qid: "QP",
    linkStatus: "linked",
    candidatesJson: JSON.stringify([
      { url: "https://en.wikipedia.org/wiki/Chris_Evans_(presenter)", norm: "en:chris_evans_(presenter)", qid: "QP", title: "Chris Evans (presenter)" },
      { url: "https://en.wikipedia.org/wiki/Chris_Evans_(actor)", norm: "en:chris_evans_(actor)", qid: "QA", title: "Chris Evans (actor)" },
    ]),
  });
  const { ctx, msg } = fakeCtx("wrongN", "wrongN");
  await sendPick(ctx, msg, "falsch 1");
  await settle();
  const after = db.listDraftEntries(draft.id)[0];
  assert.strictEqual(after.link_status, "ambiguous");
  const cands = JSON.parse(after.candidates_json);
  assert.deepStrictEqual(cands.map((c) => c.qid), ["QA"]);
});

test("DM: zweimal dieselbe Person wird erkannt, fertig zählt ehrlich", async () => {
  const { season, draft } = newPlayer("dupArt");
  db.addDraftNames(draft.id, ["R-Truth", "Ron Killings"]);
  const [a, b] = db.listDraftEntries(draft.id);
  db.setDraftEntryLinked(a.id, { wikiUrl: "https://en.wikipedia.org/wiki/R-Truth", wikiNorm: "en:r-truth", qid: "QRT", linkStatus: "linked" });
  const { ctx, msg } = fakeCtx("dupArt", "dupArt");
  const orig = pageLookup.lookupUrl;
  pageLookup.lookupUrl = async () => ({ wikiUrl: "https://en.wikipedia.org/wiki/R-Truth", wikiNorm: "en:r-truth", qid: "QRT", proposedAge: 54, title: "R-Truth", candidates: [] });
  try {
    await sendPick(ctx, msg, "link 2 https://en.wikipedia.org/wiki/R-Truth");
    await settle();
  } finally {
    pageLookup.lookupUrl = orig;
  }
  assert.notStrictEqual(db.listDraftEntries(draft.id)[1].qid, "QRT");
  assert.match(allText(msg.channel), /steht schon als Nr\. 1/);
  void season;
  void b;
});

test("DM: ersatz tauscht einen vor dem Start Verstorbenen, die Liste bleibt abgeschlossen", async () => {
  const { season, draft } = newPlayer("ersatzU");
  const d = db.getDb();
  db.addDraftNames(draft.id, ["Dead Star", "Alive Star", "Third Star"]);
  const es = db.listDraftEntries(draft.id);
  const ids = ["QDEAD1", "QALIVE1", "QTHIRD1"];
  es.forEach((e, i) =>
    db.setDraftEntryLinked(e.id, { wikiUrl: `https://en.wikipedia.org/wiki/${ids[i]}`, wikiNorm: `en:${ids[i].toLowerCase()}`, qid: ids[i], linkStatus: "linked" })
  );
  const pid = d.prepare("SELECT id FROM players WHERE discord_user_id='ersatzU'").get().id;
  let r = db.finalizeDraft(pid, season.id);
  assert.ok(!r.blocked, JSON.stringify(r));
  d.prepare("UPDATE celebs SET is_alive = 0, died_at = '2026-12-24' WHERE name = 'Dead Star'").run();

  const { ctx, msg } = fakeCtx("ersatzU", "ersatzU");
  const orig = pageLookup.proposeWikiForName;
  pageLookup.proposeWikiForName = async () => ({ wikiUrl: "https://en.wikipedia.org/wiki/New_Star", wikiNorm: "en:new_star", qid: "QNEW1", proposedAge: 60, title: "New Star", candidates: [] });
  try {
    await sendPick(ctx, msg, "ersatz New Star");
    await settle();
  } finally {
    pageLookup.proposeWikiForName = orig;
  }
  assert.strictEqual(db.getDraftForPlayer(pid, season.id).status, "finalized");
  const names = db.listDraftEntries(draft.id).map((e) => e.qid);
  assert.deepStrictEqual(names, ["QNEW1", "QALIVE1", "QTHIRD1"]);
  const picks = d.prepare("SELECT c.name FROM picks k JOIN celebs c ON c.id = k.celeb_id WHERE k.player_id = ? AND k.season_id = ?").all(pid, season.id).map((x) => x.name).sort();
  assert.deepStrictEqual(picks, ["Alive Star", "New Star", "Third Star"]);
  assert.match(allText(msg.channel), /bleibt abgeschlossen/);
});

test("DM: ersatz ohne Verstorbene ändert nichts", async () => {
  const { draft } = newPlayer("ersatzNo");
  db.addDraftNames(draft.id, ["Fine Star"]);
  const { ctx, msg } = fakeCtx("ersatzNo", "ersatzNo");
  await sendPick(ctx, msg, "ersatz Someone");
  await settle();
  assert.strictEqual(db.listDraftEntries(draft.id)[0].raw_name, "Fine Star");
});

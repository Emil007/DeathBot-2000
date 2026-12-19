const { test } = require("node:test");
const assert = require("node:assert");
const { planAnnouncements, normName } = require("../src/wiki/announce-dedup");

function entry(id, { lang, url, text, redName = false, listUrl = null, qid = null, isHuman = null }) {
  return { id, lang, url, text, redName, listUrl, resolved: { qid, isHuman, url, pageMissing: false, error: null } };
}

test("Young L: person page wins, both band pages bound", () => {
  const person = entry("en:/wiki/Young_L", {
    lang: "en",
    url: "https://en.wikipedia.org/wiki/Young_L",
    text: "Young L, American rapper (The Pack).",
    qid: "Q1",
    isHuman: true,
  });
  const bandEn = entry("en:/wiki/The_Pack_(group)", {
    lang: "en",
    url: "https://en.wikipedia.org/wiki/The_Pack_(group)",
    text: "Young L, 39, US-amerikanischer Rapper 🌍",
    isHuman: false,
  });
  const bandDe = entry("de:/wiki/The_Pack_(Band)", {
    lang: "de",
    url: "https://de.wikipedia.org/wiki/The_Pack_(Band)",
    text: "Young L, 39, US-amerikanischer Rapper",
    redName: true,
    isHuman: false,
  });
  const { post, bind } = planAnnouncements([person, bandEn, bandDe], { qids: new Set(), humanNames: new Set() });
  assert.strictEqual(post.length, 1, "only the person page should be posted");
  assert.strictEqual(post[0].id, "en:/wiki/Young_L");
  const loserIds = bind.map((b) => b.loserId);
  assert.ok(loserIds.includes("en:/wiki/The_Pack_(group)"), "EN band must bind to person");
  assert.ok(loserIds.includes("de:/wiki/The_Pack_(Band)"), "DE band must bind to person");
  const winnerIds = bind.map((b) => b.winnerId);
  assert.ok(winnerIds.every((w) => w === "en:/wiki/Young_L"));
});

test("same QID DE+EN (Åström) -> only EN posted", () => {
  const en = entry("en:/wiki/Karl_Johan_%C3%85str%C3%B6m", {
    lang: "en", text: "Karl Johan Åström, Swedish control theorist.", qid: "Q77", isHuman: true,
  });
  const de = entry("de:/wiki/Karl_Johan_%C3%85str%C3%B6m", {
    lang: "de", text: "Karl Johan Åström, schwedischer Physiker", qid: "Q77", isHuman: true,
  });
  const { post, bind } = planAnnouncements([en, de], { qids: new Set(), humanNames: new Set() });
  assert.strictEqual(post.length, 1);
  assert.strictEqual(post[0].lang, "en");
  assert.strictEqual(bind.length, 1);
});

test("DE without EN sitelink/QID still posted (isDeOnly)", () => {
  const de = entry("de:/wiki/Max_R%C3%B6ssler", {
    lang: "de", text: "Max Rössler, Schweizer Investor", qid: null, isHuman: true,
  });
  const { post, bind } = planAnnouncements([de], { qids: new Set(), humanNames: new Set() });
  assert.strictEqual(post.length, 1);
  assert.strictEqual(post[0].lang, "de");
});

test("resolve error -> defer, not post", () => {
  const e = { id: "de:/wiki/x", lang: "de", text: "Nobody", resolved: { error: "HTTP 429" } };
  const { post, bind, defer } = planAnnouncements([e], { qids: new Set(), humanNames: new Set() });
  assert.strictEqual(post.length, 0);
  assert.strictEqual(defer.length, 1);
});

test("two humans distinct QID with similar names (Mašín) -> both posted", () => {
  const a = entry("en:/wiki/Josef_Ma%C5%A1%C3%ADn", { lang: "en", text: "Josef Mašín, resistance fighter.", qid: "Q1a", isHuman: true });
  const b = entry("de:/wiki/Josef_Ma%C5%A1%C3%ADn_jun.", { lang: "de", text: "Josef Mašín jun., Widerstandskämpfer", qid: "Q1b", isHuman: true });
  const { post } = planAnnouncements([a, b], { qids: new Set(), humanNames: new Set() });
  assert.strictEqual(post.length, 2, "similar names w/ different QID must BOTH be posted");
});

test("F16: isHuman==null Nachname-Kollision wird gepostet, nicht verschluckt", () => {
  // Wikidata-Fehler: isHuman bleibt null (kein Netzfehler, kein resolved.error).
  // Ein Namensvetter im selben Lauf darf den echten Toten NICHT binden.
  const human = entry("en:/wiki/John_X", { lang: "en", text: "John X, actor.", qid: "QA", isHuman: true });
  const unknown = entry("de:/wiki/John_X", { lang: "de", text: "John X, deutscher Kameramann", qid: "QB", isHuman: null });
  const { post, bind } = planAnnouncements([human, unknown], { qids: new Set(), humanNames: new Set() });
  assert.strictEqual(post.length, 2, "isHuman==null eintrag muss gepostet werden");
  assert.ok(post.some((p) => p.id === "de:/wiki/John_X"));
  assert.strictEqual(bind.length, 0);
});

test("normName strips [xx] suffix", () => {
  assert.strictEqual(normName("Claudette Soares [pt]"), "claudettesoares");
});

test("historical qid already posted -> nothing posted, stamps", () => {
  const en = entry("en:/wiki/X", { lang: "en", text: "X, 80, actor.", qid: "Q900", isHuman: true });
  const { post, bind } = planAnnouncements([en], { qids: new Set(["Q900"]) });
  assert.strictEqual(post.length, 0);
  assert.ok(bind.some((b) => b.loserId === en.id && b.reason === "qid-history"));
});

// ---- Echte Doppelposts aus der Produktions-DB (Nov/Dez 2026) ----
const hist = (name, qid, isHuman) => ({ name, qid, isHuman });

test("Cameo: band card first, later a redirect to the band -> bound", () => {
  const later = entry("en:/wiki/Nathan_Leftenant", {
    lang: "en", text: "Nathan Leftenant, 73, American funk musician (Cameo).", qid: "Q922528", isHuman: false,
  });
  const { post, bind } = planAnnouncements([later], {
    qids: new Set(["Q922528"]),
    recent: [hist("Nathan Leftenant, 73, American funk musician (Cameo).", "Q922528", false)],
  });
  assert.strictEqual(post.length, 0);
  assert.strictEqual(bind[0].reason, "name-recent");
});

test("Phil Barker: band card first, later a real article with own QID -> bound", () => {
  const later = entry("en:/wiki/Phil_Barker_(drummer)", {
    lang: "en", text: "Phil Barker, British drummer (Buzzcocks), cancer.", qid: "Q-PERSON", isHuman: true,
  });
  const { post } = planAnnouncements([later], {
    qids: new Set(["Q-BAND"]),
    recent: [hist("Phil Barker, British drummer (Buzzcocks), cancer.", "Q-BAND", false)],
  });
  assert.strictEqual(post.length, 0);
});

test("Nina Bayko: interwiki card first, then the sisters' article -> bound", () => {
  const later = entry("en:/wiki/Bayko_sisters", {
    lang: "en", text: "Nina Bayko, 93, Ukrainian singer.", qid: "Q-SISTERS", isHuman: false,
  });
  const { post } = planAnnouncements([later], {
    recent: [hist("Nina Bayko [uk], 93, Ukrainean singer.", "Q-NINA", true)],
  });
  assert.strictEqual(post.length, 0);
});

test("Punch: page renamed, same QID non-human -> bound", () => {
  const later = entry("en:/wiki/Punch_the_Monkey", {
    lang: "en", text: "Punch, 1, Japanese macaque, complications from balantidiasis.", qid: "Q138358320", isHuman: false,
  });
  const { post } = planAnnouncements([later], {
    qids: new Set(["Q138358320"]),
    recent: [hist("Punch, 1, Japanese macaque.", "Q138358320", false)],
  });
  assert.strictEqual(post.length, 0);
});

// ---- Keine echten Tode verschlucken ----
test("second member of the same band (other name) is posted", () => {
  const e = entry("en:/wiki/Other_Member", {
    lang: "en", text: "Other Member, 70, American bassist (Cameo).", qid: "Q922528", isHuman: false,
  });
  const { post } = planAnnouncements([e], {
    qids: new Set(["Q922528"]),
    recent: [hist("Nathan Leftenant, 73, American funk musician (Cameo).", "Q922528", false)],
  });
  assert.strictEqual(post.length, 1);
});

test("same name, different age -> different person, posted", () => {
  const e = entry("en:/wiki/Denis_Ivanov_(photographer)", {
    lang: "en", text: "Denis Ivanov, 62, Russian photographer.", redName: true, isHuman: null,
  });
  const { post } = planAnnouncements([e], { recent: [hist("Denis Ivanov, 41, Russian footballer.", null, null)] });
  assert.strictEqual(post.length, 1);
});

test("same name, two humans with different QIDs -> both are real, posted", () => {
  const e = entry("en:/wiki/John_Smith_(actor)", { lang: "en", text: "John Smith, 80, actor.", qid: "Q2", isHuman: true });
  const { post } = planAnnouncements([e], { recent: [hist("John Smith, 80, politician.", "Q1", true)] });
  assert.strictEqual(post.length, 1);
});

test("red-link person already posted (no QID) -> bound", () => {
  const e = entry("en:/wiki/Denis_Ivanov", {
    lang: "en", text: "Denis Ivanov, 41, Russian footballer (Spartak).", redName: true, isHuman: null,
  });
  const { post } = planAnnouncements([e], { recent: [hist("Denis Ivanov, 41, Russian footballer (Spartak).", null, null)] });
  assert.strictEqual(post.length, 0);
});

test("history older than the window is not used (caller passes only recent rows)", () => {
  const e = entry("en:/wiki/Fresh", { lang: "en", text: "Fresh Name, 50, singer.", isHuman: true, qid: "Q5" });
  const { post } = planAnnouncements([e], { recent: [] });
  assert.strictEqual(post.length, 1);
});

test("QID announced more than 14 days ago stays in recentAnnouncedQids and stamps qid-history", () => {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "deathbot-test-qid-"));
  process.env.TOKEN = "x";
  process.env.ADMIN_ID = "1";
  process.env.DISCORD_GUILD_ID = "guild-test";
  process.env.DATA_DIR = tmp;
  const { loadConfig } = require("../src/config");
  const db = require("../src/db");
  const config = loadConfig();
  db.openDb(config);
  try {
    db.getDb()
      .prepare(
        `INSERT INTO announced_deaths (entry_id, name, url, lang, qid, announced_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        "en:/wiki/Old_Qid_Person",
        "Old Qid Person, actor.",
        "https://en.wikipedia.org/wiki/Old_Qid_Person",
        "en",
        "Q-OLD-14",
        "2020-01-01 00:00:00"
      );
    const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 19)
      .replace("T", " ");
    const windowed = db.recentAnnouncedIdentities(since);
    assert.strictEqual(
      windowed.qids.has("Q-OLD-14"),
      false,
      "14-day window used by the daily report must drop this QID"
    );

    // recentAnnouncedQids (M3) has no time cut. Until that export exists, the
    // same unwindowed read is what the poll uses.
    const qids =
      typeof db.recentAnnouncedQids === "function"
        ? db.recentAnnouncedQids()
        : new Set(
            db
              .getDb()
              .prepare(
                "SELECT qid FROM announced_deaths WHERE qid IS NOT NULL AND TRIM(qid) != ''"
              )
              .all()
              .map((r) => r.qid)
          );
    assert.ok(qids.has("Q-OLD-14"), "QID older than 14 days stays in the history set");

    const second = entry("en:/wiki/Old_Qid_Person_again", {
      lang: "en",
      text: "Old Qid Person, actor.",
      qid: "Q-OLD-14",
      isHuman: true,
    });
    const { post, bind } = planAnnouncements([second], { qids });
    assert.strictEqual(post.length, 0, "second sighting must not be posted");
    assert.ok(
      bind.some((b) => b.loserId === second.id && b.winnerId === second.id && b.reason === "qid-history")
    );
  } finally {
    try {
      db.closeDb();
    } catch {
      /* already closed */
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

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

// Historische Namens-Suppression ist bewusst ABGESCHALTET (F16):
// eine frühere Nicht-Personen-Karte darf keinen echten Toten unterdrücken.
test("non-person history name -> now POSTED (F16 tradeoff)", () => {
  const band = entry("de:/wiki/The_Pack_(Band)", {
    lang: "de", text: "Young L, US-amerikanischer Rapper", redName: true, isHuman: false,
  });
  const { post, bind } = planAnnouncements([band], {
    qids: new Set(),
    humanNames: new Set(["young l, american rapper (the pack)"]),
  });
  assert.strictEqual(post.length, 1, "history-Name unterdrückt nicht mehr (lieber doppelte Band als verschluckter Tod)");
  assert.strictEqual(bind.length, 0);
});

test("historical qid already posted -> nothing posted, stamps", () => {
  const en = entry("en:/wiki/Some_Person", { lang: "en", text: "Some Person, actor.", qid: "Q900", isHuman: true });
  const { post, bind } = planAnnouncements([en], { qids: new Set(["Q900"]), humanNames: new Set() });
  assert.strictEqual(post.length, 0);
  assert.ok(bind.some((b) => b.loserId === en.id && b.winnerId === en.id));
});

test("normName strips [xx] suffix", () => {
  assert.strictEqual(normName("Claudette Soares [pt]"), "claudettesoares");
});

test("human without QID already in history-name -> bound, not reposted", () => {
  const denis = entry("en:/wiki/Denis_Ivanov", {
    lang: "en",
    text: "Denis Ivanov, 45, Russian figure skater.",
    qid: null,
    isHuman: true,
  });
  const { post, bind } = planAnnouncements([denis], {
    qids: new Set(),
    humanNames: new Set(["denisivanov"]), // normName der bereits geposteten Karte
  });
  assert.strictEqual(post.length, 0, "bereits geposteter Name (kein QID) darf nicht erneut gepostet werden");
  assert.ok(
    bind.some((b) => b.loserId === denis.id && b.winnerId === denis.id && b.reason === "name-history"),
    "No-QID-Mensch wird als name-history gebunden"
  );
});

test("human without QID and fresh name -> still posted", () => {
  const fresh = entry("en:/wiki/Fresh_Name", {
    lang: "en",
    text: "Fresh Name, 60, botanist.",
    qid: null,
    isHuman: true,
  });
  const { post, bind } = planAnnouncements([fresh], {
    qids: new Set(),
    humanNames: new Set(["denisivanov", "someoneelse"]),
  });
  assert.strictEqual(post.length, 1, "unbekannter Name ohne QID wird gepostet");
  assert.strictEqual(post[0].id, "en:/wiki/Fresh_Name");
  assert.strictEqual(bind.length, 0);
});

test("F16 kept: band/redName history-name does NOT suppress a fresh human without QID", () => {
  // historyNames enhält einen Nicht-Personen-Namen-Volltext (Band) — ein echter
  // Mensch mit demselben normalisierten Namen darf NICHT verschluckt werden.
  // Der Band-Fall bleibt so: history-Namen werden nur für echte Menschen mit
  // isHuman===true OHNE QID geprüft — und auch dann nur gegen kanonische Person
  // namen. Ein redName/band-Kandidat ist hier nicht in der Schleife.
  const band = entry("de:/wiki/The_Pack_(Band)", {
    lang: "de",
    text: "Young L, US-amerikanischer Rapper",
    redName: true,
    isHuman: false,
  });
  const { post, bind } = planAnnouncements([band], {
    qids: new Set(),
    humanNames: new Set(["youngl"]),
  });
  assert.strictEqual(post.length, 1, "Band-Karte wird trotz history-Name gepostet (F16)");
  assert.strictEqual(bind.length, 0);
});

test("redName same source+name already posted -> bound (Denis-Ivanov-Duplikat), not reposted", () => {
  const denis = entry("en:/wiki/Denis_Ivanov", {
    lang: "en",
    text: "Denis Ivanov, Russian pianist.",
    redName: true,
    listUrl: "https://en.wikipedia.org/wiki/Deaths_in_2026",
    isHuman: false,
  });
  const bySource = new Map([["denisivanov", new Set(["https://en.wikipedia.org/wiki/Deaths_in_2026"])]]);
  const { post, bind } = planAnnouncements([denis], {
    qids: new Set(),
    humanNames: new Set(),
    humanNamesBySource: bySource,
  });
  assert.strictEqual(post.length, 0, "Rotlink-Person aus derselben Quelle darf nicht erneut gepostet werden");
  assert.ok(
    bind.some((b) => b.loserId === denis.id && b.winnerId === denis.id && b.reason === "name-history-redsame"),
    "gleiche Quelle+Name wird als name-history-redsame gebunden"
  );
});

test("redName same name but DIFFERENT source -> still posted (F16, Namensvetter aus anderer Quelle)", () => {
  const denis = entry("en:/wiki/Denis_Ivanov2", {
    lang: "en",
    text: "Denis Ivanov, Russian photographer.",
    redName: true,
    listUrl: "https://en.wikipedia.org/wiki/Deaths_in_2026",
    isHuman: false,
  });
  const bySource = new Map([["denisivanov", new Set(["https://fr.wikipedia.org/wiki/Deaths_in_2026"])]]);
  const { post, bind } = planAnnouncements([denis], {
    qids: new Set(),
    humanNames: new Set(),
    humanNamesBySource: bySource,
  });
  assert.strictEqual(post.length, 1, "Namensvetter aus anderer Quelle bleibt frei (F16)");
  assert.strictEqual(bind.length, 0);
});

test("redName same source but different name -> posted (andere Person, gleiche Liste)", () => {
  const other = entry("en:/wiki/Other_Person", {
    lang: "en",
    text: "Other Person, artist.",
    redName: true,
    listUrl: "https://en.wikipedia.org/wiki/Deaths_in_2026",
    isHuman: false,
  });
  const bySource = new Map([["denisivanov", new Set(["https://en.wikipedia.org/wiki/Deaths_in_2026"])]]);
  const { post, bind } = planAnnouncements([other], {
    qids: new Set(),
    humanNames: new Set(),
    humanNamesBySource: bySource,
  });
  assert.strictEqual(post.length, 1, "andere Person auf derselben Liste wird gepostet");
  assert.strictEqual(bind.length, 0);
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
    const { post, bind } = planAnnouncements([second], { qids, humanNames: new Set() });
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

const { test, before, after } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { extractEntriesFromHtml } = require("../src/wiki/scraper-en");
const { redLinkPath } = require("../src/wiki/entry-id");

const page = (rows) => `<div class="mw-parser-output"><h3 id="3">3</h3><ul>${rows.join("")}</ul></div>`;
const red = (t) => `<a href="/w/index.php?title=${t}&amp;action=edit&amp;redlink=1" class="new">${t.replace(/_/g, " ")}</a>`;
const blue = (p, t) => `<a href="/wiki/${p}">${t}</a>`;

test("red-link persons of the same band get their own ids", () => {
  const e = extractEntriesFromHtml(
    page([
      `<li>${red("Denis_Ivanov")}, 41, Russian footballer (${blue("FC_Spartak_Moscow", "Spartak")}).</li>`,
      `<li>${red("Pavel_Sokolov")}, 55, Russian coach (${blue("FC_Spartak_Moscow", "Spartak")}).</li>`,
    ]),
    "en",
    "L"
  );
  assert.deepStrictEqual(e.map((x) => x.id), ["en:/wiki/Denis_Ivanov", "en:/wiki/Pavel_Sokolov"]);
  assert.strictEqual(e[0].legacyId, "en:/wiki/FC_Spartak_Moscow");
  assert.strictEqual(e[0].wikiPath, "/wiki/FC_Spartak_Moscow", "research link stays the band");
});

test("id stays the same when the article gets created or links are added", () => {
  const ids = [
    `<li>${red("Denis_Ivanov")}, 41, Russian footballer (${blue("FC_Spartak_Moscow", "Spartak")}).</li>`,
    `<li>${blue("Denis_Ivanov", "Denis Ivanov")}, 41, Russian footballer (${blue("FC_Spartak_Moscow", "Spartak")}).</li>`,
    `<li>${red("Denis_Ivanov")}, 41, Russian ${blue("Association_football", "footballer")} (${blue("FC_Spartak_Moscow", "Spartak")}).</li>`,
  ].map((row) => extractEntriesFromHtml(page([row]), "en", "L")[0].id);
  assert.deepStrictEqual(new Set(ids), new Set(["en:/wiki/Denis_Ivanov"]));
});

test("unlinked name falls back to a name id", () => {
  const e = extractEntriesFromHtml(page([`<li>Jane Doe, 70, singer (${blue("Some_Band", "Some Band")}).</li>`]), "en", "L");
  assert.strictEqual(e[0].id, "en:name:janedoe");
});

test("redLinkPath handles both href forms", () => {
  assert.strictEqual(redLinkPath("/w/index.php?title=Jorge_Gonz%C3%A1lez&action=edit&redlink=1"), "/wiki/Jorge_Gonz%C3%A1lez");
  assert.strictEqual(redLinkPath("/wiki/Nina_Bayko?action=edit&redlink=1"), "/wiki/Nina_Bayko");
  assert.strictEqual(redLinkPath("/wiki/Plain"), null);
});

// ---- Übernahme der alten IDs beim Umstieg ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "deathbot-test-entryid-"));
Object.assign(process.env, { TOKEN: "x", ADMIN_ID: "1", DISCORD_GUILD_ID: "g", DATA_DIR: tmp });
const db = require("../src/db");
const { adoptLegacyIds } = require("../src/jobs/wiki-poll");

before(() => db.openDb(require("../src/config").loadConfig()));
after(() => {
  db.closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function fakeStamp() {
  const seenState = new Map();
  return { seenState, rememberRow: (id, at) => seenState.set(id, { announced_at: at }) };
}

test("legacy id is adopted only for the same person", () => {
  const d = db.getDb();
  d.prepare("INSERT INTO wiki_seen (entry_id, lang, text, announced_at) VALUES (?, 'en', ?, '2026-12-01 10:00:00')").run(
    "en:/wiki/FC_Spartak_Moscow",
    "Denis Ivanov, 41, Russian footballer (Spartak)."
  );
  const stamp = fakeStamp();
  const entries = [
    { id: "en:/wiki/Denis_Ivanov", legacyId: "en:/wiki/FC_Spartak_Moscow", lang: "en", text: "Denis Ivanov, 41, Russian footballer (Spartak)." },
    { id: "en:/wiki/Pavel_Sokolov", legacyId: "en:/wiki/FC_Spartak_Moscow", lang: "en", text: "Pavel Sokolov, 55, Russian coach (Spartak)." },
  ];
  const n = adoptLegacyIds(d, entries, stamp);
  assert.strictEqual(n, 1);
  assert.strictEqual(stamp.seenState.get("en:/wiki/Denis_Ivanov").announced_at, "2026-12-01 10:00:00");
  assert.strictEqual(stamp.seenState.has("en:/wiki/Pavel_Sokolov"), false, "new band member stays new");
  assert.ok(d.prepare("SELECT 1 FROM wiki_seen WHERE entry_id='en:/wiki/Denis_Ivanov'").get());
});

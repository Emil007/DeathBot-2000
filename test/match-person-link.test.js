// Ein Listeneintrag über eine Person OHNE eigenen Artikel, deren erster blauer
// Link ein Promi aus dem Pool ist ("Ehefrau von …"), darf den Promi nicht töten.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
Object.assign(process.env, { TOKEN: "x", ADMIN_ID: "1", DISCORD_GUILD_ID: "g", DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "deathbot-test-match-")) });
const match = require("../src/wiki/match");
const { extractEntriesFromHtml } = require("../src/wiki/scraper-en");

const celeb = {
  id: 1,
  name: "Famous Star",
  wiki_url: "https://en.wikipedia.org/wiki/Famous_Star",
  wiki_confirmed: 1,
  exclude_from_auto: 0,
  is_alive: 1,
};
const page = (row) => `<div class="mw-parser-output"><h3 id="3">3</h3><ul>${row}</ul></div>`;

function hits(row) {
  const entries = extractEntriesFromHtml(page(row), "en", "L");
  const index = match.buildPoolIndex([celeb], { akaById: new Map(), blacklistById: new Map() });
  return { entries, hits: match.matchEntriesToIndex(index, entries, { mode: "auto" }) };
}

test("relative without article whose first blue link is the celeb does not match", () => {
  const { entries, hits: h } = hits(
    `<li><a href="/w/index.php?title=Jane_Roe&amp;action=edit&amp;redlink=1" class="new">Jane Roe</a>, 70, American socialite, wife of <a href="/wiki/Famous_Star">Famous Star</a>.</li>`
  );
  assert.strictEqual(entries[0].wikiPath, "/wiki/Famous_Star");
  assert.strictEqual(h.length, 0);
  assert.strictEqual(match.entryMatchesCeleb(entries[0], celeb, [], []), false);
});

test("unlinked relative whose first link is the celeb does not match", () => {
  const { hits: h } = hits(`<li>Jane Roe, 70, mother of <a href="/wiki/Famous_Star">Famous Star</a>.</li>`);
  assert.strictEqual(h.length, 0);
});

test("the celeb's own row still matches", () => {
  const { hits: h } = hits(`<li><a href="/wiki/Famous_Star">Famous Star</a>, 81, American actor, cancer.</li>`);
  assert.strictEqual(h.length, 1);
});

test("category entries (no person id) keep matching via wikiPath", () => {
  const index = match.buildPoolIndex([celeb], { akaById: new Map(), blacklistById: new Map() });
  const h = match.matchEntriesToIndex(index, [{ id: "cat:1:x", wikiPath: "/wiki/Famous_Star", text: "Famous Star (2026 deaths)" }], { mode: "auto" });
  assert.strictEqual(h.length, 1);
});

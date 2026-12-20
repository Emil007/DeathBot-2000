const { test, before, after } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const os = require("os");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "deathbot-test-detect-"));
Object.assign(process.env, { TOKEN: "x", ADMIN_ID: "1", DISCORD_GUILD_ID: "g", DATA_DIR: tmp });
const db = require("../src/db");

before(() => db.openDb(require("../src/config").loadConfig()));
after(() => {
  db.closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("Kategorie: Todes- und Lebend-Kategorie zugleich bucht nicht", () => {
  const { interpretCategories } = require("../src/wiki/category-death");
  const r = interpretCategories({ categories: [{ title: "Category:Living people" }, { title: "Category:2026 deaths" }] }, {});
  assert.strictEqual(r.dead, false);
  const r2 = interpretCategories({ categories: [{ title: "Category:2026 deaths" }] }, {});
  assert.strictEqual(r2.dead, true);
});

test("EN: Gruppenzeile ist keine Person, Opfer erben den Tag, Interwiki-Links zählen nicht", () => {
  const { extractEntriesFromHtml } = require("../src/wiki/scraper-en");
  const html = `<div class="mw-parser-output">
    <div class="mw-heading3"><h3 id="5">5</h3></div>
    <ul><li><a href="/wiki/2026_Toledo_train_collision">Victims of the 2026 Toledo train collision</a>:
      <ul><li><a href="/wiki/Ana_Lopez">Ana Lopez</a>, 51, Spanish politician.</li></ul></li>
      <li><a href="https://fr.wikipedia.org/wiki/Jean_Dupont">Jean Dupont</a> [fr], 80, French actor.</li>
    </ul></div>`;
  const entries = extractEntriesFromHtml(html, "en", "https://en.wikipedia.org/wiki/Deaths_in_January_2027");
  const ids = entries.map((e) => e.id);
  assert.ok(!ids.some((i) => /Toledo/.test(i)), ids.join());
  const ana = entries.find((e) => /Ana_Lopez/.test(e.id));
  assert.strictEqual(ana.day, 5);
  const jean = entries.find((e) => /Jean Dupont/.test(e.text));
  assert.ok(jean, "Eintrag bleibt erhalten");
  assert.strictEqual(jean.url, "https://fr.wikipedia.org/wiki/Jean_Dupont");
  assert.ok(/^en:name:/.test(jean.id), jean.id);
});

test("DE-Listenform: fremder Link in der Zeile ist nicht die Person", () => {
  const cheerio = require("cheerio");
  const { extractFromLists } = require("../src/wiki/scraper-de");
  const html = `<div class="mw-parser-output"><ul>
    <li>Erika Musterfrau, 79, deutsche Unternehmerin, Ehefrau von <a href="/wiki/Ralph_Siegel">Ralph Siegel</a></li>
    <li><a href="/wiki/Hans_Muster">Hans Muster</a>, 80, Sänger</li></ul></div>`;
  const entries = extractFromLists(cheerio.load(html), "de");
  const erika = entries.find((e) => /Erika/.test(e.text));
  assert.ok(erika);
  assert.ok(!/Ralph_Siegel/.test(erika.id), erika.id);
  const hans = entries.find((e) => /Hans/.test(e.text));
  assert.strictEqual(hans.id, "de:/wiki/Hans_Muster");
});

test("DE-Link per Wikidata nachtragen; Pfad mit Umlaut trifft", async () => {
  const d = db.getDb();
  const id = d.prepare(`INSERT INTO celebs (name,name_key,is_alive,wiki_confirmed,wiki_url,wiki_url_norm,wikidata_id)
    VALUES ('Ali Khamenei','ali khamenei',1,1,'https://en.wikipedia.org/wiki/Ali_Khamenei','en:Ali_Khamenei','Q57336')`).run().lastInsertRowid;
  const { fillMissingDeLinks } = require("../src/wiki/sitelinks");
  const http = { get: async () => ({ data: { entities: { Q57336: { sitelinks: { dewiki: { title: "Ali Chamenei" } } } } } }) };
  const r = await fillMissingDeLinks({ userAgent: "t" }, { http });
  assert.strictEqual(r.filled, 1);
  assert.strictEqual(d.prepare("SELECT wiki_url_de FROM celebs WHERE id=?").get(id).wiki_url_de, "https://de.wikipedia.org/wiki/Ali_Chamenei");
});

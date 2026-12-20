const { test, before, after } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const os = require("os");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "deathbot-test-relink-"));
Object.assign(process.env, { TOKEN: "x", ADMIN_ID: "1", DISCORD_GUILD_ID: "g", DATA_DIR: tmp });
const db = require("../src/db");

before(() => db.openDb(require("../src/config").loadConfig()));
after(() => {
  db.closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("/relink auf Artikel ohne QID verwirft die QID der falschen Person", () => {
  const d = db.getDb();
  const id = d.prepare(`INSERT INTO celebs (name,name_key,is_alive,wiki_confirmed,wiki_url,wiki_url_norm,wikidata_id)
    VALUES ('John Doe','john doe',1,1,'https://en.wikipedia.org/wiki/John_Doe','en:John_Doe','Q_WRONG')`).run().lastInsertRowid;
  const r = db.applyWikiConfirm(id, { wikiUrl: "https://de.wikipedia.org/wiki/John_Doe_(Musiker)", wikiNorm: "de:John_Doe_(Musiker)", wikidataId: null, age: 50, manualOnly: false, replaceIdentity: true });
  assert.strictEqual(r.wikidata_id, null);
  assert.strictEqual(r.wiki_url_norm, "de:John_Doe_(Musiker)");
});

test("Merge mit UNIQUE-Spalten bricht nicht ab", () => {
  const d = db.getDb();
  const x = d.prepare(`INSERT INTO celebs (name,name_key,is_alive,wiki_confirmed,wiki_url,wiki_url_norm,wikidata_id)
    VALUES ('Hans Muster','hans muster',1,1,'https://en.wikipedia.org/wiki/Hans_Muster','en:Hans_Muster','Q_WRONG')`).run().lastInsertRowid;
  d.prepare(`INSERT INTO celebs (name,name_key,is_alive,wiki_confirmed,wiki_url,wiki_url_norm)
    VALUES ('Hans Muster (Sänger)','hans muster sanger',1,1,'https://de.wikipedia.org/wiki/Hans_Muster_(S%C3%A4nger)','de:Hans_Muster_(Sänger)')`).run();
  const r = db.applyWikiConfirm(x, { wikiUrl: "https://de.wikipedia.org/wiki/Hans_Muster_(S%C3%A4nger)", wikiNorm: "de:Hans_Muster_(Sänger)", wikidataId: null, age: 40, manualOnly: false, replaceIdentity: true });
  assert.ok(r);
  assert.strictEqual(r.wikidata_id, null);
});


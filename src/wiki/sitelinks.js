/**
 * DE-Artikel zu bestätigten Promis nachtragen (über die Wikidata-QID).
 *
 * Die deutschen Nekrolog-Listen verlinken den DE-Artikel ("Ali_Chamenei",
 * "Wladimir_Putin"). Der Abgleich trifft über den Pfad aber nur, wenn
 * wiki_url_de gesetzt ist — sonst ist die EN-Liste die einzige Quelle.
 * Dieser Job holt für alle lebenden Promis mit QID und ohne DE-Link die
 * Sitelinks von Wikidata (50 IDs pro Anfrage) und schreibt wiki_url_de.
 */
const axios = require("axios");
const db = require("../db");
const { withWikiSlot } = require("./gate");

const BATCH = 50;

function deUrl(title) {
  return `https://de.wikipedia.org/wiki/${encodeURIComponent(String(title).replace(/ /g, "_"))}`;
}

async function fetchSitelinks(userAgent, qids, http = axios) {
  const { data } = await withWikiSlot(() =>
    http.get("https://www.wikidata.org/w/api.php", {
      params: {
        action: "wbgetentities",
        ids: qids.join("|"),
        props: "sitelinks",
        sitefilter: "dewiki",
        format: "json",
      },
      headers: { "User-Agent": userAgent },
      timeout: 20000,
    })
  );
  return data?.entities || {};
}

/** @returns {Promise<{checked:number, filled:number}>} */
async function fillMissingDeLinks(config, { http = axios } = {}) {
  const d = db.getDb();
  const rows = d
    .prepare(
      `SELECT id, wikidata_id FROM celebs
       WHERE is_alive = 1 AND wiki_confirmed = 1 AND manual_only = 0
         AND wikidata_id LIKE 'Q%' AND (wiki_url_de IS NULL OR wiki_url_de = '')`
    )
    .all();
  const set = d.prepare("UPDATE celebs SET wiki_url_de = ? WHERE id = ? AND (wiki_url_de IS NULL OR wiki_url_de = '')");
  let filled = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    const entities = await fetchSitelinks(config.userAgent, chunk.map((r) => r.wikidata_id), http);
    for (const r of chunk) {
      const title = entities[r.wikidata_id]?.sitelinks?.dewiki?.title;
      if (title && set.run(deUrl(title), r.id).changes) filled++;
    }
  }
  return { checked: rows.length, filled };
}

module.exports = { fillMissingDeLinks, deUrl };

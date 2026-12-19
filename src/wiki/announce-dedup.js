const deathBrief = require("./death-brief");
const { nameKey } = require("./entry-id");

/**
 * Entscheidet VOR dem Posten der All-Deaths-Karten, was gepostet wird und was
 * ein Duplikat ist. Rein, ohne Netz und ohne DB.
 *
 * Identität einer Karte:
 *  - QID + "ist ein Mensch" aus Wikidata, wenn vorhanden
 *  - sonst Personenname + Alter aus dem Zeilentext ("Name, 73, …")
 *
 * Regeln (in dieser Reihenfolge):
 *  1. Auflösungsfehler → vertagen (nicht posten, nicht stempeln, nächster Poll).
 *  2. Mensch mit QID, die schon einmal gepostet wurde → Duplikat.
 *  3. Gleicher Name + gleiches Alter wie eine Karte der letzten Tage → Duplikat.
 *     Ausnahme: verschiedene QIDs und keine Seite ist nachweislich eine
 *     Nicht-Person (dann Namensvettern). Fehlendes Alter zählt als gleich.
 *     Das deckt die typischen Doppelposts ab: erst unter dem Band-Link, später
 *     unter dem frisch angelegten Personenartikel oder einer Weiterleitung.
 *  4. Innerhalb desselben Laufs gilt dasselbe: pro Person eine Karte, die beste
 *     Quelle gewinnt (EN vor DE, eigener Artikel vor Rotlink).
 *
 * @param {Array<object>} entries  { id, lang, url, text, redName, listUrl,
 *   resolved: { qid, isHuman, error } }
 * @param {{ qids?: Set<string>, recent?: Array<{ key: string, age: number|null,
 *   qid: string|null, isHuman: boolean|null }> }} history
 * @returns {{ post: object[], bind: Array<{loserId, winnerId, reason}>, defer: object[] }}
 */
function planAnnouncements(entries, history = {}) {
  const post = [];
  const bind = [];
  const defer = [];
  const qids = new Set(history.qids || []);
  const recent = (history.recent || []).map(normalizeHistoryRow).filter(Boolean);

  const live = [];
  for (const e of entries || []) {
    if (!e) continue;
    if (e.resolved?.error) defer.push(e);
    else live.push(e);
  }

  // Beste Quelle zuerst, damit sie innerhalb des Laufs gewinnt.
  live.sort((a, b) => rank(b) - rank(a));

  const postedThisRun = []; // { ident, entry }
  for (const e of live) {
    const ident = identityOf(e);

    if (ident.isHuman === true && ident.qid && qids.has(ident.qid)) {
      bind.push({ loserId: e.id, winnerId: e.id, reason: "qid-history" });
      continue;
    }

    const inRun = postedThisRun.find((p) => sameIdentity(ident, p.ident));
    if (inRun) {
      bind.push({ loserId: e.id, winnerId: inRun.entry.id, reason: inRun.ident.qid === ident.qid && ident.qid ? "qid" : "same-run" });
      continue;
    }

    const past = recent.find((h) => sameIdentity(ident, h));
    if (past) {
      bind.push({ loserId: e.id, winnerId: e.id, reason: "name-recent" });
      continue;
    }

    post.push(e);
    postedThisRun.push({ ident, entry: e });
    if (ident.isHuman === true && ident.qid) qids.add(ident.qid);
  }

  return { post, bind, defer };
}

function rank(e) {
  let r = 0;
  if (e.resolved?.isHuman === true && e.resolved?.qid) r += 1000;
  if (e.lang === "en") r += 100;
  if (!e.redName) r += 10;
  return r;
}

/** Alter aus "Name, 73, …" bzw. "Name, 100–101, …". null wenn keins. */
function ageFromText(text) {
  const parts = String(text || "").split(",");
  if (parts.length < 2) return null;
  const m = /^\s*(\d{1,3})(?:\s*[–-]\s*\d{1,3})?\s*$/.exec(parts[1]);
  return m ? Number(m[1]) : null;
}

function identityOf(e) {
  return {
    key: nameKey(deathBrief.personNameFromText(e.text)),
    age: ageFromText(e.text),
    qid: e.resolved?.qid || null,
    isHuman: e.resolved?.isHuman ?? null,
  };
}

function normalizeHistoryRow(h) {
  if (!h) return null;
  if (h.key) return { key: h.key, age: h.age ?? null, qid: h.qid || null, isHuman: h.isHuman ?? null };
  if (!h.name) return null;
  return {
    key: nameKey(deathBrief.personNameFromText(h.name)),
    age: ageFromText(h.name),
    qid: h.qid || null,
    isHuman: h.isHuman ?? null,
  };
}

function sameIdentity(a, b) {
  if (!a.key || !b.key || a.key !== b.key) return false;
  if (a.age != null && b.age != null && a.age !== b.age) return false;
  // Verschiedene QIDs = verschiedene Personen (Namensvettern). Ausnahme: eine
  // Seite ist nachweislich KEIN Mensch (Band, Weiterleitung auf die Band) –
  // dann ist es dieselbe Person unter einem anderen Link.
  if (a.qid && b.qid && a.qid !== b.qid && a.isHuman !== false && b.isHuman !== false) return false;
  return true;
}

/** Kompatibel zum alten Export: normalisierter Name ohne Interwiki-Suffix. */
function normName(s) {
  return nameKey(String(s || "").split(",")[0]);
}

module.exports = { planAnnouncements, normName, ageFromText, sameIdentity };

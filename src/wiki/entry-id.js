/**
 * Stabile IDs für Einträge auf den Wikipedia-Todeslisten.
 *
 * Früher war die ID der erste blaue Link einer Zeile. Hat die Person keinen
 * eigenen Artikel, ist das die Band, der Verein oder die Fernsehshow. Folgen:
 *  - zwei Tote derselben Band bekamen dieselbe ID → der zweite wurde nie gemeldet
 *  - wurde der Artikel (oder eine Weiterleitung) angelegt, änderte sich die ID
 *    → dieselbe Person wurde ein zweites Mal gepostet
 *
 * Jetzt hängt die ID an der Person selbst:
 *  - Name ist blau verlinkt  → Pfad des Artikels (wie bisher)
 *  - Name ist rot verlinkt   → Pfad aus dem title= des Rotlinks. Das ist genau
 *    der Pfad, den der Artikel später bekommt, die ID bleibt also gleich.
 *  - Name ist nicht verlinkt → "name:" + normalisierter Name
 *
 * Die alte ID wird als legacyId mitgegeben, damit bereits gesehene Einträge
 * beim Umstieg übernommen werden (siehe adoptLegacyIds in wiki-poll.js).
 */

/** "/wiki/Title" aus einem Rotlink-href, ohne neu zu kodieren. null wenn keiner. */
function redLinkPath(href) {
  const raw = String(href || "");
  const q = /[?&]title=([^&#]+)/.exec(raw);
  if (q) return `/wiki/${q[1]}`;
  // Parsoid-Form: /wiki/Title?action=edit&redlink=1
  const p = /^(?:https?:)?(?:\/\/[^/]+)?(\/wiki\/[^?#]+)\?/.exec(raw);
  if (p) return p[1];
  return null;
}

/** Vergleichsschlüssel für Personennamen (Akzente, Leerzeichen, Satzzeichen egal). */
function nameKey(name) {
  return String(name || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s*\[[a-z]{2,3}\]\s*$/g, "")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

/** Gleiche Normalisierung, aber für URL-Pfade (dekodiert, _ = Leerzeichen). */
function pathKey(path) {
  let t = String(path || "").replace(/^\/wiki\//, "");
  try {
    t = decodeURIComponent(t);
  } catch {
    /* schon dekodiert */
  }
  return nameKey(t.replace(/_/g, " ").replace(/\s*\([^)]*\)\s*$/, ""));
}

/**
 * Personen-ID für eine Listenzeile.
 * @param {object} o
 * @param {string} o.lang
 * @param {string} o.personName   Name, wie er am Zeilenanfang steht
 * @param {{href:string, red:boolean, text:string}|null} o.nameLink  Link auf dem Namen, falls vorhanden
 * @param {(href:string)=>string|null} o.blueLinkPath  wandelt einen blauen href in /wiki/… um
 */
function personEntryId({ lang, personName, nameLink, blueLinkPath }) {
  if (nameLink) {
    const path = nameLink.red ? redLinkPath(nameLink.href) : blueLinkPath(nameLink.href);
    if (path) return `${lang}:${path}`;
  }
  const key = nameKey(personName);
  return key ? `${lang}:name:${key}` : null;
}

module.exports = { redLinkPath, nameKey, pathKey, personEntryId };

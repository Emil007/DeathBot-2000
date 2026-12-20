/**
 * Tipp-Liste parsen (Selbstbedienung per PM).
 *
 * Trenner:
 * - Zeilenumbruch trennt immer.
 * - Innerhalb einer Zeile: `;`, ` – `, ` — `, ` - ` (jeder Strich NUR mit Leerzeichen beiderseits).
 * - Komma und Binnen-Bindestrich trennen NICHT (Müller, Hans bleibt ein Name; Jean-Luc bleibt ein Name).
 *   Ein einseitiger Strich (`Foo– Bar`) trennt NICHT — so steht es in der Anleitung (F19b).
 *
 * Eigenschaften:
 * - Leere Tokens werden verworfen.
 * - Doppelte Namen in derselben Paste (nach nameKey) werden zusammengelegt und gemeldet.
 * - Überzählige Tokens über maxNames werden MITgezählt (recognized) statt beim ersten
 *   Überhang abgebrochen zu werden (F10).
 */

/** Normalisierter Schlüssel für Duplikat-Erkennung in derselben Paste. */
function nameKey(name) {
  return String(name)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    // Alle Schriften zulassen (kyrillisch, chinesisch …), sonst fielen solche
    // Namen mit leerem Schlüssel still weg.
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Eine eingefügte Zeile aufräumen:
 *  - Aufzählung am Anfang weg ("1. ", "12) ", "• ", "- ", "* ")
 *  - aus einer Wikipedia-Todeslisten-Zeile ("Name, 73, Schauspieler") nur den Namen
 *  - "Nachname, Vorname" wird umgedreht; Namenszusätze ("Robert Downey, Jr.") bleiben
 */
function cleanLine(line) {
  let t = String(line || "").trim();
  t = t.replace(/^(?:\d{1,3}[.)]\s+|[•·*▪◦‣]\s*|-\s+)/u, "");
  const m = /^([^,]+),\s*\d{1,3}(?:\s*[–-]\s*\d{1,3})?\s*(?:,|$)/u.exec(t);
  if (m) t = m[1];
  // "Merkel, Angela" → "Angela Merkel"; Namenszusätze ("Downey, Jr.") bleiben.
  const swap = /^([\p{L}'’.-]+(?:\s[\p{L}'’.-]+)?),\s*([\p{L}'’.-]+(?:\s[\p{L}'’.-]+)?)$/u.exec(t);
  if (swap && !/^(jr|sr|ii|iii|iv|jun|sen)\.?$/i.test(swap[2].trim())) t = `${swap[2]} ${swap[1]}`;
  return t.trim();
}

function splitBySeparators(text) {
  const t = String(text || "");
  // Zeilen, dann in Zeilen an ; und Strich-mit-Leerzeichen-BEIDERSEITS trennen.
  // Lookbehind bewusst entfernt: ein einseitiger Strich (`Foo– Bar`) trennt
  // nicht — der Bindestrich schneidet nur mit Leerzeichen links und rechts (F19b).
  const tokens = [];
  for (const rawLine of t.split(/\n+/)) {
    const line = cleanLine(rawLine);
    const parts = line
      .split(/;\s*|\s+[-–—]\s+/u)
      .map((s) => s.replace(/^[;\s\-–—]+|[;\s\-–—]+$/g, "").trim())
      .filter(Boolean);
    tokens.push(...parts);
  }
  return tokens;
}

/**
 * @param {string} text
 * @param {{ maxNames?: number }} [opts] maxNames: Karten-Obergrenze pro Einreichung
 *   (Default 50; steuerbar via MAX_PICKS_PER_PLAYER, gelangt von der DM hierhin).
 * @returns {{ names: string[], error?: string, duplicates: string[], truncated?: boolean }}
 */
function parsePickList(text, opts = {}) {
  if (!text || !String(text).trim()) {
    return { names: [], error: "Keine Namen erkannt." };
  }
  const tokens = splitBySeparators(text);
  const names = [];
  const duplicates = [];
  const seen = new Set();
  // Maximale Kartenzahl pro Spieler: 50 (Default). Mehr Namen in einer Paste
  // werden sauber gekappt (auf die Obergrenze), Discord-fähig. Als Env
  // MAX_PICKS_PER_PLAYER übersteuerbar.
  const MAX_NAMES = Number.isFinite(Number(opts.maxNames)) ? Number(opts.maxNames) : 50;
  let overhang = 0; // überzählige EINDEUTIGE Tokens ab der Obergrenze (F10)
  for (const t of tokens) {
    const k = nameKey(t);
    if (!k) continue;
    if (seen.has(k)) {
      duplicates.push(t);
      continue;
    }
    if (names.length >= MAX_NAMES) {
      overhang++;
      continue;
    }
    seen.add(k);
    names.push(t);
  }
  const recognized = names.length + overhang;
  return { names, duplicates, recognized, truncated: overhang > 0 || undefined };
}

/**
 * Kein klarer Name: Gruß, Höflichkeit, oder Smalltalk-Anfang.
 * „öffnen“ ist kein Befehl mehr und auch kein Name (M12).
 */
const SMALLTALK = new Set([
  "hallo",
  "hi",
  "hey",
  "moin",
  "servus",
  "hilfe",
  "help",
  "danke",
  "ok",
  "okay",
  "ja",
  "nein",
  "öffnen",
  "oeffnen",
]);

function isSmallTalkLine(line) {
  const t = String(line || "").trim().toLowerCase();
  if (!t) return false;
  if (SMALLTALK.has(t)) return true;
  // Satzzeichen und Anrede dulden: "Hallo Gregg", "Danke!", "ok passt".
  const words = t.replace(/[!.,?;:]+/g, " ").trim().split(/\s+/);
  if (words.length <= 3 && /^(hallo|hi|hey|moin|servus|danke|ok|okay|passt|thx|merci)$/.test(words[0])) return true;
  if (words.length === 1 && SMALLTALK.has(words[0])) return true;
  if (t.startsWith("wie geht") || t.startsWith("was geht") || t.startsWith("guten ")) return true;
  return false;
}

module.exports = { cleanLine, parsePickList, nameKey, isSmallTalkLine };

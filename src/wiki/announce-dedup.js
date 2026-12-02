const deathBrief = require("./death-brief");

const SUFFIX_RE = /\s*\[[a-zA-Z]{2,3}\]\s*$/;

/** nameKey-Analogon ohne Netz — nur für den Namensvergleich Nicht-Mensch vs Mensch.
 *  Nimmt den ersten Komma-Teil („Young L, 39, Rapper“ → „Young L“) + Suffix-Strip. */
function normName(s) {
  const first = String(s || "").split(",")[0] || "";
  return first
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(SUFFIX_RE, "")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

/**
 * Reine, netzfreie Dedup-Entscheidung VOR dem Posten der All-Deaths-Karten.
 *
 * Eingabe: aufgelöste Entries (Auflösung in wiki-poll.js → fetchDeathBrief).
 * @param {Array<object>} entries Aufzulösende Entries:
 *   { id, lang, url, text, redName, listUrl, resolved: { qid, isHuman, url, pageMissing, error } }
 * @param {{ qids: Set<string>, humanNames: Set<string> }} history
 *   QIDs + Namen der zuletzt geposteten Karten.
 * @returns {{ post: object[], bind: Array<{loserId:string, winnerId:string}>, defer: object[] }}
 */
function planAnnouncements(entries, history) {
  const post = [];
  const bind = [];
  const defer = [];
  // Nur QID-Historie verwenden. Namen aus announced_deaths sind unzuverlässig
  // (Bands/Org-Seiten stehen dort, sobald eine Nicht-Personen-Karte gepostet
  // wurde) — ein Namensabgleich gegen sie würde echte Tote verschlucken (F16).
  const qids = new Set(history?.qids || []);
  const postedHumanNames = new Map(); // normName -> winner entry

  // Auflösungs-Fehler sind KEIN "kein EN": sie werden vertagt (nicht gepostet,
  // nicht gestempelt) und beim nächsten Poll erneut versucht.
  const resolveErrors = entries.filter((e) => e?.resolved?.error);
  defer.push(...resolveErrors);

  // ----- Pass 1: Menschen -----
  // 1a) Mit QID: pro QID eine Karte (EN vor de, nicht-redName vor redName).
  const byQid = new Map();
  for (const e of entries) {
    if (e.resolved?.error) continue;
    if (e.resolved?.qid && e.resolved?.isHuman === true) {
      if (!byQid.has(e.resolved.qid)) byQid.set(e.resolved.qid, []);
      byQid.get(e.resolved.qid).push(e);
    }
  }
  for (const [qid, group] of byQid) {
    if (qids.has(qid)) {
      // historisch schon gepostet — nichts posten; alle stempeln
      for (const e of group) bind.push({ loserId: e.id, winnerId: e.id, reason: "qid-history" });
      continue;
    }
    const rank = (e) => {
      let r = 0;
      if (e.lang === "en") r += 100;
      if (!e.redName) r += 10;
      if (e.lang === "en" && e.url && /en\.wikipedia/i.test(e.url)) r += 1;
      return r;
    };
    group.sort((a, b) => rank(b) - rank(a));
    const winner = group[0];
    post.push(winner);
    postedHumanNames.set(normName(deathBrief.personNameFromText(winner.text)), winner);
    for (const e of group.slice(1)) bind.push({ loserId: e.id, winnerId: winner.id, reason: "qid" });
    qids.add(qid);
  }

  // 1b) Menschen ohne QID: werden gepostet, falls der Name NICHT bereits in der
  // Historien-Namensliste steht (no-QID-Dedup gegen schon gepostete echte
  // Personen). Ist er es, wird der Kandidat gebunden (nicht erneut gepostet).
  // F16-gehärtet: das Set enthält nur kanonische Personennamen (über
  // personNameFromText) — ein Band/redName/ein isHuman-null-Kandidat wird hier
  // nie angetastet.
  const historyNames = new Set(history?.humanNames || []);
  const soloHumans = [];
  for (const e of entries) {
    if (e.resolved?.error) continue;
    if (e.resolved?.qid && e.resolved?.isHuman === true) continue; // in 1a
    if (e.resolved?.isHuman !== true) continue;
    const nk = normName(deathBrief.personNameFromText(e.text));
    if (nk && historyNames.has(nk)) {
      // Person ohne QID wurde bereits in einer früheren Runde gepostet → binden
      bind.push({ loserId: e.id, winnerId: e.id, reason: "name-history" });
      continue;
    }
    if (nk) postedHumanNames.set(nk, e);
    soloHumans.push(e);
  }
  post.push(...soloHumans);

  // ----- Pass 2: Nicht-Menschen / redName ohne Personenseite -----
  for (const e of entries) {
    if (e.resolved?.error) continue; // schon in defer
    if (e.resolved?.qid && e.resolved?.isHuman === true) continue; // in Pass 1
    if (e.resolved?.isHuman === true) continue; // solo human in 1b
    // Regel 4 gilt NUR für nachweislich Nicht-Menschen oder Rotlink-Kandidaten:
    // bei isHuman == null (Wikidata-Fehler geschluckt) NICHT binden — ein echter
    // Tod mit Namensvetter im selben Lauf darf nicht verschwinden (F16).
    const rule4 =
      e.resolved?.isHuman === false || (e.redName && e.resolved?.isHuman !== true);
    if (!rule4) {
      post.push(e);
      continue;
    }
    const nk = normName(deathBrief.personNameFromText(e.text));
    // F16-Tradeoff bewusst: historische Nicht-Personen-(Band-)Namen dürfen echte
    // Tote NICHT verschlucken, daher KEIN pauschaler history.humanNames-Abgleich
    // hier. ABER: eine Rotlink-Person (kein eigener Artikel), die aus DERSELBEN
    // Quelle (listUrl) bereits gepostet wurde, ist ein echtes Poll-Duplikat — sie
    // wird gebunden, statt jede 15-min-Runde erneut gemeldet zu werden. Der
    // History-Namen-Zusatz bindet also immer an die identische Herkunfts-URL und
    // kann daher nie einen echten Tod mit Namensvetter verschlucken (F16 bleibt).
    const histBySource = (history && history.humanNamesBySource) || new Map();
    const srcSet = nk ? histBySource.get(nk) : null;
    if (e.redName && srcSet && srcSet.has(e.listUrl || "")) {
      bind.push({ loserId: e.id, winnerId: e.id, reason: "name-history-redsame" });
      continue;
    }
    if (nk && postedHumanNames.has(nk)) {
      const winner = postedHumanNames.get(nk);
      bind.push(
        winner
          ? { loserId: e.id, winnerId: winner.id, reason: "nonperson-name" }
          : { loserId: e.id, winnerId: e.id, reason: "nonperson-name" }
      );
      continue;
    }
    post.push(e);
  }

  return { post, bind, defer };
}

module.exports = { planAnnouncements, normName };

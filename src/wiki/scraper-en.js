const axios = require("axios");
const cheerio = require("cheerio");
const { personEntryId } = require("./entry-id");
const { personNameFromText } = require("./death-brief");

function calendarApi() {
  return require("../db/time");
}

function scrapeCalendar(opts = {}) {
  const tz = opts.tz || "Europe/Vienna";
  const now = opts.now != null ? new Date(opts.now) : new Date();
  const api = calendarApi();
  return {
    tz,
    year: api.calendarYear(now, tz),
    monthIndex: api.calendarMonthIndex(now, tz),
  };
}

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function createClient(userAgent) {
  return axios.create({
    timeout: 30000,
    headers: { "User-Agent": userAgent },
  });
}

/**
 * Normalize EN/DE wikipedia hrefs (relative or absolute, strip redlink query).
 * @returns {string|null} `/wiki/Title` or null
 */
function wikiPathFromHref(href, lang = "en") {
  if (!href) return null;
  let raw = String(href).trim();
  if (raw.startsWith("//")) raw = "https:" + raw;

  let path = null;
  if (raw.startsWith("/wiki/")) {
    path = raw.split("#")[0].split("?")[0];
  } else {
    try {
      const u = new URL(raw);
      if (!u.hostname.endsWith(".wikipedia.org")) return null;
      // Fremde Sprach-Hosts (Interwiki "[fr]") werden hier noch akzeptiert;
      // extractEntriesFromHtml behandelt sie als "kein eigener Artikel".
      if (!u.pathname.startsWith("/wiki/")) return null;
      path = u.pathname.split("#")[0];
    } catch {
      return null;
    }
  }
  if (!path || !path.startsWith("/wiki/")) return null;
  const title = path.slice("/wiki/".length);
  // Skip namespaces: Category:, File:, Template:, Special:, etc.
  if (title.includes(":")) return null;
  return path;
}

/**
 * Red link (no article): Parsoid/HTML keeps /wiki/X?action=edit&redlink=1.
 */
function isRedLink(a) {
  const href = String(a?.attribs?.href ?? a?.href ?? "") + (a?.attr ? String(a.attr("href") || "") : "");
  return String(a?.attribs?.class || "").split(/\s+/).includes("new") || /[?&]redlink=1\b/.test(href) || /[?&]redlink=/i.test(href);
}

/**
 * True when a wiki path points to a LIST / navigational article (deaths index,
 * day-of-year lists, births lists) instead of a biography. Entries that link to
 * these must never be announced as deaths.
 */
function isListPagePath(path) {
  if (!path) return false;
  return /^\/wiki\/(Deaths_in_|Nekrolog|List_of_days|List_of_deaths|Lists_of_deaths|List_of_births|Lists_of_births|Category:|Template:|Help:|Wikipedia:|Portal:)/i.test(
    path
  );
}

/** True when entry text is clearly a section/navigation line, not a person. */
function isNavText(text) {
  if (!text) return false;
  return /^(Deaths in |Nekrolog|List of |Lists of |The following is a list|Wikimedia list|Previous |External links|References|See also|Navigation)/i.test(
    String(text).trim()
  );
}

function extractEntriesFromHtml(html, lang, listUrl) {
  const $ = cheerio.load(html);
  const entries = [];
  const seen = new Set();

  // listUrl: die gerade geholte Listen-/Monats-URL — für den „Kein eigener
  // Artikel“-Fall (F05/F02) als verlässliche Fallback-Quelle.

  $(".mw-parser-output ul li").each((_, el) => {
    const $el = $(el);
    if ($el.parents("#toc, .navbox, .reflist, .references").length > 0) return;

    // Ersten blauen Link als id/url nehmen; Rotlink als erster Anker ⇒ redName
    let wikiPath = null;
    let redName = false;
    $el.find("a").each((__, a) => {
      const $a = $(a);
      const href = $a.attr("href");
      if (isRedLink($a)) {
        redName = true;
        // rotlinks dürfen NICHT zur ID werden (Query ist schon abgeschnitten),
        // aber wir brauchen einen blauen Treffer, falls vorhanden.
        const p = wikiPathFromHref(href, lang);
        if (p && !wikiPath) wikiPath = p;
        return true; // weiter, ein späterer blauer Link zählt mehr
      }
      const p = wikiPathFromHref(href, lang);
      if (p) {
        wikiPath = p;
        return false; // erster blauer Link gewinnt
      }
      return true;
    });
    // Drop entries pointing to Wikipedia list/nav pages (the EN wiki now keeps
    // finished months on their own pages and lists them in "Previous months"
    // div-col / footer navboxes — those must not be treated as deaths).
    if (!wikiPath || isListPagePath(wikiPath)) return;

    // Interwiki-Link ("Jean Dupont [fr]"): kein Artikel in dieser Sprache.
    // Die URL zeigt auf den fremden Artikel, die ID hängt am Namen — sonst
    // entstünde eine en.wikipedia-URL, die es nicht gibt, und eine ID, die
    // wechselt, sobald der EN-Artikel angelegt wird (Doppelposts).
    let foreignUrl = null;
    $el.find("a").each((__, a) => {
      const href = String($(a).attr("href") || "");
      const m = /^(?:https?:)?\/\/([a-z-]+)\.(?:m\.)?wikipedia\.org(\/wiki\/[^#?]+)/i.exec(href);
      if (!m) return true;
      if (wikiPathFromHref(href, lang) === wikiPath && m[1].toLowerCase() !== lang) {
        foreignUrl = `https://${m[1].toLowerCase()}.wikipedia.org${m[2]}`;
      }
      return false;
    });

    const text = $el.text().replace(/\[\d+\]/g, "").trim();
    if (text.length < 5) return;
    // Skip legend / instruction lines
    if (/^Name, age, country/i.test(text)) return;
    // Skip navigation / list-article text (robust against future nav formats)
    if (isNavText(text)) return;

    // Gruppenzeilen ("Victims of the … collision:" mit Unterliste) sind keine
    // Person — die Opfer stehen in der Unterliste und kommen einzeln.
    if ($el.children("ul").length > 0) return;

    // ID hängt an der Person, nicht am ersten blauen Link (siehe entry-id.js).
    const legacyId = `${lang}:${wikiPath}`;
    let id = legacyId;
    {
      const personName = personNameFromText(text);
      const $first = $el.find("a").first();
      const firstText = $first.text().trim();
      const nameLink =
        !foreignUrl && $first.length && firstText && text.startsWith(firstText)
          ? { href: $first.attr("href"), red: isRedLink($first), text: firstText }
          : null;
      id =
        personEntryId({
          lang,
          personName,
          nameLink,
          blueLinkPath: (href) => wikiPathFromHref(href, lang),
        }) || legacyId;
    }
    if (seen.has(id)) return;
    seen.add(id);

    // Day of death: the month page groups entries under a numeric day heading
    // (H3). Read the closest preceding day heading so the all-deaths card can
    // show the date instead of an empty/uneven entry.
    // Äußerste Liste nehmen: Unterlisten (Opfer einer Gruppenzeile) erben so
    // den Tag der Elternzeile.
    const $ul = $el.parents("ul").last();
    let day = null;
    const $prev = $ul.prev();
    if ($prev.is("h3")) {
      day = parseDayId($prev.attr("id"));
    } else {
      const $h3 = $prev.find("h3").first();
      day = parseDayId($h3.attr("id"));
    }
    if (day == null) {
      // Fallback: letzte Tages-Überschrift davor (auch nach Bildern oder
      // einer zweiten Liste im selben Tagesabschnitt). Die Überschrift steckt
      // in einem div.mw-heading3, das selbst kein h3 ist.
      const $h = $ul.prevAll("div.mw-heading3, h3").first();
      day = parseDayId(($h.is("h3") ? $h : $h.find("h3").first()).attr("id"));
    }

    entries.push({
      id,
      ...(legacyId !== id ? { legacyId } : {}),
      wikiPath,
      text,
      url: foreignUrl || `https://${lang}.wikipedia.org${wikiPath}`,
      lang,
      ...(foreignUrl ? { foreign: true } : {}),
      ...(redName ? { redName: true } : {}),
      ...(listUrl ? { listUrl } : {}),
      ...(day != null ? { day } : {}),
    });
  });

  return entries;
}


function parseDayId(id) {
  if (!id) return null;
  const m = String(id).match(/^(\d{1,2})$/);
  return m ? parseInt(m[1], 10) : null;
}

async function scrapeUrl(client, url, lang = "en") {
  // 429/5xx/Timeout ist „unavailable", nie „nicht auf der Todesliste".
  // HTTP-/Netzwerk-Fehler propagieren (scrapeLangRetry retried + loggt);
  // nur echte Parse-Probleme liefern hier eine leere Liste.
  let response;
  try {
    response = await client.get(url);
  } catch (e) {
    // Eine Seite, die es (noch) nicht gibt, z.B. die neue Jahresseite in den
    // ersten Stunden des Jahres: überspringen statt den ganzen Poll abzubrechen.
    if (e?.response?.status === 404) {
      console.warn("[wiki-en] page missing (404), skipped", url);
      return [];
    }
    throw e;
  }
  try {
    return extractEntriesFromHtml(response.data, lang, url);
  } catch (e) {
    console.error("[wiki-en] parse", url, e.message);
    return [];
  }
}

function monthUrl(year, monthIndex) {
  return `https://en.wikipedia.org/wiki/Deaths_in_${MONTHS[monthIndex]}_${year}`;
}

/** Month index + year a deaths URL refers to (0-11), or null. */
function monthFlagsFromUrl(url, year, monthIndex) {
  const m = String(url).match(/Deaths_in_([A-Za-z]+)_(\d{4})/);
  if (m) {
    const idx = MONTHS.indexOf(m[1]);
    if (idx !== -1) return { month: idx, year: parseInt(m[2], 10) };
    return null;
  }
  // "Deaths_in_<Year>" == the current, incomplete month
  return { month: monthIndex, year };
}

/**
 * @param {string} userAgent
 * @param {{ scope?: 'recent'|'full', tz?: string, now?: Date|string|number }} [opts]
 * recent = current + previous month; full = current month + all months YTD
 * `tz` defaults to Europe/Vienna. `now` is the frozen instant (default: current time).
 *
 * Since Oct 2026 the EN wiki splits FINISHED months onto their own
 * "Deaths_in_<Month>_<Year>" pages (like the German wiki), while the current
 * (unfinished) month stays on "Deaths_in_<Year>" together with a
 * "Previous months" div-col navigation section. The current month is always
 * read from the year page; older months come from their standalone pages.
 * "Deaths_in_October_2026" itself redirects to the year page, so it must not
 * be fetched separately (the year page already provides it).
 */
async function scrapeEn(userAgent, opts = {}) {
  const scope = opts.scope || "full";
  const client = createClient(userAgent);
  const { year, monthIndex } = scrapeCalendar(opts);
  const urls = [];

  // Current (incomplete) month lives on the year page.
  urls.push(`https://en.wikipedia.org/wiki/Deaths_in_${year}`);

  const prevYear = monthIndex === 0 ? year - 1 : year;
  const prevMonth = monthIndex === 0 ? 11 : monthIndex - 1;

  if (scope === "recent") {
    urls.push(monthUrl(prevYear, prevMonth));
  } else {
    // finished months: Jan..previous month standalone pages
    for (let i = 0; i < monthIndex; i++) urls.push(monthUrl(year, i));
    // Im Januar gehört der Dezember des Vorjahres dazu: sonst gelten
    // Silvester-Tode im Nacht-Scan als verschwunden (Rücknahme, Karten).
    if (monthIndex === 0) urls.push(monthUrl(prevYear, prevMonth));
  }

  const results = [];
  for (const u of urls) {
    const flag = monthFlagsFromUrl(u, year, monthIndex);
    const scraped = await scrapeUrl(client, u, "en");
    if (flag) {
      for (const e of scraped) {
        e.month = flag.month;
        e.year = flag.year;
      }
    }
    results.push(scraped);
  }
  const seen = new Set();
  const unique = [];
  for (const e of results.flat()) {
    if (!seen.has(e.id)) {
      seen.add(e.id);
      unique.push(e);
    }
  }
  console.log(`[wiki-en] scraped ${unique.length} entries from ${urls.length} urls (scope=${scope})`);
  return unique;
}

module.exports = { scrapeEn, wikiPathFromHref, extractEntriesFromHtml, scrapeCalendar };

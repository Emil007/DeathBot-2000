/**
 * Tipp-Assistent (Self-Service per DM) für die announced-Saison (2027).
 *
 * Zustand in `pick_drafts` (SQLite) — Neustart setzt dieselbe Liste fort.
 * Reagiert auf messageCreate (DMs) und auf `pka:`-Interaktionen.
 * Kein Dauer-Poll über offene DMs.
 */
const {
  EmbedBuilder,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} = require("discord.js");
const db = require("../db");
const { parsePickList, isSmallTalkLine, nameKey } = require("./pick-parse");
const membership = require("./membership");
// pageLookup als MODUL referenzieren statt die Funktionen beim Load zu
// destrukturieren — Aufrufe gehen durch das Modul-Objekt, sodass Tests die
// Netz-Funktionen überschreiben können (kein Verhaltensunterschied in Prod).
const pageLookup = require("../wiki/page-lookup");
const { queueCelebsForReview } = require("./celeb-review");
const { resolveAdminTarget } = require("./admin-notify");
const { logEvent, logError } = require("./log");

const DONE_RE = /^(?:ich bin\s+)?(?:fertig|done|end|liste fertig)[\s.!]*$/i;
const REMOVE_RE = /^entfern\w*\s+([\d\s,;]+)$/i;
const CHANGE_RE = /^(?:änder\w*|aender\w*|change)\s+(\d+)\s+(.+)$/i;
const UNKNOWN_CMD_RE = /^\s*(?:änder\w*|aender\w*|aendr\w*|entfern\w*|link\w*|falsch\w*|nein\w*|wrong\w*|chang\w*|remove\w*|unlock\w*|fertig\w*|done\w*|end\w*)(?:\s+\d+\s+.+|\s+\d+)$/i;
// „öffnen“ ist kein Befehl mehr (M12). unlock und entsperren bleiben.
const UNLOCK_RE = /^(?:unlock|entsperren)(?:\s+bitte)?[\s.!]*$/i;
// Ersatz für einen vor dem Start verstorbenen Tipp in einer abgeschlossenen Liste.
const ERSATZ_RE = /^ersatz\s+(?:(\d+)\s+)?(.+)$/i;
// Zeilen, die nach Befehl oder Frage aussehen, aber keine gültige Form haben
// ("entferne Keanu Reeves", "lösche 2", "meine liste", "was muss ich machen?").
// Die werden nicht als Promi gespeichert.
const COMMANDISH_RE = /^(?:ersatz|entfern\w*|lösch\w*|loesch\w*|änder\w*|aender\w*|liste|meine liste|zeig\w*|link)(?:\s|$)|\?\s*$/i;
const LINK_URL_RE = /^link\s+(\d+)\s+(\S+\.wikipedia\.org\/wiki\/\S+)$/i;
const WRONG_RE = /^(?:falsch|nein|wrong|nicht richtig|falsche)\s*(?:\s*(\d+))?$/i;
const WIKI_URL_RE = /^(?:https?:\/\/)?(?:en|de)\.wikipedia\.org\/wiki\/[^\s]+$/i;

/**
 * Erkennt, ob eine Guild-Nachricht im Anmeldekanal ein Tipp-Versuch ist, der
 * auf die Teilnahme-Ankündigung antwortet (Reply auf das Ankündigungs-Embed).
 *
 * Der Ankündigungs-Thread des Deathpool winkt Namen ab, die direkt im Kanal
 * landen: „Namen nur per DM“. Aber nur, wenn die Nachricht WIRKLICH auf die
 * Ankündigung antwortet — normale Kanalgespräche sollen nicht angemault werden.
 *
 * @param {object} msg Discord-Message
 * @param {object} announced announced-Saison-Zeile (aus getAnnouncedSeason)
 * @param {object} client Discord-Client (für den Fallback-Fetch)
 * @returns {Promise<boolean>} true = Abweiser-Pfad aktiv
 */
async function isAnnounceReply(msg, announced, client) {
  const announceMsgId = announced?.announce_message_id;

  // Präferiert: die Reply auf unser Ankündigungs-Embed. messageReference ohne
  // guildId (wenn der Reference aus dem Cache stammt) wird über die ID geprüft.
  const refId = msg.reference?.messageId;
  if (refId) {
    if (announceMsgId) return String(refId) === String(announceMsgId);
    // Alte Saison ohne gespeicherte Embed-ID: prüfen, ob die referenzierte
    // Nachricht wirklich das Teilnahme-Embed ist (Fallback-Fetch).
    try {
      const ref = await (client?.channels?.fetch ? client.channels.fetch(msg.channelId) : null);
      const refMsg = ref?.messages?.fetch ? await ref.messages.fetch(refId) : null;
      if (!refMsg) return false;
      return Boolean(refMsg.embeds?.some((e) => (e.title || "").includes("Ich weiß, wer stirbt")));
    } catch {
      return false;
    }
  }

  // Legacy-Fallback ohne Reply: nur warnen, wenn die Nachricht selbst das
  // Ankündigungs-Embed (Title) enthält — z.B. ein Paste mit dem Embed-Text.
  if (!announceMsgId && !refId) {
    try {
      return Boolean(
        (msg.embeds || []).some((e) => (e.title || "").includes("Ich weiß, wer stirbt")) ||
          String(msg.content || "").includes("Ich weiß, wer stirbt.")
      );
    } catch {
      return false;
    }
  }

  return false;
}

// Hinweise für No-Name-DM-Noûts. Das Präfix ist dem Bot bekannt, also schreibt
// er es konkret hin statt „mit dem Präfix“ zu sagen.
function noNameSentence(prefix) {
  const p = prefix || "!";
  return `Das habe ich nicht als Namen gelesen. Ein Name pro Zeile — für Hilfe: \`${p}hilfe\`.`;
}
function helpSentence(prefix) {
  const p = prefix || "!";
  return `Für die Befehlsübersicht: \`${p}hilfe\`. Namen schreibst du einfach so — ein pro Zeile.`;
}
/** Reine Hilfewörter in der DM: aktiv die Übersicht zeigen statt sie als Name/Smalltalk zu verbuchen. */
function isHelpWord(line) {
  return /^(hilfe|help|help me|commands|befehle)(\s|$)/i.test(String(line || "").trim());
}
const BUSY_SENTENCE =
  "Ich ordne noch die letzte Liste zu. Wart, bis die Nachricht `Zuordnung fertig` da ist.";
const QUOTA_SENTENCE =
  "Für heute sind genug Suchen gelaufen. Schick den Wikipedia-Link oder warte bis morgen.";
const NOT_A_URL_SENTENCE = "Das ist keine Wikipedia-URL.";
/** Netzfehler ≠ "kein Personenartikel": dem Spieler den richtigen Grund sagen. */
function lookupErrorSentence(err) {
  const status = err?.response?.status;
  if (status === 429 || status >= 500 || /timeout|ECONN|ENOTFOUND|EAI_AGAIN|socket/i.test(String(err?.code || err?.message))) {
    return "Wikipedia antwortet gerade nicht — versuch's gleich nochmal.";
  }
  return "Unter dem Link finde ich keinen Artikel über eine Person (Listen und Filmografien zählen nicht). Schick den Link zum Personen-Artikel.";
}
const PENDING_FERTIG_SENTENCE = "Ich suche noch. Wart auf die Zuordnung, dann `fertig`.";
const AMBIGUOUS_SENTENCE = "Mehrere Leute heißen so — wähl die richtige Person:";

/** In-Memory-Queue: ein Wiki-Auflösungs-Lauf pro User, nicht parallel. */
const busyUsers = new Set();
/** User, die während ihres Laufs weitere Namen geschickt haben (Nachlauf). */
const rerunUsers = new Set();
/** R2-4: User-Interventionen (URL/link/falsch/Menü) stoppen den laufenden
 * Auto-Resolver, damit er die manuelle Auswahl nicht überschreibt. */
const interruptUsers = new Set();
/** In-Memory-Ack für „wenige Namen trotzdem locken“ (erste Warnung, zweites fertig löst aus). */
const fewUsers = new Set();
/** Wer die Tote-Warnung schon gesehen hat (zweites `fertig` friert ein). */
const deadAckUsers = new Set();

/** Ack für „erster fertig bei unlinked“, solange die Spalte noch nicht da ist. */
const memoryUnlinkedAck = new Set();
let ackColumnKnown = null;

const { sanitizeDisplayName, mentionOpts } = require("./safe-text");
const { withWikiSlot, allowUserWiki } = require("../wiki/gate");

function entryDisplayName(e) {
  // Präferiert den kanonischen Wikipedia-Titel (resolved_name), z.B. “R-Truth”
  // aus raw_name “Ron killings”; sonst den Rohstring.
  if (e && e.resolved_name && String(e.resolved_name).trim()) return e.resolved_name;
  return e && e.raw_name ? e.raw_name : "";
}

function showName(raw) {
  return sanitizeDisplayName(raw);
}

/**
 * Ist die verknüpfte Person schon tot? Entweder in der DB als tot geführt oder
 * mit Sterbedatum in Wikidata. Liefert { name, diedAt } oder null.
 */
function deadIdentity(p) {
  if (!p) return null;
  const known = db.deadCelebForDraftIdentity(p.qid || null, p.wikiNorm || p.norm || null);
  if (known) return { name: known.name, diedAt: known.died_at || null };
  if (p.deathDate) return { name: p.title || null, diedAt: String(p.deathDate).replace(/-00/g, "") };
  return null;
}

/** Eintrag entfernen und dem Spieler sagen, dass die Person schon tot ist. */
async function rejectDeadEntry(ctx, channel, userId, season, entry, dead) {
  removeDraftEntryQuietly(entry.id);
  const shown = showName(dead.name || entry.raw_name);
  const diedAt = dead.diedAt ? ` (gestorben ${dead.diedAt})` : "";
  if (channel?.send) {
    await channel
      .send({
        content: [
          `🪦 **${shown}**${diedAt} ist bereits verstorben und kam nicht auf die Liste.`,
          `Schick einen anderen Namen; tote Tipps zählen für Saison **${season.year}** nicht.`,
        ].join("\n"),
        ...mentionOpts(),
      })
      .catch(() => {});
  }
  await logEvent(ctx.client, ctx.config, {
    kind: "pick-reject-dead",
    summary: `Verstorbene abgelehnt + Eintrag gelöscht: ${shown} (Saison ${season.year})`,
    userId,
  }).catch(() => {});
}

async function reply(msg, content) {
  const payload = { content: String(content), ...mentionOpts() };
  if (typeof msg.reply === "function") return msg.reply(payload);
  if (msg.channel && typeof msg.channel.send === "function") return msg.channel.send(payload);
  if (msg.author && typeof msg.author.send === "function") return msg.author.send(payload);
  throw new Error("keine Antwortmöglichkeit");
}

async function ephemeral(interaction, content) {
  const payload = { content: String(content), ephemeral: true, ...mentionOpts() };
  if (typeof interaction.followUp === "function") {
    await interaction.followUp(payload).catch(() => {});
  }
}

function hasAckColumn() {
  if (ackColumnKnown !== null) return ackColumnKnown;
  try {
    const cols = db.getDb().prepare("PRAGMA table_info(pick_drafts)").all();
    ackColumnKnown = cols.some((c) => c.name === "unlinked_ack");
  } catch {
    return false;
  }
  return ackColumnKnown;
}

function draftAcked(draft) {
  if (!draft) return false;
  if (hasAckColumn()) return Number(draft.unlinked_ack) === 1;
  return memoryUnlinkedAck.has(draft.id);
}

function setDraftAck(draftId, on) {
  if (on) memoryUnlinkedAck.add(draftId);
  else memoryUnlinkedAck.delete(draftId);
  if (!hasAckColumn()) return;
  db.getDb().prepare("UPDATE pick_drafts SET unlinked_ack = ? WHERE id = ?").run(on ? 1 : 0, draftId);
}

function clearAckForEntry(entryId) {
  const row = db
    .getDb()
    .prepare("SELECT draft_id FROM pick_draft_entries WHERE id = ?")
    .get(entryId);
  if (row) setDraftAck(row.draft_id, false);
}

/** Eintrag löschen (Reject-Pfad: tote Person), Draff-Ack dabei zurücksetzen. */
function removeDraftEntryQuietly(entryId) {
  const row = db
    .getDb()
    .prepare("SELECT draft_id FROM pick_draft_entries WHERE id = ?")
    .get(entryId);
  if (row) {
    db.getDb().prepare("DELETE FROM pick_draft_entries WHERE id = ?").run(entryId);
    setDraftAck(row.draft_id, false);
  }
}

/**
 * Steht dieselbe Person (QID bzw. Artikel) schon unter einer anderen Nummer
 * im Entwurf? Liefert die 1-basierte Nummer oder 0.
 */
function duplicateEntryNumber(entryId, qid, wikiNorm) {
  if (!qid && !wikiNorm) return 0;
  const row = db.getDb().prepare("SELECT draft_id FROM pick_draft_entries WHERE id = ?").get(entryId);
  if (!row) return 0;
  const all = db.listDraftEntries(row.draft_id);
  const idx = all.findIndex(
    (x) =>
      x.id !== entryId &&
      x.link_status === "linked" &&
      ((qid && x.qid === qid) || (wikiNorm && x.wiki_norm && x.wiki_norm.toLowerCase() === String(wikiNorm).toLowerCase()))
  );
  return idx === -1 ? 0 : idx + 1;
}

function setLinked(entryId, fields) {
  db.setDraftEntryLinked(entryId, fields);
  if (fields && fields.clearIdentity) {
    const clearUrl = fields.wikiUrl == null || fields.wikiUrl === "";
    db.getDb()
      .prepare(
        `UPDATE pick_draft_entries
            SET qid = NULL,
                wiki_norm = NULL,
                wiki_url = CASE WHEN ? = 1 THEN NULL ELSE wiki_url END
          WHERE id = ?`
      )
      .run(clearUrl ? 1 : 0, entryId);
  }
  clearAckForEntry(entryId);
}

function savePendingPaste(userId, body) {
  const uid = String(userId);
  const text = String(body ?? "");
  if (typeof db.savePendingPaste === "function") {
    db.savePendingPaste(uid, text);
    return;
  }
  db.getDb().exec(
    `CREATE TABLE IF NOT EXISTS pending_pastes (
      discord_user_id TEXT PRIMARY KEY,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`
  );
  db.getDb()
    .prepare(
      `INSERT INTO pending_pastes (discord_user_id, body, created_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(discord_user_id) DO UPDATE SET
         body = pending_pastes.body || char(10) || excluded.body,
         created_at = excluded.created_at`
    )
    .run(uid, text);
}

function takePendingPaste(userId) {
  const uid = String(userId);
  if (typeof db.takePendingPaste === "function") {
    const row = db.takePendingPaste(uid);
    if (row == null || row === "") return null;
    if (typeof row === "string") return row;
    if (typeof row.body === "string") return row.body;
    return null;
  }
  let row;
  try {
    row = db.getDb().prepare("SELECT body FROM pending_pastes WHERE discord_user_id = ?").get(uid);
  } catch (e) {
    if (/no such table/i.test(String(e && e.message))) return null;
    throw e;
  }
  if (!row) return null;
  db.getDb().prepare("DELETE FROM pending_pastes WHERE discord_user_id = ?").run(uid);
  return row.body;
}

function withContent(msg, content) {
  return {
    guildId: msg.guildId || null,
    channelId: msg.channelId,
    channel: msg.channel,
    author: msg.author,
    content: String(content),
    reply: (...args) => msg.reply(...args),
  };
}

/** link_status je nach Proposal. Exportiert für Tests. */
function classifyProposal(proposal) {
  const cands = proposal?.candidates || [];
  if (!proposal?.wikiUrl) return { linkStatus: "unlinked" };
  if (cands.length >= 2) return { linkStatus: "ambiguous" };
  return { linkStatus: "linked" };
}

function recheckEntry(entryId, claimedUrl) {
  const row = db
    .getDb()
    .prepare("SELECT link_status, wiki_url FROM pick_draft_entries WHERE id = ?")
    .get(entryId);
  if (!row || row.link_status !== "pending") return false;
  if (claimedUrl != null) return row.wiki_url === String(claimedUrl);
  return row.wiki_url == null || row.wiki_url === "";
}

/** URL nur nach normalizeWikiUrl. Schlägt das fehl: wiki_url leer, Identität weg. */
function claimEntryUrl(entryId, url) {
  const norm = pageLookup.normalizeWikiUrl(url);
  if (!norm?.url) {
    setLinked(entryId, {
      wikiUrl: "",
      wikiNorm: "",
      qid: null,
      linkStatus: "unlinked",
      candidatesJson: null,
      clearIdentity: true,
    });
    return null;
  }
  setLinked(entryId, {
    wikiUrl: norm.url,
    linkStatus: "pending",
    candidatesJson: null,
  });
  return norm.url;
}

function clearLookupFailure(entryId) {
  setLinked(entryId, {
    wikiUrl: "",
    wikiNorm: "",
    qid: null,
    linkStatus: "unlinked",
    candidatesJson: null,
    clearIdentity: true,
  });
}

function safeWikiHref(url) {
  const norm = pageLookup.normalizeWikiUrl(url);
  return norm?.url || null;
}

function entryLinkLabel(e) {
  if (e.link_status === "pending") return "suche noch…";
  if (e.link_status === "unlinked") return "kein Artikel";
  const href = safeWikiHref(e.wiki_url);
  if (href) return `[Wiki](${href})`;
  return "kein Artikel";
}

// Discord erlaubt höchstens 6.000 Zeichen pro Embed. Lange Listen mit
// vollständigen Wikipedia-Links kommen nahe heran; dann ohne Link-Adressen.
const EMBED_SOFT_LIMIT = 5200;

function draftEmbed(entries, season, draftStatus = "draft") {
  const render = (compact) =>
    entries.map((e, i) => {
      const link = compact && e.link_status === "linked" ? "✓ Wiki" : entryLinkLabel(e);
      const age = e.proposed_age != null ? ` · Alter ${e.proposed_age}` : "";
      const dead = e.is_alive === 0 ? " · ☠️ vor Start gestorben" : "";
      const amb = e.link_status === "ambiguous" ? " ⚠️" : "";
      return `${i + 1}. **${showName(entryDisplayName(e))}** — ${link}${age}${amb}${dead}`;
    });
  let rendered = render(false);
  if (rendered.join("\n").length > EMBED_SOFT_LIMIT) rendered = render(true);
  const lines = entries.length
    ? rendered
    : ["_(noch keine Namen)_"];
  return buildDraftEmbed(lines, season, draftStatus);
}

function buildDraftEmbed(lines, season, draftStatus) {
  const stateWord = draftStatus === "finalized" ? "eingefroren" : "noch offen";
  const intro = [
    `Stichtag **${season?.start_date || "?"}** — ${stateWord}.`,
    draftStatus === "finalized"
      ? "🔒 **Liste eingefroren.** Stirbt jemand vor dem Start, melde ich mich. Bis dahin kneifst du mit `unlock`."
      : "Schick Namen: einer pro Zeile (oder mit `;` getrennt). Ein Komma gehört zum Namen (`Robert Downey, Jr.`).",
    draftStatus === "finalized"
      ? "`unlock` öffnet die Liste wieder · danach erneut `fertig`"
      : "`entfernen 3 12 24` · `ändern 3 Neuer Name` · `fertig` oder `done`, wenn die Liste stimmt.",
  ];
  if (draftStatus !== "finalized") {
    intro.push("`falsch 3` · `link 3 <URL>`");
  }
  intro.push("");
  const embed = new EmbedBuilder()
    .setColor(draftStatus === "finalized" ? 0x1f8b4c : 0x222a33)
    .setTitle(`Deine Tipps für Saison ${season?.year || "?"} (Start ${season?.start_date || "?"})`);
  if (lines.length <= 12) {
    embed.setDescription([...intro, ...lines].join("\n"));
  } else {
    embed.setDescription(intro.join("\n"));
    // Discord: Embed-Feld-Wert max 1024 Zeichen. Hart bei 1024 zu schneiden
    // reißt mitten im Wikipedia-URL ab — Discord rendert den Rest als rohen
    // Link („man sieht den Link statt des Namens“). Darum pro Feld an der
    // letzten VOLLSTÄNDIGEN Zeile (max 10 pro Feld) kappen und den Rest in
    // weitere Felder legen, statt mitten im Text zu schneiden.
    const MAX_FIELD = 1024;
    const MAX_PER_FIELD = 10;
    let idx = 0;
    let fieldNo = 1;
    while (idx < lines.length) {
      const take = [];
      let len = 0;
      // idx zeigt immer auf die nächste noch nicht ausgegebene Zeile.
      while (take.length < MAX_PER_FIELD && idx < lines.length) {
        const line = lines[idx];
        const add = (take.length ? "\n" : "") + line;
        if (take.length && len + add.length > MAX_FIELD) break;
        take.push(line);
        len += add.length;
        idx++;
      }
      if (!take.length) {
        // Einzelzeile >1024 (praktisch unmöglich): Anzeige-Teil ohne Wiki-Part
        // kappen, nie mitten in den URL schneiden.
        const plain = lines[idx].replace(/\s*— \[Wiki\].*$/u, "");
        take.push(plain.length > MAX_FIELD - 1 ? plain.slice(0, MAX_FIELD - 1) + "…" : plain);
        idx++;
      }
      const n0 = idx - take.length + 1;
      const n1 = idx;
      embed.addFields({
        name: `Einträge ${n0}–${n1}`,
        value: take.join("\n"),
        inline: false,
      });
      fieldNo++;
      if (fieldNo > 24) break; // Discord-Feldlimit (25) sichern
    }
  }
  return embed;
}

function buildPickSelect(entries) {
  const ambiguous = entries.filter((e) => e.link_status === "ambiguous");
  if (!ambiguous.length) return null;
  const entry = ambiguous[0];
  let candidates = [];
  try {
    candidates = JSON.parse(entry.candidates_json || "[]");
  } catch {
    candidates = [];
  }
  if (!candidates.length) return null;
  const labelName = showName(entry.raw_name);
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`pka:pick:${entry.id}`)
    .setPlaceholder(`Person wählen: ${labelName.slice(0, 80)}`)
    .addOptions(
      candidates.slice(0, 3).map((c, i) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(showName(c.title || `Kandidat ${i + 1}`).slice(0, 100))
          .setDescription(`${c.lang || "?"} · Alter ${c.proposedAge ?? "?"}`.slice(0, 50))
          .setValue(String(i))
      )
    );
  return new ActionRowBuilder().addComponents(menu);
}

function unlinkedLines(entries, names) {
  const source = names && names.length
    ? names.map((name) => ({ raw_name: name, id: null }))
    : entries.filter((e) => e.link_status === "unlinked");
  const bits = source.map((e) => {
    const idx = e.id != null ? entries.findIndex((x) => x.id === e.id) : entries.findIndex((x) => x.raw_name === e.raw_name);
    const n = idx >= 0 ? idx + 1 : "?";
    return `Für **${showName(e.raw_name)}** keinen Personenartikel. Wikipedia-Link schicken, \`entfernen ${n}\`, oder so lassen (dann 0 Punkte).`;
  });
  bits.push("Noch einmal `fertig`, wenn die Zeilen so bleiben sollen.");
  return bits.join("\n");
}

function frozenSentence(year) {
  return `Deine Liste für ${year} ist eingefroren. Schreib \`unlock\`, dann den Namen, dann wieder \`fertig\`.`;
}

async function respondPick(ctx, channel, userId, season, extra = [], displayName = null) {
  let player = db
    .getDb()
    .prepare("SELECT * FROM players WHERE discord_user_id = ?")
    .get(String(userId));
  if (!player) {
    player = db.upsertPlayer({
      displayName: displayName || String(userId),
      discordUserId: String(userId),
    });
  }
  const draft = db.getOrCreateDraft(player.id, season.id);
  let entries;
  if (draft.status === "finalized") {
    // Eingefroren: dieselbe Reihenfolge, Links und Alter wie im Entwurf zeigen
    // (vorher alphabetisch aus den Picks, ohne Alter — sah kaputt aus).
    const own = db.listDraftEntries(draft.id);
    entries = own.length
      ? own.map((e) => ({ ...e, is_alive: entryAlive(e), isAlive: entryAlive(e) }))
      : enrichDeadFlags(listDraftEntriesForFinalized(player.id, season.id));
  } else {
    // ☠️ auch im offenen Entwurf (nach Warnung + unlock sieht man, wen man tauschen muss).
    entries = db.listDraftEntries(draft.id).map((e) => (e.link_status === "linked" ? { ...e, is_alive: entryAlive(e) } : e));
  }
  const payload = { embeds: [draftEmbed(entries, season, draft.status)], ...mentionOpts() };
  const select = buildPickSelect(entries);
  if (select) {
    payload.components = [select];
    payload.content = AMBIGUOUS_SENTENCE;
  }
  if (extra && extra.length) {
    payload.content = [payload.content, ...extra].filter(Boolean).join("\n");
  }
  if (channel.send) {
    await channel.send(payload);
  } else if (channel.reply) {
    await channel.reply(payload);
  }
}

function listDraftEntriesForFinalized(playerId, seasonId) {
  return db.getAnnouncedSeasonPicksForPlayer(playerId, seasonId).map((p) => ({
    id: p.celeb_id,
    raw_name: p.celeb_name,
    wiki_url: p.wiki_url,
    is_alive: p.is_alive,
    link_status: "linked",
    position: p.id,
    // Nach dem Finalize steht der kanonische Name auf dem Celeb selbst;
    // resolved_name ist dort bereits angewandt.
    resolved_name: null,
  }));
}

/** Lebt die Person eines Entwurfseintrags laut DB? (1 = ja/unbekannt, 0 = tot) */
function entryAlive(e) {
  const d = db.getDb();
  const row =
    (e.qid && d.prepare("SELECT is_alive FROM celebs WHERE wikidata_id = ?").get(e.qid)) ||
    (e.wiki_norm && d.prepare("SELECT is_alive FROM celebs WHERE lower(wiki_url_norm) = lower(?)").get(e.wiki_norm)) ||
    // Noch unbestätigte Celebs tragen QID/Link erst nach dem Review: über den
    // Pick dieses Spielers und den Namen zuordnen.
    d
      .prepare(
        `SELECT c.is_alive FROM pick_drafts dr
         JOIN picks k ON k.player_id = dr.player_id AND k.season_id = dr.season_id
         JOIN celebs c ON c.id = k.celeb_id
         WHERE dr.id = ? AND (c.name = ? OR c.name = ?) LIMIT 1`
      )
      .get(e.draft_id, e.resolved_name || "", e.raw_name || "") ||
    null;
  return row ? Number(row.is_alive) : 1;
}

function enrichDeadFlags(entries) {
  return entries.map((e) => ({
    ...e,
    isAlive: e.is_alive,
  }));
}

function loadOwnedEntry(entryId) {
  return (
    db
      .getDb()
      .prepare(
        `SELECT e.*, d.status AS draft_status, d.id AS draft_id,
                p.discord_user_id AS owner_discord_id
           FROM pick_draft_entries e
           JOIN pick_drafts d ON d.id = e.draft_id
           JOIN players p ON p.id = d.player_id
          WHERE e.id = ?`
      )
      .get(entryId) || null
  );
}

function chosenTitle(row) {
  if (row && row.resolved_name && String(row.resolved_name).trim()) {
    return showName(row.resolved_name);
  }
  let candidates = [];
  try {
    candidates = JSON.parse(row.candidates_json || "[]");
  } catch {
    candidates = [];
  }
  const hit = candidates.find(
    (c) => (row.qid && c.qid === row.qid) || (row.wiki_url && (c.url === row.wiki_url || c.norm === row.wiki_norm))
  );
  if (hit?.title) return showName(hit.title);
  const norm = pageLookup.normalizeWikiUrl(row.wiki_url);
  if (norm?.title) return showName(norm.title);
  return showName(row.raw_name);
}

function parseCandidates(row) {
  try {
    const parsed = JSON.parse(row?.candidates_json || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Kandidaten-Auswahl aus einem pka:pick-Select verarbeiten. */
async function handlePickInteraction(ctx, interaction) {
  if (!interaction.isStringSelectMenu()) return false;
  if (!String(interaction.customId || "").startsWith("pka:pick:")) return false;
  const entryId = Number(interaction.customId.split(":")[2]);
  if (!entryId) return false;

  if (interaction.isDeferred?.() || interaction.deferred) {
    await interaction.editReply({ content: "…", components: [] }).catch(() => {});
  } else {
    await interaction.deferUpdate().catch(() => {});
  }

  const chan = interaction.channel;
  const userId = interaction.user?.id;
  const part = await membership.canParticipate(ctx.client, ctx.config, userId);
  if (!part.ok) {
    await ephemeral(interaction, membership.participationSentence(part));
    return true;
  }
  const season = part.season;

  const entry = loadOwnedEntry(entryId);
  const owns =
    entry &&
    String(entry.owner_discord_id) === String(userId) &&
    entry.draft_status === "draft";
  if (!owns) {
    await ephemeral(interaction, "Das ist nicht deine offene Auswahl.");
    return true;
  }
  if (entry.link_status !== "ambiguous") {
    await ephemeral(interaction, `Schon gewählt: ${chosenTitle(entry)}.`);
    return true;
  }
  const candidates = parseCandidates(entry);
  const idx = Number(interaction.values?.[0]);
  if (!Number.isInteger(idx) || idx < 0 || idx >= candidates.length) {
    await ephemeral(interaction, "Das ist nicht deine offene Auswahl.");
    return true;
  }
  const chosen = candidates[idx];
  const deadChoice = deadIdentity(chosen);
  if (deadChoice) {
    await rejectDeadEntry(ctx, chan, userId, season, entry, deadChoice);
    return true;
  }
  if (busyUsers.has(userId)) {
    interruptUsers.add(userId);
    rerunUsers.add(userId);
  }
  setLinked(entryId, {
    wikiUrl: chosen.url,
    wikiNorm: chosen.norm,
    qid: chosen.qid,
    proposedAge: chosen.proposedAge,
    linkStatus: "linked",
    resolvedName: chosen.title || null,
  });
  await logEvent(ctx.client, ctx.config, {
    kind: "pick-link",
    summary: `Kandidat gewählt: ${showName(entry.raw_name)} → ${showName(chosen.title)} (Saison ${season.year})`,
    userId,
  });
  await respondPick(ctx, chan, userId, season);
  return true;
}

/** Ist die DM ein Befehl (statt Namen)? */
function isCommandBody(body) {
  return (
    DONE_RE.test(body) ||
    UNLOCK_RE.test(body) ||
    ERSATZ_RE.test(body) ||
    REMOVE_RE.test(body) ||
    CHANGE_RE.test(body) ||
    WRONG_RE.test(body) ||
    LINK_URL_RE.test(body) ||
    COMMANDISH_RE.test(body)
  );
}

async function denyParticipation(ctx, msg, part) {
  const text = membership.participationSentence(part);
  if (part.reason === "unavailable") {
    // Befehle (fertig, unlock, entfernen …) nicht merken: ein später
    // nachgespieltes `fertig` würde die Liste ungefragt einfrieren.
    if (isCommandBody(String(msg.content || "").trim())) {
      try {
        await reply(msg, "Discord hakt gerade, ich kann das nicht prüfen. Schick den Befehl bitte gleich nochmal.");
        return true;
      } catch {
        return false;
      }
    }
    let replied = false;
    try {
      await reply(msg, text);
      replied = true;
    } catch {
      replied = false;
    }
    try {
      savePendingPaste(msg.author.id, msg.content || "");
    } catch (e) {
      console.warn("[pick] pending paste", e.message);
    }
    return replied;
  }
  try {
    await reply(msg, text);
  } catch {
    return false;
  }
  if (part.reason === "not-member") {
    await logEvent(ctx.client, ctx.config, {
      kind: "pick-denied",
      summary: "Tipp von Nicht-Mitglied des Announce-Kanals abgelehnt.",
      userId: msg.author.id,
    }).catch(() => {});
  }
  return true;
}

/**
 * Eine DM des Spielers verarbeiten. Liefert true, wenn sie konsumiert wurde.
 * Guild-Nachrichten: nur ein Reply auf die Ankündigung im Anmeldekanal wird
 * abgewiesen („Namen nur per DM“), normale Kanaltexte NICHT.
 */
async function tryConsumePickMessage(ctx, msg) {
  if (msg.guildId) {
    const announced = db.getAnnouncedSeason();
    const channelId = msg.channelId || msg.channel?.id;
    const prefix = (ctx.config && ctx.config.prefix) || "!";
    const text = String(msg.content || "").trim();
    if (
      announced &&
      announced.announce_channel_id &&
      String(channelId) === String(announced.announce_channel_id) &&
      !text.startsWith(prefix) &&
      // M4b: nur echte Antworten auf das Ankündigungs-Embed abweisen, nicht
      // jede normale Nachricht im Anmeldekanal.
      (await isAnnounceReply(msg, announced, ctx.client))
    ) {
      try {
        await reply(msg, "Namen nur per DM an mich. Hier zählen sie nicht — schreib mir direkt.");
      } catch {
        return false;
      }
      return true;
    }
    return false;
  }

  // Präfix-Befehle (!liste, !help, !alter …) sind keine Tipps: immer zum
  // Befehls-Dispatcher durchlassen, auch nach Saisonstart oder ohne Anmeldung.
  const prefix = (ctx.config && ctx.config.prefix) || "!";
  if (String(msg.content || "").trim().startsWith(prefix)) return false;

  const part = await membership.canParticipate(ctx.client, ctx.config, msg.author.id);
  if (!part.ok) return denyParticipation(ctx, msg, part);
  const season = part.season;

  if (!busyUsers.has(msg.author.id)) {
    let pending = null;
    try {
      pending = takePendingPaste(msg.author.id);
    } catch (e) {
      console.warn("[pick] take pending", e.message);
    }
    if (pending && String(pending) !== String(msg.content || "")) {
      const n = String(pending).split(/\n/).filter((l) => l.trim()).length;
      await reply(msg, `Ich trag noch ${n === 1 ? "1 Zeile" : `${n} Zeilen`} von vorhin nach (da hat Discord gehakt).`).catch(() => {});
      await handlePickBody(ctx, withContent(msg, pending), season);
    }
  }
  return handlePickBody(ctx, msg, season);
}

async function handlePickBody(ctx, msg, season) {
  const body = String(msg.content || "").trim();
  const prefix = (ctx.config && ctx.config.prefix) || "!";

  // Prefix-Nachrichten (z.B. `!hilfe`) in der DM sind BEFEHLE, keine Namen:
  // nicht hier schlucken, damit sie bis zum Prefix-Dispatcher durchlaufen.
  // (Der passt den Namen selbst an und zeigt eine vernünftige Antwort.)
  if (body.startsWith(prefix)) return false;

  // Slash-Befehle, die als Text getippt werden (z.B. `/celebs`): Discord sendet
  // die nur als echte Interaktion, wenn der User sie aus der Vorschlagliste
  // wählt (und das nur in der Guild). Als reiner Text in der DM sind sie KEINE
  // Personen — nicht adden, auf den Prefix-Äquivalent verweisen. Kein Slash-
  // Rauschen in der DM: nur der Prefix-Weg wird genannt.
  const slash = /^\/([a-z][a-z0-9_-]*)(?:\s|$)/i.exec(body);
  if (slash) {
    const slashName = slash[1].toLowerCase();
    const known = Boolean(ctx.commands?.get(slashName));
    await reply(
      msg,
      known
        ? "\u201E`/`“ geht nur in der Guild aus der Vorschlagsliste — hier im DM geht der Befehl mit dem Präfix: `" +
          `${prefix}${slashName}\`.`
        : `\`${body}\` ist weder ein Name noch ein bekannter Befehl. Für Hilfe: \`${prefix}hilfe\`.`
    );
    return true;
  }

  if (isHelpWord(body)) {
    // Reine Hilfewörter aktiv beantworten, statt sie als Namen/Smalltalk zu verbuchen.
    await reply(msg, helpSentence(prefix));
    return true;
  }

  if (isSmallTalkLine(body)) {
    await reply(msg, noNameSentence(prefix));
    return true;
  }

  if (WIKI_URL_RE.test(body) && !LINK_URL_RE.test(body)) {
    return consumeBareUrl(ctx, msg, season, body);
  }

  if (WRONG_RE.test(body)) {
    return consumeWrong(ctx, msg, season, body);
  }

  if (LINK_URL_RE.test(body)) {
    return consumeLinkCommand(ctx, msg, season, body);
  }

  if (UNLOCK_RE.test(body)) {
    return consumeUnlock(ctx, msg, season);
  }

  if (ERSATZ_RE.test(body)) {
    return consumeErsatz(ctx, msg, season, body);
  }

  if (DONE_RE.test(body)) {
    return consumeDone(ctx, msg, season);
  }

  if (REMOVE_RE.test(body)) {
    return consumeRemove(ctx, msg, season, body);
  }

  if (CHANGE_RE.test(body)) {
    return consumeChange(ctx, msg, season, body);
  }

  const rawLines = body.split(/\n/);
  const commandish = rawLines.map((l) => l.trim()).filter((l) => l && COMMANDISH_RE.test(l));
  if (commandish.length) {
    await reply(
      msg,
      `Das speichere ich nicht als Namen: ${commandish.map((c) => `\`${showName(c)}\``).join(", ")}. ` +
        `Befehle gehen mit Nummer: \`entfernen 3\`, \`ändern 3 <Name>\`, \`link 3 <URL>\`, dann \`fertig\`. ` +
        `Deine Liste: \`${prefix}liste\`, Hilfe: \`${prefix}hilfe\`.`
    );
  }

  const filtered = rawLines
    .map((line) => line.trim())
    .filter((line) => line && !isSmallTalkLine(line) && !COMMANDISH_RE.test(line))
    .join("\n");
  if (commandish.length && !filtered.trim()) return true;
  const parsed = parsePickList(filtered, { maxNames: ctx.config.maxPicksPerPlayer });
  const cleanNames = (parsed.names || []).filter((n) => !UNKNOWN_CMD_RE.test(n.trim()));
  const cmdLines = (parsed.names || []).filter((n) => UNKNOWN_CMD_RE.test(n.trim()));

  if (!parsed.names || !parsed.names.length) {
    await reply(msg, noNameSentence(prefix));
    return true;
  }
  if (!cleanNames.length) {
    await reply(
      msg,
      "Das sieht nach einem unbekannten Befehl aus (nur `ändern <Nr> <Name>`, `entfernen <Nr> …` (mehrere getrennt mit Leerzeichen/Komma), `link <Nr> <URL>`, `fertig`, `unlock` und `falsch [<Nr>]` sind Befehle). Namen speichere ich unverändert."
    );
    return true;
  }

  if (busyUsers.has(msg.author.id)) {
    await reply(msg, BUSY_SENTENCE);
    return true;
  }

  const playerRow =
    db.getDb().prepare("SELECT * FROM players WHERE discord_user_id = ?").get(String(msg.author.id)) ||
    db.upsertPlayer({ displayName: msg.author.username, discordUserId: msg.author.id });
  const draft = db.getOrCreateDraft(playerRow.id, season.id);
  const cap = ctx.config.maxPicksPerPlayer;
  let added;
  try {
    added = db.addDraftNames(draft.id, cleanNames, { maxNames: cap });
  } catch (e) {
    const fresh = db.getDraftForPlayer(playerRow.id, season.id);
    if (fresh?.status === "finalized" || /finalisiert/i.test(String(e && e.message))) {
      await reply(msg, frozenSentence(season.year));
      return true;
    }
    throw e;
  }
  setDraftAck(draft.id, false);

  if (cmdLines.length) {
    await reply(
      msg,
      `Diese Zeilen sehen nach Befehlen aus und wurden NICHT als Namen gespeichert: ${cmdLines
        .map((c) => `\`${showName(c)}\``)
        .join(", ")} — für Ändern/Entfernen/Linken kennst du die Form \`ändern <Nr> <Name>\` & Co.`
    );
  }

  await logEvent(ctx.client, ctx.config, {
    kind: "pick-add",
    summary: `+${added.added} Namen (Saison ${season.year})`,
    userId: msg.author.id,
    detail: cleanNames.map(showName).join(" | ").slice(0, 1200),
  });
  const dups = [...(parsed.duplicates || []), ...(added.duplicates || [])];
  if (dups.length) {
    const shown = [...new Set(dups.map((d) => showName(d)))].join(", ");
    await reply(msg, `Doppelt, einmal reicht: ${shown}`);
  }
  const recognized = parsed.recognized ?? cleanNames.length;
  if (parsed.truncated || added.truncated) {
    const recount = added.truncated ? db.listDraftEntries(draft.id).length : Math.min(recognized, cap);
    await reply(
      msg,
      `⚠️ Maximal **${cap}** Namen in der ganzen Liste — ${recognized} erkannt, ${recount} aufgenommen. Platz nur mit \`entfernen <Nummer>\` (mehrere gehen, z. B. \`entfernen 12 24\`; gilt über alle Nachrichten, nicht pro Paste).`
    );
  }
  await respondPick(ctx, msg.channel, msg.author.id, season);
  void resolvePendingSynchronous(ctx, msg.channel, msg.author.id, season, draft.id, "add");
  return true;
}

async function consumeBareUrl(ctx, msg, season, body) {
  const player = db
    .getDb()
    .prepare("SELECT * FROM players WHERE discord_user_id = ?")
    .get(String(msg.author.id));
  if (!player) {
    await reply(msg, "Noch keine Liste angelegt.");
    return true;
  }
  const draft = db.getDraftForPlayer(player.id, season.id);
  if (!draft || draft.status !== "draft") {
    await reply(msg, "Kein offener Draft — schick erst Namen, oder `unlock`.");
    return true;
  }
  let entries = db.listDraftEntries(draft.id);
  let target = targetForUrlPaste(entries, body);
  if (target === AMBIGUOUS_TARGET) {
    const nums = entries
      .map((e, k) => (e.link_status !== "linked" ? k + 1 : 0))
      .filter(Boolean)
      .join(", ");
    await reply(msg, `Zu welcher Nummer gehört der Link? Offen sind Nr. ${nums}. Schick \`link <Nr> <URL>\`.`);
    return true;
  }
  if (!target) {
    // Nichts offen: der Link ist ein neuer Name (der Titel kommt gleich von Wikipedia).
    const title = urlTitle(body);
    if (!title) {
      await reply(msg, NOT_A_URL_SENTENCE);
      return true;
    }
    const res = db.addDraftNames(draft.id, [title], { maxNames: ctx.config.maxPicksPerPlayer });
    entries = db.listDraftEntries(draft.id);
    if (!res.added) {
      await reply(
        msg,
        res.truncated
          ? `Deine Liste ist voll (${ctx.config.maxPicksPerPlayer}). Ersetzen geht mit \`link <Nr> <URL>\`.`
          : `**${showName(title)}** steht schon auf deiner Liste. Zum Ändern: \`link <Nr> <URL>\`.`
      );
      return true;
    }
    target = entries[entries.length - 1];
  }
  const targetId = target.id;
  const stored = claimEntryUrl(targetId, body);
  if (!stored) {
    await reply(msg, NOT_A_URL_SENTENCE);
    return true;
  }
  if (busyUsers.has(msg.author.id)) {
    rerunUsers.add(msg.author.id);
    interruptUsers.add(msg.author.id);
    await reply(msg, "Moment, ich löse noch Namen auf — deinen Link setze ich gleich um.");
    return true;
  }
  try {
    const proposal = await pageLookup.lookupUrl(ctx.config.userAgent, stored, season.start_date, null);
    if (!recheckEntry(targetId, stored)) {
      throw new Error("Eintrag wurde während der Auflösung verändert — nicht überschrieben.");
    }
    const dead = deadIdentity(proposal);
    if (dead) {
      await rejectDeadEntry(ctx, msg.channel, msg.author.id, season, target, dead);
      return true;
    }
    {
      const dupNo = duplicateEntryNumber(target.id, proposal.qid, proposal.wikiNorm);
      if (dupNo) {
        if (recheckEntry(target.id, stored)) clearLookupFailure(target.id);
        await reply(msg, `**${showName(proposal.title || stored)}** steht schon als Nr. ${dupNo} auf deiner Liste — einmal reicht.`);
        return true;
      }
    }
    setLinked(targetId, {
      wikiUrl: proposal.wikiUrl,
      wikiNorm: proposal.wikiNorm,
      qid: proposal.qid,
      proposedAge: proposal.proposedAge,
      linkStatus: "linked",
      resolvedName: proposal.title || null,
    });
    await reply(msg, `🔗 ${showName(target.raw_name)} → **${showName(proposal.title || stored)}**`);
    await logEvent(ctx.client, ctx.config, {
      kind: "pick-link-url",
      summary: `${showName(target.raw_name)} → ${stored} (Saison ${season.year})`,
      userId: msg.author.id,
    });
  } catch (err) {
    if (recheckEntry(targetId, stored)) clearLookupFailure(targetId);
    await reply(msg, lookupErrorSentence(err));
    logError(ctx.client, ctx.config, err, { where: "pick lookup url", userId: msg.author.id }).catch(() => {});
  }
  void resolvePendingSynchronous(ctx, msg.channel, msg.author.id, season, draft.id, "add");
  return true;
}

async function consumeWrong(ctx, msg, season, body) {
  const player = db
    .getDb()
    .prepare("SELECT * FROM players WHERE discord_user_id = ?")
    .get(String(msg.author.id));
  const draft = player && db.getDraftForPlayer(player.id, season.id);
  if (!draft || draft.status !== "draft") {
    await reply(msg, "Kein offener Draft.");
    return true;
  }
  const entries = db.listDraftEntries(draft.id);
  const match = body.match(WRONG_RE);
  const num = match?.[1] ? Number(match[1]) : null;
  const cands = entries.filter((e) => e.link_status === "linked" || e.link_status === "ambiguous");
  let target;
  if (num) {
    target = entries[num - 1];
  } else if (cands.length === 1) {
    target = cands[0];
  } else if (cands.length > 1) {
    await reply(msg, "Mehrere verlinkte Einträge — sag mir, welcher falsch ist: `falsch <Nummer>`");
    await respondPick(ctx, msg.channel, msg.author.id, season);
    return true;
  }
  if (!target) {
    await reply(msg, "Kein verlinkter Eintrag gefunden. Nutze `falsch <Nummer>`.");
    return true;
  }
  // Nicht einfach neu suchen lassen (die Suche fände dieselbe Person wieder):
  // die übrigen Kandidaten zur Wahl stellen, sonst "ohne Artikel".
  const rejected = { qid: target.qid, norm: target.wiki_norm };
  const rest = parseCandidates(target).filter(
    (c) => !(rejected.qid && c.qid === rejected.qid) && !(rejected.norm && c.norm && c.norm === rejected.norm)
  );
  const n = entries.findIndex((e) => e.id === target.id) + 1;
  if (rest.length) {
    const c0 = rest[0];
    setLinked(target.id, {
      wikiUrl: c0.url,
      wikiNorm: c0.norm,
      qid: c0.qid,
      proposedAge: c0.proposedAge,
      candidatesJson: JSON.stringify(rest),
      linkStatus: "ambiguous",
      resolvedName: null,
    });
  } else {
    setLinked(target.id, {
      linkStatus: "unlinked",
      wikiUrl: "",
      wikiNorm: "",
      qid: null,
      candidatesJson: "[]",
      clearIdentity: true,
    });
  }
  setDraftAck(draft.id, false);
  await logEvent(ctx.client, ctx.config, {
    kind: "pick-wrong",
    summary: `${showName(target.raw_name)} als falsch markiert (Link entfernt)`,
    userId: msg.author.id,
  });
  await reply(
    msg,
    rest.length
      ? `Okay, Nr. ${n} **${showName(target.raw_name)}** ist jemand anderes. Wähl unten den richtigen, oder schick \`link ${n} <Wikipedia-Link>\`.`
      : `Okay, Nr. ${n} **${showName(target.raw_name)}** ist jemand anderes. Schick \`link ${n} <Wikipedia-Link>\` oder \`entfernen ${n}\`.`
  );
  await respondPick(ctx, msg.channel, msg.author.id, season);
  return true;
}

async function consumeLinkCommand(ctx, msg, season, body) {
  const m = body.match(LINK_URL_RE);
  const num = Number(m[1]);
  const url = m[2];
  const player = db
    .getDb()
    .prepare("SELECT * FROM players WHERE discord_user_id = ?")
    .get(String(msg.author.id));
  const draft = player && db.getDraftForPlayer(player.id, season.id);
  if (!draft || draft.status !== "draft") {
    await reply(msg, "Kein offener Draft.");
    return true;
  }
  const entries = db.listDraftEntries(draft.id);
  const target = entries[num - 1];
  if (!target) {
    await reply(msg, `Kein Eintrag Nr. **${num}**.`);
    return true;
  }
  const entryId = target.id;
  const stored = claimEntryUrl(entryId, url);
  if (!stored) {
    await reply(msg, NOT_A_URL_SENTENCE);
    return true;
  }
  if (busyUsers.has(msg.author.id)) {
    rerunUsers.add(msg.author.id);
    interruptUsers.add(msg.author.id);
    await reply(msg, "Moment, ich löse noch Namen auf — deinen Link setze ich gleich um.");
    return true;
  }
  try {
    const proposal = await pageLookup.lookupUrl(ctx.config.userAgent, stored, season.start_date, null);
    if (!recheckEntry(entryId, stored)) {
      throw new Error("Eintrag wurde während der Auflösung verändert — nicht überschrieben.");
    }
    const dead = deadIdentity(proposal);
    if (dead) {
      await rejectDeadEntry(ctx, msg.channel, msg.author.id, season, target, dead);
      return true;
    }
    {
      const dupNo = duplicateEntryNumber(target.id, proposal.qid, proposal.wikiNorm);
      if (dupNo) {
        if (recheckEntry(target.id, stored)) clearLookupFailure(target.id);
        await reply(msg, `**${showName(proposal.title || stored)}** steht schon als Nr. ${dupNo} auf deiner Liste — einmal reicht.`);
        return true;
      }
    }
    setLinked(entryId, {
      wikiUrl: proposal.wikiUrl,
      wikiNorm: proposal.wikiNorm,
      qid: proposal.qid,
      proposedAge: proposal.proposedAge,
      linkStatus: "linked",
      resolvedName: proposal.title || null,
    });
    await reply(msg, `🔗 ${showName(target.raw_name)} → **${showName(proposal.title || stored)}**`);
  } catch (err) {
    if (recheckEntry(entryId, stored)) clearLookupFailure(entryId);
    await reply(msg, lookupErrorSentence(err));
    logError(ctx.client, ctx.config, err, { where: "pick link command", userId: msg.author.id }).catch(() => {});
  }
  await respondPick(ctx, msg.channel, msg.author.id, season);
  return true;
}

async function consumeUnlock(ctx, msg, season) {
  const player = db
    .getDb()
    .prepare("SELECT * FROM players WHERE discord_user_id = ?")
    .get(String(msg.author.id));
  if (!player) {
    await reply(msg, "Noch keine Liste angelegt.");
    return true;
  }
  const draft = db.getDraftForPlayer(player.id, season.id);
  if (draft?.status !== "finalized") {
    await reply(msg, "Deine Liste ist nicht eingefroren — du kannst sie jederzeit direkt bearbeiten.");
    return true;
  }
  const res = db.unlockDraftForPlayer(player.id, season.id);
  if (res.unlocked) {
    setDraftAck(draft.id, false);
    await logEvent(ctx.client, ctx.config, {
      kind: "pick-unlock",
      summary: `Draft entsperrt (Saison ${season.year})`,
      userId: msg.author.id,
    });
    const start = season.start_date || "Saisonstart";
    await reply(
      msg,
      [
        `Liste wieder offen. Wichtig: Sie zählt erst wieder, wenn du \`fertig\` schreibst (vor dem ${start}).`,
        "Namen ändern mit `ändern <Nr> <Name>`, dann `fertig`.",
      ].join("\n")
    );
    await respondPick(ctx, msg.channel, msg.author.id, season);
  } else {
    await reply(msg, "Entsperren fehlgeschlagen (" + res.error + ").");
  }
  return true;
}

/**
 * `ersatz [Nr] <Name oder Wikipedia-Link>`: tauscht einen vor dem Start
 * verstorbenen Tipp in einer ABGESCHLOSSENEN Liste aus, ohne `unlock`.
 * Die Liste bleibt abgeschlossen; scheitert die Suche, ändert sich nichts.
 */
async function consumeErsatz(ctx, msg, season, body) {
  const m = body.match(ERSATZ_RE);
  const num = m[1] ? Number(m[1]) : null;
  const input = m[2].trim();
  const player = db.getDb().prepare("SELECT * FROM players WHERE discord_user_id = ?").get(String(msg.author.id));
  const draft = player && db.getDraftForPlayer(player.id, season.id);
  if (!draft) {
    await reply(msg, "Du hast noch keine Liste. Schick mir einfach Namen, einen pro Zeile.");
    return true;
  }
  if (draft.status !== "finalized") {
    await reply(msg, `Deine Liste ist noch offen — tausch direkt mit \`ändern <Nr> <Name>\`, dann \`fertig\`.`);
    return true;
  }
  const entries = db.listDraftEntries(draft.id);
  const dead = entries.map((e, k) => ({ e, n: k + 1 })).filter(({ e }) => e.link_status === "linked" && entryAlive(e) === 0);
  let target = null;
  if (num) {
    target = dead.find((d) => d.n === num) || null;
    if (!target) {
      await reply(msg, `Nr. ${num} ist nicht vor dem Start gestorben. \`ersatz\` geht nur für Verstorbene — für andere Änderungen: \`unlock\`.`);
      return true;
    }
  } else if (dead.length === 1) {
    target = dead[0];
  } else if (dead.length > 1) {
    await reply(msg, `Mehrere Verstorbene auf deiner Liste (Nr. ${dead.map((d) => d.n).join(", ")}). Welche? \`ersatz <Nr> <Name>\``);
    return true;
  } else {
    await reply(msg, "Auf deiner Liste ist niemand vor dem Start gestorben. Für andere Änderungen: `unlock`.");
    return true;
  }

  // Erst die neue Person bestimmen — die Liste wird nur angefasst, wenn das klappt.
  let proposal;
  try {
    if (WIKI_URL_RE.test(input)) {
      proposal = await pageLookup.lookupUrl(ctx.config.userAgent, input, season.start_date, null);
    } else {
      proposal = await withWikiSlot(() => pageLookup.proposeWikiForName(ctx.config.userAgent, input, season.start_date, null));
      if (Array.isArray(proposal?.candidates)) {
        const alive = proposal.candidates.filter((c) => !deadIdentity(c));
        if (alive.length === 1 && proposal.candidates.length > 1) {
          const c0 = alive[0];
          Object.assign(proposal, { wikiUrl: c0.url, wikiNorm: c0.norm, qid: c0.qid, proposedAge: c0.proposedAge, title: c0.title, deathDate: null, candidates: alive });
        } else {
          proposal.candidates = alive;
        }
      }
    }
  } catch (err) {
    await reply(msg, lookupErrorSentence(err));
    return true;
  }
  const { linkStatus } = classifyProposal(proposal || {});
  if (!proposal || proposal.error || linkStatus === "unlinked") {
    await reply(msg, `Zu **${showName(input)}** finde ich keinen Personenartikel. Schick \`ersatz ${target.n} <Wikipedia-Link>\`.`);
    return true;
  }
  if (linkStatus === "ambiguous") {
    const names = (proposal.candidates || []).slice(0, 4).map((c) => c.url).filter(Boolean);
    await reply(
      msg,
      [`**${showName(input)}** gibt es mehrfach. Schick den Link des Richtigen: \`ersatz ${target.n} <Wikipedia-Link>\``, ...names.map((u) => `<${u}>`)].join("\n")
    );
    return true;
  }
  const deadNew = deadIdentity(proposal);
  if (deadNew) {
    await reply(msg, `**${showName(proposal.title || input)}** ist schon tot. Such dir jemand anderen aus.`);
    return true;
  }
  const dupNo = duplicateEntryNumber(target.e.id, proposal.qid, proposal.wikiNorm);
  if (dupNo) {
    await reply(msg, `**${showName(proposal.title || input)}** steht schon als Nr. ${dupNo} auf deiner Liste.`);
    return true;
  }

  // Tausch atomar: entsperren, Zeile ersetzen, wieder abschließen.
  let res;
  try {
    res = db.getDb().transaction(() => {
      db.unlockDraftForPlayer(player.id, season.id);
      db.replaceDraftEntryName(target.e.id, input);
      setLinked(target.e.id, {
        wikiUrl: proposal.wikiUrl,
        wikiNorm: proposal.wikiNorm,
        qid: proposal.qid,
        proposedAge: proposal.proposedAge,
        linkStatus: "linked",
        resolvedName: proposal.title || null,
      });
      let r = db.finalizeDraft(player.id, season.id);
      if (r.blocked === "unlinked") r = db.finalizeDraft(player.id, season.id);
      if (r.blocked) throw new Error("Abschluss blockiert");
      return r;
    })();
  } catch (e) {
    await reply(msg, "Der Tausch hat nicht geklappt, deine Liste ist unverändert.");
    logError(ctx.client, ctx.config, e, { where: "pick ersatz", userId: msg.author.id }).catch(() => {});
    return true;
  }
  await logEvent(ctx.client, ctx.config, {
    kind: "pick-ersatz",
    summary: `${showName(entryDisplayName(target.e))} → ${showName(proposal.title || input)} (Saison ${season.year})`,
    userId: msg.author.id,
  });
  await reply(
    msg,
    `🔄 Nr. ${target.n}: ${showName(entryDisplayName(target.e))} → **${showName(proposal.title || input)}**. Deine Liste bleibt abgeschlossen (${res.added} Tipps).`
  );
  if (res.reviewIds?.length) {
    const adminTarget = await resolveAdminTarget(ctx, {});
    await queueCelebsForReview(ctx, res.reviewIds, adminTarget || null, { season });
  }
  await respondPick(ctx, msg.channel, msg.author.id, season);
  return true;
}

async function consumeDone(ctx, msg, season) {
  const player = db
    .getDb()
    .prepare("SELECT * FROM players WHERE discord_user_id = ?")
    .get(String(msg.author.id));
  if (!player) {
    await reply(msg, "Noch keine Liste angelegt.");
    return true;
  }
  const draft = db.getDraftForPlayer(player.id, season.id);
  if (!draft) {
    await reply(msg, "Noch keine Liste angelegt.");
    return true;
  }
  if (draft.status === "finalized") {
    await reply(msg, "Deine Liste ist bereits eingefroren.");
    return true;
  }
  const entries = db.listDraftEntries(draft.id);
  if (!entries.length) {
    await reply(msg, "Du hast noch keine Namen geschickt — tipp erst Personen ein, dann `fertig`.");
    return true;
  }
  if (entries.some((e) => e.link_status === "pending")) {
    if (busyUsers.has(msg.author.id)) {
      await reply(msg, PENDING_FERTIG_SENTENCE);
    } else {
      const n = entries.filter((e) => e.link_status === "pending").length;
      await reply(msg, `${n === 1 ? "1 Name ist" : `${n} Namen sind`} noch nicht zugeordnet — ich such nochmal. Danach \`fertig\`.`);
      void resolvePendingSynchronous(ctx, msg.channel, msg.author.id, season, draft.id, "add");
    }
    return true;
  }
  if (entries.some((e) => e.link_status === "ambiguous")) {
    await respondPick(ctx, msg.channel, msg.author.id, season);
    return true;
  }
  const unlinked = entries.filter((e) => e.link_status === "unlinked");
  if (unlinked.length && !draftAcked(draft)) {
    setDraftAck(draft.id, true);
    await reply(msg, unlinkedLines(entries));
    return true;
  }

  // Tote vor dem Start (z.B. nach Warnung + unlock nicht getauscht): einmal
  // warnen, zweites `fertig` friert trotzdem ein.
  const deadRows = entries.map((e, k) => ({ e, n: k + 1 })).filter(({ e }) => e.link_status === "linked" && entryAlive(e) === 0);
  if (deadRows.length && !deadAckUsers.has(msg.author.id)) {
    deadAckUsers.add(msg.author.id);
    await reply(
      msg,
      `☠️ ${deadRows.map(({ e, n }) => `Nr. ${n} **${showName(entryDisplayName(e))}**`).join(", ")} ${deadRows.length === 1 ? "ist" : "sind"} schon tot und ${deadRows.length === 1 ? "bringt" : "bringen"} 0 Punkte. Tauschen mit \`ändern <Nr> <Name>\` — oder nochmal \`fertig\`, dann bleibt es so.`
    );
    return true;
  }

  // F26: Wenige Namen vor dem Lock warnen (einfach bestätigen = zweites `fertig`).
  const cap = ctx.config?.maxPicksPerPlayer || 50;
  const minPicks = ctx.config?.minPicksPerPlayer ?? 3;
  if (entries.length < minPicks && !fewUsers.has(msg.author.id)) {
    fewUsers.add(msg.author.id);
    await reply(
      msg,
      `⚠️ Nur **${entries.length}** Namen auf der Liste (erlaubt sind bis zu ${cap}). Nochmal \`fertig\`, wenn das so passt.`
    );
    return true;
  }

  const res = db.finalizeDraft(player.id, season.id);
  if (res.locked) {
    fewUsers.delete(msg.author.id);
    await reply(msg, "Deine Liste ist bereits eingefroren.");
  } else if (res.reason === "empty") {
    fewUsers.delete(msg.author.id);
    await reply(msg, "Du hast noch keine Namen geschickt — tipp erst Personen ein, dann `fertig`.");
  } else if (res.blocked === "unlinked") {
    fewUsers.delete(msg.author.id);
    const fresh = db.listDraftEntries(draft.id);
    await reply(msg, unlinkedLines(fresh, res.names));
  } else if (res.blocked) {
    fewUsers.delete(msg.author.id);
    const fresh = db.listDraftEntries(draft.id);
    if (res.blocked === "pending" || fresh.some((e) => e.link_status === "pending")) {
      await reply(msg, PENDING_FERTIG_SENTENCE);
    } else {
      await respondPick(ctx, msg.channel, msg.author.id, season);
    }
  } else {
    if (hasAckColumn()) setDraftAck(draft.id, false);
    else memoryUnlinkedAck.delete(draft.id);
    fewUsers.delete(msg.author.id);
    deadAckUsers.delete(msg.author.id);
    await logEvent(ctx.client, ctx.config, {
      kind: "pick-finalize",
      summary: `Draft finalisiert (${res.added} Tipps, Saison ${season.year})`,
      userId: msg.author.id,
    });
    await reply(
      msg,
      [
        `✅ Liste für **${season.year}** liegt fest (${res.added} Tipps).`,
        "Deine Namen sind bereits zugeordnet. Noch nicht freigeschaltete Celebs bestätigt der Admin kurz (danach zählen sie offiziell).",
        "Punkte: Alter am **" + (season.start_date || "Saisonstart") + "** (100 − Alter, unbekanntes Alter = 0).",
      ].join("\n")
    );
    if (res.reviewIds?.length) {
      const adminTarget = await resolveAdminTarget(ctx, {});
      // Nie in die DM des Spielers: ohne Admin-Ziel nur still einreihen
      // (der Admin sieht sie in /review), die Review-Knöpfe gehören dem Admin.
      if (!adminTarget) console.warn("[pick] kein Admin-Ziel für Review-Benachrichtigung");
      await queueCelebsForReview(ctx, res.reviewIds, adminTarget || null, { season });
    }
  }
  return true;
}

async function consumeRemove(ctx, msg, season, body) {
  const nums = String(body.match(REMOVE_RE)[1])
    .split(/[\s,;]+/)
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n) && n > 0);
  const player = db
    .getDb()
    .prepare("SELECT * FROM players WHERE discord_user_id = ?")
    .get(String(msg.author.id));
  const draft = player && db.getDraftForPlayer(player.id, season.id);
  if (!draft) {
    await reply(msg, "Noch keine Liste angelegt.");
    return true;
  }
  if (draft.status !== "draft") {
    await reply(msg, frozenSentence(season.year));
    return true;
  }
  const entries = db.listDraftEntries(draft.id);
  const removed = [];
  const missing = [];
  // Größte zuerst, damit kleinere Nummern nach dem Löschen nicht ihre
  // Position ändern und wir doppelt löschen.
  const order = [...new Set(nums)].sort((a, b) => b - a);
  for (const num of order) {
    const entry = entries[num - 1];
    if (!entry) {
      missing.push(num);
      continue;
    }
    db.removeDraftEntry(entry.id);
    removed.push(showName(entry.raw_name));
  }
  setDraftAck(draft.id, false);
  if (removed.length) {
    await logEvent(ctx.client, ctx.config, {
      kind: "pick-remove",
      summary:
        removed.length > 1
          ? `${removed.length} Namen entfernt: ${removed.join(", ")} (Saison ${season.year})`
          : `Name entfernt: ${removed[0] || "?"} (Saison ${season.year})`,
      userId: msg.author.id,
    });
  }
  const bits = [];
  if (removed.length) {
    bits.push(
      removed.length > 1
        ? `🗑️ ${removed.length} Einträge entfernt: ${removed.join(", ")}`
        : `🗑️ ${removed[0]} entfernt.`
    );
  }
  if (missing.length) {
    bits.push(`Kein Eintrag Nr. ${missing.join(", ")} — übersprungen.`);
  }
  if (bits.length) await reply(msg, bits.join("\n"));
  else await reply(msg, `Kein Eintrag zu löschen. (Form: \`entfernen 12 24\` oder \`entfernen 12,24\`)`);
  await respondPick(ctx, msg.channel, msg.author.id, season);
  return true;
}

async function consumeChange(ctx, msg, season, body) {
  const m = body.match(CHANGE_RE);
  const num = Number(m[1]);
  const newName = m[2].trim();
  const player = db
    .getDb()
    .prepare("SELECT * FROM players WHERE discord_user_id = ?")
    .get(String(msg.author.id));
  const draft = player && db.getDraftForPlayer(player.id, season.id);
  if (!draft) {
    await reply(msg, "Noch keine Liste angelegt.");
    return true;
  }
  if (draft.status !== "draft") {
    await reply(msg, frozenSentence(season.year));
    return true;
  }
  const entries = db.listDraftEntries(draft.id);
  const entry = entries[num - 1];
  if (!entry) {
    await reply(msg, `Kein Eintrag Nr. **${num}**.`);
    return true;
  }
  db.replaceDraftEntryName(entry.id, newName);
  setDraftAck(draft.id, false);
  await reply(msg, `✏️ Nr. ${num}: ${showName(entryDisplayName(entry))} → **${showName(newName)}**`);
  await resolvePendingSynchronous(ctx, msg.channel, msg.author.id, season, draft.id, "replace");
  return true;
}

async function resolvePendingSynchronous(ctx, channel, userId, season, draftId, mode) {
  if (busyUsers.has(userId)) {
    rerunUsers.add(userId);
    return;
  }
  busyUsers.add(userId);
  let progressMsg = null;
  let quotaTold = false;
  try {
    do {
      rerunUsers.delete(userId);
      const entries = db.listDraftEntries(draftId);
      const pendings = entries.filter((e) => e.link_status === "pending");
      if (!pendings.length) break;
      if (channel.send && !progressMsg) {
        progressMsg = await channel
          .send({ content: `Ordne zu… 0/${pendings.length}`, ...mentionOpts() })
          .catch(() => null);
      }
      let i = 0;
      for (const e of pendings) {
        const fresh = db.getDb().prepare("SELECT * FROM pick_draft_entries WHERE id = ?").get(e.id);
        if (!fresh || fresh.link_status !== "pending") continue;
        i++;
        if (progressMsg?.edit) {
          await progressMsg
            .edit({
              content: `Ordne zu ${i}/${pendings.length}: ${showName(e.raw_name)}`,
              ...mentionOpts(),
            })
            .catch(() => {});
        }
        try {
          let proposal;
          if (fresh.wiki_url) {
            proposal = await pageLookup.lookupUrl(
              ctx.config.userAgent,
              fresh.wiki_url,
              season.start_date,
              null
            );
          } else {
            const allowed = allowUserWiki(String(userId), ctx.config && ctx.config.tz);
            if (allowed === false) {
              if (!quotaTold && channel.send) {
                quotaTold = true;
                await channel
                  .send({ content: QUOTA_SENTENCE, ...mentionOpts() })
                  .catch(() => {});
              }
              continue;
            }
            proposal = await withWikiSlot(() =>
              pageLookup.proposeWikiForName(ctx.config.userAgent, e.raw_name, season.start_date, null)
            );
          }
          if (proposal && proposal.error && !fresh.wiki_url) {
            continue;
          }
          if (!recheckEntry(e.id, fresh.wiki_url || null)) continue;
          // Bei mehreren Kandidaten: Verstorbene aussortieren. Bleibt genau eine
          // lebende Person übrig, ist die Auswahl eindeutig.
          if (Array.isArray(proposal.candidates) && proposal.candidates.length > 1) {
            const alive = proposal.candidates.filter((c) => !deadIdentity(c));
            if (alive.length && alive.length < proposal.candidates.length) {
              proposal.candidates = alive;
              if (deadIdentity(proposal)) {
                const c0 = alive[0];
                Object.assign(proposal, {
                  wikiUrl: c0.url,
                  wikiNorm: c0.norm,
                  qid: c0.qid,
                  proposedAge: c0.proposedAge,
                  title: c0.title,
                  deathDate: null,
                });
              }
            }
          }
          const { linkStatus } = classifyProposal(proposal);
          if (linkStatus === "ambiguous" || linkStatus === "linked") {
            setLinked(e.id, {
              wikiUrl: proposal.wikiUrl,
              wikiNorm: proposal.wikiNorm,
              qid: proposal.qid,
              proposedAge: proposal.proposedAge,
              candidatesJson: JSON.stringify(proposal.candidates || []),
              linkStatus,
              resolvedName: proposal.title || null,
            });
            // Bereits Verstorbene sofort ablehnen: Die aufgelöste Person ist in
            // der DB als tot markiert (z.B. über die 2026-Wiki-Scans). Für die
            // announced-Saison bringen sie 0 Punkte — Eintrag zurück in den
            // Resolver-Input setzen und den Spieler per DM informieren.
            const dead = linkStatus === "linked" ? deadIdentity(proposal) : null;
            if (dead) {
              await rejectDeadEntry(ctx, channel, userId, season, e, dead);
              continue;
            }
            const dupNo = linkStatus === "linked" ? duplicateEntryNumber(e.id, proposal.qid, proposal.wikiNorm) : 0;
            if (dupNo) {
              setLinked(e.id, { linkStatus: "unlinked", wikiUrl: "", wikiNorm: "", qid: null, clearIdentity: true });
              const all = db.listDraftEntries(draftId);
              const n = all.findIndex((x) => x.id === e.id) + 1;
              if (channel.send) {
                await channel
                  .send({
                    content: `**${showName(proposal.title || e.raw_name)}** steht schon als Nr. ${dupNo} auf deiner Liste. Nr. ${n} zählt so nicht: \`ändern ${n} <Name>\` oder \`entfernen ${n}\`.`,
                    ...mentionOpts(),
                  })
                  .catch(() => {});
              }
              continue;
            }
          } else {
            setLinked(e.id, {
              linkStatus,
              wikiUrl: "",
              wikiNorm: "",
              qid: null,
              candidatesJson: JSON.stringify(proposal.candidates || []),
              clearIdentity: true,
            });
            if (!fresh.wiki_url && channel.send) {
              const all = db.listDraftEntries(draftId);
              const n = all.findIndex((x) => x.id === e.id) + 1;
              await channel
                .send({
                  content: `Für **${showName(e.raw_name)}** keinen Personenartikel. Wikipedia-Link schicken, \`entfernen ${n}\`, oder so lassen (dann 0 Punkte).`,
                  ...mentionOpts(),
                })
                .catch(() => {});
            }
          }
        } catch (err) {
          console.warn("[pick] propose failed", e.raw_name, err.message);
          if (fresh.wiki_url) {
            if (recheckEntry(e.id, fresh.wiki_url)) clearLookupFailure(e.id);
          }
          logError(ctx.client, ctx.config, err, {
            where: "pick propose " + e.raw_name,
            userId,
          }).catch(() => {});
        }
      }
    } while (rerunUsers.has(userId));

    const after = db.listDraftEntries(draftId);
    const open = after.map((x, k) => ({ x, n: k + 1 })).filter(({ x }) => x.link_status === "pending");
    if (progressMsg?.edit) {
      await progressMsg
        .edit({
          content: open.length ? `Zuordnung unterbrochen — ${open.length} offen.` : "Zuordnung fertig.",
          ...mentionOpts(),
        })
        .catch(() => {});
    }
    // Keine Sackgasse: sagen, warum Namen offen bleiben und wie es weitergeht.
    if (open.length && channel.send) {
      const nums = open.map(({ n }) => n).join(", ");
      await channel
        .send({
          content: quotaTold
            ? `Nr. ${nums} bleibt offen, bis mein Suchkontingent morgen wieder frei ist. Schneller: \`link <Nr> <Wikipedia-Link>\`.`
            : `Wikipedia hat für Nr. ${nums} gerade nicht geantwortet. Ich versuch's beim nächsten \`fertig\` nochmal — oder schick \`link <Nr> <Wikipedia-Link>\`.`,
          ...mentionOpts(),
        })
        .catch(() => {});
    }
    if (channel.send) {
      await respondPick(ctx, channel, userId, season);
    }
  } finally {
    busyUsers.delete(userId);
    interruptUsers.delete(userId);
    if (rerunUsers.has(userId)) {
      rerunUsers.delete(userId);
      void resolvePendingSynchronous(ctx, channel, userId, season, draftId, mode);
    }
  }
}

async function warnAnnouncedPreStartDeaths(ctx) {
  const season = db.getAnnouncedSeason();
  if (!season || season.live !== 0) return 0;
  const rows = db.getAnnouncedPreStartDeathsUnwarned(season.id);
  let sent = 0;
  let failed = 0;
  for (const r of rows) {
    try {
      let delivered = !r.user_discord_id;
      if (r.user_discord_id) {
        try {
          const user = await ctx.client.users.fetch(r.user_discord_id);
          const name = showName(r.celeb_name);
          const start = season.start_date || "Saisonstart";
          await user.send({
            content: [
              `⚠️ **${name}** war schneller als Saison **${season.year}**.`,
              `Gestorben vor dem Start (${r.celeb_died_at || "Todesdatum unklar"}). Dafür gibt es keine Punkte.`,
              `Schick mir einen Ersatz: \`ersatz <Name>\` (oder \`ersatz <Wikipedia-Link>\`). Deine Liste bleibt dabei abgeschlossen. Geht bis **${start}**.`,
            ].join("\n"),
            ...mentionOpts(),
          });
          delivered = true;
          sent++;
        } catch (e) {
          failed++;
          console.warn("[pick] death-warn DM failed", r.celeb_name, e.message);
          logError(ctx.client, ctx.config, e, {
            where: "death-warn DM " + r.celeb_name,
            userId: String(r.user_discord_id),
          }).catch(() => {});
        }
      }
      if (delivered) db.markAnnouncedDeathWarned(season.id, r.player_id, r.celeb_id);
    } catch (e) {
      failed++;
      console.warn("[pick] death-warn row failed", r.celeb_name, e.message);
      logError(ctx.client, ctx.config, e, {
        where: "death-warn row " + r.celeb_name,
      }).catch(() => {});
    }
  }

  // Offene DRAFTS (noch nicht mit \`fertig\` eingefroren): ein Celebtod vor dem
  // Saisonstart entfernt die Zeile aus dem Entwurf und meldet sich per DM — der
  // Spieler soll einen Ersatz nennen, statt den Verstorbenen mitzuschleppen.
  const drafts = db.getAnnouncedDraftPreStartDeathsUnwarned(season.id);
  for (const r of drafts) {
    let dmOk = false;
    try {
      if (r.user_discord_id) {
        const user = await ctx.client.users.fetch(r.user_discord_id);
        const name = showName(r.celeb_name);
        const start = season.start_date || "Saisonstart";
        await user.send({
          content: [
            `⚠️ **${name}** ist vor dem Saisonstart **${season.year}** gestorben (${r.celeb_died_at || "Datum unklar"}).`,
            `Ich hab den Eintrag von deiner Liste gelöscht — schick mir einen Ersatznamen. Geht bis **${start}**.`,
          ].join("\n"),
          ...mentionOpts(),
        });
        dmOk = true;
        sent++;
      } else {
        dmOk = true; // keinen DM-Ziel-User: löschen trotzdem
      }
    } catch (e) {
      failed++;
      console.warn("[pick] draft death-warn DM failed", r.celeb_name, e.message);
      logError(ctx.client, ctx.config, e, {
        where: "draft death-warn DM " + r.celeb_name,
        userId: String(r.user_discord_id),
      }).catch(() => {});
    }
    if (dmOk) {
      try {
        db.removeDraftEntryByDeath(r.entry_id, season.id, r.player_id, r.celeb_id);
      } catch (e) {
        failed++;
        console.warn("[pick] draft death-warn remove failed", r.celeb_name, e.message);
      }
    }
  }
  const total = rows.length + drafts.length;
  if (total) {
    await logEvent(ctx.client, ctx.config, {
      kind: "pick-death-warn",
      summary: `${sent} Pre-Start-Todes-DM(s) gesendet (${failed} fehlgeschlagen, ${total} Fälle) — Saison ${season.year}`,
    }).catch(() => {});
  }
  return sent;
}

const AMBIGUOUS_TARGET = Symbol("ambiguous-target");

/**
 * Wohin gehört ein nackter Wikipedia-Link?
 * 1. Eintrag, dessen Name zum Artikeltitel passt (auch ein schon verknüpfter:
 *    so korrigiert man eine falsche Zuordnung).
 * 2. Genau ein Eintrag noch offen → der.
 * 3. Mehrere offen → nachfragen. Keiner offen → null (neuer Name).
 */
function targetForUrlPaste(entries, url = "") {
  const key = nameKey(urlTitle(url));
  if (key) {
    const byName = entries.filter(
      (e) => nameKey(e.raw_name) === key || (e.resolved_name && nameKey(String(e.resolved_name).replace(/\s*\([^)]*\)\s*$/, "")) === key)
    );
    if (byName.length === 1) return byName[0];
  }
  const open = entries.filter((e) => e.link_status !== "linked");
  if (open.length === 1) return open[0];
  if (open.length > 1) return AMBIGUOUS_TARGET;
  return null;
}

/** "https://en.wikipedia.org/wiki/Tom_Hanks_(actor)" → "Tom Hanks" */
function urlTitle(url) {
  const m = /\/wiki\/([^\s?#]+)/.exec(String(url || ""));
  if (!m) return "";
  let t = m[1];
  try {
    t = decodeURIComponent(t);
  } catch {
    /* roh lassen */
  }
  return t.replace(/_/g, " ").replace(/\s*\([^)]*\)\s*$/, "").trim();
}

module.exports = {
  tryConsumePickMessage,
  draftEmbed,
  handlePickInteraction,
  respondPick,
  buildPickSelect,
  classifyProposal,
  warnAnnouncedPreStartDeaths,
  targetForUrlPaste,
  resolvePendingSynchronous,
  WIKI_URL_RE,
  LINK_URL_RE,
  WRONG_RE,
  CHANGE_RE,
  busyUsers,
  interruptUsers,
  rerunUsers,
};

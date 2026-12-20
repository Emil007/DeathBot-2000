const db = require("../../db");
const { lookupUrl } = require("../../wiki/page-lookup");
const { announceRetraction } = require("../announce");
const { usageReply } = require("../usage");
const { mentionOpts } = require("../safe-text");

/**
 * Admin-Korrektur: „das ist nicht Person X, sondern Y".
 *
 * Setzt einen Celeb auf den RICHTIGEN Wikipedia-Artikel (QID). Falls dadurch
 * auf eine andere, bereits bekannte Person (Y) gemerged wird, wandern Picks,
 * Awards und Aliasnamen mit. WAR der Celeb fälschlich als tot markiert
 * (z.B. durch einen Fehl-Match auf einen toten Namensvetter), wird dieser
 * Todesfall rückgängig gemacht: Punkte zurückgebucht, is_alive=1,
 * retract_pending=1 → der nächste Poll publiziert die Widerrufs-Meldung.
 *
 * Wirkt auf die eine Celeb-Zeile, die Picks UND live gemeinsam referenzieren.
 *
 * Slash: /relink name:<X> url:<richtiger Wikipedia-Artikel>
 * Prefix: !relink <X> <url>
 */
const cmd = {
  name: "relink",
  admin: true,
  group: "match",
  description:
    "Falsche Person verknüpft: auf den richtigen Artikel umhängen (inkl. Picks/Punkte)",
  usage:
    "/relink name:<Name> url:<Wikipedia-URL>\n{prefix}relink <Name> <Wikipedia-URL>",
  examples: [
    "/relink name:John Smith url:https://en.wikipedia.org/wiki/John_Smith_(musician)",
    "{prefix}relink John Smith https://en.wikipedia.org/wiki/John_Smith_(musician)",
  ],
  options: [
    {
      name: "name",
      description: "Celeb-Name, der korrigiert werden soll",
      type: "STRING",
      required: true,
    },
    {
      name: "url",
      description: "Wikipedia-URL der RICHTIGEN Person",
      type: "STRING",
      required: true,
    },
  ],
  parseSlash(interaction) {
    const name = interaction.options.getString("name");
    const url = interaction.options.getString("url");
    return [name, url].filter((x) => x != null && x !== "");
  },
  async run(ctx, args, msg) {
    if (args.length < 2) {
      await msg.reply(usageReply(cmd, ctx.config));
      return;
    }
    const last = args[args.length - 1];
    const name = args.slice(0, -1).join(" ");

    const found = db.findCelebByName(name);
    if (found.length !== 1) {
      await msg.reply(found.length ? "Mehrdeutiger Name — genauer bitte." : "Nicht gefunden.");
      return;
    }
    const celeb = found[0];
    const wasDead = celeb.is_alive === 0;
    const wasName = celeb.name;

    // Alter zum Start der Saison, in der der Promi getippt ist (laufend vor angekündigt).
    const season = seasonForCeleb(celeb.id);
    let proposal;
    try {
      proposal = await lookupUrl(ctx.config.userAgent, last, season.start_date, celeb.sheet_age_hint);
    } catch (e) {
      await msg.reply(`URL-Auflösung fehlgeschlagen: ${e.message}`);
      return;
    }
    if (!proposal.wikiUrl) {
      await msg.reply("Konnte keinen brauchbaren Artikel aus der URL ableiten.");
      return;
    }

    let confirmed;
    try {
      confirmed = db.applyWikiConfirm(celeb.id, {
        wikiUrl: proposal.wikiUrl,
        wikiNorm: proposal.wikiNorm,
        wikiUrlDe: proposal.wikiUrlDe || null,
        wikidataId: proposal.qid || null,
        age: proposal.proposedAge ?? celeb.age_at_pick,
        manualOnly: false,
        replaceIdentity: true,
      });
    } catch (e) {
      await msg.reply(`Relink fehlgeschlagen: ${e.message}`);
      return;
    }

    const finalId = confirmed.id;
    const bits = [];
    if (finalId !== celeb.id) {
      bits.push(
        `**${wasName}** ist jetzt **${confirmed.name}** (id ${finalId}) — Picks/Awards umgehängt.`
      );
    } else {
      bits.push(`**${confirmed.name}** auf neuen Artikel gesetzt.`);
    }
    bits.push(`Artikel: ${confirmed.wiki_url}` + (confirmed.wikidata_id ? ` · ${confirmed.wikidata_id}` : ""));

    if (wasDead) {
      // Merge passiert → von X übernommene Fehl-Awards auf Y zurückbuchen
      // (Y bleibt lebend). Kein Merge → Celeb selbst war falsch tot: retractDeath.
      const revived =
        finalId !== celeb.id ? db.revokeMergedDeath(finalId) : db.retractDeath(finalId);
      const ok =
        revived && (finalId === celeb.id ? revived.celeb.is_alive === 1 : revived.awards.length >= 0);
      if (ok) {
        bits.push(
          `Todesfall war ein Irrtum — ${revived.awards.length} Punkte-Buchung(en) rückgängig gemacht.`
        );
        try {
          await announceRetraction(ctx.client, ctx.config, revived);
        } catch {
          bits.push("(Widerrufs-Meldung folgt beim nächsten Poll.)");
        }
      } else {
        bits.push("Warnung: konnte den Todesfall nicht rückgängig machen — bitte prüfen.");
      }
    }
    await msg.reply({ content: bits.join(" "), ...mentionOpts() });
  },
};

function seasonForCeleb(celebId) {
  const active = db.getActiveSeason();
  const announced = db.getAnnouncedSeason();
  const picked = (season) =>
    season &&
    db.getDb().prepare("SELECT 1 FROM picks WHERE celeb_id = ? AND season_id = ? LIMIT 1").get(celebId, season.id);
  if (picked(active)) return active;
  if (picked(announced)) return announced;
  return active;
}

module.exports = cmd;

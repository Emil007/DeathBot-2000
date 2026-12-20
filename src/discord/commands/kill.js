const db = require("../../db");
const { processDeathpoolHit } = require("../announce");
const { usageReply } = require("../usage");
const { mentionOpts, sanitizeDisplayName } = require("../safe-text");
const { parseCalendarDate } = require("../../db/time");

const DATE_ARG = /^datum:(\d{4}-\d{2}-\d{2})$|^(\d{4}-\d{2}-\d{2})$/i;

async function say(msg, content) {
  await msg.reply({ content, ...mentionOpts() });
}

const cmd = {
  name: "kill",
  admin: true,
  group: "match",
  description: "Celeb von Hand als tot markieren und Punkte vergeben",
  usage: "/kill name:<Name> [datum:JJJJ-MM-TT]\n{prefix}kill <Name> [JJJJ-MM-TT]",
  examples: ["/kill name:Ozzy Osbourne", "/kill name:Ozzy Osbourne datum:2026-12-31", "{prefix}kill Ozzy Osbourne 2026-12-31"],
  details:
    "Ohne Datum gilt heute. Mit Datum zählt der Tod für die Saison, in die das Datum fällt (z.B. ein am 31.12. übersehener Tod für die alte Saison). Ausgeschlossene Promis (/exclude) erst mit /include wieder aufnehmen.",
  options: [
    {
      name: "name",
      description: "Celeb-Name",
      type: "STRING",
      required: true,
    },
    {
      name: "datum",
      description: "Todesdatum JJJJ-MM-TT (Standard: heute)",
      type: "STRING",
      required: false,
    },
  ],
  parseSlash(interaction) {
    const name = interaction.options.getString("name");
    const datum = interaction.options.getString("datum");
    return [...(name ? name.split(/\s+/) : []), ...(datum ? [`datum:${datum.trim()}`] : [])];
  },
  async run(ctx, args, msg) {
    let diedAt = null;
    const last = args[args.length - 1];
    const dm = last ? DATE_ARG.exec(String(last)) : null;
    if (dm) {
      diedAt = parseCalendarDate(dm[1] || dm[2]);
      if (!diedAt) {
        await say(msg, "Ungültiges Datum. Format: JJJJ-MM-TT.");
        return;
      }
      args = args.slice(0, -1);
    }
    const q = args.join(" ").trim();
    if (!q) {
      await say(msg, usageReply(cmd, ctx.config));
      return;
    }
    const found = db.findCelebByName(q);
    if (!found.length) {
      await say(msg, "Nicht gefunden.");
      return;
    }
    if (found.length > 1) {
      await say(
        msg,
        "Mehrdeutig:\n" + found.map((c) => `• ${sanitizeDisplayName(c.name)} (id ${c.id})`).join("\n")
      );
      return;
    }
    const celeb = found[0];
    if (!celeb.is_alive) {
      await say(msg, "Ist schon tot.");
      return;
    }
    const entry = {
      id: `manual:${celeb.id}`,
      text: `${celeb.name}, ${celeb.age_at_pick ?? "?"}`,
      url: celeb.wiki_url || null,
      lang: "en",
      ...(diedAt
        ? { year: Number(diedAt.slice(0, 4)), month: Number(diedAt.slice(5, 7)) - 1, day: Number(diedAt.slice(8, 10)) }
        : {}),
    };
    const live = db.isLive();
    const result = await processDeathpoolHit(
      ctx.client,
      ctx.config,
      { celeb, entry, wikiAge: celeb.age_at_pick },
      // Manuell gesetzt = bestätigt: sonst nimmt der Nacht-Abgleich den Tod
      // wieder zurück, wenn er (noch) auf keiner Wikipedia-Liste steht.
      { announce: live, confirmed: true, source: "manual" }
    );
    const name = sanitizeDisplayName(celeb.name);
    if (result?.skipped) {
      await say(
        msg,
        result.reason === "awaiting-rollover"
          ? `Das Datum liegt schon in der neuen Saison, der Saisonwechsel ist aber noch nicht gelaufen. Erst \`/new-year activate:true\`, dann nochmal \`/kill\`.`
          : result.reason === "exclude_from_auto"
          ? `${name} ist ausgeschlossen (/exclude). Erst \`/include\`, dann nochmal \`/kill\`.`
          : `${name} ist noch nicht bestätigt. Erst über \`/review\` bestätigen, dann \`/kill\`.`
      );
      return;
    }
    if (!live) {
      await say(msg, `Erledigt (Setup, ohne Channel-Ping): ${name}`);
      return;
    }
    if (result?.noPickers) {
      await say(msg, `${name} als tot markiert. Niemand hatte ihn in dieser Saison getippt, daher keine Karte.`);
      return;
    }
    if (result?.announced) {
      await say(msg, `Erledigt (live angekündigt): ${name}`);
      return;
    }
    await say(msg, "Nicht angekündigt: der Send ist nicht bestätigt.");
  },
};

module.exports = cmd;

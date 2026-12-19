const db = require("../../db");
const { sanitizeDisplayName, mentionOpts } = require("../safe-text");
const { usageReply } = require("../usage");

/**
 * Alter eines Promis nachtragen, wenn Wikipedia/Wikidata kein Geburtsdatum
 * hat. Ohne Alter bringt ein Treffer 0 Punkte. Gilt für die laufende und die
 * angekündigte Saison, aber nie für Tipps, die schon Punkte bekommen haben.
 */
const cmd = {
  name: "alter",
  aliases: ["age"],
  admin: true,
  group: "points",
  description: "Alter eines Promis nachtragen (ohne Alter gibt ein Treffer 0 Punkte)",
  usage: "/alter name:<Promi> alter:<Jahre>\n{prefix}alter <Promi> <Jahre>",
  examples: ["/alter name:Emma Vulin alter:31", "{prefix}alter Emma Vulin 31"],
  details:
    "Das Alter gilt zum Start der neuesten Saison (angekündigt, sonst laufend); für die laufende Saison rechnet der Bot entsprechend ein Jahr weniger. Gesetzt wird es für alle Tipps auf diesen Promi in beiden Saisons. Tipps, die schon Punkte bekommen haben, bleiben unverändert. Welche Tipps kein Alter haben, zeigt /tipps.",
  options: [
    { name: "name", description: "Promi", type: "STRING", required: true },
    { name: "alter", description: "Alter zum Start der nächsten Saison", type: "INTEGER", required: true },
  ],
  parseSlash(interaction) {
    return [String(interaction.options.getInteger("alter")), interaction.options.getString("name") || ""];
  },
  async run(ctx, args, msg) {
    const { age, name } = parseAlterArgs(args);
    if (!Number.isFinite(age) || age < 1 || age > 130 || !name) {
      await msg.reply(usageReply(cmd, ctx.config));
      return;
    }
    const found = db.findCelebByName(name);
    if (found.length !== 1) {
      await msg.reply({
        content: found.length
          ? `Mehrere Treffer:\n${found.map((c) => `• ${sanitizeDisplayName(c.name)}`).join("\n")}`
          : `Kein Promi „${sanitizeDisplayName(name)}“ im Pool.`,
        ...mentionOpts(),
      });
      return;
    }
    const res = setAgeForOpenPicks(found[0].id, age);
    const shown = sanitizeDisplayName(found[0].name);
    await msg.reply({
      content: res.picks
        ? `Alter von **${shown}** = **${age}** (${res.picks} Tipp${res.picks === 1 ? "" : "s"} aktualisiert).`
        : `**${shown}**: keine offenen Tipps in der laufenden oder angekündigten Saison.`,
      ...mentionOpts(),
    });
  },
};

/**
 * Versteht alle naheliegenden Schreibweisen:
 *   31 Emma Vulin · Emma Vulin 31 · Emma Vulin alter:31 · name:Emma Vulin alter:31
 */
function parseAlterArgs(args) {
  let text = (args || []).join(" ").trim();
  let age = null;
  const tagged = /\b(?:alter|age):\s*(\d{1,3})\b/i.exec(text);
  if (tagged) {
    age = parseInt(tagged[1], 10);
    text = text.replace(tagged[0], " ");
  } else {
    const lead = /^(\d{1,3})\s+/.exec(text);
    const trail = /\s+(\d{1,3})$/.exec(text);
    if (lead) {
      age = parseInt(lead[1], 10);
      text = text.slice(lead[0].length);
    } else if (trail) {
      age = parseInt(trail[1], 10);
      text = text.slice(0, trail.index);
    }
  }
  const name = text.replace(/\b(?:name|promi):/gi, " ").replace(/\s+/g, " ").trim();
  return { age, name };
}

/** Setzt das Alter auf allen Tipps der laufenden + angekündigten Saison ohne Punkte. */
function setAgeForOpenPicks(celebId, age) {
  const d = db.getDb();
  const seasons = [db.getActiveSeason(), db.getAnnouncedSeason()].filter(Boolean);
  // Bezug: die neueste Saison (angekündigt, sonst laufend). Ältere Saison = jünger.
  const refYear = Math.max(...seasons.map((s) => Number(s.year)));
  let picks = 0;
  d.transaction(() => {
    for (const season of seasons) {
      const seasonAge = age - (refYear - Number(season.year));
      if (seasonAge < 1) continue;
      picks += d
        .prepare(
          `UPDATE picks SET age_at_pick = ?
           WHERE celeb_id = ? AND season_id = ?
             AND NOT EXISTS (SELECT 1 FROM death_awards a
                             WHERE a.celeb_id = picks.celeb_id AND a.player_id = picks.player_id
                               AND a.season_id = picks.season_id)`
        )
        .run(seasonAge, celebId, season.id).changes;
    }
  })();
  return { picks };
}

/** Tipps ohne Alter in der laufenden und angekündigten Saison (für /tipps und /status). */
function picksWithoutAge() {
  const seasons = [db.getActiveSeason(), db.getAnnouncedSeason()].filter(Boolean);
  if (!seasons.length) return [];
  return db
    .getDb()
    .prepare(
      `SELECT DISTINCT c.id, c.name, s.year
       FROM picks k
       JOIN celebs c ON c.id = k.celeb_id
       JOIN seasons s ON s.id = k.season_id
       WHERE k.season_id IN (${seasons.map(() => "?").join(",")})
         AND COALESCE(k.age_at_pick, c.age_at_pick) IS NULL
         AND c.is_alive = 1
       ORDER BY s.year, c.name COLLATE NOCASE`
    )
    .all(...seasons.map((s) => s.id));
}

module.exports = cmd;
module.exports.setAgeForOpenPicks = setAgeForOpenPicks;
module.exports.picksWithoutAge = picksWithoutAge;
module.exports.parseAlterArgs = parseAlterArgs;

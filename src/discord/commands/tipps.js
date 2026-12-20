const db = require("../../db");
const { sanitizeDisplayName, mentionOpts } = require("../safe-text");
const { logError } = require("../log");

/**
 * Überblick für den Admin: Wer hat für die angekündigte Saison schon Tipps
 * abgegeben? Optional alle, die noch nicht fertig sind, per DM erinnern.
 */
const cmd = {
  name: "tipps",
  aliases: ["anmeldungen", "drafts"],
  admin: true,
  group: "season",
  description: "Wer hat für die nächste Saison schon Tipps abgegeben? Optional alle Offenen erinnern",
  usage: "/tipps [erinnern:true]\n{prefix}tipps [erinnern]",
  examples: ["/tipps", "/tipps erinnern:true", "{prefix}tipps erinnern"],
  details:
    "Listet alle bekannten Spieler mit dem Stand ihrer Tipp-Liste für die angekündigte Saison: fertig, Entwurf oder noch nichts. Mit erinnern bekommt jeder, der noch nicht fertig ist, eine kurze DM mit Anleitung.",
  options: [{ name: "erinnern", description: "Offene Spieler per DM erinnern", type: "BOOLEAN", required: false }],
  parseSlash(interaction) {
    return interaction.options.getBoolean("erinnern") ? ["erinnern"] : [];
  },
  async run(ctx, args, msg) {
    const season = db.getAnnouncedSeason();
    if (!season) {
      // Nach dem Saisonstart: wenigstens Tipps pro Spieler und fehlende Alter
      // der laufenden Saison zeigen (/status verweist bei fehlendem Alter hierher).
      await msg.reply({ content: runningOverview(), ...mentionOpts() });
      return;
    }
    const rows = draftOverview(season.id);
    const done = rows.filter((r) => r.status === "finalized");
    const open = rows.filter((r) => r.status !== "finalized");
    const line = (r) => {
      const name = sanitizeDisplayName(r.display_name);
      if (r.status === "finalized") return `✅ **${name}** — fertig (${r.entries} Namen)`;
      if (r.status) return `✏️ **${name}** — Entwurf (${r.entries} Namen, nicht abgeschlossen)`;
      return `⬜ **${name}** — noch nichts`;
    };
    const lines = [
      `**Tipps für ${season.year}** (Start ${season.start_date}) — ${done.length}/${rows.length} fertig`,
      "",
      ...rows.map(line),
    ];

    const noAge = require("./alter").picksWithoutAge();
    if (noAge.length) {
      lines.push(
        "",
        `⚠️ **Ohne Alter (Treffer = 0 Punkte):** ${noAge
          .map((r) => `${sanitizeDisplayName(r.name)} (${r.year})`)
          .join(", ")} → \`/alter\``
      );
    }

    const remind = args.some((a) => /^(erinnern|remind|true)$/i.test(String(a)));
    if (remind && open.length) {
      let sent = 0;
      const failed = [];
      for (const r of open) {
        try {
          const user = await ctx.client.users.fetch(String(r.discord_user_id));
          await user.send({ content: reminderText(season, r, ctx.config.prefix || "!"), ...mentionOpts() });
          sent++;
        } catch (e) {
          failed.push(sanitizeDisplayName(r.display_name));
          await logError(ctx.client, ctx.config, e, { where: "/tipps erinnern", userId: r.discord_user_id }).catch(() => {});
        }
      }
      lines.push("", `📨 Erinnerung an ${sent} Spieler geschickt.${failed.length ? ` Nicht erreichbar (DMs zu?): ${failed.join(", ")}` : ""}`);
    } else if (remind) {
      lines.push("", "Alle sind fertig, keine Erinnerung nötig.");
    }

    await msg.reply({ content: lines.join("\n").slice(0, 1990), ...mentionOpts() });
  },
};

function draftOverview(seasonId) {
  return db
    .getDb()
    .prepare(
      `SELECT p.id, p.display_name, p.discord_user_id, d.status,
              (SELECT COUNT(*) FROM pick_draft_entries e WHERE e.draft_id = d.id) AS entries
       FROM players p
       LEFT JOIN pick_drafts d ON d.player_id = p.id AND d.season_id = ?
       WHERE p.discord_user_id IS NOT NULL AND p.discord_user_id != ''
       ORDER BY (d.status = 'finalized') DESC, p.display_name COLLATE NOCASE`
    )
    .all(seasonId);
}

function reminderText(season, row, prefix) {
  const intro = row.status
    ? `Deine Tipp-Liste für ${season.year} ist noch nicht abgeschlossen (${row.entries} Namen).`
    : `Du hast für die Saison ${season.year} noch keine Tipps abgegeben.`;
  return [
    `☠️ ${intro}`,
    `Start ist am **${season.start_date}**. Schick mir hier einfach Namen (einer pro Zeile) und schreib am Ende \`fertig\`.`,
    `Deine aktuelle Liste siehst du mit \`${prefix}liste\`.`,
  ].join("\n");
}

function runningOverview() {
  const active = db.getActiveSeason();
  const d = db.getDb();
  const rows = d
    .prepare(
      `SELECT p.display_name, COUNT(k.celeb_id) AS n
       FROM players p JOIN picks k ON k.player_id = p.id AND k.season_id = ?
       GROUP BY p.id ORDER BY p.display_name COLLATE NOCASE`
    )
    .all(active.id);
  const lines = [
    `Keine angekündigte Saison — Stand der laufenden Saison ${active.year}:`,
    "",
    ...(rows.length
      ? rows.map((r) => `• **${sanitizeDisplayName(r.display_name)}** — ${r.n} Tipps`)
      : ["(noch keine Tipps)"]),
  ];
  const noAge = require("./alter").picksWithoutAge();
  if (noAge.length) {
    lines.push(
      "",
      `⚠️ **Ohne Alter (Treffer = 0 Punkte):** ${noAge
        .map((r) => `${sanitizeDisplayName(r.name)} (${r.year})`)
        .join(", ")} → \`/alter\``
    );
  }
  lines.push("", "Für die nächste Saison erst `/announce-season`.");
  return lines.join("\n");
}

module.exports = cmd;
module.exports.draftOverview = draftOverview;

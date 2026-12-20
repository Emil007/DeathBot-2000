const db = require("../../db");
const { sendChunks, chunkLines } = require("./liste");

const HEADER = "📊 **Rangliste** — wer richtig gelegen hat";
const EMPTY = "Noch keine Spieler mit Picks. Die Tafel ist leer.";

function num(v, fallback = 0) {
  if (v == null || v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeRow(row) {
  const p = row?.player && typeof row.player === "object" ? row.player : row || {};
  return {
    id: p.id ?? row.id,
    display_name: p.display_name ?? row.display_name ?? row.name ?? "",
    discord_user_id: String(p.discord_user_id ?? row.discord_user_id ?? ""),
    total: num(row.total ?? row.points ?? p.total ?? p.points ?? p.base_points),
    pickCount: num(row.pickCount ?? row.pick_count ?? p.pickCount ?? p.pick_count),
  };
}

function readScoreboard() {
  const raw = db.listScoreboard();
  const list = Array.isArray(raw) ? raw : [];
  return list.map(normalizeRow).filter((r) => r.discord_user_id);
}

function hitWord(n) {
  return n === 1 ? "1 Treffer" : `${n} Treffer`;
}

const cmd = {
  name: "scores",
  aliases: ["score", "scoreboard"],
  admin: false,
  group: "everyone",
  description: "Rangliste: wer richtig gelegen hat (optional ein früheres Jahr)",
  usage: "/scores [jahr:2026]\n{prefix}scores [2026]",
  examples: ["/scores", "/scores jahr:2026", "{prefix}scores 2026"],
  options: [{ name: "jahr", description: "Frühere Saison, z. B. 2026", type: "INTEGER", required: false }],
  parseSlash(interaction) {
    const y = interaction.options?.getInteger?.("jahr");
    return y ? [String(y)] : [];
  },
  async run(ctx, args, msg) {
    const active = db.getActiveSeason();
    const year = Number(String(args?.[0] || "").replace(/^jahr:/i, "")) || null;
    if (year && year !== Number(active?.year)) {
      const season = db.getDb().prepare("SELECT * FROM seasons WHERE year = ? ORDER BY id DESC LIMIT 1").get(year);
      const rows = season ? db.listSeasonScoreboard(season.id).filter((r) => r.discord_user_id) : [];
      if (!rows.length) {
        await sendChunks(msg, [`Für ${year} gibt es keinen Endstand.`]);
        return;
      }
      const lines = rows.map(
        (p, i) =>
          `**${i + 1}.** <@${p.discord_user_id}> — **${num(p.total)}** Punkte (${hitWord(num(p.hits))}, ${num(p.pickCount)} Picks)`
      );
      await sendChunks(msg, chunkLines(`📊 **Endstand ${year}**\n`, lines));
      return;
    }
    const hits = active ? db.hitsInSeason(active.id) : new Map();
    const rows = readScoreboard().filter((p) => p.pickCount > 0);
    if (!rows.length) {
      await sendChunks(msg, [EMPTY]);
      return;
    }
    const lines = rows.map(
      (p, i) =>
        `**${i + 1}.** <@${p.discord_user_id}> — **${p.total}** Punkte (${hitWord(hits.get(p.id) || 0)}, ${p.pickCount} Picks)`
    );
    await sendChunks(msg, chunkLines(`${HEADER}\n`, lines));
  },
};

module.exports = cmd;
module.exports.readScoreboard = readScoreboard;
module.exports.HEADER = HEADER;
module.exports.EMPTY = EMPTY;

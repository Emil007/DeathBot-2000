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

const cmd = {
  name: "scores",
  aliases: ["score", "scoreboard"],
  admin: false,
  group: "everyone",
  description: "Rangliste: wer richtig gelegen hat",
  usage: "/scores\n{prefix}scores",
  examples: ["/scores", "{prefix}scores"],
  parseSlash() {
    return [];
  },
  async run(ctx, args, msg) {
    const rows = readScoreboard().filter((p) => p.pickCount > 0);
    if (!rows.length) {
      await sendChunks(msg, [EMPTY]);
      return;
    }
    const lines = rows.map(
      (p, i) =>
        `**${i + 1}.** <@${p.discord_user_id}> — **${p.total}** Punkte (${p.pickCount} Picks)`
    );
    await sendChunks(msg, chunkLines(`${HEADER}\n`, lines));
  },
};

module.exports = cmd;
module.exports.readScoreboard = readScoreboard;
module.exports.HEADER = HEADER;
module.exports.EMPTY = EMPTY;

/**
 * Gemeinsame Einordnung von Discord-/Netzwerkfehlern.
 * "unavailable" heißt: vorübergehend (Rate-Limit, 5xx, Timeout, Guild-Ausfall).
 * Das ist nie ein Beweis, dass ein Kanal fehlt oder jemand nicht Mitglied ist.
 */
const TRANSIENT_CODES = new Set([
  "ECONNABORTED",
  "ETIMEDOUT",
  "ECONNRESET",
  "EAI_AGAIN",
  "ENOTFOUND",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);

function isDiscordUnavailable(err, guild) {
  if (guild && guild.available === false) return true;
  const status = Number(err?.status ?? err?.httpStatus ?? err?.response?.status);
  if (status === 429 || (status >= 500 && status <= 599)) return true;
  if (TRANSIENT_CODES.has(err?.code)) return true;
  const msg = String(err?.message || "").toLowerCase();
  return msg.includes("timeout") || msg.includes("timed out") || msg.includes("rate limit");
}

/** Numerischer Discord-API-Fehlercode (z.B. 10003 Unknown Channel) oder null. */
function discordErrorCode(err) {
  const n = Number(err?.code ?? err?.rawError?.code);
  return Number.isFinite(n) ? n : null;
}

module.exports = { isDiscordUnavailable, discordErrorCode };

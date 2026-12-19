const { ActivityType } = require("discord.js");

/**
 * Custom-Status: Leichen des lokalen Kalendertags (0:00–24:00 in TZ).
 * Seed/Reconcile-Markierungen zählen nicht — nur echte Kanal-Ansagen.
 */

function todayKey(timeZone) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timeZone || "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function readDayCount(db, timeZone) {
  const today = todayKey(timeZone);
  let raw;
  try {
    raw = db.getMeta("alldeaths_day_count");
  } catch {
    return { date: today, count: 0 };
  }
  if (!raw) return { date: today, count: 0 };
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.date === today && Number.isFinite(Number(parsed.count))) {
      return { date: today, count: Math.max(0, Math.floor(Number(parsed.count))) };
    }
  } catch {
    /* reset */
  }
  return { date: today, count: 0 };
}

function writeDayCount(db, timeZone, count) {
  const date = todayKey(timeZone);
  db.setMeta(
    "alldeaths_day_count",
    JSON.stringify({ date, count: Math.max(0, Math.floor(count)) })
  );
  return { date, count: Math.max(0, Math.floor(count)) };
}

function statusText(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (n === 0) return "Heute noch niemand. Die Sense wartet.";
  if (n === 1) return "Heute schon 1 Leiche. Der Tag ist jung.";
  return `Heute schon ${n} Leichen. Die Sense ist pünktlich.`;
}

let lastState = null;

async function applyPresence(client, count, { force = false } = {}) {
  if (!client?.user) return;
  const state = statusText(count);
  // Nur bei Änderung an Discord schicken (Refresh läuft jede Minute).
  if (!force && state === lastState) return;
  lastState = state;
  try {
    await client.user.setPresence({
      status: "online",
      activities: [
        {
          type: ActivityType.Custom,
          name: "Custom Status",
          state,
        },
      ],
    });
  } catch (e) {
    // Older gateways sometimes ignore Custom — fall back to Watching
    try {
      await client.user.setPresence({
        status: "online",
        activities: [{ type: ActivityType.Watching, name: state }],
      });
    } catch (e2) {
      console.warn("[presence]", e2.message || e.message);
    }
  }
}

function refreshPresence(client, config, db) {
  const { count } = readDayCount(db, config.tz);
  return applyPresence(client, count);
}

/** Call after a successful all-deaths channel post. */
function recordAllDeathAnnounce(client, config, db) {
  const cur = readDayCount(db, config.tz);
  const next = writeDayCount(db, config.tz, cur.count + 1);
  return applyPresence(client, next.count);
}

function startPresence(client, config, db) {
  lastState = null;
  refreshPresence(client, config, db).catch(() => {});
  // Refresh often enough to flip to 0 after local midnight
  const timer = setInterval(() => {
    refreshPresence(client, config, db).catch(() => {});
  }, 60 * 1000);
  if (typeof timer.unref === "function") timer.unref();
  console.log(`[presence] ${statusText(readDayCount(db, config.tz).count)} (TZ=${config.tz || "UTC"})`);
}

/** Neue Gateway-Sitzung: Discord hat den Status vergessen, beim nächsten Refresh neu senden. */
function resetPresenceCache() {
  lastState = null;
}

module.exports = {
  resetPresenceCache,
  startPresence,
  refreshPresence,
  recordAllDeathAnnounce,
  statusText,
  todayKey,
  readDayCount,
};

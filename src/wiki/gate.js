/**
 * Shared Wikipedia gate for the poller, the pick assistant, and review.
 *
 * withWikiSlot runs at most two functions at once. A call from an async
 * context that already holds a slot runs inline: callers wrap a whole lookup,
 * and each GET inside that lookup takes a slot too. Without re-entry those
 * two layers deadlock as soon as both slots are busy.
 *
 * allowUserWiki allows a per-user, per-calendar-day quota of Wikipedia
 * resolutions (WIKI_DAILY_QUOTA, default 200, 0 = unlimited).
 * A missing user id is the poller: it is not counted and only hits the slot cap.
 */

const { AsyncLocalStorage } = require("async_hooks");

const MAX_SLOTS = 2;
let DAILY_LIMIT = 200; // setWikiDailyQuota() überschreibt aus config.wikiDailyQuota

const slotContext = new AsyncLocalStorage();
let activeSlots = 0;
const slotQueue = [];

const dailyCounts = new Map();

const { calendarDate } = require("../db/time");

function pumpSlots() {
  while (activeSlots < MAX_SLOTS && slotQueue.length > 0) {
    const job = slotQueue.shift();
    activeSlots += 1;
    slotContext.run({ held: true }, () => {
      Promise.resolve()
        .then(() => job.fn())
        .then(job.resolve, job.reject)
        .finally(() => {
          activeSlots -= 1;
          pumpSlots();
        });
    });
  }
}

function withWikiSlot(fn) {
  if (slotContext.getStore()?.held) {
    return Promise.resolve().then(() => fn());
  }
  return new Promise((resolve, reject) => {
    slotQueue.push({ fn, resolve, reject });
    pumpSlots();
  });
}

function setWikiDailyQuota(n) {
  const quota = Number(n);
  if (quota === 0) {
    // 0 = unbegrenzt: Gate komplett aus, jeder Auflösungszugriff erlaubt.
    DAILY_LIMIT = Infinity;
    return;
  }
  if (Number.isFinite(quota) && quota >= 1) DAILY_LIMIT = quota;
}

function allowUserWiki(userId, tz) {
  if (userId == null || userId === "") return true;
  const zone = tz || process.env.TZ || "UTC";
  const day = calendarDate(new Date(), zone);
  const key = `${String(userId)}\0${day}`;
  const used = dailyCounts.get(key) || 0;
  if (used >= DAILY_LIMIT) return false;
  dailyCounts.set(key, used + 1);
  return true;
}

module.exports = {
  withWikiSlot,
  allowUserWiki,
  setWikiDailyQuota,
};

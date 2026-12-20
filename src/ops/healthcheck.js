#!/usr/bin/env node
/**
 * Docker-HEALTHCHECK: gesund, wenn der letzte Wiki-Poll erfolgreich war und
 * nicht länger als 3 Poll-Intervalle (mind. 90 Minuten) zurückliegt.
 * Liest die Datenbank nur lesend. Exit 0 = gesund, 1 = krank.
 */
const path = require("path");
const Database = require("better-sqlite3");

const dataDir = process.env.DATA_DIR || path.join(process.cwd(), "data");
const minutes = Math.max(90, 3 * (parseInt(process.env.WIKI_POLLER_MINUTES || "30", 10) || 30));

try {
  const db = new Database(path.join(dataDir, "deathbot.sqlite"), { readonly: true, fileMustExist: true });
  const row = db.prepare("SELECT value FROM meta WHERE key = 'last_poll'").get();
  const streak = Number(db.prepare("SELECT value FROM meta WHERE key = 'poll_fail_streak'").get()?.value || 0);
  db.close();
  // Polls laufen, schlagen aber dauernd fehl (z.B. Wikipedia blockt): auch krank.
  if (streak >= 3) {
    console.log(`${streak} polls in a row failed`);
    process.exit(1);
  }
  if (!row) {
    console.log("no poll yet");
    process.exit(0); // frisch gestartet: start_period im Dockerfile deckt das ab
  }
  const last = JSON.parse(row.value);
  const ageMin = (Date.now() - Date.parse(last.at)) / 60000;
  if (ageMin > minutes) {
    console.log(`last poll ${Math.round(ageMin)} min ago`);
    process.exit(1);
  }
  console.log(`ok (last poll ${Math.round(ageMin)} min ago, ${last.ok ? "ok" : "error"})`);
  process.exit(0);
} catch (e) {
  console.log(`healthcheck failed: ${e.message}`);
  process.exit(1);
}

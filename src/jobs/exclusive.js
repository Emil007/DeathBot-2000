/**
 * Eine gemeinsame Warteschlange für alles, was die Datenbank in größerem Stil
 * verändert: Wiki-Polls, Jahreswechsel, Restore und das Nacht-Backup.
 * Jobs laufen strikt nacheinander, damit z.B. ein Restore nie die Datenbank
 * unter einem laufenden Poll austauscht.
 *
 * Wichtig: Ein Job darf nicht selbst wieder exclusive() aufrufen und darauf
 * warten, sonst wartet er auf sich selbst.
 */
let queue = Promise.resolve();
let depth = 0;

function exclusive(task) {
  depth += 1;
  const run = queue.then(task);
  queue = run.then(
    () => {},
    () => {}
  ).finally(() => {
    depth -= 1;
  });
  return run;
}

/** Anzahl laufender + wartender Jobs (für /status). */
function pendingJobs() {
  return depth;
}

module.exports = { exclusive, pendingJobs };

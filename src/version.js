/** Laufende Version: package.json + Git-Commit aus dem Docker-Build (GIT_SHA). */
const pkg = require("../package.json");

function versionString() {
  const sha = String(process.env.GIT_SHA || "").slice(0, 7);
  return sha ? `${pkg.version} · ${sha}` : pkg.version;
}

module.exports = { versionString };

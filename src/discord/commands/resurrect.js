const db = require("../../db");
const { announceRetraction } = require("../announce");
const { usageReply } = require("../usage");
const { mentionOpts, sanitizeDisplayName } = loadSafeText();

function loadSafeText() {
  return require("../safe-text");
}

async function say(msg, content) {
  await msg.reply({ content, ...mentionOpts() });
}

const cmd = {
  name: "resurrect",
  admin: true,
  group: "match",
  description: "Falscher Tod: Person lebt doch → Punkte zurück, Widerruf im Deathpool",
  details:
    "Für Fehlalarme: Wikipedia hat jemanden fälschlich als tot geführt. Der Celeb lebt wieder, vergebene Punkte werden zurückgebucht und im Deathpool-Kanal steht ein Widerruf. Der Celeb bleibt im Auto-Matching (stirbt er später wirklich, zählt es). Falsche Person verknüpft? → /relink. Pick soll gar nicht zählen? → /invalidate.",
  usage: "/resurrect name:<Name>\n{prefix}resurrect <Name>",
  examples: ["/resurrect name:Ozzy Osbourne", "{prefix}resurrect Ozzy Osbourne"],
  options: [
    {
      name: "name",
      description: "Celeb-Name",
      type: "STRING",
      required: true,
    },
  ],
  parseSlash(interaction) {
    const name = interaction.options.getString("name");
    return name ? name.split(/\s+/) : [];
  },
  async run(ctx, args, msg) {
    const q = args.join(" ").trim();
    if (!q) {
      await say(msg, usageReply(cmd, ctx.config));
      return;
    }
    const found = db.findCelebByName(q);
    if (found.length !== 1) {
      await say(msg, found.length ? "Mehrdeutig — genauer bitte." : "Nicht gefunden.");
      return;
    }
    const celeb = found[0];
    if (celeb.is_alive) {
      await say(msg, "Lebt bereits.");
      return;
    }
    const result = db.retractDeath(celeb.id);
    if (!result) {
      await say(msg, "Lebt bereits.");
      return;
    }
    try {
      await announceRetraction(ctx.client, ctx.config, result);
    } catch {
      await say(msg, "Punkte sind zurück, die Nachricht nicht. Der nächste Poll holt sie nach.");
      return;
    }
    const name = sanitizeDisplayName(result.celeb.name);
    await say(msg, `${name} lebt wieder. ${result.awards.length} Punkte-Buchungen rückgängig.`);
  },
};

module.exports = cmd;

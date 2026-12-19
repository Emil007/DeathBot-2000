const db = require("../../db");
const { retractAllDeathCard } = require("../announce");
const { personNameFromText } = require("../../wiki/death-brief");
const { sanitizeDisplayName } = require("../safe-text");
const { usageReply } = require("../usage");

/**
 * All-Deaths-Karte von Hand zurückziehen (durchstreichen), z.B. nach
 * Vandalismus auf Wikipedia. Betrifft nur die Info-Karte, keine Punkte.
 * Für Deathpool-Treffer gibt es /resurrect bzw. /invalidate.
 */
const cmd = {
  name: "karte-zurueck",
  aliases: ["unpost"],
  admin: true,
  group: "match",
  description: "All-Deaths-Karte durchstreichen (z.B. Wikipedia-Vandalismus)",
  usage: "/karte-zurueck name:<Name>\n{prefix}karte-zurueck <Name>",
  examples: ["/karte-zurueck name:Lucas Ivkovic", "{prefix}karte-zurueck Lucas Ivkovic"],
  details:
    "Sucht gepostete All-Deaths-Karten der letzten 30 Tage nach Namen. Bei genau einem Treffer wird die Karte durchgestrichen und als zurückgezogen markiert (zählt auch nicht mehr im Tagesbericht). Punkte sind davon nicht betroffen.",
  options: [{ name: "name", description: "Name auf der Karte", type: "STRING", required: true }],
  parseSlash(interaction) {
    return [interaction.options.getString("name") || ""];
  },
  async run(ctx, args, msg) {
    const query = args.join(" ").trim();
    if (!query) {
      await msg.reply(usageReply(cmd, ctx.config));
      return;
    }
    const rows = db.findCardsByName(query).filter((r) => !r.card_retracted_at);
    if (!rows.length) {
      await msg.reply(`Keine offene All-Deaths-Karte zu „${sanitizeDisplayName(query)}“ in den letzten 30 Tagen.`);
      return;
    }
    if (rows.length > 1) {
      const list = rows
        .map((r) => `• ${sanitizeDisplayName(personNameFromText(r.name))} (${String(r.announced_at).slice(0, 10)})`)
        .join("\n");
      await msg.reply(`Mehrere Treffer, bitte genauer:\n${list}`);
      return;
    }
    const row = rows[0];
    const name = personNameFromText(row.name) || row.name;
    let target = { channelId: row.card_channel_id, messageId: row.card_message_id };
    if (!target.messageId) target = await findCardInChannel(ctx, name);
    if (!target?.messageId) {
      await msg.reply(`Zu **${sanitizeDisplayName(name)}** finde ich keine Karte im All-Deaths-Kanal (nur die letzten 500 Nachrichten werden durchsucht).`);
      return;
    }
    const ok = await retractAllDeathCard(ctx.client, ctx.config, {
      ...target,
      name,
      reason: "Von einem Admin zurückgezogen (Eintrag war falsch).",
    }).catch(() => false);
    db.markCardRetracted(row.entry_id);
    await msg.reply(
      ok
        ? `Karte **${sanitizeDisplayName(name)}** durchgestrichen.`
        : `Nachricht zu **${sanitizeDisplayName(name)}** nicht gefunden, aber als zurückgezogen markiert.`
    );
  },
};

/** Ältere Karten (vor dem Speichern der Message-ID): im Kanalverlauf suchen. */
async function findCardInChannel(ctx, name) {
  const channelId = ctx.config.channelAllDeaths;
  if (!channelId) return null;
  const channel = await ctx.client.channels.fetch(channelId).catch(() => null);
  if (!channel?.messages?.fetch) return null;
  const want = String(name).toLowerCase();
  let before;
  for (let page = 0; page < 5; page++) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => null);
    if (!batch?.size) break;
    for (const m of batch.values()) {
      const title = String(m.embeds?.[0]?.title || "").toLowerCase();
      if (m.author?.id === ctx.client.user?.id && title.includes(want) && !title.includes("zurückgezogen")) {
        return { channelId, messageId: m.id };
      }
    }
    before = batch.last().id;
  }
  return null;
}

module.exports = cmd;

const { usageReply } = require("../usage");

const ID_RE = /^<?(@!?|#)?(\d{16,20})>?$/;

/**
 * Admin-Kommunikation: postet eine von dir getippte Nachricht in einen
 * Channel oder als DM an einen User — in der Stimme des Bots (bei Emils
 * Instance: "Gregg").
 *
 * Bewusst generisch benannt (admin-post), damit der Befehl nicht an einen
 * konkreten Bot-Namen gebunden ist. Alias "gregg" für die Gregg-Instanz
 * funktioniert als Prefix (nicht als Slash).
 *
 * Slash: /admin-post target:<User|Channel> message:<Text>
 *        oder mit Raw-IDs: /admin-post user_id:<Snowflake> message:<…>
 *                          /admin-post channel_id:<Snowflake> message:<…>
 * Prefix: !admin-post <Channel-Snowflake> <Nachricht…>
 *         !admin-post <User-Snowflake> <Nachricht…>
 *         !gregg <…> — Alias, gleiche Syntax.
 */
const cmd = {
  name: "admin-post",
  aliases: ["gregg"],
  admin: true,
  group: "everyone",
  description:
    "Postet als der Bot eine Nachricht an einen Channel oder als DM an einen User (Admin)",
  usage:
    "/admin-post user:@User message:<Text> | /admin-post channel:#Kanal message:<Text>\n" +
    "{prefix}admin-post <Channel-ID|User-ID> <Nachricht…>",
  examples: [
    "/admin-post channel:#deathpool message:Hallo Leute",
    "/admin-post user:@Spieler message:Dein Tipp war daneben.",
    "{prefix}admin-post 123456789012345678 Das passt so nicht.",
  ],
  options: [
    {
      name: "user",
      description: "Empfänger-User (DM)",
      type: "USER",
      required: false,
    },
    {
      name: "channel",
      description: "Ziel-Channel",
      type: "CHANNEL",
      required: false,
    },
    {
      name: "user_id",
      description: "Ziel-User als Snowflake (DM, in Guilds)",
      type: "STRING",
      required: false,
    },
    {
      name: "channel_id",
      description: "Ziel-Channel als Snowflake / ID",
      type: "STRING",
      required: false,
    },
    {
      name: "message",
      description: "Der Text, den der Bot posten soll",
      type: "STRING",
      required: true,
    },
  ],
  parseSlash(interaction) {
    const message = interaction.options.getString("message") || "";
    const user = interaction.options.getUser("user");
    const channel = interaction.options.getChannel("channel");
    const userId = interaction.options.getString("user_id");
    const channelId = interaction.options.getString("channel_id");
    if (userId) return ["u:" + String(userId), message];
    if (channelId) return ["c:" + String(channelId), message];
    if (user) return ["u:" + String(user.id), message];
    if (channel) return ["c:" + String(channel.id), message];
    return [null, message];
  },
  async run(ctx, args, msg) {
    args = [...args];
    let target = args[0] || null;
    let text = args.slice(1).join(" ");
    // Slash-Form: ["u:<id>", "text"] / ["c:<id>", "text"]
    const tag = String(target || "");
    let kind = null;
    let targetId = null;
    if (/^[uc]:/.test(tag)) {
      kind = tag[0] === "u" ? "user" : "channel";
      targetId = tag.slice(2);
    } else {
      // Prefix-Rohform: `!admin-post <id> <text>` (Alias `!gregg` genauso)
      const m = ID_RE.exec(tag);
      if (m) {
        targetId = m[2];
        // Ambiguity nur über Kontext möglich — versuche Kanal zuerst.
        kind = "channel";
        try {
          const ch = await ctx.client.channels?.fetch(targetId);
          if (ch) kind = "channel";
          else kind = "user";
        } catch {
          kind = "user";
        }
      } else {
        await msg.reply(usageReply(cmd, ctx.config));
        return;
      }
    }
    if (!text) {
      text = args.slice(1).join(" ");
      if (!text) {
        await msg.reply(usageReply(cmd, ctx.config));
        return;
      }
    }

    let sent = false;
    if (kind === "channel") {
      try {
        const ch = await ctx.client.channels.fetch(targetId);
        if (!ch || !ch.isTextBased()) {
          await msg.reply(`\`${targetId}\` ist kein Textkanal, den ich sehe.`);
          return;
        }
        await ch.send(text);
        sent = true;
      } catch (e) {
        await msg.reply(`Kanal \`${targetId}\` nicht erreichbar: ${e?.message || e}`);
        return;
      }
    } else {
      try {
        const user = await ctx.client.users.fetch(targetId);
        await user.send(text);
        sent = true;
      } catch (e) {
        await msg.reply(`DM an \`${targetId}\` fehlgeschlagen: ${e?.message || e}`);
        return;
      }
    }
    if (sent) {
      await msg.reply(
        `✅ Nachricht gepostet${
          kind === "user" ? " als DM an `" + targetId + "`" : " in Kanal `" + targetId + "`"
        }.`
      );
    }
  },
};

module.exports = cmd;

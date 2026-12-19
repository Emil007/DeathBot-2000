// Der neue deathpool-JAHR-Kanal übernimmt Kategorie und Rechte des alten.
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const os = require("os");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "deathbot-test-chan-"));
Object.assign(process.env, { TOKEN: "x", ADMIN_ID: "1", DISCORD_GUILD_ID: "g", DATA_DIR: tmp });
const db = require("../src/db");
const { createNextSeasonChannel } = require("../src/jobs/year-rollover");

let config;
before(() => {
  config = { ...require("../src/config").loadConfig(), channelLog: "" };
  db.openDb(config);
  db.upsertPlayer({ displayName: "Anna", discordUserId: "42" });
});
after(() => {
  db.closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("new season channel copies parent and role overwrites from the old channel", async () => {
  const old = {
    id: "old",
    parentId: "cat-games",
    permissionOverwrites: {
      cache: new Map([
        ["g", { id: "g", type: 0, deny: ["ViewChannel"] }], // @everyone gesperrt
        ["botrole", { id: "botrole", type: 0, allow: ["ViewChannel", "SendMessages"] }],
        ["42", { id: "42", type: 1, allow: ["ViewChannel"] }], // alter Spieler-Eintrag
      ]),
    },
  };
  let created = null;
  const guild = {
    id: "g",
    available: true,
    channels: {
      fetch: async (id) => (id ? (id === "old" ? old : null) : new Map()),
      create: async (opts) => {
        created = opts;
        return { id: "new", ...opts };
      },
    },
  };
  const client = { guilds: { fetch: async () => guild } };
  const ch = await createNextSeasonChannel(client, config, 2099, { templateChannelId: "old" });
  assert.strictEqual(ch.id, "new");
  assert.strictEqual(created.parent, "cat-games");
  const ids = created.permissionOverwrites.map((o) => o.id);
  assert.deepStrictEqual(ids.sort(), ["42", "botrole", "g"]);
  assert.deepStrictEqual(created.permissionOverwrites.find((o) => o.id === "g").deny, ["ViewChannel"]);
  assert.deepStrictEqual(created.permissionOverwrites.find((o) => o.id === "42").allow, ["ViewChannel", "SendMessages"]);
});

test("without a template the channel is created as before", async () => {
  let created = null;
  const guild = {
    id: "g",
    available: true,
    channels: { fetch: async () => new Map(), create: async (o) => ((created = o), { id: "n2", ...o }) },
  };
  await createNextSeasonChannel({ guilds: { fetch: async () => guild } }, config, 2098, {});
  assert.strictEqual(created.parent, undefined);
  assert.deepStrictEqual(created.permissionOverwrites.map((o) => o.id), ["42"]);
});

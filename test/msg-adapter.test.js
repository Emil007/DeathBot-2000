const { test } = require("node:test");
const assert = require("node:assert");
const { fromInteraction } = require("../src/discord/msg-adapter");

test("slash adapter exposes guildId so guild commands are not treated as DMs", () => {
  const msg = fromInteraction({ user: { id: "1" }, guild: { id: "g" }, guildId: "g", channel: {}, channelId: "c" });
  assert.strictEqual(msg.guildId, "g");
  assert.strictEqual(msg.channelId, "c");
});

test("slash adapter in a DM has no guildId", () => {
  const msg = fromInteraction({ user: { id: "1" }, guild: null, guildId: null, channel: {} });
  assert.strictEqual(msg.guildId, null);
});

const { test } = require("node:test");
const assert = require("node:assert");
const { exclusive } = require("../src/jobs/exclusive");

test("exclusive runs jobs strictly one after another, even after a failure", async () => {
  const log = [];
  const slow = (name, ms, fail) =>
    exclusive(async () => {
      log.push(`start ${name}`);
      await new Promise((r) => setTimeout(r, ms));
      log.push(`end ${name}`);
      if (fail) throw new Error(name);
    });
  const a = slow("poll", 30);
  const b = slow("restore", 5, true);
  const c = slow("rollover", 1);
  await a;
  await assert.rejects(b);
  await c;
  assert.deepStrictEqual(log, ["start poll", "end poll", "start restore", "end restore", "start rollover", "end rollover"]);
});

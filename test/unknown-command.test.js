const { test } = require("node:test");
const assert = require("node:assert");
const { suggestCommands } = require("../src/discord/usage");
const { loadCommands } = require("../src/discord/commands");

const commands = loadCommands();
const strict = (q) => suggestCommands(q, commands, { strict: true });

test("server (strict): only real typos of real commands get an answer", () => {
  assert.deepStrictEqual(strict("scroes"), ["scores"]);
  assert.deepStrictEqual(strict("lsite"), ["liste"]);
  for (const noise of ["lol", "haha", "ok", "xyz", "!!"]) assert.deepStrictEqual(strict(noise), [], noise);
});

test("DM (lenient) still helps with loose guesses", () => {
  assert.ok(suggestCommands("lsite", commands).includes("liste"));
});

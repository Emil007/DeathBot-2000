const { test } = require("node:test");
const assert = require("node:assert");
const { normalizePrefixArgs } = require("../src/discord/prefix-args");
const { loadCommands } = require("../src/discord/commands");

const cmds = loadCommands();
const norm = (name, text) => normalizePrefixArgs(cmds.get(name), text.split(" "));

test("plain prefix arguments stay untouched", () => {
  assert.deepStrictEqual(norm("kill", "Ozzy Osbourne"), ["Ozzy", "Osbourne"]);
  assert.deepStrictEqual(norm("aka", "list Ozzy"), ["list", "Ozzy"]);
});

test("slash syntax in prefix commands is translated via parseSlash", () => {
  assert.deepStrictEqual(norm("kill", "name:Ozzy Osbourne"), ["Ozzy", "Osbourne"]);
  assert.deepStrictEqual(norm("kill", "name:Ozzy Osbourne datum:2026-12-31"), ["Ozzy", "Osbourne", "datum:2026-12-31"]);
  assert.deepStrictEqual(norm("karte-zurueck", "name:Lucas Ivkovic"), ["Lucas Ivkovic"]);
  assert.deepStrictEqual(norm("aka", "name:Ozzy Osbourne alias:Prince of Darkness"), ["Ozzy Osbourne", "Prince", "of", "Darkness"]);
  assert.deepStrictEqual(norm("aka", "list name:Ozzy"), ["list", "Ozzy"]);
});

test("free words before the first option fill the name", () => {
  assert.deepStrictEqual(norm("alter", "Emily Larson alter:53"), ["53", "Emily Larson"]);
});

test("unknown keys or ambiguous subcommands change nothing", () => {
  assert.deepStrictEqual(norm("kill", "Note: Ozzy"), ["Note:", "Ozzy"]);
  assert.deepStrictEqual(norm("blacklist", "name:X pattern:Y"), ["name:X", "pattern:Y"]);
});

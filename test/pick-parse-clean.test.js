const { test } = require("node:test");
const assert = require("node:assert");
const { parsePickList } = require("../src/discord/pick-parse");

test("pasted lists: bullets, numbering, commas, Wikipedia rows, other scripts", () => {
  const text = [
    "1. Dolly Parton",
    "• Robert Downey, Jr.",
    "Merkel, Angela",
    "Pelé, 82, Brazilian footballer (Santos).",
    "Владимир Путин",
    "成龙",
    "- Tom Hanks",
    "2) Bill Murray; Cher",
  ].join("\n");
  assert.deepStrictEqual(parsePickList(text).names, [
    "Dolly Parton",
    "Robert Downey, Jr.",
    "Angela Merkel",
    "Pelé",
    "Владимир Путин",
    "成龙",
    "Tom Hanks",
    "Bill Murray",
    "Cher",
  ]);
});

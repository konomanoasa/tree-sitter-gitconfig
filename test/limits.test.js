import assert from "node:assert/strict";
import { test } from "node:test";
import { issues, owners } from "./support/cst.js";
import { parse } from "./support/parser.js";

test("gitconfig: ten thousand successive sections and assignments parse without issues", () => {
  const sectionCount = 10_000;
  const source = "[x]\na=1\n".repeat(sectionCount);
  assert.deepEqual(issues(parse(source)), []);
});

const largeInputCounts = {
  valueCharacters: 200_000,
  trailingSpaces: 200_000,
  continuations: 10_000,
  invalidQuotes: 10_000,
};
const largeInputCases = [
  ["long value", `[x]\na=${"a".repeat(largeInputCounts.valueCharacters)}`, 0],
  [
    "long trailing whitespace",
    `[x]\na=b${" ".repeat(largeInputCounts.trailingSpaces)}`,
    0,
  ],
  [
    "many continuations",
    `[x]\na=${"a\\\n".repeat(largeInputCounts.continuations)}end`,
    0,
  ],
  [
    "many invalid quotes",
    '[x]\na="b\n'.repeat(largeInputCounts.invalidQuotes),
    largeInputCounts.invalidQuotes,
  ],
];
for (const [name, source, expectedIssues] of largeInputCases) {
  test(`gitconfig: large input: ${name}`, () =>
    assert.equal(issues(parse(source)).length, expectedIssues));
}

test("gitconfig: a long invalid name run forms one issue with its full range", () => {
  const invalidNameBytes = 10_000;
  const prefix = "[x]\n";
  const startByte = Buffer.byteLength(prefix);
  const tree = parse(`${prefix}${"_".repeat(invalidNameBytes)}=1`);
  assert.deepEqual(issues(tree), [
    [
      "invalid_syntax",
      "invalid_name_character",
      startByte,
      startByte + invalidNameBytes,
    ],
  ]);
  assert.deepEqual(owners(tree), ["variable_name"]);
});

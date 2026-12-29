import assert from "node:assert/strict";
import { test } from "node:test";
import { issues, owners } from "./support/cst.js";
import { createParser, parse } from "./support/parser.js";

for (const [name, prefix, suffix, owner] of [
  ["section name", "[a", "b]", "section_name"],
  ["variable name", "[x] a", "b=1", "variable_name"],
  ["subsection", '[x "a', 'b"]', "subsection"],
  ["value", "[x] a=b", "c", "value"],
  ["quoted value", '[x] a="b', 'c"', "quoted_value"],
  ["comment", "# a", "b", "comment"],
  ["after value escape", "[x] a=\\", "b", "value"],
  ["after subsection escape", '[x "a\\', 'b"]', "subsection"],
  ["header tail", '[x "a"', "]", "section_header"],
]) {
  test(`gitconfig: invalid UTF-8 runs in ${name}`, () => {
    const invalidBytes = Buffer.from([255, 254, 128]);
    const source = Buffer.concat([
      Buffer.from(prefix),
      invalidBytes,
      Buffer.from(suffix),
    ]);
    const tree = parse(source);
    assert.deepEqual(issues(tree), [
      [
        "invalid_syntax",
        "invalid_encoding",
        Buffer.byteLength(prefix),
        Buffer.byteLength(prefix) + invalidBytes.length,
      ],
    ]);
    assert.deepEqual(owners(tree), [owner]);
  });
}

test("gitconfig: invalid UTF-8 sequence reports the failed range", () => {
  const source = Buffer.from([91, 120, 93, 32, 97, 61, 0xc3, 0x28]);
  assert.deepEqual(issues(parse(source)), [
    ["invalid_syntax", "invalid_encoding", 6, 7],
  ]);
});

function terminals(node) {
  return node.childCount
    ? node.children.flatMap(terminals)
    : [[node.type, node.startIndex, node.endIndex]];
}

for (const { name, source, expected } of [
  {
    name: "one comment body",
    source: "#a日本😀éz\n",
    expected: [
      ["comment_marker", 0, 1],
      ["comment_text", 1, 8],
      ["line_ending", 8, 9],
    ],
  },
  {
    name: "a section name and legacy subsection",
    source: "[a😀.b😀\ud83d\ud83d]",
    expected: [
      ["section_open", 0, 1],
      ["name_text", 1, 2],
      ["invalid_name_character", 2, 4],
      ["subsection_separator", 4, 5],
      ["subsection_text", 5, 6],
      ["invalid_name_character", 6, 8],
      ["invalid_encoding", 8, 10],
      ["section_close", 10, 11],
    ],
  },
  {
    name: "a quoted subsection and header content",
    source: '[x "a😀\\😀"😀\ud83d]',
    expected: [
      ["section_open", 0, 1],
      ["name_text", 1, 2],
      ["quote_open", 3, 4],
      ["subsection_text", 4, 7],
      ["escape", 7, 10],
      ["quote_close", 10, 11],
      ["unexpected_header_content", 11, 13],
      ["invalid_encoding", 13, 14],
      ["section_close", 14, 15],
    ],
  },
  {
    name: "a variable name and value",
    source: "a😀\ud83d=b😀 😀 #",
    expected: [
      ["name_text", 0, 1],
      ["invalid_name_character", 1, 3],
      ["invalid_encoding", 3, 4],
      ["assignment_operator", 4, 5],
      ["value_text", 5, 11],
      ["comment_marker", 12, 13],
    ],
  },
  {
    name: "a quoted value and escaped character",
    source: 'a="b😀"\\😀 \ud83d\ud83d',
    expected: [
      ["name_text", 0, 1],
      ["assignment_operator", 1, 2],
      ["quote_open", 2, 3],
      ["value_text", 3, 6],
      ["quote_close", 6, 7],
      ["invalid_escape", 7, 10],
      ["value_text", 10, 11],
      ["invalid_encoding", 11, 13],
    ],
  },
]) {
  for (const bufferSize of [2, 3]) {
    test(`gitconfig: UTF-16 input with bufferSize ${bufferSize} preserves ${name}`, () => {
      const parser = createParser();
      const { rootNode } = parser.parse(source, null, { bufferSize });
      assert.equal(rootNode.hasError, false);
      assert.deepEqual(terminals(rootNode), expected);
    });
  }
}

test("gitconfig: invalid whitespace cannot absorb a header decoding failure", () => {
  const source = Buffer.from([91, 120, 32, 34, 97, 34, 32, 255, 32, 93]);
  const nodes = parse(source);
  assert.deepEqual(issues(nodes), [
    ["invalid_syntax", "unexpected_header_content", 6, 7],
    ["invalid_syntax", "invalid_encoding", 7, 8],
    ["invalid_syntax", "unexpected_header_content", 8, 9],
  ]);
  assert.deepEqual(owners(nodes), [
    "section_header",
    "section_header",
    "section_header",
  ]);
  for (const node of nodes.filter(({ kind }) => kind === "syntax_issue"))
    assert.equal(node.field, "issue");
});

test("gitconfig: invalid encoding before continuation preserves value text ranges", () => {
  const source = Buffer.from([
    91, 120, 93, 32, 97, 61, 255, 92, 10, 32, 32, 99,
  ]);
  const nodes = parse(source);
  assert.deepEqual(issues(nodes), [
    ["invalid_syntax", "invalid_encoding", 6, 7],
  ]);
  assert.deepEqual(
    nodes
      .filter(({ kind }) => kind === "value_text")
      .map(({ start, end }) => [
        start,
        end,
        source.subarray(start, end).toString(),
      ]),
    [[9, 12, "  c"]],
  );
});

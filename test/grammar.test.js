import assert from "node:assert/strict";
import { test } from "node:test";
import { issues } from "./support/cst.js";
import {
  applyEdits,
  assertIncrementalEqualsFresh,
  parse,
} from "./support/parser.js";

const trailingCrCases = [
  {
    name: "section name",
    source: "[a\r",
    expected: [["incomplete_syntax", "missing_section_close", 3, 3]],
    completed: [["invalid_syntax", "missing_section_close", 2, 2]],
  },
  {
    name: "legacy subsection name",
    source: "[a.b\r",
    expected: [["incomplete_syntax", "missing_section_close", 5, 5]],
    completed: [["invalid_syntax", "missing_section_close", 4, 4]],
  },
  {
    name: "variable name",
    source: "[a]\nx\r",
    expected: [["incomplete_syntax", "invalid_name_character", 5, 6]],
    completed: [],
  },
  {
    name: "value without an assignment operator after a space",
    source: "[a]\nx \r",
    expected: [["incomplete_syntax", "missing_assignment_operator", 6, 6]],
    completed: [],
  },
  {
    name: "value without an assignment operator after a tab",
    source: "[a]\nx\t\r",
    expected: [["incomplete_syntax", "missing_assignment_operator", 6, 6]],
    completed: [],
  },
  {
    name: "value without an assignment operator before any section",
    source: "x \r",
    expected: [["incomplete_syntax", "missing_assignment_operator", 2, 2]],
    completed: [],
  },
  {
    name: "value without an assignment operator on the header line",
    source: "[a] x \r",
    expected: [["incomplete_syntax", "missing_assignment_operator", 6, 6]],
    completed: [],
  },
  {
    name: "unquoted value continuation",
    source: "[a]\nx=x\\\r",
    expected: [["incomplete_syntax", "incomplete_escape", 7, 9]],
    completed: [],
  },
  {
    name: "quoted value continuation",
    source: '[a]\nx="x\\\r',
    expected: [
      ["incomplete_syntax", "incomplete_escape", 8, 10],
      ["incomplete_syntax", "missing_quote_close", 10, 10],
    ],
    completed: [["incomplete_syntax", "missing_quote_close", 11, 11]],
  },
  {
    name: "header tail",
    source: '[a "b"\r',
    expected: [
      ["incomplete_syntax", "unexpected_header_content", 6, 7],
      ["incomplete_syntax", "missing_section_close", 7, 7],
    ],
    completed: [["invalid_syntax", "missing_section_close", 6, 6]],
  },
  {
    name: "name violation before the final CR",
    source: "[a@\r",
    expected: [
      ["invalid_syntax", "invalid_name_character", 2, 3],
      ["incomplete_syntax", "missing_section_close", 4, 4],
    ],
    completed: [
      ["invalid_syntax", "invalid_name_character", 2, 3],
      ["invalid_syntax", "missing_section_close", 3, 3],
    ],
  },
  {
    name: "header whitespace before the final CR",
    source: "[a \r",
    expected: [["incomplete_syntax", "missing_section_close", 4, 4]],
    completed: [
      ["invalid_syntax", "unexpected_header_content", 2, 3],
      ["invalid_syntax", "missing_section_close", 3, 3],
    ],
  },
  {
    name: "whitespace after the opening bracket",
    source: "[ \r",
    expected: [["incomplete_syntax", "missing_section_close", 3, 3]],
    completed: [
      ["invalid_syntax", "unexpected_header_content", 1, 2],
      ["invalid_syntax", "missing_section_name", 2, 2],
      ["invalid_syntax", "missing_section_close", 2, 2],
    ],
  },
  {
    name: "CR-only line before any section",
    source: "\r",
    expected: [],
    completed: [],
  },
];
for (const { name, source, expected, completed } of trailingCrCases) {
  test(`gitconfig: EOF CR can become CRLF in ${name}`, () => {
    const original = parse(source);
    assert.deepEqual(issues(original), expected);
    const edits = [
      { byte: Buffer.byteLength(source), deleteBytes: 0, insert: "\n" },
    ];
    const incremental = parse(source, edits);
    assert.deepEqual(issues(incremental), completed);
    assert.deepEqual(incremental, parse(`${source}\n`));
    edits.push({ byte: Buffer.byteLength(source), deleteBytes: 1, insert: "" });
    assert.deepEqual(parse(source, edits), original);
  });
}

test("gitconfig: a missing assignment stays invalid when LF cannot remove the whole value", () => {
  for (const source of [
    "[a]\nx y\r",
    "[a]\nx \r\r",
    "[a]\nx \rz",
    "[a]\nx \r ",
    "[a]\nx \r#",
  ]) {
    const expected = [["invalid_syntax", "missing_assignment_operator", 6, 6]];
    assert.deepEqual(issues(parse(source)), expected, JSON.stringify(source));
    const edits = [
      { byte: Buffer.byteLength(source), deleteBytes: 0, insert: "\n" },
    ];
    const incremental = parse(source, edits);
    assert.deepEqual(issues(incremental), expected, JSON.stringify(source));
    assert.deepEqual(incremental, parse(`${source}\n`));
  }
});

test("gitconfig: a normal name character splits and rejoins an invalid run", () => {
  const source = "[co@@re]";
  const edits = [{ byte: 4, deleteBytes: 0, insert: "a" }];
  const split = parse(source, edits);
  assert.deepEqual(issues(split), [
    ["invalid_syntax", "invalid_name_character", 3, 4],
    ["invalid_syntax", "invalid_name_character", 5, 6],
  ]);
  assert.deepEqual(split, parse("[co@a@re]"));
  edits.push({ byte: 4, deleteBytes: 1, insert: "" });
  const joined = parse(source, edits);
  assert.deepEqual(issues(joined), [
    ["invalid_syntax", "invalid_name_character", 3, 5],
  ]);
  assert.deepEqual(joined, parse(source));
});

for (const { name, source, edits, expected } of [
  {
    name: "insert content before continuation",
    source: "[x] a=\\\n  c",
    edits: [{ byte: 6, deleteBytes: 0, insert: "b" }],
    expected: [
      [6, 7],
      [9, 12],
    ],
  },
  {
    name: "remove content before continuation",
    source: "[x] a=b\\\n  c",
    edits: [{ byte: 6, deleteBytes: 1, insert: "" }],
    expected: [[10, 11]],
  },
  {
    name: "fill empty quotes before continuation",
    source: '[x] a=""\\\n  c',
    edits: [{ byte: 7, deleteBytes: 0, insert: " " }],
    expected: [
      [7, 8],
      [11, 14],
    ],
  },
  {
    name: "empty quotes before continuation",
    source: '[x] a="b"\\\n  c',
    edits: [{ byte: 7, deleteBytes: 1, insert: "" }],
    expected: [[12, 13]],
  },
  {
    name: "remove escaped content before continuation",
    source: "[x] a=\\t\\\n  c",
    edits: [{ byte: 6, deleteBytes: 2, insert: "" }],
    expected: [[10, 11]],
  },
]) {
  test(`gitconfig: ${name} reclassifies value whitespace`, () => {
    const nodes = assertIncrementalEqualsFresh(
      source,
      edits,
      applyEdits(source, edits),
    );
    assert.deepEqual(
      nodes
        .filter(({ kind }) => kind === "value_text")
        .map(({ start, end }) => [start, end]),
      expected,
    );
  });
}

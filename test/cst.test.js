import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import language from "@konomanoasa/tree-sitter-gitconfig";
import Parser from "tree-sitter";
import { root } from "../scripts/tree-sitter.js";
import nodeTypes from "../src/node-types.json" with { type: "json" };
import { issues, owners, parseCst } from "./support/cst.js";
import { parse } from "./support/parser.js";

function leaves(source, nodes) {
  const bytes = Buffer.from(source);
  const parents = new Set(nodes.map(({ parent }) => parent));
  return nodes.flatMap((node, index) =>
    parents.has(index)
      ? []
      : [[node.kind, bytes.subarray(node.start, node.end).toString()]],
  );
}

function parseCorpus(text) {
  const sections = text.split("==================\n");
  assert.equal(sections.shift(), "", "corpus must begin with a header");
  assert.equal(sections.length % 2, 0, "corpus headers must be paired");
  const cases = [];
  for (let index = 0; index < sections.length; index += 2) {
    const [name, ...attributes] = sections[index].trimEnd().split("\n");
    assert.ok(name, "corpus case must have a name");
    for (const attribute of attributes) {
      assert.ok(
        attribute === ":cst" || attribute === ":error",
        `unsupported corpus attribute: ${attribute}`,
      );
    }
    const body = sections[index + 1];
    const end = body.lastIndexOf("\n---\n");
    assert.notEqual(end, -1, `${name}: missing output separator`);
    const input = body.slice(0, end);
    const source = input.endsWith("\r") ? input.slice(0, -1) : input;
    cases.push({ name, source });
  }
  return cases;
}

const corpusDirectory = join(root, "test/corpus");
for (const file of readdirSync(corpusDirectory).sort()) {
  assert.ok(file.endsWith(".txt"), `unexpected corpus entry: ${file}`);
  const entries = parseCorpus(
    readFileSync(join(corpusDirectory, file), "utf8"),
  );
  for (const { name, source } of entries) {
    test(`gitconfig: corpus source coverage issue structure and fresh determinism: ${file}: ${name}`, () => {
      const tree = parse(source);
      if (issues(tree).length === 0) {
        const bytes = Buffer.from(source);
        const parents = new Set(tree.map(({ parent }) => parent));
        const terminal = tree.filter((_, index) => !parents.has(index));
        let end = source.startsWith("\uFEFF") ? 3 : 0;
        for (const node of terminal) {
          assert.ok(node.start >= end);
          assert.match(
            bytes.subarray(end, node.start).toString(),
            /^[ \t\r]*$/,
          );
          end = node.end;
        }
        assert.match(bytes.subarray(end).toString(), /^[ \t\r]*$/);
      }
      for (const node of tree.filter(({ kind }) => kind === "syntax_issue")) {
        assert.equal(node.field, "issue");
      }
      assert.deepEqual(parse(source), tree);
    });
  }
}

test("gitconfig: corpus inputs retain BOM NUL whitespace and line endings", () => {
  const text = [
    "==================\nEmpty\n==================\n\n---\n(document)\n\n",
    "==================\nLayout\n:cst\n==================\n",
    "\uFEFF \t\v\f\r\n---\na text\n\n\n---\nignored output\n\n",
    "==================\nNUL\n:cst\n==================\n",
    "\0=\0\n---\nignored output\n\n",
    "==================\nFinal CR\n:cst\n==================\n",
    "a text\r\r\n---\nignored output\n",
  ].join("");
  assert.deepEqual(parseCorpus(text), [
    { name: "Empty", source: "" },
    { name: "Layout", source: "\uFEFF \t\v\f\r\n---\na text\n\n" },
    { name: "NUL", source: "\0=\0" },
    { name: "Final CR", source: "a text\r" },
  ]);
});

test("gitconfig: corpus input reader rejects unsupported conditions and framing", () => {
  for (const text of [
    "not a corpus file",
    "==================\nUnclosed header\n",
    "==================\nSkipped\n:skip\n==================\na text\n---\n",
    "==================\nNo separator\n==================\na text\n",
  ]) {
    assert.throws(() => parseCorpus(text), { code: "ERR_ASSERTION" }, text);
  }
});

test("gitconfig: public issue nodes have one outcome and one reason leaf", () => {
  const issue = nodeTypes.find(({ type }) => type === "syntax_issue");
  assert.ok(issue);
  assert.ok(issue.children);
  assert.equal(issue.children.required, true);
  assert.equal(issue.children.multiple, false);
  assert.deepEqual(
    issue.children.types.map(({ type }) => type),
    ["incomplete_syntax", "invalid_syntax"],
  );
  for (const { type } of issue.children.types) {
    const outcome = nodeTypes.find((node) => node.type === type);
    assert.ok(outcome, type);
    assert.ok(outcome.children, type);
    assert.equal(outcome.children.required, true);
    assert.equal(outcome.children.multiple, false);
    for (const child of outcome.children.types) {
      const reason = nodeTypes.find((node) => node.type === child.type);
      assert.ok(reason, child.type);
      assert.equal(reason.children, undefined);
    }
  }
});

test("gitconfig: ten thousand successive sections and assignments parse without issues", () => {
  const sectionCount = 10_000;
  const source = "[x]\na=1\n".repeat(sectionCount);
  assert.deepEqual(issues(parse(source)), []);
});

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

test("gitconfig: CST helpers preserve fields, hierarchy and UTF-8 ranges across CRLF", () => {
  const source = " [core]\r\nname=日本";
  const text = [
    "0:0  - 1:11   document",
    "0:0  - 1:11     section",
    "0:1  - 0:7        header: section_header",
    "0:1  - 0:2          opening: section_open `[`",
    "0:2  - 0:6          name: section_name",
    "0:2  - 0:6            name_text `core`",
    "0:6  - 0:7          closing: section_close `]`",
    "0:7  - 1:0        line_ending",
    "0:7  - 0:9          `\\r\\n`",
    "1:0  - 1:11       variable",
    "1:0  - 1:4          name: variable_name",
    "1:0  - 1:4            name_text `name`",
    "1:4  - 1:5          operator: assignment_operator `=`",
    "1:5  - 1:11         value: value",
    "1:5  - 1:11           value_text `日本`",
  ].join("\n");
  const nodes = parseCst(text, source);
  assert.deepEqual(nodes, [
    { kind: "document", field: null, start: 0, end: 20, parent: null },
    { kind: "section", field: null, start: 0, end: 20, parent: 0 },
    { kind: "section_header", field: "header", start: 1, end: 7, parent: 1 },
    { kind: "section_open", field: "opening", start: 1, end: 2, parent: 2 },
    { kind: "section_name", field: "name", start: 2, end: 6, parent: 2 },
    { kind: "name_text", field: null, start: 2, end: 6, parent: 4 },
    { kind: "section_close", field: "closing", start: 6, end: 7, parent: 2 },
    { kind: "line_ending", field: null, start: 7, end: 9, parent: 1 },
    { kind: "variable", field: null, start: 9, end: 20, parent: 1 },
    { kind: "variable_name", field: "name", start: 9, end: 13, parent: 8 },
    { kind: "name_text", field: null, start: 9, end: 13, parent: 9 },
    {
      kind: "assignment_operator",
      field: "operator",
      start: 13,
      end: 14,
      parent: 8,
    },
    { kind: "value", field: "value", start: 14, end: 20, parent: 8 },
    { kind: "value_text", field: null, start: 14, end: 20, parent: 12 },
  ]);
  assert.deepEqual(leaves(source, nodes), [
    ["section_open", "["],
    ["name_text", "core"],
    ["section_close", "]"],
    ["line_ending", "\r\n"],
    ["name_text", "name"],
    ["assignment_operator", "="],
    ["value_text", "日本"],
  ]);
});

test("gitconfig: CST helpers reject truncated roots and native recovery nodes", () => {
  assert.throws(() => parseCst("0:0 - 0:1   document", "é"));
  for (const kind of ["ERROR", "MISSING"]) {
    const text = `0:0 - 0:1   document\n0:0 - 0:1     ${kind}`;
    assert.throws(() => parseCst(text, "a"));
  }
});

for (const { name, source, expected } of [
  {
    name: "one quoted value with an invalid escape",
    source: 'a="b\\q"',
    expected: { value: null, quoted: [4, 6] },
  },
  {
    name: "one unclosed quoted value",
    source: 'a="b',
    expected: { value: null, quoted: [4, 4] },
  },
  {
    name: "a value issue after a quoted value with its own issue",
    source: 'a="\\q"\\w',
    expected: { value: [6, 8], quoted: [3, 5] },
  },
  {
    name: "a value issue before a quoted value without issues",
    source: 'a=\\q"b"',
    expected: { value: [2, 4], quoted: null },
  },
]) {
  test(`gitconfig: the issue field finds only the direct child in ${name}`, () => {
    const parser = new Parser();
    parser.setLanguage(language);
    const [value] = parser.parse(source).rootNode.descendantsOfType("value");
    const [quoted] = value.descendantsOfType("quoted_value");
    const issueRange = (node) => {
      const child = node.childForFieldName("issue");
      return child && [child.startIndex, child.endIndex];
    };
    assert.deepEqual(
      { value: issueRange(value), quoted: issueRange(quoted) },
      expected,
    );
  });
}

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
      const parser = new Parser();
      parser.setLanguage(language);
      const { rootNode } = parser.parse(source, null, { bufferSize });
      assert.equal(rootNode.hasError, false);
      assert.deepEqual(terminals(rootNode), expected);
    });
  }
}

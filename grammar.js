const missingKinds = (name) => [
  [`missing_${name}`, "invalid_syntax", `missing_${name}`],
  [`incomplete_${name}`, "incomplete_syntax", `missing_${name}`],
];
const issueKinds = [
  ["invalid_encoding", "invalid_syntax", "invalid_encoding"],
  ["invalid_name_character", "invalid_syntax", "invalid_name_character"],
  ["incomplete_name_character", "incomplete_syntax", "invalid_name_character"],
  ["invalid_escape", "invalid_syntax", "invalid_escape"],
  ["ended_escape", "invalid_syntax", "incomplete_escape"],
  ["incomplete_escape", "incomplete_syntax", "incomplete_escape"],
  ...["section_name", "section_close", "quote_close"].flatMap(missingKinds),
  ["missing_variable_name", "invalid_syntax", "missing_variable_name"],
  [
    "missing_subsection_separator",
    "invalid_syntax",
    "missing_subsection_separator",
  ],
  ["unexpected_header_content", "invalid_syntax", "unexpected_header_content"],
  [
    "incomplete_header_content",
    "incomplete_syntax",
    "unexpected_header_content",
  ],
  ...missingKinds("assignment_operator"),
];
const issueRules = Object.fromEntries(
  issueKinds.flatMap(([token, outcome, reason]) => [
    [`_${token}_outcome`, ($) => alias($[`_${token}`], $[reason])],
    [`_${token}_issue`, ($) => alias($[`_${token}_outcome`], $[outcome])],
  ]),
);
const issue = ($, name) =>
  field("issue", alias($[`_${name}_issue`], $.syntax_issue));
const issues = ($, ...names) => names.map((name) => issue($, name));
const missing = ($, name) =>
  choice(issue($, `missing_${name}`), issue($, `incomplete_${name}`));
const nameContent = ($, text) =>
  repeat1(
    choice(
      text,
      ...issues(
        $,
        "invalid_name_character",
        "incomplete_name_character",
        "invalid_encoding",
      ),
    ),
  );
const valueText = ($) => [
  $.value_text,
  $.escape,
  $.line_continuation,
  $._escape_prefix,
];
const valueIssues = ($) =>
  issues($, "invalid_encoding", "invalid_escape", "incomplete_escape");
export default grammar({
  name: "gitconfig",
  externals: ($) => [
    $._line_start,
    $._section_start,
    $._blank_start,
    $._variable_start,
    $._comment_start,
    $._comment_end,
    $._layout,
    $._eof,
    $.line_ending,
    $.section_open,
    $.section_close,
    $.name_text,
    $.subsection_text,
    $.value_text,
    $.quote_open,
    $.quote_close,
    $.assignment_operator,
    $.comment_marker,
    $.comment_text,
    $.escape,
    $.line_continuation,
    $._escape_prefix,
    $._header_tail_start,
    $._header_separator,
    $.subsection_separator,
    ...issueKinds.map(([name]) => $[`_${name}`]),
    $._error_sentinel,
  ],
  extras: ($) => [$._line_start, $._layout, $._unmatchable],
  rules: {
    document: ($) =>
      repeat(choice($.section, $.blank_line, $.comment, $.variable)),
    section: ($) =>
      prec.right(
        seq(
          $._section_start,
          field("header", $.section_header),
          repeat(
            choice(
              $.variable,
              $.blank_line,
              $.comment,
              $.line_ending,
              $._header_separator,
              $._eof,
            ),
          ),
        ),
      ),
    section_header: ($) =>
      seq(
        field("opening", $.section_open),
        repeat(
          choice(
            ...issues(
              $,
              "unexpected_header_content",
              "incomplete_header_content",
            ),
          ),
        ),
        optional(
          choice(field("name", $.section_name), missing($, "section_name")),
        ),
        optional(
          seq(
            optional(issue($, "missing_subsection_separator")),
            field("subsection", $.subsection),
          ),
        ),
        $._header_tail,
      ),
    _header_tail: ($) =>
      seq(
        $._header_tail_start,
        repeat(
          choice(
            ...issues(
              $,
              "unexpected_header_content",
              "incomplete_header_content",
              "invalid_encoding",
            ),
          ),
        ),
        choice(field("closing", $.section_close), missing($, "section_close")),
      ),
    section_name: ($) => nameContent($, $.name_text),
    variable_name: ($) => nameContent($, $.name_text),
    subsection: ($) =>
      choice(
        seq(
          $.subsection_separator,
          optional(nameContent($, $.subsection_text)),
        ),
        seq(
          field("opening", $.quote_open),
          repeat(
            choice(
              $.subsection_text,
              $.escape,
              ...issues(
                $,
                "invalid_encoding",
                "ended_escape",
                "incomplete_escape",
              ),
              $._escape_prefix,
            ),
          ),
          choice(field("closing", $.quote_close), missing($, "quote_close")),
        ),
      ),
    variable: ($) =>
      seq(
        $._variable_start,
        choice(
          field("name", $.variable_name),
          issue($, "missing_variable_name"),
        ),
        optional(
          seq(
            choice(
              field("operator", $.assignment_operator),
              missing($, "assignment_operator"),
            ),
            optional(field("value", $.value)),
          ),
        ),
        optional($.comment),
        choice($.line_ending, $._eof),
      ),
    value: ($) =>
      choice(
        seq($._value_parts, repeat($._value_issue)),
        repeat1($._value_issue),
      ),
    _value_parts: ($) => repeat1(choice($.quoted_value, ...valueText($))),
    _value_issue: ($) =>
      seq(choice(...valueIssues($)), optional($._value_parts)),
    quoted_value: ($) =>
      seq(
        field("opening", $.quote_open),
        repeat(choice(...valueText($), ...valueIssues($))),
        choice(field("closing", $.quote_close), missing($, "quote_close")),
      ),
    comment: ($) =>
      seq(
        $._comment_start,
        $.comment_marker,
        repeat(choice($.comment_text, issue($, "invalid_encoding"))),
        choice($.line_ending, $._comment_end),
      ),
    blank_line: ($) => seq($._blank_start, choice($.line_ending, $._eof)),
    _unmatchable: () => token(seq(/[\s\S]/, /[^\s\S]/)),
    ...issueRules,
  },
});

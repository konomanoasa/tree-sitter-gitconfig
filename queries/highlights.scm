[
  (comment_marker)
  (comment_text)
] @comment

[
  (section_open)
  (section_close)
] @punctuation.bracket

(section_name
  (name_text) @type)

(variable_name
  (name_text) @property)

[
  (subsection_text)
  (value_text)
] @string

[
  (quote_open)
  (quote_close)
] @punctuation.delimiter

(assignment_operator) @operator

(escape) @string.escape

(line_continuation) @punctuation.special

(subsection_separator) @punctuation.delimiter

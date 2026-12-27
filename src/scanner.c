#include "tokens.h"
#include "tree_sitter/alloc.h"
#include "tree_sitter/parser.h"
#include <stdint.h>
#include <string.h>

#define NONE UINT32_MAX

enum Mode {
  START,
  HEADER_NAME,
  HEADER_AFTER_NAME,
  LEGACY_SUBSECTION,
  SUBSECTION,
  HEADER_TAIL,
  AFTER_HEADER,
  VARIABLE_NAME,
  VARIABLE_AFTER_NAME,
  VALUE,
  QUOTED_VALUE,
  VARIABLE_TAIL,
  COMMENT,
  COMMENT_ENDING
};

typedef struct {
  uint32_t position, content_end, line_end, subsection_at;
  uint16_t mode, comment_return;
  uint8_t ready, first, separated, value_started;
} Scanner;

typedef char scanner_fits_inline_state[sizeof(Scanner) == 24 ? 1 : -1];

static bool at_end(const Scanner *s) {
  return s->position == s->content_end;
}

static bool space(const Scanner *s, int32_t c) {
  if (at_end(s)) return false;
  if (c == '\r')
    return s->mode != VARIABLE_NAME && s->mode != VARIABLE_AFTER_NAME;
  return c == ' ' || c == '\t';
}

static bool trailing_cr(const Scanner *s, int32_t c) {
  return c == '\r' &&
    s->position + 1 == s->content_end &&
    s->content_end == s->line_end;
}

static bool comment(int32_t c) {
  return c == '#' || c == ';';
}

static bool ended(const Scanner *s, int32_t c) {
  return at_end(s) || comment(c);
}

static bool alpha(int32_t c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
}

static bool digit(int32_t c) {
  return c >= '0' && c <= '9';
}

static bool header_delimiter(const Scanner *s, int32_t c) {
  return space(s, c) || comment(c) || c == ']' || c == '"';
}

static bool name_boundary(const Scanner *s, int32_t c) {
  if (at_end(s)) return true;
  if (s->mode == VARIABLE_NAME) return space(s, c) || comment(c) || c == '=';
  return s->position == s->subsection_at || header_delimiter(s, c);
}

static bool name_character(const Scanner *s, int32_t c) {
  if (alpha(c)) return true;
  if (s->mode == VARIABLE_NAME) return !s->first && (digit(c) || c == '-');
  return digit(c) || c == '-' || c == '.';
}

static bool text_boundary(const Scanner *s, int32_t c) {
  if (at_end(s)) return true;
  switch ((enum Mode)s->mode) {
    case HEADER_NAME:
    case LEGACY_SUBSECTION:
    case VARIABLE_NAME:
      return name_boundary(s, c) || trailing_cr(s, c);
    case HEADER_TAIL:
      return comment(c) || c == ']' || trailing_cr(s, c);
    case SUBSECTION:
    case QUOTED_VALUE:
      return c == '"' || c == '\\';
    case VALUE:
      return comment(c) || c == '"' || c == '\\';
    default:
      return false;
  }
}

static enum Token text_token(const Scanner *s, int32_t c) {
  if (c < 0) return INVALID_ENCODING;
  switch ((enum Mode)s->mode) {
    case HEADER_NAME:
    case VARIABLE_NAME:
      return name_character(s, c) ? NAME_TEXT : INVALID_NAME_CHARACTER;
    case LEGACY_SUBSECTION:
      return name_character(s, c) ? SUBSECTION_TEXT : INVALID_NAME_CHARACTER;
    case HEADER_TAIL:
      return UNEXPECTED_HEADER_CONTENT;
    case SUBSECTION:
      return SUBSECTION_TEXT;
    case COMMENT:
      return COMMENT_TEXT;
    default:
      return VALUE_TEXT;
  }
}

static int32_t take_scalar(TSLexer *lexer) {
  int32_t first = lexer->lookahead;
  lexer->advance(lexer, false);
  if (first < 0xd800 || first > 0xdfff) return first;
  int32_t low = lexer->lookahead;
  if (first > 0xdbff || low < 0xdc00 || low > 0xdfff) return -1;
  lexer->advance(lexer, false);
  return 0x10000 + ((first - 0xd800) << 10) + (low - 0xdc00);
}

static void advance(Scanner *s, TSLexer *lexer) {
  take_scalar(lexer);
  s->position++;
}

static void skip_spaces(Scanner *s, TSLexer *lexer) {
  while (space(s, lexer->lookahead)) advance(s, lexer);
}

static bool emit(TSLexer *lexer, const bool *valid, enum Token token) {
  if (!valid[token]) return false;
  lexer->result_symbol = token;
  return true;
}

static enum Token
absent(TSLexer *lexer, enum Token missing, enum Token incomplete) {
  return lexer->eof(lexer) ? incomplete : missing;
}

static bool
take(Scanner *s, TSLexer *lexer, const bool *valid, enum Token token) {
  advance(s, lexer);
  lexer->mark_end(lexer);
  return emit(lexer, valid, token);
}

static bool
extend(Scanner *s, TSLexer *lexer, const bool *valid, enum Token token) {
  for (;;) {
    lexer->mark_end(lexer);
    if (token == VALUE_TEXT && s->mode == VALUE && space(s, lexer->lookahead)) {
      const uint32_t end = s->position;
      skip_spaces(s, lexer);
      if (ended(s, lexer->lookahead)) {
        s->position = end;
        break;
      }
      lexer->mark_end(lexer);
    }
    if (text_boundary(s, lexer->lookahead)) break;
    if (text_token(s, take_scalar(lexer)) != token) break;
    s->position++;
  }
  return emit(lexer, valid, token);
}

static bool text(Scanner *s, TSLexer *lexer, const bool *valid) {
  const enum Token token = text_token(s, take_scalar(lexer));
  s->first = false;
  s->position++;
  return extend(s, lexer, valid, token);
}

static bool layout(Scanner *s, TSLexer *lexer, const bool *valid) {
  skip_spaces(s, lexer);
  lexer->mark_end(lexer);
  return emit(lexer, valid, LAYOUT);
}

static bool start_line(Scanner *s, TSLexer *lexer, const bool *valid) {
  int32_t last = 0;
  lexer->mark_end(lexer);
  while (!lexer->eof(lexer) && lexer->lookahead != '\n') {
    last = lexer->lookahead;
    advance(s, lexer);
  }
  s->content_end = s->line_end = s->position;
  if (!lexer->eof(lexer)) {
    if (last == '\r') s->content_end--;
    s->line_end++;
  }
  s->position = 0;
  s->ready = true;
  return emit(lexer, valid, LINE_START);
}

static bool
finish_line(Scanner *s, TSLexer *lexer, const bool *valid, enum Token token) {
  while (s->position < s->line_end) advance(s, lexer);
  lexer->mark_end(lexer);
  s->position = s->content_end = s->line_end = 0;
  s->ready = false;
  return emit(lexer, valid, token);
}

static bool end_line(Scanner *s, TSLexer *lexer, const bool *valid) {
  if (lexer->eof(lexer)) return emit(lexer, valid, END_OF_FILE);
  const bool ended = finish_line(s, lexer, valid, LINE_ENDING);
  *s = (Scanner){.mode = s->mode};
  return ended;
}

static bool start_comment(Scanner *s, TSLexer *lexer, const bool *valid) {
  s->comment_return = s->mode;
  s->mode = COMMENT;
  return emit(lexer, valid, COMMENT_START);
}

static bool start_entry(Scanner *s, TSLexer *lexer, const bool *valid) {
  if (comment(lexer->lookahead)) return start_comment(s, lexer, valid);
  const bool header = lexer->lookahead == '[';
  s->mode = header ? HEADER_NAME : VARIABLE_NAME;
  s->first = true;
  s->separated = false;
  return emit(lexer, valid, header ? SECTION_START : VARIABLE_START);
}

static bool start_content(Scanner *s, TSLexer *lexer, const bool *valid) {
  if (lexer->eof(lexer)) return false;
  skip_spaces(s, lexer);
  lexer->mark_end(lexer);
  if (!at_end(s)) return start_entry(s, lexer, valid);
  s->mode = VARIABLE_TAIL;
  return emit(lexer, valid, BLANK_START);
}

static uint32_t legacy_separator(Scanner ahead, TSLexer *lexer) {
  skip_spaces(&ahead, lexer);
  const uint32_t start = ahead.position;
  uint32_t separator = NONE;
  while (!at_end(&ahead) && !header_delimiter(&ahead, lexer->lookahead)) {
    const bool dot = lexer->lookahead == '.' && ahead.position > start;
    if (dot && separator == NONE) separator = ahead.position;
    advance(&ahead, lexer);
  }
  skip_spaces(&ahead, lexer);
  return lexer->lookahead == '"' ? NONE : separator;
}

static bool open_header(Scanner *s, TSLexer *lexer, const bool *valid) {
  advance(s, lexer);
  lexer->mark_end(lexer);
  s->subsection_at = legacy_separator(*s, lexer);
  return emit(lexer, valid, SECTION_OPEN);
}

static bool name_piece(Scanner *s, TSLexer *lexer, const bool *valid) {
  if (trailing_cr(s, lexer->lookahead))
    return take(s, lexer, valid, INCOMPLETE_NAME_CHARACTER);
  return text(s, lexer, valid);
}

static bool header_space(Scanner *s, TSLexer *lexer, const bool *valid) {
  Scanner ahead = *s;
  skip_spaces(&ahead, lexer);
  if (lexer->lookahead != '"' && !lexer->eof(lexer)) {
    if (s->first) {
      *s = ahead;
      lexer->mark_end(lexer);
      return emit(lexer, valid, UNEXPECTED_HEADER_CONTENT);
    }
    s->mode = HEADER_TAIL;
    return emit(lexer, valid, HEADER_TAIL_START);
  }
  lexer->mark_end(lexer);
  *s = ahead;
  s->mode = HEADER_AFTER_NAME;
  s->separated = true;
  return emit(lexer, valid, LAYOUT);
}

static bool header_tail(Scanner *s, TSLexer *lexer, const bool *valid) {
  const int32_t c = lexer->lookahead;
  if (ended(s, c)) {
    s->mode = AFTER_HEADER;
    return emit(
      lexer,
      valid,
      absent(lexer, MISSING_SECTION_CLOSE, INCOMPLETE_SECTION_CLOSE)
    );
  }
  if (c == ']') {
    s->mode = AFTER_HEADER;
    return take(s, lexer, valid, SECTION_CLOSE);
  }
  if (trailing_cr(s, c))
    return take(s, lexer, valid, INCOMPLETE_HEADER_CONTENT);
  return text(s, lexer, valid);
}

static bool escape(Scanner *s, TSLexer *lexer, const bool *valid) {
  const bool subsection = s->mode == SUBSECTION;
  advance(s, lexer);
  lexer->mark_end(lexer);
  if (at_end(s) && !subsection && (s->mode == VALUE || !lexer->eof(lexer)))
    return finish_line(s, lexer, valid, LINE_CONTINUATION);
  s->value_started = true;
  if (at_end(s))
    return emit(lexer, valid, absent(lexer, ENDED_ESCAPE, INCOMPLETE_ESCAPE));
  const bool cr = trailing_cr(s, lexer->lookahead);
  const int32_t c = take_scalar(lexer);
  if (c < 0) return emit(lexer, valid, ESCAPE_PREFIX);
  s->position++;
  lexer->mark_end(lexer);
  if (subsection) return emit(lexer, valid, ESCAPE);
  if (cr) return emit(lexer, valid, INCOMPLETE_ESCAPE);
  const bool known = c == '"' || c == '\\' || c == 'n' || c == 't' || c == 'b';
  return emit(lexer, valid, known ? ESCAPE : INVALID_ESCAPE);
}

static bool quoted_piece(Scanner *s, TSLexer *lexer, const bool *valid) {
  const bool subsection = s->mode == SUBSECTION;
  const int32_t c = lexer->lookahead;
  if (at_end(s) || c == '"') {
    s->mode = subsection ? HEADER_TAIL : VALUE;
    if (c == '"') return take(s, lexer, valid, QUOTE_CLOSE);
    return emit(
      lexer,
      valid,
      absent(lexer, MISSING_QUOTE_CLOSE, INCOMPLETE_QUOTE_CLOSE)
    );
  }
  if (c == '\\') return escape(s, lexer, valid);
  s->value_started = true;
  return text(s, lexer, valid);
}

static bool value_piece(Scanner *s, TSLexer *lexer, const bool *valid) {
  const int32_t c = lexer->lookahead;
  const bool first = s->first;
  s->first = false;
  if (c == '"') {
    s->mode = QUOTED_VALUE;
    return take(s, lexer, valid, QUOTE_OPEN);
  }
  if (c == '\\') return escape(s, lexer, valid);
  if (first || !space(s, c)) {
    s->value_started = true;
    return text(s, lexer, valid);
  }
  skip_spaces(s, lexer);
  if (s->value_started && !ended(s, lexer->lookahead))
    return extend(s, lexer, valid, VALUE_TEXT);
  lexer->mark_end(lexer);
  return emit(lexer, valid, LAYOUT);
}

static bool scan(Scanner *s, TSLexer *lexer, const bool *valid) {
  if (valid[ERROR_SENTINEL]) return false;
  if (!s->ready && !lexer->eof(lexer)) return start_line(s, lexer, valid);
  lexer->mark_end(lexer);
  for (;;) {
    const int32_t c = lexer->lookahead;
    switch ((enum Mode)s->mode) {
      case START:
        return start_content(s, lexer, valid);
      case HEADER_NAME:
        if (valid[SECTION_OPEN]) return open_header(s, lexer, valid);
        if (s->first && space(s, c)) return header_space(s, lexer, valid);
        if (!name_boundary(s, c)) return name_piece(s, lexer, valid);
        s->mode = HEADER_AFTER_NAME;
        if (!s->first) continue;
        return emit(
          lexer,
          valid,
          absent(lexer, MISSING_SECTION_NAME, INCOMPLETE_SECTION_NAME)
        );
      case HEADER_AFTER_NAME:
        if (s->position == s->subsection_at) {
          s->mode = LEGACY_SUBSECTION;
          return take(s, lexer, valid, SUBSECTION_SEPARATOR);
        }
        if (space(s, c)) return header_space(s, lexer, valid);
        if (c == '"' && !s->first && !s->separated) {
          s->separated = true;
          return emit(lexer, valid, MISSING_SUBSECTION_SEPARATOR);
        }
        if (c == '"') {
          s->mode = SUBSECTION;
          return take(s, lexer, valid, QUOTE_OPEN);
        }
        s->mode = HEADER_TAIL;
        continue;
      case LEGACY_SUBSECTION:
        if (!name_boundary(s, c)) return name_piece(s, lexer, valid);
        s->mode = HEADER_AFTER_NAME;
        continue;
      case HEADER_TAIL:
        if (valid[HEADER_TAIL_START])
          return emit(lexer, valid, HEADER_TAIL_START);
        return header_tail(s, lexer, valid);
      case AFTER_HEADER:
        if (space(s, c)) {
          skip_spaces(s, lexer);
          lexer->mark_end(lexer);
          if (lexer->lookahead == '[')
            return emit(lexer, valid, HEADER_SEPARATOR);
          if (ended(s, lexer->lookahead)) return emit(lexer, valid, LAYOUT);
        }
        if (!at_end(s)) return start_entry(s, lexer, valid);
        s->mode = VARIABLE_TAIL;
        continue;
      case VARIABLE_NAME:
        if (!name_boundary(s, c)) return name_piece(s, lexer, valid);
        s->mode = VARIABLE_AFTER_NAME;
        if (!s->first) continue;
        return emit(lexer, valid, MISSING_VARIABLE_NAME);
      case VARIABLE_AFTER_NAME:
        if (space(s, c)) return layout(s, lexer, valid);
        s->mode = VALUE;
        if (at_end(s)) continue;
        s->first = c != '=';
        s->value_started = false;
        if (c == '=') return take(s, lexer, valid, ASSIGNMENT_OPERATOR);
        return emit(
          lexer,
          valid,
          trailing_cr(s, c) ? INCOMPLETE_ASSIGNMENT_OPERATOR
                            : MISSING_ASSIGNMENT_OPERATOR
        );
      case VALUE:
        if (!ended(s, c)) return value_piece(s, lexer, valid);
        s->mode = VARIABLE_TAIL;
        continue;
      case SUBSECTION:
      case QUOTED_VALUE:
        return quoted_piece(s, lexer, valid);
      case VARIABLE_TAIL:
        if (comment(c)) return start_comment(s, lexer, valid);
        s->mode = START;
        return end_line(s, lexer, valid);
      case COMMENT:
        if (valid[COMMENT_MARKER]) return take(s, lexer, valid, COMMENT_MARKER);
        if (!at_end(s)) return text(s, lexer, valid);
        s->mode = COMMENT_ENDING;
        if (s->comment_return == START && !lexer->eof(lexer))
          return end_line(s, lexer, valid);
        continue;
      case COMMENT_ENDING:
        s->mode = s->comment_return;
        if (valid[COMMENT_END]) return emit(lexer, valid, COMMENT_END);
        continue;
    }
    return false;
  }
}

void *tree_sitter_gitconfig_external_scanner_create(void) {
  return ts_calloc(1, sizeof(Scanner));
}

void tree_sitter_gitconfig_external_scanner_destroy(void *payload) {
  ts_free(payload);
}

unsigned
tree_sitter_gitconfig_external_scanner_serialize(void *payload, char *buffer) {
  if (payload == NULL) return 0;
  memcpy(buffer, payload, sizeof(Scanner));
  return sizeof(Scanner);
}

void tree_sitter_gitconfig_external_scanner_deserialize(
  void *payload,
  const char *buffer,
  unsigned length
) {
  if (payload == NULL) return;
  memset(payload, 0, sizeof(Scanner));
  if (length == sizeof(Scanner)) memcpy(payload, buffer, length);
}

bool tree_sitter_gitconfig_external_scanner_scan(
  void *payload,
  TSLexer *lexer,
  const bool *valid
) {
  if (payload == NULL) return false;
  Scanner next = *(Scanner *)payload;
  if (!scan(&next, lexer, valid)) return false;
  *(Scanner *)payload = next;
  return true;
}

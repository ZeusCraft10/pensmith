// bin/lib/printable.ts — text from outside, made safe to print.
//
// A page's title, a PDF's title line and a registry's record are other
// people's words, and what pensmith prints is read by a terminal and by the
// session that ran it. An escape sequence rewrites the screen, a direction
// override reorders what follows it, and a format character or a tag
// character holds words nobody sees. None of them is text, so none is printed;
// the visible words stay, since they are data and say what the source holds.

// What is not text, written once: every control character, every format
// character (the direction marks and overrides, the zero-width ones, the tag
// characters) and the line and paragraph separators.
const HOLDS_NON_TEXT = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
// The same, but newline and tab, which text may hold.
const NOT_TEXT = new RegExp(`(?![\\t\\n])${HOLDS_NON_TEXT.source}`, 'gu');

/** The longest piece of outside text a message carries. */
export const PRINTABLE_MAX = 300;

/**
 * `text` without what is not text, cut to at most `max` characters with an
 * ellipsis when it is longer. Newlines and tabs stay, so ordinary text is
 * unchanged. The cut counts characters, never the halves of one.
 */
export function printable(text: string, max: number = PRINTABLE_MAX): string {
  const clean = text.replace(NOT_TEXT, '');
  // A string of at most `max` code units holds at most `max` characters.
  if (clean.length <= max) return clean;
  const characters = Array.from(clean);
  return characters.length <= max ? clean : `${characters.slice(0, Math.max(0, max - 1)).join('')}…`;
}

/**
 * `printable` on one line, for a piece of text that sits inside a sentence: a
 * control character or a line break between two words is one space, as it
 * would be on a page, so a title cannot start a line of its own. A format
 * character is dropped, and the text is cut at `max`. (verify/verdict-rows.ts
 * has a `printableLine` of its own, for a row's text: it makes a format
 * character a space and never cuts.)
 */
export function printableLine(text: string, max: number = PRINTABLE_MAX): string {
  return printable(text.replace(/[\p{Cc}\s]+/gu, ' '), max).replace(/ {2,}/g, ' ').trim();
}

/**
 * Whether `text` holds a character that is not text: a control character (a
 * newline and a tab too, which a line cannot hold), a format character or a
 * line or paragraph separator. What `printableLine` prints of it is not what
 * was typed.
 */
export function holdsNonText(text: string): boolean {
  return HOLDS_NON_TEXT.test(text);
}

/**
 * `value` as a JSON string for a line that repeats what was typed. A character
 * that is not text is written as an escape: JSON.stringify does that for the
 * controls up to U+001F but leaves DEL, the C1 controls (U+009B is a terminal's
 * escape introducer), a format character (a direction override, a zero-width
 * one, a tag) and the line and paragraph separators as they are, which a
 * terminal or a session would act on.
 */
export function quotedText(value: unknown): string {
  // NOT_TEXT skips tab and newline, which JSON.stringify has already written as `\t` and `\n`. A match is one
  // code point, written as the escape of each of its UTF-16 units (a tag character is a surrogate pair).
  return (JSON.stringify(value) ?? String(value)).replace(NOT_TEXT, (c) =>
    c.split('').map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join(''));
}

/**
 * `word` as one word for a shell: bare when it holds only plain characters,
 * else in single quotes, which run nothing (any POSIX shell reads that back).
 * A word that holds a character that is not text (an escape, a line break, a
 * direction override) is written in the `$'...'` form with each such character
 * as an escape, so what is printed is text. bash, zsh and ksh93 read that form,
 * and in a UTF-8 locale read a `\u` or `\U` escape as the character's own
 * bytes, so they read the same word back. dash prints the `$'...'` form as it
 * is, and in a locale that is not UTF-8 a `\u` escape is not expanded. A
 * character past ASCII is written by its code point, never as a `\xHH` byte,
 * which a shell reads as that one raw byte.
 */
export function shellQuote(word: string): string {
  if (/^[\w@%+=:,./-]+$/.test(word)) return word;
  if (!holdsNonText(word)) return `'${word.replace(/'/g, `'\\''`)}'`;
  const escaped = [...word].map((ch) => {
    if (ch === '\\' || ch === "'") return `\\${ch}`;
    if (!holdsNonText(ch)) return ch;
    if (ch === '\n') return '\\n';
    if (ch === '\t') return '\\t';
    if (ch === '\r') return '\\r';
    const code = ch.codePointAt(0)!;
    return code < 0x80 ? `\\x${code.toString(16).padStart(2, '0')}` : code < 0x10000 ? `\\u${code.toString(16).padStart(4, '0')}` : `\\U${code.toString(16).padStart(8, '0')}`;
  });
  return `$'${escaped.join('')}'`;
}

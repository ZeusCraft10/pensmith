// bin/lib/printable.ts — text from outside, made safe to print.
//
// A page's title, a PDF's title line and a registry's record are other
// people's words, and what pensmith prints is read by a terminal and by the
// session that ran it. An escape sequence rewrites the screen, a direction
// override reorders what follows it, and a format character or a tag
// character holds words nobody sees. None of them is text, so none is printed;
// the visible words stay, since they are data and say what the source holds.

// Every control character but newline and tab, every format character (the
// direction marks and overrides, the zero-width ones, the tag characters) and
// the line and paragraph separators.
const NOT_TEXT = /(?![\t\n])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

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
 * would be on a page, so a title cannot start a line of its own.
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
  return /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text);
}

// tests/lib/not-text.ts — the characters of a printed text that are not text.

const NOT_TEXT = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const named = (ch: string): string => `U+${ch.codePointAt(0)!.toString(16).padStart(4, '0')}`;

/** The characters of `text` that are no text: controls but newline and tab, format and line-separating characters. */
export const notText = (text: string): string[] => [...text].filter((ch) => ch !== '\n' && ch !== '\t' && NOT_TEXT.test(ch)).map(named);

/**
 * The characters of a message that is to be one line of text that are not: those of notText, and a tab or a
 * line break inside the line (the one that ends it is not inside).
 */
export const notTextInLine = (message: string): string[] => [...message.replace(/\n$/, '')].filter((ch) => NOT_TEXT.test(ch)).map(named);

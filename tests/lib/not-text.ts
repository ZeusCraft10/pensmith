// tests/lib/not-text.ts — the characters of a printed text that are not text.

/** The characters of `text` that are no text: controls but newline and tab, format and line-separating characters. */
export const notText = (text: string): string[] =>
  [...text].filter((ch) => ch !== '\n' && ch !== '\t' && /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(ch)).map((ch) => `U+${ch.codePointAt(0)!.toString(16).padStart(4, '0')}`);

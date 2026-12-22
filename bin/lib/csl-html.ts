// bin/lib/csl-html.ts — convert citeproc's HTML output to Markdown or LaTeX.
//
// citeproc renders citations and reference entries as small HTML fragments
// (<i>, <b>, <sup>, small-caps spans, layout divs). Its plain-text output drops
// the italics that APA, MLA and Chicago require for journal and book titles,
// so the offline exporter renders HTML and converts it here.
//
// PURE module: no I/O.

import { ENTITY_NAME, namedEntity } from './html-entities.js';

/** An HTML character reference, numeric or named: what decodeEntities decodes. */
export const CHARACTER_REFERENCE = new RegExp(String.raw`&(#[xX][0-9a-fA-F]+|#\d+|${ENTITY_NAME});`, 'g');

/**
 * Decode HTML character references: numeric ones, and each name HTML5
 * defines (`&eacute;`, `&frac12;`), as Pandoc does. One that names no
 * character (`&#0;`, past U+10FFFF, `&bogus;`) is left as it is.
 */
export function decodeEntities(s: string): string {
  return s.replace(CHARACTER_REFERENCE, (m, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return namedEntity(body) ?? m;
  });
}

/**
 * A markup tag (HTML, JATS, MathML): `<` then a letter or `/` (`<jats:p>`,
 * `</i>`, `<br/>`). A `<` before a space or a digit is a comparison
 * ("p < 0.05", "x<0.5") and stays. The tag's name, without a namespace
 * prefix, is captured.
 */
export const MARKUP_TAG = /<\/?(?:[A-Za-z][\w.-]*:)*([A-Za-z][\w.-]*)(?:\s[^<>]*)?\/?>/g;

/** `s` without its markup tags: `<i>Planck</i> results` is `Planck results`. */
export function withoutTags(s: string): string {
  return s.replace(MARKUP_TAG, '');
}

interface Markup {
  italic: [string, string];
  bold: [string, string];
  sup: [string, string];
  sub: [string, string];
  smallCaps: [string, string];
  text: (s: string) => string;
}

function convert(html: string, mk: Markup): string {
  const closers: string[] = [];
  let out = '';
  for (const tok of html.split(/(<[^>]+>)/)) {
    if (tok.length === 0) continue;
    const tag = /^<(\/?)([a-z0-9]+)([^>]*)>$/i.exec(tok);
    if (!tag) {
      out += mk.text(decodeEntities(tok).replace(/\s+/g, ' '));
      continue;
    }
    const [, slash, rawName, attrs] = tag;
    const name = rawName!.toLowerCase();
    if (name === 'br') {
      out += ' ';
      continue;
    }
    if (slash) {
      out += closers.pop() ?? '';
      continue;
    }
    let open = '';
    let close = '';
    if (name === 'i' || name === 'em') [open, close] = mk.italic;
    else if (name === 'b' || name === 'strong') [open, close] = mk.bold;
    else if (name === 'sup') [open, close] = mk.sup;
    else if (name === 'sub') [open, close] = mk.sub;
    else if (name === 'span' && /small-caps/i.test(attrs ?? '')) [open, close] = mk.smallCaps;
    else if (name === 'span' && /font-style:\s*italic/i.test(attrs ?? '')) [open, close] = mk.italic;
    else if (name === 'span' && /font-weight:\s*bold/i.test(attrs ?? '')) [open, close] = mk.bold;
    // A layout div ends with a space, so a reference number in its own column
    // ("[1]") is followed by one.
    else if (name === 'div') close = ' ';
    out += open;
    closers.push(close);
  }
  while (closers.length > 0) out += closers.pop();
  return out.replace(/[ \t\u00a0]{2,}/g, ' ').trim();
}

// LaTeX's special characters and how text writes each one.
const LATEX_ESCAPES: Readonly<Record<string, string>> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  '&': '\\&',
  '%': '\\%',
  '$': '\\$',
  '#': '\\#',
  '_': '\\_',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
};

/**
 * Escape LaTeX's special characters in text. One pass, so the braces of the
 * `\textbackslash{}` written for a backslash are not escaped again.
 */
export function escapeLatexText(s: string): string {
  return s.replace(/[\\{}&%$#_~^]/g, (c) => LATEX_ESCAPES[c] ?? c);
}

// What a LaTeX writer prints for a character, as a control word. Pandoc
// writes more of these than escapeLatexText does: it also escapes `<`, `>`,
// `|` and `'` (in inline code) and prints a caret as `\^{}`.
const LATEX_CONTROL_WORDS: Readonly<Record<string, string>> = {
  textbackslash: '\\',
  textasciitilde: '~',
  textasciicircum: '^',
  textless: '<',
  textgreater: '>',
  textbar: '|',
  textquotesingle: "'",
};
const LATEX_WORDS = Object.keys(LATEX_CONTROL_WORDS).join('|');

// After a control word TeX skips the blanks that follow it, and the end of the
// line it is on, but not a blank line: that one is a paragraph break.
const AFTER_CONTROL_WORD = String.raw`[ \t]*(?:\r?\n[ \t]*)?`;
// What ends a control word in a file: an empty group, or those blanks. The
// reader of escapes (LATEX_ESCAPE) and the reader of a cut one (WORD_END) agree.
const WORD_END_SOURCE = String.raw`\{\}|${AFTER_CONTROL_WORD}`;

// A control word ends where its letters end, so `\textlessfoo` is another
// command. A writer follows one with an empty group (`\textless{}`), or, before
// a letter, with the blanks that end the word (`a\textbar b`). Neither is text.
// The group may be missing where a reader cut the text at the brace. Pandoc
// also writes a bracket as `{[}` or `{]}`, so that it never opens an argument.
const LATEX_ESCAPE = new RegExp(
  String.raw`\\(?:(${LATEX_WORDS})(?![A-Za-z])(?:${WORD_END_SOURCE})|(\^)(?:\{\})?|([{}&%$#_]))|\{([\[\]])\}`,
  'g',
);

/**
 * Text as a LaTeX writer printed it, read back as typed: the inverse of
 * escapeLatexText, and of the further escapes Pandoc's LaTeX writer makes.
 * One pass, so the backslash of `\textbackslash{}` is not read again.
 */
export function latexUnescape(s: string): string {
  return s.replace(
    LATEX_ESCAPE,
    (_m, word: string | undefined, caret: string | undefined, special: string | undefined, bracket: string | undefined) =>
      word !== undefined ? LATEX_CONTROL_WORDS[word]! : (caret ?? special ?? bracket)!,
  );
}

/**
 * A wider reading of text that latexUnescape has read back, for a search and
 * never for an excuse: it also reads `''`, which Pandoc writes for a `"` in
 * prose and for nothing else, though two typed apostrophes are `''` too.
 */
export function latexLoosen(typed: string): string {
  return typed.replace(/''/g, '"');
}

/** latexUnescape, then latexLoosen: the wider reading of text as a file holds it. */
export function latexUnescapeLoosely(s: string): string {
  return latexLoosen(latexUnescape(s));
}

const ENDS_IN_CONTROL_WORD = new RegExp(String.raw`\\(?:${LATEX_WORDS}|\^)$`);
// The end of a long path is all that is looked at: room for the longest control word and its backslash.
const LONGEST_ESCAPE = Math.max(...Object.keys(LATEX_CONTROL_WORDS).map((word) => word.length)) + 1;
const BRACKET_GROUP = /\{[\[\]]\}/y;
const WORD_END = new RegExp(WORD_END_SOURCE, 'y');

/**
 * How many characters at `text[at]` belong to the escape that `read` ends in.
 * A pattern for a path stops at a brace and at a blank, and those characters
 * are part of an escape, not the end of the path: the `{}` or the blanks after
 * a control word (`\textless{}`, `a\textbar b`), and a bracket written
 * `{[}`. 0 when the path really ends there.
 */
export function latexEscapeGap(read: string, text: string, at: number): number {
  BRACKET_GROUP.lastIndex = at;
  const bracket = BRACKET_GROUP.exec(text);
  if (bracket) return bracket[0].length;
  if (!ENDS_IN_CONTROL_WORD.test(read.slice(-LONGEST_ESCAPE))) return 0;
  WORD_END.lastIndex = at;
  return WORD_END.exec(text)?.[0].length ?? 0;
}

// Characters that would change the meaning of Markdown text.
function escapeMarkdown(s: string): string {
  return s.replace(/([\\`*])/g, '\\$1').replace(/</g, '&lt;');
}

/** citeproc HTML → Markdown (Pandoc and GitHub flavours both read it). */
export function cslHtmlToMarkdown(html: string): string {
  return convert(html, {
    italic: ['*', '*'],
    bold: ['**', '**'],
    sup: ['<sup>', '</sup>'],
    sub: ['<sub>', '</sub>'],
    smallCaps: ['', ''],
    text: escapeMarkdown,
  });
}

/** citeproc HTML → LaTeX, escaping text with `escape`. */
export function cslHtmlToLatex(html: string, escape: (s: string) => string): string {
  return convert(html, {
    italic: ['\\emph{', '}'],
    bold: ['\\textbf{', '}'],
    sup: ['\\textsuperscript{', '}'],
    sub: ['\\textsubscript{', '}'],
    smallCaps: ['\\textsc{', '}'],
    text: escape,
  });
}

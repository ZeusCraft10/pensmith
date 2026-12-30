// bin/lib/citation-grammar.ts — Pandoc citation syntax, parsed once.
//
// Pandoc writes a citation two ways:
//   - a bracketed cluster: `[see @doe99, pp. 33-35; also -@smith04, ch. 1]`
//   - a narrative (in-text) citation: `@doe99` or `@doe99 [p. 33]`
// Each cited item can carry a prefix, a locator with an optional label, a
// suffix, and a leading `-` that suppresses the author. Rendering a paper
// correctly needs all of them, so the exporter reads citations through this
// parser rather than a bracket regex that loses the locator and the prefix.
//
// Code spans and fenced code blocks are skipped: Pandoc does not read
// citations there either.
//
// Every part of pensmith that reads citations reads them here: the verifier,
// compile, the export, the humanizer gate and revise. The module also finds
// what a reader would take for a citation but Pandoc would not render as one
// (a DOI or `(Author, 2020)` typed as text, a `[@ key]` that does not parse),
// and the direct quotations in a draft with the citation each is attributed to.
//
// PURE module: no I/O.

import { CHARACTER_REFERENCE, decodeEntities } from './csl-html.js';
import { trimIdentifierTail } from './doi.js';
import { argumentEnd, structureTexmathCannotRead, TEXT_COMMANDS, unitsOutsideUnitArgument, unlistedMathCommands } from './tex-math.js';

/** One cited work inside a cluster. */
export interface CiteItem {
  key: string;
  /** Text before the key (`see`). */
  prefix?: string;
  /** Locator value (`33-35`), present only when one was written. */
  locator?: string;
  /** CSL locator label (`page`, `chapter`, ...). Set whenever `locator` is. */
  label?: string;
  /** Text after the locator (`, emphasis added`). */
  suffix?: string;
  /** `-@key`: print the year/number but not the author. */
  suppressAuthor?: boolean;
}

/** A citation as written in the text, with its character span. */
export interface Citation {
  /** Offset of the first character (`[` or `@`). */
  start: number;
  /** Offset just past the last character. */
  end: number;
  /** The source text of the citation. */
  raw: string;
  /** True for `@key` written in running text rather than in brackets. */
  narrative: boolean;
  items: CiteItem[];
}

// A key starts with a letter, digit or `_` (or `*`, Pandoc's wildcard).
// Punctuation from :.#$%&-+?<>~/ may appear inside it, but not at its end, so
// `@doe99.` cites `doe99`; a `:` or `/` before a `/` may too (`@http://x`).
const KEY_CHAR = String.raw`[\p{L}\p{N}_]`;
const KEY_PUNCT = String.raw`[:.#$%&\-+?<>~/]`;
const KEY_BODY = String.raw`(?:${KEY_CHAR}|\*)(?:${KEY_CHAR}|${KEY_PUNCT}(?=${KEY_CHAR})|[:/](?=/))*`;
const KEY_RE = new RegExp(String.raw`^(?:\{([^{}]+)\}|(${KEY_BODY}))`, 'u');

// Pandoc's locator terms, longest spellings first so `pp.` wins over `p.`.
const LOCATOR_TERMS: ReadonlyArray<readonly [string, string]> = [
  ['sub verbo', 'sub verbo'], ['s.vv.', 'sub verbo'], ['s.v.', 'sub verbo'],
  ['paragraphs', 'paragraph'], ['paragraph', 'paragraph'], ['paras.', 'paragraph'], ['para.', 'paragraph'],
  ['chapters', 'chapter'], ['chapter', 'chapter'], ['chaps.', 'chapter'], ['chap.', 'chapter'], ['ch.', 'chapter'],
  ['sections', 'section'], ['section', 'section'], ['secs.', 'section'], ['sec.', 'section'],
  ['columns', 'column'], ['column', 'column'], ['cols.', 'column'], ['col.', 'column'],
  ['figures', 'figure'], ['figure', 'figure'], ['figs.', 'figure'], ['fig.', 'figure'],
  ['volumes', 'volume'], ['volume', 'volume'], ['vols.', 'volume'], ['vol.', 'volume'],
  ['numbers', 'number'], ['number', 'number'], ['nos.', 'number'], ['no.', 'number'],
  ['folios', 'folio'], ['folio', 'folio'], ['fols.', 'folio'], ['fol.', 'folio'],
  ['verses', 'verse'], ['verse', 'verse'], ['vv.', 'verse'], ['v.', 'verse'],
  ['books', 'book'], ['book', 'book'], ['bks.', 'book'], ['bk.', 'book'],
  ['lines', 'line'], ['line', 'line'], ['ll.', 'line'], ['l.', 'line'],
  ['notes', 'note'], ['note', 'note'], ['nn.', 'note'], ['n.', 'note'],
  ['opera', 'opus'], ['opus', 'opus'], ['opp.', 'opus'], ['op.', 'opus'],
  ['pages', 'page'], ['page', 'page'], ['pp.', 'page'], ['p.', 'page'],
  ['parts', 'part'], ['part', 'part'], ['pts.', 'part'], ['pt.', 'part'],
  ['¶¶', 'paragraph'], ['¶', 'paragraph'], ['§§', 'section'], ['§', 'section'],
];

// A locator value: numbers or roman numerals, joined by ranges, commas or `&`.
// Roman numerals must be well formed, so a suffix word such as "civil" is not
// read as part of the locator.
const ROMAN = '(?=[ivxlcdm])m{0,4}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})';
const LOCATOR_TOKEN = `(?:\\d+[a-z]?|${ROMAN})(?![\\p{L}\\p{N}])`;
const LOCATOR_VALUE_RE = new RegExp(`^${LOCATOR_TOKEN}(?:\\s*(?:[-–—]|,|&)\\s*${LOCATOR_TOKEN})*`, 'iu');

/** `s` with every regex metacharacter escaped, to match it literally. */
export function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Each term as the pattern that reads it at the start of a locator, compiled once.
const LOCATOR_TERM_RES: ReadonlyArray<readonly [RegExp, string]> = LOCATOR_TERMS.map(
  ([term, label]) => [new RegExp(`^${escapeRe(term)}(?=\\s|\\d|$)\\s*`, 'iu'), label] as const,
);

/** Split `rest` (the text after a key) into locator, label and suffix. */
export function parseLocator(rest: string): Pick<CiteItem, 'locator' | 'label' | 'suffix'> {
  const comma = /^\s*,/.test(rest);
  let s = rest.replace(/^\s*,?\s*/, '');
  if (s.length === 0) return {};

  // `{pp. iv, vi-xi}`: an explicit locator in braces.
  if (s.startsWith('{')) {
    const close = s.indexOf('}');
    if (close > 0) {
      const inner = s.slice(1, close).trim();
      const after = s.slice(close + 1);
      const { label, value } = splitLabel(inner);
      const out: Pick<CiteItem, 'locator' | 'label' | 'suffix'> = {
        locator: value || inner,
        label: label ?? 'page',
      };
      const suffix = after.trim();
      if (suffix) out.suffix = after.replace(/^\s+/, ' ').trimEnd();
      return out;
    }
  }

  const { label, value, remainder } = splitLabel(s);
  if (value) {
    const out: Pick<CiteItem, 'locator' | 'label' | 'suffix'> = { locator: value, label: label ?? 'page' };
    const suffix = remainder.trim();
    if (suffix) out.suffix = /^[,;:.]/.test(suffix) ? suffix : ` ${suffix}`;
    return out;
  }
  // No locator: the rest is suffix, kept with the comma that introduced it.
  s = s.trim();
  return { suffix: comma ? `, ${s}` : ` ${s}` };
}

function splitLabel(s: string): { label?: string; value: string; remainder: string } {
  for (const [re, label] of LOCATOR_TERM_RES) {
    const m = re.exec(s);
    if (!m) continue;
    const afterTerm = s.slice(m[0].length);
    const v = LOCATOR_VALUE_RE.exec(afterTerm);
    if (v) return { label, value: v[0].trim(), remainder: afterTerm.slice(v[0].length) };
    return { value: '', remainder: s };
  }
  // A bare number is a page.
  if (/^\d/.test(s)) {
    const v = LOCATOR_VALUE_RE.exec(s);
    if (v) return { value: v[0].trim(), remainder: s.slice(v[0].length) };
  }
  return { value: '', remainder: s };
}

/**
 * Where the cited key of one `;`-separated part of a cluster stands: `from`
 * is its `-` or `@`, `keyStart` the key's first character, and `km` the key
 * read there (null when none parses). Null when the part has no such `@`.
 */
function locateKey(part: string): { from: number; keyStart: number; suppress: boolean; km: RegExpExecArray | null } | null {
  // The key's `@` must open the part or follow whitespace (or the `-` that
  // suppresses the author); `name@host` is not a citation.
  const at = /(^|\s)(-?)@/u.exec(part);
  if (!at) return null;
  const from = at.index + at[1]!.length;
  const keyStart = from + at[2]!.length + 1;
  return { from, keyStart, suppress: at[2] === '-', km: KEY_RE.exec(part.slice(keyStart)) };
}

/** Parse one `;`-separated part of a cluster, or return null if it cites nothing. */
function parseItem(part: string): CiteItem | null {
  const loc = locateKey(part);
  if (!loc?.km) return null;
  const item: CiteItem = { key: loc.km[1] ?? loc.km[2]! };
  const prefix = part.slice(0, loc.from).trim();
  if (prefix) item.prefix = prefix;
  if (loc.suppress) item.suppressAuthor = true;
  Object.assign(item, parseLocator(part.slice(loc.keyStart + loc.km[0].length)));
  return item;
}

/** A [start, end) span of a text. */
type Range = [number, number];

/** Whether `i` falls inside one of the [start, end) ranges `rs`. */
function inRanges(rs: ReadonlyArray<readonly [number, number]>, i: number): boolean {
  return rs.some(([a, b]) => i >= a && i < b);
}

/** inRanges for ranges asked about once for each citation of a long text: sorted once, then searched. */
function within(rs: () => ReadonlyArray<readonly [number, number]>): (i: number) => boolean {
  let sorted: Range[] | undefined;
  return (i) => inSorted(sorted ??= mergeRanges(rs()), i);
}

/** Adds `from` to `to`: a spread passes each element as an argument, and tens of thousands overflow the stack. */
function append<T>(to: T[], from: readonly T[]): void {
  for (const item of from) to.push(item);
}

/** The index of the first of `rs`, sorted by start and not overlapping, that ends after `i`; `rs.length` if none does. */
function firstEndingAfter(rs: ReadonlyArray<readonly [number, number]>, i: number): number {
  let lo = 0;
  let hi = rs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rs[mid]![1] <= i) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The index of the one of `rs`, sorted by start and not overlapping, that `i` falls inside; -1 if none. */
function sortedIndex(rs: ReadonlyArray<readonly [number, number]>, i: number): number {
  const k = firstEndingAfter(rs, i);
  return k < rs.length && rs[k]![0] <= i ? k : -1;
}

/** Whether `i` falls inside one of `rs`, sorted by start and not overlapping. */
export function inSorted(rs: ReadonlyArray<readonly [number, number]>, i: number): boolean {
  return sortedIndex(rs, i) >= 0;
}

/** `rs` sorted by start, overlapping and touching ranges joined. */
export function mergeRanges(rs: ReadonlyArray<readonly [number, number]>): Range[] {
  const sorted = [...rs].sort((a, b) => a[0] - b[0]);
  const out: Range[] = [];
  for (const [a, b] of sorted) {
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

// How many spans a block of a SpanList holds before it is split.
const SPAN_BLOCK = 512;

/**
 * Spans sorted by start, none overlapping another, that grow as they are read:
 * held in blocks, so that a span put in before the others moves no more than
 * one block of them. Rows are found scan by scan and not in the order of the
 * text, and one array would move half of itself for each.
 */
class SpanList {
  private readonly blocks: Range[][] = [];

  constructor(spans: ReadonlyArray<Range> = []) {
    for (let i = 0; i < spans.length; i += SPAN_BLOCK) this.blocks.push(spans.slice(i, i + SPAN_BLOCK));
  }

  /** The index of the first block with a span that ends after `i`. */
  private blockAfter(i: number): number {
    let lo = 0;
    let hi = this.blocks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.blocks[mid]!.at(-1)![1] <= i) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** The first span that ends after `i`, or undefined. */
  firstEndingAfter(i: number): Range | undefined {
    const block = this.blocks[this.blockAfter(i)];
    return block?.[firstEndingAfter(block, i)];
  }

  add(span: Range): void {
    if (this.blocks.length === 0) {
      this.blocks.push([span]);
      return;
    }
    const k = Math.min(this.blockAfter(span[0]), this.blocks.length - 1);
    const block = this.blocks[k]!;
    block.splice(firstEndingAfter(block, span[0]), 0, span);
    if (block.length > 2 * SPAN_BLOCK) this.blocks.splice(k + 1, 0, block.splice(SPAN_BLOCK));
  }
}

/** The characters both `a` and `b` cover; each is sorted and not overlapping. */
function intersectRanges(a: readonly Range[], b: readonly Range[]): Range[] {
  const out: Range[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const lo = Math.max(a[i]![0], b[j]![0]);
    const hi = Math.min(a[i]![1], b[j]![1]);
    if (lo < hi) out.push([lo, hi]);
    if (a[i]![1] < b[j]![1]) i += 1;
    else j += 1;
  }
  return out;
}

/** Whether the character at `i` is escaped: an odd run of backslashes stands before it. */
export function escapedAt(md: string, i: number): boolean {
  let n = 0;
  while (i - n - 1 >= 0 && md[i - n - 1] === '\\') n += 1;
  return n % 2 === 1;
}

/** Length of the run of `ch` starting at `i`. */
function runLength(md: string, i: number, ch: string): number {
  let n = 0;
  while (md[i + n] === ch) n += 1;
  return n;
}

/** Whether `ch` is a letter or a digit. */
const isWordChar = (ch: string | undefined): boolean => ch !== undefined && /[\p{L}\p{N}]/u.test(ch);

// A blank line, with LF or CRLF line endings (a draft edited on Windows).
const BLANK_LINE = /\n[ \t\r]*\n/g;
// The same, matched only where it starts at `lastIndex`.
const BLANK_LINE_AT = new RegExp(BLANK_LINE.source, 'y');

/** Whether a blank line starts at `i` (a `\n`). */
function blankLineAt(md: string, i: number): boolean {
  BLANK_LINE_AT.lastIndex = i;
  return BLANK_LINE_AT.test(md);
}

// ---------------------------------------------------------------------------
// What Pandoc does not read as prose
// ---------------------------------------------------------------------------
//
// Citations, quotations and citations typed as text are read only in prose.
// Code blocks and inline code spans are not prose, and neither are link
// destinations and titles, link reference definitions, autolinks, raw HTML
// and TeX math: Pandoc prints none of them as words.
//
// What is skipped must be skipped by Pandoc too. A span of prose read as
// code is never checked, so a made-up quotation or citation in it reaches
// the export (Pandoc ends a code span at a blank line, reads an unclosed
// fence as text, and an escaped backtick opens nothing). Where a reading is
// uncertain the text stays prose: a span counts as code only where every
// plausible reading agrees, of the blocks (raw HTML, list items, which fence
// line closes which) and of the backticks in a block (a line break, a list
// item, a link or math around them).

/** One line of a draft: `end` is the offset of its `\n` (or the end of the text); `text` has no `\r`. */
export interface MdLine { start: number; end: number; text: string }

/** The 1-based line of offset `i` in `md`. */
export const lineAt = (md: string, i: number): number => md.slice(0, i).split('\n').length;

/** The lines of `md`, with where each starts and ends. */
export function mdLines(md: string): MdLine[] {
  const out: MdLine[] = [];
  let pos = 0;
  for (;;) {
    const nl = md.indexOf('\n', pos);
    const end = nl === -1 ? md.length : nl;
    const raw = md.slice(pos, end);
    out.push({ start: pos, end, text: raw.endsWith('\r') ? raw.slice(0, -1) : raw });
    if (nl === -1) return out;
    pos = nl + 1;
  }
}

const BLANK_TEXT = /^[ \t]*$/;

/** The width of a line's indentation, a tab reaching the next multiple of four. */
function indentWidth(text: string): number {
  let w = 0;
  for (const ch of text) {
    if (ch === ' ') w += 1;
    else if (ch === '\t') w += 4 - (w % 4);
    else break;
  }
  return w;
}

// A fenced code block opens with three or more backticks or tildes, indented
// at most three spaces, and an info string Pandoc accepts: a language with no
// backtick or brace, then attributes in braces. A language with a backtick in
// it (```` ```R``` ````), `{r, echo=FALSE}`, `python extra words` and a raw
// format (`{=latex}`, which the export's reader has switched off) are not info
// strings, so such a line opens no block (it may hold inline code:
// sureFence), and a fence that never closes is text.
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const ATTR_ID = String.raw`\p{L}[\p{L}\p{N}_:.\-]*`;
// The attributes close only where Pandoc closes them. In a value a backslash
// takes the next character with it, so `{k=v\}` closes nothing; not a tab,
// which Pandoc reads as spaces and so takes one of. A value in quotation marks
// does not open on white space, and a name or a bare value is read whole.
const ATTR_ESCAPE = String.raw`\\[^\n\t]`;
const ATTR_VALUE = [
  String.raw`"(?!\s)(?:${ATTR_ESCAPE}|[^"\\\n])*"`,
  String.raw`'(?!\s)(?:${ATTR_ESCAPE}|[^'\\\n])*'`,
  String.raw`(?:${ATTR_ESCAPE}|[^\s"'{}\\])*(?=[ \t}])`,
].join('|');
const FENCE_ATTRS = String.raw`\{[ \t]*(?:(?:[#.]${ATTR_ID}(?![\p{L}\p{N}_:.\-])|${ATTR_ID}=(?:${ATTR_VALUE})|-)[ \t]*)*\}`;
const FENCE_INFO = new RegExp(String.raw`^[ \t]*[^\s\x60{}]*[ \t]*(?:${FENCE_ATTRS})?[ \t]*$`, 'u');
const RAW_FORMAT = /^[ \t]*\{=[\w+-]+\}[ \t]*$/;

/** Whether a fence with `info` after its run opens a code block: a raw format does only where `rawFormats` (BlockReading). */
const opensFence = (info: string, rawFormats: boolean): boolean => FENCE_INFO.test(info) || (rawFormats && RAW_FORMAT.test(info));

/** Whether `text` closes a fence of `size` `ch`s: as many or more, at most three spaces in, nothing after. */
function closesFence(text: string, ch: string, size: number): boolean {
  const body = text.replace(/^ {0,3}/, '');
  const n = runLength(body, 0, ch);
  return n >= size && BLANK_TEXT.test(body.slice(n));
}

/**
 * The first of lines `i + 1` to `last` that closes a fenced code block
 * opening at line `i` (closesFence), indented at least as far as the
 * opener where `closerIndented`; or -1, for no closer or no opener there
 * (opensFence).
 */
function fenceCloser(ls: readonly MdLine[], i: number, last: number, closerIndented = false, rawFormats = false): number {
  const m = FENCE_OPEN.exec(ls[i]!.text);
  if (!m || !opensFence(m[2]!, rawFormats)) return -1;
  const indent = indentWidth(ls[i]!.text);
  for (let j = i + 1; j <= last; j += 1) {
    const t = ls[j]!.text;
    if (closesFence(t, m[1]![0]!, m[1]!.length) && (!closerIndented || indentWidth(t) >= indent)) return j;
  }
  return -1;
}

// A line that opens a list item for sure: inside a list, it starts the next
// item, which a code span cannot run into. A horizontal rule is not one.
const OPENS_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?![-*_][ \t]*[-*_][ \t]*[-*_])\S/;
// What may number an ordered list item in Pandoc: a number, `#`, a letter or
// a roman numeral.
const ORDINAL = String.raw`\d{1,9}|#|[A-Za-z]|[ivxlcdmIVXLCDM]{1,8}`;
// An ordinal or an example label (`@`, `@good`).
const LIST_ORDINAL = String.raw`${ORDINAL}|@[\w-]*`;
// A line that may open a list item (any Pandoc marker, a lone capital or a
// roman numeral included), a footnote or a definition. An indented line after
// one may continue it, so it is never taken for an indented code block.
const MAY_OPEN_ITEM = new RegExp(
  String.raw`^[ \t]*(?:[-*+]|\(?(?:${LIST_ORDINAL})[.)])(?:[ \t]|$)|^ {0,3}\[\^[^\]\s]+\]:|^ {0,3}[:~](?:[ \t]|$)`,
);
export const ATX_HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
// An ATX heading as Pandoc reads one: at its block's own column, with no
// space before the `#` (ATX_HEADING also takes up to three, for a line that
// may head a reference list).
const ATX_LINE = /^#{1,6}(?:[ \t]|$)/;
// The underline of a setext heading, at its block's own column.
const SETEXT_UNDERLINE = /^(?:=+|-+)[ \t]*$/;
// A line of dashes: right above a line of text it opens a table, not a heading,
// unless it underlines the heading before.
const DASHED_ABOVE = /^-+[ \t]*$/;
// A horizontal rule, or the underline of a setext heading.
const RULE_LINE = /^ {0,3}(?:=+|-+|(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})[ \t]*$/;
// An HTML comment that opens a block.
const HTML_COMMENT_OPENS = /^ {0,3}<!--/;

// What a link reference definition is made of, as the two readings of one
// share it (LINK_DEFINITION, and the address reading of linkDestinations): a
// label with the spaces after its colon (`[^1]:` is a footnote's, none), and
// a title in `"..."`, `'...'` or `(...)`.
const DEFINITION_LABEL_SRC = String.raw`\[(?!\^)[^\]\n]+\]:[ \t]*`;
const DEFINITION_TITLE_SRC = String.raw`(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\))`;

// A link reference definition, `[ref]: url "title"`: the label, then one
// destination (`<...>` or a run of non-space characters that does not open
// with a quote mark), then an optional title, and nothing else on the line. A
// line that has more, such as `[Translation]: "..." [@key]`, is ordinary text.
export const LINK_DEFINITION = new RegExp(
  String.raw`^( {0,3}${DEFINITION_LABEL_SRC})(?:<[^<>\n]*>|[^\s"'“‘(<]\S*)(?:[ \t]+${DEFINITION_TITLE_SRC})?[ \t]*$`,
);

// Inline constructs whose insides are not prose, matched where they start.
const AUTOLINK_AT = /<(?:(?:https?|ftps?|mailto|file|doi):[^\s<>]*|[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)>/uy;
const HTML_TAG_AT = /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>/y;
const HTML_COMMENT_AT = /<!--[\s\S]*?-->/y;
// An autolink with any scheme. Pandoc links the schemes it knows (`tel:`, `irc:`,
// `news:`, `data:`, `javascript:`, `sftp:`) and reads `<xs:element>` and
// `<note:"q">` as text and raw HTML, so this gives an address to refuse and
// never a span that is not prose.
const GENERIC_AUTOLINK_AT = /<[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*>/y;
// The attributes of a tag that hold an address, with the value's span (the
// flag `d`): quoted either way, or bare.
const TAG_ADDRESS = /(?<=[\s/"'])(?:href|src|srcset|cite|xlink:href|poster|action|formaction|data)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gid;
// What opens like a tag but is none by HTML_TAG_AT's rules (no space between
// attributes, a `/` before one). HTML readers take such a run for a tag, so
// its addresses count; it is not markup.
const LOOSE_TAG_AT = /<\/?[A-Za-z][A-Za-z0-9-]*[\s/][^<>]*>/y;
// A strict link destination with an optional quoted title: the part of a
// link (`](...)`) whose insides are surely not prose.
const LINK_TARGET_AT = /\(\s*(?:<[^<>\n]*>|(?:[^\s()\\]|\\.|\((?:[^\s()\\]|\\.)*\))*)(?:\s+(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'))?\s*\)/y;

/** Whether a link's destination, `(address "title")`, stands at `i` in `md`. */
export function linkTargetAt(md: string, i: number): boolean {
  LINK_TARGET_AT.lastIndex = i;
  return LINK_TARGET_AT.test(md);
}

// A `^` right before a bracket makes it an inline note's, except where that `^`
// closes a superscript (`x^2^[a](u)`), or where one runs from it to a `^` right
// after a link (`^[a](u)^`). Either is sure only where the word before holds
// nothing that could take a `^` with it.
const SUPERSCRIPT_CHAR = String.raw`[\p{L}\p{N}.,;:!?()-]`;
const WORD_START = String.raw`(?<!\S)(?<!\\\s)`;
const SUPERSCRIPT_OPEN = String.raw`${WORD_START}${SUPERSCRIPT_CHAR}*\^${SUPERSCRIPT_CHAR}+`;
const CLOSING_CARET = new RegExp(String.raw`(?<=${SUPERSCRIPT_OPEN})\^`, 'uy');
const OPENING_CARET = new RegExp(String.raw`(?<=${WORD_START}${SUPERSCRIPT_CHAR}*)\^`, 'uy');

/**
 * Whether the bracket at `open` is no link's text, whatever stands after it:
 * its text opens with `^` (a footnote's mark, `[^1](u)`), or it is an inline
 * note's (`^[...]`). Pandoc prints the parentheses after either as text, so
 * what they hold is read as any other. `end` is where the link would end.
 */
function opensNoLink(md: string, open: number, end: number): boolean {
  if (md[open + 1] === '^') return true;
  if (md[open - 1] !== '^' || escapedAt(md, open - 1)) return false;
  CLOSING_CARET.lastIndex = open - 1;
  if (CLOSING_CARET.test(md)) return false;
  OPENING_CARET.lastIndex = open - 1;
  return !(md[end] === '^' && OPENING_CARET.test(md) && !/\s/.test(md.slice(open, end)));
}

// The same rule as a pattern, for a citation typed in brackets: no `(`, `[` or
// `:` stands after it, which make it a link or a definition, except after an
// inline note's brackets (`^[7](u)`). Narrower than opensNoLink: the note's
// brackets hold no other, and escapedAt's count of backslashes is not made
// (after `\\\^` this still reads a note, where the `^` is escaped).
const AN_INLINE_NOTE = String.raw`(?<=(?<!(?<!\\)\\)(?<!${SUPERSCRIPT_OPEN})\^\[[^\[\]]*\])`;
const A_LINK_IN_A_SUPERSCRIPT = String.raw`(?<=${WORD_START}${SUPERSCRIPT_CHAR}*\^\[[^\s\[\]]*\])\([^\s()]*\)\^`;
const NO_LINK_AFTER = String.raw`(?:(?![(\[:])|${AN_INLINE_NOTE}(?!${A_LINK_IN_A_SUPERSCRIPT}))`;

// The ASCII punctuation, as a character class's ranges.
const ASCII_PUNCT = '!-/:-@[-`{-~';
// `\` before any ASCII punctuation or a space escapes it.
const ESCAPABLE = new RegExp(`[${ASCII_PUNCT} ]`);
const ASCII_PUNCTUATION = new RegExp(`[${ASCII_PUNCT}]`);

// A citation key, where an `@` that opens a citation stands before it.
const CITE_KEY_AT = new RegExp(String.raw`\{[^{}\n]+\}|${KEY_BODY}`, 'uy');
// An `@` right after one of these is part of a word, not a citation.
const WORD_BEFORE_AT = /[\p{L}\p{N}.]/u;
// An `@` and the word after it that open no citation: Pandoc reads them as an
// example reference, which is not a word, so a citation may follow it.
const EXAMPLE_REF_AT = /[\p{L}\p{N}_-]+/uy;

/**
 * The offset just past the key or the example reference that the `@` at `i`
 * opens, or -1. After a word it opens an example reference, unless it stands
 * right after a key (`afterKey`, as in `@a@b`); elsewhere a citation key.
 */
function atEnd(md: string, i: number, afterKey: boolean): number {
  const re = !afterKey && WORD_BEFORE_AT.test(md[i - 1] ?? '') ? EXAMPLE_REF_AT : CITE_KEY_AT;
  re.lastIndex = i + 1;
  const m = re.exec(md);
  return m ? i + 1 + m[0].length : -1;
}

/**
 * The offsets right after each `@key` and each `@word` that opens no
 * citation. What stands there follows a citation or a reference, not a word:
 * an `@` there opens a citation (`@a@b`, `e.g.@x@y`), a quote mark a quotation.
 */
function freeAts(md: string, skip: readonly Range[]): Set<number> {
  const out = new Set<number>();
  for (let i = md.indexOf('@'); i !== -1; i = md.indexOf('@', i + 1)) {
    // `\@` is a character, and the word after it a word; nor is an `@` in a
    // link's address or in code a citation or a reference.
    if (escapedAt(md, i) || inSorted(skip, i)) continue;
    const e = atEnd(md, i, out.has(i));
    if (e >= 0) out.add(e);
  }
  return out;
}

// How many line breaks one link's address may hold: Pandoc has no limit, and
// this one keeps the reading of an opening that never closes linear.
const MAX_ADDRESS_BREAKS = 8;

/** The address of a link, and the offset past the `)` that closes it. */
interface LinkTarget {
  address: Range;
  end: number;
}

/**
 * The link destination Pandoc reads at `at` (a `(` right after a link's `]`):
 * the address, and the offset past the `)` that closes it; or null. Pandoc is
 * lenient: a destination may hold spaces that are not followed by a quote
 * mark or `)`, balanced parentheses and line breaks (each a space), and it may
 * stand on a line of its own inside the parentheses.
 *
 * Where the link ends is as strict. An address in angle brackets (a `<` right
 * after the spaces that follow the `(`) ends at its `>`; an optional title may
 * follow, on the same line or the next, and then only spaces before the `)`.
 * Any other address runs on over line breaks, quote marks included, until a
 * space and a quote mark, or the `)`: a title is a quoted string after a
 * space on the line the address ends on, and only spaces may stand between it
 * and the `)`. So `[x](url "t"` and a line break and `)` is no link, and
 * Pandoc prints the quotation `"t"` in it.
 *
 * `inContainer` says how the lines after the first are read. Off, they are
 * the lines of a paragraph as typed, and a title is on one line: the reading
 * that decides what is markup. On, they are the lines of a paragraph in a list
 * item or a block quote, a reading of addresses only: each later line is read
 * with its indentation and its block quote marks taken off, as Pandoc reads
 * such a paragraph (a quote mark that starts a line is then part of the
 * address, not a title after a space), and a title may run over a line break,
 * never over a blank line. `broke` is whether the reading came to a line
 * break: where it did not, no other reading of the lines could end differently.
 */
function readLinkTarget(md: string, at: number, inContainer: boolean): { link: LinkTarget | null; broke: boolean } {
  let broke = false;
  // The offset past the spaces and tabs from `i`.
  const spacesEnd = (i: number): number => {
    while (md[i] === ' ' || md[i] === '\t') i += 1;
    return i;
  };
  // Where the text of the line that starts at `i` begins: past its indentation, and in a container past its block quote marks.
  const textStart = (i: number): number => {
    i = spacesEnd(i);
    while (inContainer && md[i] === '>') i = spacesEnd(i + 1);
    return i;
  };
  // The offset past the spaces from `i`, and past one line break and the text's indentation after it.
  const lineEnd = (i: number): number => {
    const j = spacesEnd(i);
    if (md[j] !== '\n') return j;
    broke = true;
    return textStart(j + 1);
  };
  // Whether a line break at `k` may be one inside the address: Pandoc reads it
  // as a space, but a blank line ends the paragraph, and a `)` at the start
  // of the next line is the end. Each break read is counted, so that a `](`
  // with no end is read for a few lines at most.
  const continues = (k: number, breaks: number): boolean => {
    broke = true;
    const next = textStart(k + 1);
    return breaks < MAX_ADDRESS_BREAKS && next < md.length && !'\n)'.includes(md[next]!);
  };
  // The offset past a title in quotes that starts at `t`, or -1: it ends at a mark no word follows, on its line or, where it may run on, a line that is not blank.
  const titleEnd = (t: number): number => {
    const quote = md[t];
    if (quote !== '"' && quote !== "'") return -1;
    for (let k = t + 1, breaks = 0; k < md.length;) {
      const ch = md[k];
      if (ch === '\n') {
        broke = true;
        if (!inContainer || breaks++ >= MAX_ADDRESS_BREAKS) return -1;
        k = textStart(k + 1);
        if (md[k] === '\n') return -1;
      } else if (ch === quote && !isWordChar(md[k + 1])) {
        return k + 1;
      } else {
        k += ch === '\\' && md[k + 1] !== '\n' ? 2 : 1;
      }
    }
    return -1;
  };
  // The link with `address` where only spaces stand between `from` (the end of the address or of its title) and the `)`.
  const closed = (address: Range, from: number): { link: LinkTarget | null; broke: boolean } =>
    ({ link: md[from] === ')' ? { address, end: from + 1 } : null, broke });
  let q = spacesEnd(at + 1);
  let angle = -1;
  if (md[q] === '<') {
    for (let k = q + 1, breaks = 0; k < md.length; k += 1) {
      if (md[k] === '>') { angle = k; break; }
      if (md[k] === '\n' && !continues(k, breaks++)) break;
    }
  }
  if (angle !== -1) {
    const end = titleEnd(lineEnd(angle + 1));
    return closed([q + 1, angle], spacesEnd(end === -1 ? angle + 1 : end));
  }
  let from = q;
  for (let breaks = 0; ;) {
    const ch = md[q];
    if (ch === undefined || ch === ')') break;
    if (ch === '\n') {
      if (!continues(q, breaks)) break;
      breaks += 1;
      const next = inContainer ? textStart(q + 1) : q + 1;
      // An address that starts on a later line starts past the marks that line begins with.
      if (inContainer && md.slice(from, q).trim() === '') from = next;
      q = next;
      continue;
    }
    if (ch === '\\' && md[q + 1] !== undefined && md[q + 1] !== '\n') { q += 2; continue; }
    if (ch === '(') {
      let k = q + 1;
      while (k < md.length && md[k] !== ')' && md[k] !== '(' && md[k] !== '\n') k += md[k] === '\\' ? 2 : 1;
      q = md[k] === ')' ? k + 1 : q + 1;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      const k = spacesEnd(q);
      if (md[k] === '"' || md[k] === "'" || md[k] === ')') break;
      q = k;
      continue;
    }
    q += 1;
  }
  const address: Range = [from, q];
  // A title follows a space on the line the address ends on.
  const t = spacesEnd(q);
  if (t > q) {
    const end = titleEnd(t);
    if (end !== -1) return closed(address, spacesEnd(end));
  }
  // With no title the address took in any line break before the `)`.
  return closed(address, lineEnd(q));
}

// Where math may run on to.
//
// Pandoc splits a list into its items, a definition list into its
// definitions, a line block into its lines and a footnote block into its
// notes before it reads any inline markup, so `$...$` never runs from one of
// these into the next, nor out of a definition's term, which is one line.
// Inside one it runs on across any line that is not blank: a line that only
// looks like a nested list item, a `|` line, a rule or a fence is text of the
// same paragraph there, because the formula takes the line break before the
// paragraph could end at it. A closing `$` read as an opener would make math
// of the text up to the next `$`, so both ways matter.

/** A block Pandoc splits off before it reads inlines: a list item, a definition, a line block, a note, a term. */
interface Split {
  /**
   * A block quote's lines are read as a draft of their own: each takes off
   * its `>` mark (and one space after it), and a line with none is a lazy
   * line of the quote's paragraph, read as typed.
   */
  kind: 'item' | 'definition' | 'lines' | 'note' | 'term' | 'quote';
  /**
   * The columns it takes off each later line in its parent's frame: a list
   * item's content column, four for a definition or a note. A line indented
   * less keeps its indentation, as a lazy line does in Pandoc.
   */
  dedent: number;
  /** Its markers stand at most three columns into its parent's frame (false where the block's margin is not known). */
  capped: boolean;
  /** An item whose text's column is not known: a block in a list continues it from its own indentation. */
  marginUnknown?: boolean;
}

/** A line read in the splits of a line above it (mathLines). */
interface InSplits {
  /** How many of the splits it stays in: it ends the one after those. */
  kept: number;
  /** Its indentation and text in the frame inside the splits it stays in. */
  r: number;
  t: string;
  /**
   * How many splits stand outside the frame where the line is blank (it has
   * nothing there, its `>` marks taken off), or Infinity where it is not.
   */
  blankAt: number;
}

/** A line of a block placed in the splits Pandoc makes (mathLines). */
interface Placed {
  /** The splits it ends in. */
  splits: readonly Split[];
  /** How many of them stand outside the frame where it is blank (InSplits.blankAt). */
  blankAt: number;
  /** It opens a block of its frame with a line that may be a definition list's term (termLine). */
  term: boolean;
  /** For a line of a fenced code block in a split, the line that closes it; for a line of an indented one, itself; or -1. */
  fenceTo: number;
  /**
   * The line under it opens a block: it is an ATX heading or a rule that
   * opens one, a setext heading's underline, or a list item with no text
   * after its marker.
   */
  opensUnder: boolean;
  /** The line under it is its setext underline. */
  underlined?: true;
  /**
   * A line under it four columns into its frame is an indented code block:
   * it is a heading, a rule, a fence's closer, or a line of an indented code
   * block or a blank line in one.
   */
  codeUnder?: true;
}

// A list marker, its indentation removed: a bullet, or a number, `#`, a
// letter, a roman numeral or an example label with `.` or `)` or in
// brackets; then a space or the line's end.
const ITEM_MARKER = new RegExp(String.raw`^(?:[-*+]|\((?:${LIST_ORDINAL})\)|(?:${LIST_ORDINAL})[.)])(?= |$)`);
const BULLET_RULE = /^(?:(?:\* *){3,}|(?:- *){3,}|(?:_ *){3,})$/;
// A definition's marker; a footnote's label `[^1]`, which ends a footnote's
// text, and its opening `[^1]:`; a line block's `|`.
const DEFINITION_MARKER = /^[:~] /;
// A definition's marker, or one alone on its line, which may open a definition too.
const DEFINITION_OPENS = /^[:~](?: |$)/;
export const NOTE_LABEL_PATTERN = String.raw`\[\^[^\]\s]+\]`;
const NOTE_LABEL = new RegExp(`^${NOTE_LABEL_PATTERN}`);
const NOTE_OPENS = new RegExp(`${NOTE_LABEL.source}:`);
// A `[^label]:` wherever it stands in a line. No `[` in the label, so that the innermost of nested `[^` marks is
// found, and a long run of them is scanned once.
const NOTE_DEFINED_ANYWHERE = /\[\^[^\]\s[]+\]:/g;
const LINE_OPENS = /^\|(?: |$)/;

/** `text` with each tab widened to the next multiple of four columns, as Pandoc counts them. */
function expandTabs(text: string): string {
  if (!text.includes('\t')) return text;
  let out = '';
  for (const ch of text) out += ch === '\t' ? ' '.repeat(4 - (out.length % 4)) : ch;
  return out;
}

/**
 * The content column of the list item `t` opens, counted from its marker
 * (the marker and one to four spaces after it), or -1 where `t`, a line
 * without its indentation, opens none: a rule, `p. 5`, or a capital with a
 * full stop before a single space (`A. Smith` is a name).
 */
function listContentColumn(t: string): number {
  if (BULLET_RULE.test(t) || /^p\. \d/.test(t)) return -1;
  const m = ITEM_MARKER.exec(t);
  if (!m) return -1;
  const w = m[0].length;
  if (/^[A-Z]\.$/.test(m[0]) && t.length > w + 1 && t[w + 1] !== ' ') return -1;
  if (t.length === w) return w + 1;
  const spaces = /^ */.exec(t.slice(w))![0].length;
  return spaces >= 5 ? w + 1 : w + spaces;
}

/** A line's indentation in columns, and its text after it. */
function indentAndText(text: string): { indent: number; t: string } {
  const wide = expandTabs(text);
  const t = wide.trimStart();
  return { indent: wide.length - t.length, t };
}

/** The indentation and text of `t`, a line of a block quote, after its `>` mark (and one space after it). */
function afterQuoteMark(t: string): { indent: number; t: string } {
  return indentAndText(t.slice(t[1] === ' ' ? 2 : 1));
}

/**
 * How far a definition's text stands in from its frame, on the line `t`
 * that opens the definition with its marker at column `col`: the marker
 * takes the spaces up to the fourth column, or all of them where there are
 * fewer, and the rest indent the text.
 */
function definitionTextIndent(t: string, col: number): number {
  return Math.max(0, /^ */.exec(t.slice(1))![0].length - Math.max(1, 3 - col));
}

/**
 * How far a note's text stands in from its frame, on the line `text` that
 * opens the note: Pandoc takes four spaces or a tab after the `[^1]:`, or
 * none where there are fewer, and the rest indent the text, so
 * `[^1]:  # H` is a paragraph and `[^1]:    # H` a heading.
 */
function noteTextIndent(text: string): number {
  const after = /\[\^[^\]\s]+\]:([ \t]*)/.exec(text)?.[1] ?? '';
  return indentWidth(after.startsWith('\t') ? after.slice(1) : after.startsWith('    ') ? after.slice(4) : after);
}

/** Whether `text` opens a definition at its list's margin. */
function definitionLine(text: string): boolean {
  const { indent, t } = indentAndText(text);
  return indent <= 2 && DEFINITION_MARKER.test(t);
}

// The block-level tags Pandoc reads as raw HTML blocks.
const HTML_BLOCK_TAGS = String.raw`address|applet|area|article|aside|audio|blockquote|body|button|canvas|caption|center|col|colgroup|dd|del|details|dir|div|dl|dt|embed|fieldset|figcaption|figure|footer|form|frameset|h[1-6]|head|header|hgroup|hr|html|iframe|ins|isindex|li|main|map|menu|meta|nav|noframes|noscript|object|ol|output|p|pre|progress|script|section|source|style|summary|svg|table|tbody|td|textarea|tfoot|th|thead|tr|ul|video`;
// A line Pandoc reads as a raw HTML block of its own: a block-level tag
// (opening or closing) with nothing after it, a processing instruction, or
// a whole comment. With text after the tag, the line may still be a term.
const HTML_BLOCK_LINE = new RegExp(
  String.raw`^(?:<\/?(?:${HTML_BLOCK_TAGS})(?:[ \t][^>]*)?\/?>|<\?.*\?>|<!--.*-->)[ \t]*$`,
  'i',
);

/**
 * Whether a line, `t` after its `indent`, is text Pandoc may read as a
 * paragraph's line: indented less than code is, not blank, and not a line
 * block's line, a note, a block quote, a rule or a raw HTML block. A heading,
 * a list item, a definition and a fence are told apart by the callers, which
 * each ask what else they take for text.
 */
function paragraphLine(indent: number, t: string): boolean {
  return indent < 4 && t !== '' && !LINE_OPENS.test(t) && !NOTE_OPENS.test(t) && !t.startsWith('>') && !BULLET_RULE.test(t) &&
    !HTML_BLOCK_LINE.test(t);
}

/**
 * Whether `text`, the first line of a block, may be a definition list's
 * term: text Pandoc reads as a paragraph's line, not a heading, a list item,
 * a line block's line, a note, a block quote, a rule or a raw HTML block. A
 * fence that never closes is text, so it may be one.
 */
function termLine(text: string): boolean {
  const { indent, t } = indentAndText(text);
  return paragraphLine(indent, t) && !(indent === 0 && ATX_LINE.test(t)) && listContentColumn(t) < 0;
}

// A bullet's marker: a line that opens with one is a list item, whose text a
// line of `=` or `-` under it heads, not the item.
const BULLET_ITEM = /^[-*+](?:[ \t]|$)/;

/** The ATX heading that `line` is: its `#` marks, then its text with the closing marks taken off. */
function atxHeading(line: MdLine): Heading {
  const level = /^#+/.exec(line.text)![0].length;
  return {
    start: line.start,
    end: line.start + line.text.length,
    level,
    text: line.text.slice(level).replace(/[ \t]+#+[ \t]*$/, '').trim(),
    setext: false,
  };
}

/**
 * Whether `text`, the line above a setext heading's underline, may be the
 * heading's text: any line that opens no block of its own. Pandoc reads a
 * heading before a numbered list item, so `1986. Head` over `---` is a
 * heading, and a bullet's item is not (`- a` over `---` is a list).
 */
function setextText(text: string): boolean {
  const { indent, t } = indentAndText(text);
  return paragraphLine(indent, t) && !ATX_LINE.test(t) && !BULLET_ITEM.test(t) && !DEFINITION_OPENS.test(t) && !FENCE_OPEN.test(text);
}

/**
 * Whether a block that opens with a definition's marker at each line of
 * `ls` continues a definition list. Pandoc reads it as a paragraph
 * otherwise. One blank line must stand between it and a one-line term, or a
 * block of the same list: a term with a definition right under it, one that
 * opens with a definition that continues the list, or a definition's
 * indented text, which may stand after any number of blank lines. A
 * definition line further down a paragraph, a list item or a code block
 * above is text there. Each block's answer depends only on the block above
 * it, so one pass from the top decides every block.
 */
function definitionBlocks(ls: readonly MdLine[]): (line: number) => boolean {
  const blank = (i: number): boolean => BLANK_TEXT.test(ls[i]!.text);
  // The last line of each block that a `:` block one blank line under it continues.
  const continued = new Set<number>();
  // For the block above: whether a `:` block one blank line under it, and a
  // definition's indented text any number of blank lines under it, continue
  // the list.
  let asDefinition = false;
  let asIndentedText = false;
  let above = -1; // the block above's last line
  for (let start = 0; start < ls.length; start += 1) {
    if (blank(start)) continue;
    let end = start;
    while (end + 1 < ls.length && !blank(end + 1)) end += 1;
    // This block, as a definition and as a definition's indented text.
    const ownDefinition: boolean = asDefinition && above === start - 2;
    const ownIndentedText: boolean = asIndentedText;
    // A term and its definition, whatever follows them in the block. A line
    // that opens with `:` is a term too when a definition follows it.
    const term = termLine(ls[start]!.text) && fenceCloser(ls, start, end) < 0;
    if (term && start < end && definitionLine(ls[start + 1]!.text)) asDefinition = asIndentedText = true;
    else if (definitionLine(ls[start]!.text)) asDefinition = asIndentedText = ownDefinition;
    else if (ls.slice(start, end + 1).every((l) => indentAndText(l.text).indent >= 4)) asDefinition = asIndentedText = ownIndentedText;
    else {
      // A term alone, one line (termLine).
      asDefinition = start === end && term;
      asIndentedText = false;
    }
    if (asDefinition) continued.add(end);
    above = end;
    start = end;
  }
  // A block two lines under a block's last line has one blank line between them.
  return (line) => continued.has(line - 2);
}

/**
 * Where math that opens in the block at line `first` may run on to:
 * `endsAt(a, b, escaped)` says whether math that opens on line `a` ends at
 * the line break before line `b`, a later line of the same block, or one a
 * backslash took (`escaped`), which runs on past a blank line, in a block
 * quote too. Each line is placed in the splits Pandoc makes (Placed,
 * Split), from the block's first line down, once math that opens in the
 * block asks. `inList` says the block is in a list whose margin is not
 * known; `closedFence(i)` that a fence opening at line `i` closes;
 * `continuesDefinitions(i)` that a block opening with a definition at line
 * `i` continues a definition list (definitionBlocks); `inInline(o)` that
 * offset `o` is in math or code read earlier, so a line that starts there
 * opens nothing. `rawFormats` is the block reading's.
 */
function mathLines(
  ls: readonly MdLine[],
  first: number,
  inList: boolean,
  closedFence: (line: number) => boolean,
  continuesDefinitions: (line: number) => boolean,
  inInline: (offset: number) => boolean,
  rawFormats: boolean,
): (a: number, b: number, escaped: boolean) => boolean {
  const placed: Placed[] = []; // each line's, from `first` on
  const indents: Array<{ indent: number; t: string }> = []; // each line's, from `first` on
  const indentOf = (line: number): { indent: number; t: string } => (indents[line - first] ??= indentAndText(ls[line]!.text));
  // A block that opens at the margin with no list marker stands in no list
  // item, whatever list is above it: a `:` or `[^1]:` line there opens a
  // definition or a note only as it would outside a list.
  const head = indentOf(first);
  const listed = inList && (head.indent > 0 || listContentColumn(head.t) >= 0);
  // Line `line` read in `splits`, the line above it blank outside
  // `blankAbove` of them (InSplits). It ends the outermost split that it
  // opens a sibling of or that cannot run on into it: after a blank line, a
  // line indented less than an item's, a definition's or a note's text ends
  // it, and a line blank outside a block quote ends the quote.
  const walk = (splits: readonly Split[], line: number, blankAbove: number): InSplits => {
    let { indent: r, t } = indentOf(line);
    let blankAt = t === '' ? 0 : Infinity;
    for (let k = 0; k < splits.length; k += 1) {
      const s = splits[k]!;
      if (s.kind === 'quote') {
        if (t === '') return { kept: k, r, t, blankAt };
        if (r <= 3 && t.startsWith('>')) {
          ({ indent: r, t } = afterQuoteMark(t));
          if (t === '') blankAt = k + 1;
          continue;
        }
        // A lazy line, its spaces taken off, unless it opens a backtick fence
        // that closes at the margin, or, in a list, a list item, or then
        // opens with `>`: Pandoc ends the quote there.
        const inItem = listed || splits.slice(0, k).some((x) => x.kind === 'item');
        if (t.startsWith('>') || (r === 0 && t.startsWith('```') && closedFence(line)) || (inItem && listContentColumn(t) >= 0)) {
          return { kept: k, r, t, blankAt };
        }
        r = 0;
        continue;
      }
      const afterBlank = blankAbove <= k && t !== '';
      const ends =
        s.kind === 'term' ||
        (s.kind === 'item' && r < s.dedent &&
          ((afterBlank && !s.marginUnknown) || (listContentColumn(t) >= 0 && (!s.capped || r <= 3)) || closedFence(line))) ||
        (s.kind === 'definition' && ((afterBlank && r < s.dedent) || (DEFINITION_MARKER.test(t) && (!s.capped || r <= 2)))) ||
        (s.kind === 'note' && ((afterBlank && r < s.dedent) || (NOTE_LABEL.test(t) && r <= 3))) ||
        (s.kind === 'lines' && (r === 0 || afterBlank));
      if (ends) return { kept: k, r, t, blankAt };
      if (r >= s.dedent) r -= s.dedent;
    }
    return { kept: splits.length, r, t, blankAt };
  };
  // Pandoc reads a block quote's text, a list item's, a definition's and a
  // note's as a draft of its own, so a fence that opens a block there opens
  // a code block as at the margin, however far the split's text is
  // indented. Its closer is the first later line that closes it in the same
  // frame (`splits`), with no line between that leaves the frame; with none,
  // the fence is text. A search that found no closer saw no run of `ch` as
  // long as the fence's, so a later fence of the same frame and `ch`, no
  // shorter, has none either (`noCloser`).
  const noCloser = new Map<string, { to: number; longest: number }>();
  const splitFenceCloser = (splits: readonly Split[], line: number, ch: string, size: number): number => {
    const frame = `${ch}${splits.map((s) => `${s.kind}:${s.dedent}:${s.capped}:${s.marginUnknown === true}`).join('|')}`;
    const seen = noCloser.get(frame);
    if (seen !== undefined && line < seen.to && size > seen.longest) return -1;
    let longest = 0; // the longest run of `ch` alone on a line passed over
    let blankAbove = Infinity;
    let k = line + 1;
    for (; k < ls.length; k += 1) {
      const at = walk(splits, k, blankAbove);
      if (at.kept < splits.length) break;
      const run = at.r <= 3 ? runLength(at.t, 0, ch) : 0;
      if (run > 0 && BLANK_TEXT.test(at.t.slice(run))) {
        if (run >= size) return k;
        longest = Math.max(longest, run);
      }
      blankAbove = at.blankAt;
    }
    noCloser.set(frame, { to: k, longest });
    return -1;
  };
  // The splits line `line` ends in, given those of the line before it.
  const place = (above: Placed | undefined, line: number): Placed => {
    const j = line - first;
    const before = above?.splits ?? [];
    // The line stays in the splits of the line above, and opens nothing there.
    const stays = (more: Partial<Placed> = {}): Placed => ({
      splits: before, blankAt: more.blankAt ?? walk(before, line, Infinity).blankAt, term: false, fenceTo: -1, opensUnder: false, ...more,
    });
    // A line of a fenced code block in a split, up to its closer, is code:
    // it opens nothing, and the line after the closer opens a block.
    if (above !== undefined && above.fenceTo >= line) {
      return stays({ fenceTo: above.fenceTo, ...(above.fenceTo === line ? { codeUnder: true } : {}) });
    }
    // A setext underline under a heading or a rule ends that heading, so the
    // line under it opens a block (`> ***` / `> -` / `> - a $x`).
    if (above?.underlined === true) return stays({ opensUnder: true, codeUnder: true });
    // Under a heading, a rule or a code block, a line four columns into its
    // frame is an indented code block, and a blank line under one keeps it
    // open (`> # H` / `>     code $x`).
    if (above?.codeUnder === true) {
      const at = walk(before, line, Infinity);
      if (at.kept === before.length && (at.t === '' ? above.fenceTo === line - 1 : at.r >= 4)) {
        return stays({ blankAt: at.blankAt, fenceTo: at.t === '' ? -1 : line, codeUnder: true });
      }
    }
    // After the first line, a line in no split opens none: a line opens one
    // only where it ends one or stands in a list item.
    if (j > 0 && (before.length === 0 || inInline(ls[line]!.start))) return stays();
    // Where the line above is blank in the splits it ends in: in the same
    // frames as in those it was read in, as a blank line opens none.
    const blankAbove = above?.blankAt ?? Infinity;
    const at = walk(before, line, blankAbove);
    const keep = at.kept;
    const ended = before[keep]?.kind;
    const out = before.slice(0, keep);
    let { t, r } = at;
    // A block in a list that opens with no marker continues an item whose
    // content column is its own indentation.
    if (j === 0 && listed && listContentColumn(t) < 0) {
      out.push({ kind: 'item', dedent: r, capped: false, marginUnknown: true });
      r = 0;
    }
    const lineStart = out.length;
    // A line under one blank where it stands opens a block there, as does
    // one that ends a note (it opens with a note's label), and one under a
    // code block's closer, a heading, a rule or an item with no text: Pandoc
    // reads the item's text from the next line, so a term or a list item
    // there is one (`> - ` / `:   a $x` / `: [@k] y$`).
    const afterBlank = blankAbove <= keep;
    let fresh = j === 0 || ended === 'lines' || ended === 'term' || ended === 'note' || afterBlank || above?.fenceTo === line - 1 ||
      above?.opensUnder === true;
    let term = false;
    // Whether the next line is a setext underline in `splits`, at its own column.
    const underlinedIn = (splits: readonly Split[]): boolean => {
      if (line + 1 >= ls.length) return false;
      const n = walk(splits, line + 1, Infinity);
      return n.kept === splits.length && n.r === 0 && SETEXT_UNDERLINE.test(n.t);
    };
    // Whether the next line opens a definition in `splits`.
    const definitionUnder = (splits: readonly Split[]): boolean => {
      if (line + 1 >= ls.length) return false;
      const n = walk(splits, line + 1, Infinity);
      return n.kept === splits.length && DEFINITION_MARKER.test(n.t) && n.r <= 2;
    };
    let setext = false; // the line is a setext heading's text
    for (;;) {
      const capped = out.length > 0 || !listed;
      const top = out.at(-1)?.kind;
      const w = listContentColumn(t);
      // A list item opens a block, continues a list (a sibling), or, in a
      // list item's paragraph, opens a nested list.
      if (w >= 0 && (!capped || r <= 3) && (fresh || ended === 'item' || top === 'item')) {
        // A marker with nothing after it takes no space: Pandoc reads the
        // item's later lines in from the column right after it.
        out.push({ kind: 'item', dedent: r + (t.length === w - 1 ? w - 1 : w), capped });
        ({ indent: r, t } = indentAndText(t.slice(w)));
        fresh = true;
        continue;
      }
      // A definition follows its term or another definition, or opens a
      // block that continues a definition list: at the top of the block, or
      // one blank line under a term of one line in the same frame.
      const opensBlock = j === 0 && out.length === lineStart;
      const twoAbove = j >= 2 ? placed[j - 2]! : undefined;
      const underTerm = afterBlank && out.length === keep && twoAbove?.splits.length === keep && twoAbove.term;
      if (DEFINITION_MARKER.test(t) && (!capped || r <= 2) &&
        ((opensBlock && (listed || continuesDefinitions(first))) || underTerm || ended === 'definition' || ended === 'term')) {
        out.push({ kind: 'definition', dedent: 4, capped });
        r = definitionTextIndent(t, r);
        t = t.slice(1).trimStart();
        fresh = true;
        continue;
      }
      // A note opens at the margin, or in a block quote there, unless a
      // setext underline under it makes it a heading's text, or a definition
      // under it a term: Pandoc reads headings and definition lists first.
      if (NOTE_OPENS.test(t) && r <= 3 && out.every((s) => s.kind === 'quote') && !listed && fresh && !definitionUnder(out)) {
        if (underlinedIn(out)) {
          setext = true;
          break;
        }
        out.push({ kind: 'note', dedent: 4, capped: true });
        t = t.slice(t.indexOf(':') + 1).trimStart();
        r = noteTextIndent(ls[line]!.text);
        fresh = true;
        continue;
      }
      if (fresh && r === 0 && LINE_OPENS.test(t)) {
        out.push({ kind: 'lines', dedent: 0, capped: true });
        break;
      }
      // A block quote opens a block; its text after the `>` is read as a
      // draft of its own.
      if (fresh && r <= 3 && t.startsWith('>')) {
        out.push({ kind: 'quote', dedent: 0, capped: true });
        ({ indent: r, t } = afterQuoteMark(t));
        continue;
      }
      // In a split, a fence that opens a block and closes there opens a
      // code block, so a `$` in it opens no math (`> ~~~` / `> code $x`).
      // At the margin the blocks are read before math is (readStructure).
      const blockStart = fresh && r <= 3 && out.length > 0;
      const fence = blockStart ? FENCE_OPEN.exec(t) : null;
      if (fence && opensFence(fence[2]!, rawFormats)) {
        const closer = splitFenceCloser(out, line, fence[1]![0]!, fence[1]!.length);
        if (closer > line) return { splits: out, blankAt: at.blankAt, term: false, fenceTo: closer, opensUnder: false };
      }
      if (fresh && t !== '') term = termLine(' '.repeat(r) + t);
      // A paragraph's first line is a term when a definition follows it, but
      // an ATX heading is none: Pandoc reads headings first, and math in one
      // runs on into the line under it (`# H $x` / `: y$`). Otherwise a
      // heading or a rule that opens a block in a split is a block of one
      // line, and the line under it opens one. Pandoc reads an ATX heading
      // only at its block's own column (`>  # H` is text), and a heading or
      // a rule with a setext underline under it is that heading's text, so
      // the line under the underline opens a block.
      const atx = r === 0 && ATX_LINE.test(t);
      if (fresh && t !== '' && !atx && definitionUnder(out)) {
        out.push({ kind: 'term', dedent: 0, capped: true });
      } else if (blockStart && (atx || BULLET_RULE.test(t))) {
        setext = underlinedIn(out);
        if (!setext) return { splits: out, blankAt: at.blankAt, term, fenceTo: -1, opensUnder: true, codeUnder: true };
      }
      break;
    }
    if (setext) return { splits: out, blankAt: at.blankAt, term, fenceTo: -1, opensUnder: false, underlined: true };
    const emptyItem = t === '' && out.length > lineStart && out.at(-1)!.kind === 'item';
    return { splits: out, blankAt: at.blankAt, term, fenceTo: -1, opensUnder: emptyItem };
  };
  return (a, b, escaped) => {
    for (let line = first + placed.length; line <= a; line += 1) placed.push(place(placed.at(-1), line));
    // Math does not open in a code block: a `$` there is code.
    if (placed[a - first]!.fenceTo >= 0) return true;
    const splits = placed[a - first]!.splits;
    // The line above `b` stays in every split, or the math would have ended there.
    const at = walk(splits, b, walk(splits, b - 1, Infinity).blankAt);
    // A line blank inside the splits ends the paragraph, unless a backslash
    // took the line break before it.
    return at.kept < splits.length || (!escaped && at.blankAt <= at.kept);
  };
}

/**
 * The end of TeX math that opens at `at` (a `$`) on line `line`, or -1:
 * `$...$` with no space inside either `$` and no digit after the closing one,
 * or `$$...$$`, neither across a blank line nor into a line where Pandoc
 * splits the block, as `endsAt` says (mathLines).
 */
function mathEnd(md: string, at: number, line: number, endsAt: (a: number, b: number, escaped: boolean) => boolean): number {
  const display = md[at + 1] === '$';
  let q = at + (display ? 2 : 1);
  if (!display && (q >= md.length || /\s/.test(md[q]!))) return -1;
  for (let b = line; q < md.length; q += 1) {
    const ch = md[q]!;
    if (ch === '\\') {
      // A backslash takes the next character, a line break too (Pandoc then
      // reads on past a blank line), but not into a block Pandoc split off.
      // Pandoc reads a CRLF line break as a `\n` one, so the backslash takes
      // the `\r` with the `\n`.
      if (md[q + 1] === '\r' && md[q + 2] === '\n') q += 1;
      if (md[q + 1] === '\n') {
        b += 1;
        if (endsAt(line, b, true)) return -1;
      }
      q += 1;
      continue;
    }
    if (ch === '\n') {
      b += 1;
      if (endsAt(line, b, false)) return -1;
    }
    if (ch !== '$') continue;
    if (display) return md[q + 1] === '$' ? q + 2 : -1;
    if (/\s/.test(md[q - 1]!) || /\d/.test(md[q + 1] ?? '')) return -1;
    return q + 1;
  }
  return -1;
}

/** How a block's backticks may be read. */
interface Reading {
  /** A code span may run on past a line break. */
  crossLines: boolean;
  /** In a list, a code span stops at a line that opens the next item. */
  listStops: boolean;
  /** Links, math, raw HTML and autolinks hold backticks that open nothing. */
  constructs: boolean;
}

/** The reading that follows Pandoc's rules. */
const PANDOC_READING: Reading = { crossLines: true, listStops: true, constructs: true };
// The readings an inline code span must also have to count as code: what
// Pandoc would make of the backticks if a line break, a list item or a
// construct were read otherwise than the rules above guess.
const OTHER_READINGS: readonly Reading[] = [
  { crossLines: true, listStops: false, constructs: true },
  { crossLines: true, listStops: true, constructs: false },
  { crossLines: true, listStops: false, constructs: false },
  { crossLines: false, listStops: false, constructs: true },
  { crossLines: false, listStops: false, constructs: false },
];

interface BlockScan {
  code: Range[];
  /** Link targets, autolinks and raw HTML: not prose. */
  markup: Range[];
  /**
   * The addresses a link, an image, an autolink and a tag's attribute give
   * (linkDestinations), whatever form the destination takes: a lax one is
   * markup only where the strict reading agrees with it.
   */
  links: Range[];
  math: Range[];
  /** The last line of the block. */
  last: number;
  /** The block ended because a fence opens on the next line. */
  fenceNext: boolean;
  /** The block ended after a rule or a setext heading's underline. */
  ruleEnd: boolean;
}

interface BlockContext {
  heading: boolean;
  /** A rule or a setext heading's underline ends the block after it. */
  endsAtRule: boolean;
  /** A tilde fence on the next line ends the block, as a backtick one does. */
  tildeInterrupts: boolean;
  /** A fence with a raw format opens a code block (BlockReading). */
  rawFormats: boolean;
  /** The block is in a list for sure. */
  inList: boolean;
  /** The index of the line that closes a fence opening at a line, or -1. */
  fenceEnd: (line: number) => number;
  /** Whether a block opening with a definition at a line continues a definition list (definitionBlocks). */
  continuesDefinitions: (line: number) => boolean;
}

/**
 * The inline code spans, markup and math of the block of prose that starts at
 * line `first`, with its backticks read as `r` says. With `last` < 0 the block
 * runs as far as Pandoc's paragraph would: to a blank line, a backtick fence
 * (or, as `ctx` says, a tilde one, or a rule or a setext underline), the next
 * list item in a list, or the end of a heading's line. Otherwise it ends at
 * line `last`.
 */
function scanBlock(md: string, ls: readonly MdLine[], first: number, ctx: BlockContext, r: Reading, last = -1): BlockScan {
  const out: BlockScan = { code: [], markup: [], links: [], math: [], last: first, fenceNext: false, ruleEnd: false };
  const fixed = last >= 0;
  // Whether a code span may run on from line `li` to the next.
  const spanContinues = (li: number): boolean => {
    const nx = li + 1;
    if (!r.crossLines || nx >= ls.length || (fixed && nx > last)) return false;
    if (BLANK_TEXT.test(ls[nx]!.text)) return false;
    return !(r.listStops && ctx.inList && OPENS_ITEM.test(ls[nx]!.text));
  };
  let li = first;
  let p = ls[first]!.start;
  let keyEnd = -1; // where the last citation key read ended
  const opens: number[] = []; // where each open bracket that may be a link's text opened
  const advanceTo = (q: number): void => { p = q; while (li < ls.length - 1 && ls[li]!.end < p) li += 1; };
  // Where math that opens in the block may run on to.
  const mathEndsAt = mathLines(
    ls, first, ctx.inList, (i) => ctx.fenceEnd(i) >= 0, ctx.continuesDefinitions, (o) => inSorted(out.math, o) || inSorted(out.code, o),
    ctx.rawFormats,
  );
  for (;;) {
    if (p >= ls[li]!.end) {
      const nx = li + 1;
      if (nx >= ls.length || (fixed && nx > last)) break;
      if (!fixed) {
        if (BLANK_TEXT.test(ls[nx]!.text) || ctx.heading) break;
        if (ctx.endsAtRule && RULE_LINE.test(ls[li]!.text)) { out.ruleEnd = true; break; }
        const opener = ls[nx]!.text.trimStart();
        if ((opener.startsWith('```') || (ctx.tildeInterrupts && opener.startsWith('~~~'))) && ctx.fenceEnd(nx) >= 0) { out.fenceNext = true; break; }
        if (ctx.inList && OPENS_ITEM.test(ls[nx]!.text)) break;
      }
      li = nx;
      p = ls[nx]!.start;
      continue;
    }
    const c = md[p]!;
    if (c === '\\') {
      p += p + 1 < ls[li]!.end && ESCAPABLE.test(md[p + 1]!) ? 2 : 1;
      continue;
    }
    // A citation key is read whole, `$`, `<` and braces in it included; an
    // `@word` after a word is an example reference.
    if (c === '@') {
      const e = atEnd(md, p, p === keyEnd);
      if (e >= 0 && e <= ls[li]!.end) {
        p = keyEnd = e;
        continue;
      }
    }
    if (c === '`') {
      const n = runLength(md, p, '`');
      let q = p + n;
      let lj = li;
      let close = -1;
      const seen = new Set<number>(); // the lengths of the runs passed over
      for (;;) {
        if (q >= ls[lj]!.end) {
          if (!spanContinues(lj)) break;
          lj += 1;
          q = ls[lj]!.start;
          continue;
        }
        if (md[q] === '`') {
          const m = runLength(md, q, '`');
          if (m === n) { close = q + m; break; }
          seen.add(m);
          q += m;
          continue;
        }
        q += 1;
      }
      if (close >= 0) {
        out.code.push([p, close]);
        p = close;
        li = lj;
      } else {
        // As in Pandoc, a run that closes nothing is one literal backtick,
        // and the rest of the run may open a shorter span: the longest that
        // a run passed over can close, as the same search would find.
        let shorter = 0;
        for (const m of seen) if (m < n && m > shorter) shorter = m;
        p += shorter > 0 ? n - shorter : n;
      }
      continue;
    }
    if (r.constructs && (c === '<' || c === '$' || c === '[' || c === ']')) {
      const blockEnd = fixed ? ls[last]!.end : md.length;
      // What the construct `re` matches where it starts at `p`, if it fits in the block.
      const fits = (re: RegExp): RegExpExecArray | null => {
        re.lastIndex = p;
        const m = re.exec(md);
        return m && p + m[0].length <= blockEnd && m[0].search(BLANK_LINE) === -1 ? m : null;
      };
      // The construct is markup, and the scan goes on past it.
      const construct = (re: RegExp): Range | null => {
        const m = fits(re);
        if (!m) return null;
        const at: Range = [p, p + m[0].length];
        out.markup.push(at);
        advanceTo(at[1]);
        return at;
      };
      // The addresses a tag's attributes give, as spans of the draft: the tag's text `tag` starts at `base`.
      const tagAddresses = (tag: string, base: number): Range[] =>
        [...tag.matchAll(TAG_ADDRESS)].map((m): Range => {
          const [from, to] = m.indices![1] ?? m.indices![2] ?? m.indices![3]!;
          return [base + from, base + to];
        });
      if (c === '<') {
        const autolink = construct(AUTOLINK_AT);
        if (autolink) {
          out.links.push([autolink[0] + 1, autolink[1] - 1]);
          continue;
        }
        if (construct(HTML_COMMENT_AT)) continue;
        const tag = construct(HTML_TAG_AT);
        if (tag) {
          out.links.push(...tagAddresses(md.slice(tag[0], tag[1]), tag[0]));
          continue;
        }
        // What follows is no markup, and the scan goes on through it: where
        // Pandoc knows no such scheme, or reads no tag, what is inside is text.
        const generic = fits(GENERIC_AUTOLINK_AT);
        if (generic) out.links.push([p + 1, p + generic[0].length - 1]);
        const loose = fits(LOOSE_TAG_AT);
        if (loose) out.links.push(...tagAddresses(loose[0], p));
      }
      if (c === '$') {
        const end = mathEnd(md, p, li, mathEndsAt);
        if (end > 0 && end <= blockEnd) {
          out.math.push([p, end]);
          advanceTo(end);
          continue;
        }
      }
      if (c === '[') opens.push(p);
      // `[text](url)` is a link unless its `[` follows a `]`: Pandoc reads
      // `[a][b]` as a reference link, and as text when `b` is not defined.
      const open = c === ']' ? opens.pop() : undefined;
      if (open !== undefined && md[open - 1] !== ']') {
        if (md[p + 1] === '(') {
          const { link: target, broke } = readLinkTarget(md, p + 1, false);
          const link = target && target.end <= blockEnd ? target : null;
          if (link && !opensNoLink(md, open, link.end)) {
            LINK_TARGET_AT.lastIndex = p + 1;
            const strict = LINK_TARGET_AT.exec(md);
            if (strict && p + 1 + strict[0].length === link.end) out.markup.push([p + 1, link.end]);
            out.links.push(link.address);
            advanceTo(link.end);
            continue;
          }
          // The lines of a link that runs over a line break may be read with
          // their indentation and block quote marks off, as Pandoc reads a
          // list item's or a block quote's paragraph, and with a title that
          // runs on: where that gives a link, its address counts. It is no
          // markup and the scan does not go past it, so what it holds is
          // read as any other text (an over-read of the address, never of
          // what is prose).
          const loose = !link && broke ? readLinkTarget(md, p + 1, true).link : null;
          if (loose && loose.end <= blockEnd && !opensNoLink(md, open, loose.end)) out.links.push(loose.address);
        }
      }
    }
    p += 1;
  }
  out.last = li;
  return out;
}

// What may stand before a line's own text in a quote or a list item: the
// marks of its containers and the space between them.
const CONTAINER_MARKS = String.raw`(?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*`;
// A line that opens with a fence's run, in a list item or a quote too, up to
// its info string; and the first name in one that is no info string.
const ANY_FENCE = new RegExp(String.raw`^${CONTAINER_MARKS}(\x60{3,}(?!\x60)(?=[^\x60]*$)|~{3,}(?!~))(.*)$`);
const FENCE_LANGUAGE = /[\p{L}][\p{L}\p{N}_+#-]*/u;

/**
 * The fences of `md` that open no code block, or may open none, for what
 * stands after their run: Pandoc prints the lines under one as text or as a
 * code span. Each with its line, what is typed there, the fence that would
 * open one. `mayOpen` marks one Pandoc may read a code block under after all
 * (FENCE_INFO is the grammar's own rule, and SURELY_NO_INFO the part of
 * Pandoc's it is sure of). A closing
 * brace with a backslash before it is part of the last value, so such a line
 * is never marked `mayOpen`.
 */
export function findFailedFences(md: string): Array<{ line: number; typed: string; write: string; mayOpen?: true }> {
  const { blockCode } = structureOf(md);
  return mdLines(md).flatMap(({ start, text }, i) => {
    const fence = ANY_FENCE.exec(text);
    if (!fence) return [];
    const info = fence[2]!.trimEnd();
    const escapedBrace = info.endsWith('}') && escapedAt(info, info.length - 1);
    // A line inside a block that opened above it is that block's code.
    if (FENCE_INFO.test(info) || inSorted(blockCode, start)) return [];
    // Attributes are written in braces, so an info string with none is read as it stands.
    const sure = escapedBrace || !info.includes('{') || RAW_FORMAT.test(info) || SURELY_NO_INFO.test(info);
    return [{ line: i + 1, typed: `${fence[1]}${info}`.trim(), write: `${fence[1]}${FENCE_LANGUAGE.exec(info)?.[0] ?? ''}`, ...(sure ? {} : { mayOpen: true as const }) }];
  });
}

// ---------------------------------------------------------------------------
// Where a block surely opens
// ---------------------------------------------------------------------------
//
// Three readings take text out of what is checked: an example list's label
// (`(@good) ...`, then `@good`) is no citation, a footnote's mark is no word
// of a quotation, and the body of a fence Pandoc does not read (```` ```{r}
// ````) is code. Each is right only where Pandoc reads the list, the note or
// the code span, and what it reads on a line depends on everything above it
// that may still be open. So each counts only on a line where a block surely
// opens, and from the first line that may open something Pandoc reads across
// blank lines nothing counts: whether it has closed is never worked out. In
// every other place the text is read as it stands, which blocks more.

/** What surely opens in a draft, by one walk down its lines (sureBlocks). */
interface SureBlocks {
  /** Nothing at this offset or after it is sure: the start of the first line that may open something Pandoc reads on past a blank line. */
  limit: number;
  /** The labels example lists define, and where the `@` of each marker that defines one stands. */
  examples: ReadonlySet<string>;
  markers: ReadonlySet<number>;
  /** The labels footnote definitions define. */
  notes: ReadonlySet<string>;
  /** The code spans of the fences Pandoc does not read, from the opening run to the end of the closing one. */
  failedFences: readonly Range[];
  /** Those and the fenced code blocks: where a key is surely code's. */
  code: readonly Range[];
}

// An example list's marker with text after it on its line. The label is
// Pandoc's in plain characters: letters and digits, with a `_` or a `-` only
// before one of them.
const EXAMPLE_LABEL = '[A-Za-z0-9]+(?:[_-][A-Za-z0-9]+)*';
const EXAMPLE_MARKER = new RegExp(String.raw`^(?:\(@(${EXAMPLE_LABEL})\)|@(${EXAMPLE_LABEL})([.)]))[ \t]+\S`);
// A footnote's definition with text on its line, and a label that holds
// nothing Pandoc could read as something else.
const PLAIN_NOTE_LABEL = String.raw`[^\s\[\]^\\\x60$<>@{}|"']+`;
const SURE_NOTE = new RegExp(String.raw`^\[\^(${PLAIN_NOTE_LABEL})\]:[ \t]*\S`);
// An ATX heading of plain words, in which nothing runs on into the next line.
const PLAIN_HEADING = /^#{1,6}[ \t]+[\p{L}\p{N} \t,.:;?!()-]+$/u;
// A footnote's definition with no text on its line (`[^a]:`), at the end of a
// line: the block after a blank line is the note's, and ends where another
// note's definition starts. It is tried once for each run of non-space, at the
// run's first mark, so a long run of open marks is read once.
const EMPTY_NOTE = /(?<!\S)(?:(?!\[\^)\S)*\[\^\S+\]:[ \t]*$/;
// A line of a fence, whatever stands above it or after its run.
const FENCE_RUN_LINE = /^[ \t]*(?:`{3}|~{3})/;
// What after a fence's run surely makes it a code block, and what surely makes
// it none. FENCE_INFO is not Pandoc's own rule: Pandoc reads `{#1}`, `{k=a"b}`
// and attributes that go on on the next line. So a
// line counts only where all of it is plain: a language, then classes, an
// identifier and values with nothing in them to escape; or, for none, a second
// word (`python title="x"`), or braces that open with a word that is no
// attribute (`{r}`, `{r, echo=FALSE}`), with each quotation mark and brace
// closed on the line and no backslash.
const PLAIN_NAME = String.raw`[A-Za-z][\w:.-]*`;
const PLAIN_LANGUAGE = String.raw`[\w.+#~-]+`;
const PLAIN_ATTRIBUTE = String.raw`(?:[#.]${PLAIN_NAME}|${PLAIN_NAME}=(?:[\w.-]+|"\w[\w ,.:+-]*"))(?=[ \t}])[ \t]*`;
const PLAIN_REST = String.raw`(?:[^\\"'{}\x60]|"[^\\"{}\x60]*"|'[^\\'{}\x60]*')*`;
const SURE_INFO = new RegExp(String.raw`^[ \t]*(?:${PLAIN_LANGUAGE}[ \t]*)?(?:\{[ \t]*(?:${PLAIN_ATTRIBUTE})*\}[ \t]*)?$`);
const SURELY_NO_INFO = new RegExp(String.raw`^[ \t]*(?:${PLAIN_LANGUAGE}[ \t]+[^\s\\"'{}\x60]${PLAIN_REST}|(?:${PLAIN_LANGUAGE})?[ \t]*\{[ \t]*${PLAIN_NAME}(?:[ \t,]${PLAIN_REST})?\}[ \t]*)$`);
// A line that may start a footnote's definition.
const MAY_START_NOTE = /^[ \t]*\[\^/;
// A line right under another that makes that one a heading, a table's header
// or a term, and one that makes it a term over a blank line.
const TAKES_LINE_ABOVE = /^(?:[-=|:+ \t]+$|[ \t]*[:~])/;
const DEFINES_LINE_ABOVE = /^[ \t]*[:~](?:[ \t]|$)/;
// A line that ends in a run of dashes, as a table's rule and the opening of a
// metadata block do, inside a list item or a quote too: where text follows
// right under it, the rows may run on over blank lines. A line that starts
// with a word is text (`the first --`), and one with a bar is a pipe table's.
// Only the last dash or two are matched, so a long run is read once.
const DASHES_END = /(?:(?:^|[^\p{L}\p{N}-])-|--)[ \t]*$/u;
const STARTS_WITH_WORD = /^[ \t]*\p{L}{2,}[ ,;]/u;
// What surely ends on the line it stands on: a comment, a tag, and an address
// in angle brackets. None may hold a `<`, so each is whole however the line
// around it is read, and the elements whose text Pandoc reads raw are none.
const WHOLE_MARKUP = new RegExp(
  [
    String.raw`<!--(?!-?>)(?:(?!--)[^<])*-->`,
    String.raw`<\/?(?!(?:pre|script|style|textarea)\b)[a-z][a-z0-9-]*(?:\s+[a-z_:][\w.:-]*(?:\s*=\s*(?:"[^"<]*"|'[^'<]*'|[^\s"'=<>\x60]+))?)*\s*\/?>`,
    String.raw`<(?:https?|ftps?|mailto):[^\s<>"'\x60\\]*>`,
  ].join('|'),
  'gi',
);
const MAY_OPEN_MARKUP = /<[\p{L}/!?]/u;
// What may open a block after a tag on its line (`<div>` and a fence, a rule
// or a table's row): a fence's run, a bar, a backslash, and a sign that no
// letter or digit stands on both sides of (`well-known`).
const MAY_OPEN_AFTER_MARKUP = /`{3}|~{3}|[|\\]|(?<![\p{L}\p{N}])[-=+]|[-=+](?![\p{L}\p{N}])/u;
// A formula in dollar signs on one line, and a TeX command. Out of a formula
// a command may take arguments, or be an environment, past a blank line. (The
// export's reader reads none; plain Pandoc does.)
const LINE_FORMULA = /(?<![^\s(])\$\$?(?![\s$])((?:[^$\\`]|\\.)*?)(?<!\s)\$\$?(?![\d$])/gu;
const TEX_COMMAND = /\\\p{L}/u;

/** Whether the brackets and braces of `text` pair off. */
function bracketsPair(text: string): boolean {
  const open: string[] = [];
  for (const ch of text) {
    if (ch === '{' || ch === '[') open.push(ch);
    else if ((ch === '}' || ch === ']') && open.pop() !== (ch === '}' ? '{' : '[')) return false;
  }
  return open.length === 0;
}

/**
 * Whether line `i` may open something Pandoc reads on past a blank line: raw
 * HTML or a comment, a TeX command, a table or a metadata block, a footnote's
 * empty definition, or a line break escaped before a blank line.
 */
function mayRunOn(ls: readonly MdLine[], i: number): boolean {
  const { text } = ls[i]!;
  const next = ls[i + 1]?.text;
  if (next !== undefined && BLANK_TEXT.test(next) && /\\[ \t]*$/.test(text)) return true;
  if (!STARTS_WITH_WORD.test(text) && (EMPTY_NOTE.test(text) || (next !== undefined && !BLANK_TEXT.test(next) && DASHES_END.test(text) && !text.includes('|')))) return true;
  if (text.includes('<')) {
    const rest = text.replace(WHOLE_MARKUP, '\uFFFF');
    if (MAY_OPEN_MARKUP.test(rest) || (rest !== text && MAY_OPEN_AFTER_MARKUP.test(rest))) return true;
  }
  return TEX_COMMAND.test(text) && TEX_COMMAND.test(text.replace(LINE_FORMULA, (m, tex: string) => (bracketsPair(tex) ? '' : m)));
}

/**
 * The last line of the code that the fence on line `i`, at the margin where a
 * block opens, surely holds, and the offset where the code ends; `failed` where
 * Pandoc reads no fence there but a code span in a paragraph (which `alone`
 * says the line may open). A raw format's fence opens a block unless Pandoc is
 * told not to read one (RAW_FORMAT), so its span counts only where the block
 * would end with it. Null where a line of the span could end it anywhere else:
 * one that may start a footnote, or that holds a run that might close it.
 */
function sureFence(ls: readonly MdLine[], i: number, alone: boolean): { line: number; end: number; failed: boolean } | null {
  const [, run, info] = /^(`{3,}|~{3,})(.*)$/.exec(ls[i]!.text) ?? [];
  if (!run) return null;
  const rawFormat = RAW_FORMAT.test(info!);
  const failed = rawFormat || SURELY_NO_INFO.test(info!);
  if (failed ? !alone || run[0] !== '`' : !SURE_INFO.test(info!)) return null;
  // A code span ends at a run wherever it stands, a block at a line of one.
  const closer = new RegExp(`${failed ? '' : '^[ \\t]*'}${run[0]}{${run.length},}`);
  for (let j = i + 1; j < ls.length; j += 1) {
    const { start, text } = ls[j]!;
    if (MAY_START_NOTE.test(text) || (failed && BLANK_TEXT.test(text))) return null;
    const close = closer.exec(text);
    if (!close) continue;
    const after = close.index + close[0].length;
    const atMargin = close[0][0] === run[0] && close.index === 0;
    const closes = BLANK_TEXT.test(text.slice(after)) && (failed ? close[0] === run && (!rawFormat || atMargin) : atMargin);
    return closes ? { line: j, end: failed ? start + after : ls[j]!.end, failed } : null;
  }
  return null;
}

/**
 * What surely opens in the lines `ls`. A block surely opens on a line at the
 * margin that is the first of the text, or follows a blank line (spaces and
 * tabs only), an ATX heading of plain words that is itself sure, or, for an
 * example's marker or a note's definition, a sure line of the same kind (a
 * tight list, whose items' lines surely end). The line holds no `|`, and what
 * is under it does not make it a heading, a table's header or a term. Nothing
 * is sure in a draft with a carriage return that ends no line: Pandoc drops
 * it, so the lines it reads are others.
 */
function sureBlocks(ls: readonly MdLine[]): SureBlocks {
  const examples = new Set<string>();
  const markers = new Set<number>();
  const notes = new Set<string>();
  const failedFences: Range[] = [];
  const code: Range[] = [];
  if (ls.some(({ text }) => text.includes('\r'))) return { limit: 0, examples, markers, notes, failedFences, code };
  let limit = Infinity;
  let opens = true; // a block opens on the line, whatever it is
  let above = ''; // the kind of the sure marker or definition right above the line
  for (let i = 0; i < ls.length; i += 1) {
    const { start, text } = ls[i]!;
    if (BLANK_TEXT.test(text)) { opens = true; above = ''; continue; }
    let below = i + 1;
    while (below < ls.length && BLANK_TEXT.test(ls[below]!.text)) below += 1;
    const alone = !text.includes('|') && !(i + 1 < ls.length && TAKES_LINE_ABOVE.test(ls[i + 1]!.text) && below === i + 1) &&
      !(below < ls.length && DEFINES_LINE_ABOVE.test(ls[below]!.text));
    if (FENCE_RUN_LINE.test(text)) {
      const fence = opens ? sureFence(ls, i, alone) : null;
      if (!fence) { limit = start; break; }
      code.push([start, fence.end]);
      if (fence.failed) failedFences.push([start, fence.end]);
      i = fence.line;
      opens = false;
      above = '';
      continue;
    }
    if (mayRunOn(ls, i)) { limit = start; break; }
    const heading: boolean = opens && alone && PLAIN_HEADING.test(text);
    const note = SURE_NOTE.exec(text);
    const marker = EXAMPLE_MARKER.exec(text);
    const kind = note ? 'note' : marker ? marker[3] ?? '(' : '';
    const sure = kind !== '' && alone && (opens || above === kind);
    if (sure && note) notes.add(note[1]!);
    if (sure && marker) {
      examples.add(marker[1] ?? marker[2]!);
      markers.add(start + text.indexOf('@'));
    }
    // An item runs on past its line in a comment, a tag or a code span.
    above = sure && (note !== null || !/[<`]/.test(text.replace(/`[^`]+`/g, ''))) ? kind : '';
    opens = heading;
  }
  return { limit, examples, markers, notes, failedFences, code };
}

/**
 * What surely opens in the draft `md` of lines `ls` (sureBlocks), where
 * `notProse` is what the grammar passes over as code or markup. A key it
 * passes over where that is not sure (in indented code, or anywhere from
 * `limit` on) may be a citation: of an example's label, or of the work a
 * failed fence's body names. Then the draft defines no label and has no such
 * fence, so that the key is reported from where it is read.
 */
function sureIn(md: string, ls: readonly MdLine[], notProse: readonly Range[]): SureBlocks {
  const sure = sureBlocks(ls);
  if (sure.examples.size === 0 && sure.failedFences.length === 0) return sure;
  let line = 0; // the line of the key read last
  for (const [a, b] of notProse) {
    for (const m of md.slice(a, b).matchAll(KEY_AFTER_AT)) {
      const at = a + m.index;
      while (line + 1 < ls.length && ls[line + 1]!.start <= at) line += 1;
      if (inSorted(sure.code, at) || escapedAt(md, at) || WORD_BEFORE_AT.test(md[at - 1] ?? '')) continue;
      if (at >= sure.limit || indentWidth(md.slice(ls[line]!.start, at)) >= 4) return { ...sure, examples: new Set(), markers: new Set(), failedFences: [] };
    }
  }
  return sure;
}

/** What some readings of a draft's blocks agree is no prose. */
interface Agreed {
  /** Code blocks and the inline code spans every reading agrees on. */
  code: Range[];
  /**
   * TeX math, outside anything that may be a table: a simple or grid table
   * splits its cells before Pandoc reads the math in them.
   */
  math: Range[];
  /**
   * Code, math and markup (link destinations and titles, reference
   * definitions, autolinks and raw HTML), merged: where nothing is prose.
   */
  notProse: Range[];
  /**
   * Where nothing is prose in the reading that follows Pandoc's rules as
   * the grammar models them, every code span included. Quote marks pair
   * differently in it, so quotations are looked for in both.
   */
  pandocNotProse: Range[];
}

/** What Pandoc does not read as prose in a draft: what every reading of it agrees on. */
interface Structure extends Agreed {
  /** The spans that may be tables (tableRanges). */
  tables: Range[];
  /**
   * The addresses links give (BlockScan's `links`), as every reading of the
   * blocks finds them together and outside code: a destination any reading
   * reads is one, since the readings that differ do so where Pandoc's own
   * reading is uncertain. One that more than one reading finds is listed
   * more than once, and unordered: linkDestinations folds them.
   */
  links: Range[];
  /** Fenced and indented code blocks in any reading of the blocks: where no heading is moved. */
  blockCode: Range[];
  /** The setext headings in the reading that follows Pandoc's rules: before the code and table filters of headingsOf. */
  headings: Heading[];
  /** What the readings in which a raw format's fence opens a block (RAW_FORMAT_READINGS) agree on, in a draft that may hold one. */
  rawFormats: Agreed | null;
  /** Where a block surely opens (sureIn). */
  sure: SureBlocks;
}

/**
 * How a draft's blocks may be read where Pandoc's reading depends on what
 * the grammar does not model in full: raw HTML blocks, and the containers a
 * fence's lines belong to.
 */
interface BlockReading {
  /**
   * An HTML comment that opens a block runs to the line its `-->` ends, as a
   * raw block, and a rule or a setext underline ends its block; the line
   * after either opens a block of its own (a tilde fence, for one).
   */
  rawBlocks: boolean;
  /** A fence closes only at an indent no less than its opening's, as inside a list item. */
  closerIndented: boolean;
  /**
   * A tilde fence ends a paragraph as a backtick one does. Pandoc's does not,
   * but in a list item or after a block the grammar does not model it may
   * open one where the grammar sees a paragraph, and pair every later fence
   * line differently.
   */
  tildeInterrupts: boolean;
  /**
   * A fence with a raw format (```` ```{=latex} ````) opens a block, as Pandoc
   * reads one unless told not to, as the export tells it. As text it leaves
   * its closer to open a code block, over lines another block may end in.
   */
  rawFormats: boolean;
}
const BLOCK_READINGS: readonly BlockReading[] = [
  { rawBlocks: true, closerIndented: false, tildeInterrupts: false, rawFormats: false },
  { rawBlocks: false, closerIndented: true, tildeInterrupts: false, rawFormats: false },
  { rawBlocks: false, closerIndented: false, tildeInterrupts: true, rawFormats: false },
];
const RAW_FORMAT_READINGS: readonly BlockReading[] = BLOCK_READINGS.map((br) => ({ ...br, rawFormats: true }));
// Those read otherwise than BLOCK_READINGS only where a raw format follows a fence's run.
const RAW_FORMAT_AFTER_RUN = /(?:\x60{3}|~{3})[ \t]*\{=/;

/**
 * A list item, a definition or a note a line opens: the column of its
 * marker and of its text, and the least column a line after a blank one may
 * stand at and still be in it (`reach`): an item's text, and four past the
 * block a definition or a note stands in, wherever its marker is, as Pandoc
 * reads on in one from there.
 */
interface Opener {
  kind: 'item' | 'definition' | 'note';
  marker: number;
  text: number;
  reach: number;
  /** A line Pandoc reads as text in a paragraph opened it, if anything (pushOpeners). */
  maybe: boolean;
  /** The first line of the block whose line opened it. */
  block: number;
}

/**
 * Push onto `open` the list items, definitions and notes `text` opens (its
 * indentation and text `indented`, indentAndText), after taking off those it
 * is not in: those whose text stands right of its own marker. A definition's
 * or a note's text stands four columns past its marker
 * (definitionTextIndent, noteTextIndent), an item's where listContentColumn
 * says; a list item that opens a definition's or a note's text opens in from
 * that column (`:   - a`). A line Pandoc reads as text in a paragraph
 * (`opens` false, opensInBlock) takes none off: it may still open what it
 * seems to, if the paragraph is something else, but it ends nothing. A
 * definition on a later line of the block that starts at line `block` stands
 * under its term, in what the term stands in, however far in its marker is
 * (Pandoc reads the line on lazily, so `- a` over `: b` is a definition list
 * in the item): it ends only a definition of its own list and what that
 * holds, and its text stands four columns past the text of the block it is
 * in. A list item on a line with no blank line above it (`lazy`) ends no
 * note or definition it is in.
 */
function pushOpeners(
  open: Opener[], text: string, indented: { indent: number; t: string }, opens: boolean, block: number, later: boolean,
  lazy: boolean,
): void {
  let { indent: col, t } = indented;
  const note = NOTE_OPENS.test(t);
  if (col <= 3 && (note || DEFINITION_OPENS.test(t))) {
    let inFrame = col; // the marker's column in the block it stands in, where it is lazy
    if (opens && later && !note) {
      let own = open.length - 1;
      while (own >= 0 && !(open[own]!.kind === 'definition' && open[own]!.block === block)) own -= 1;
      if (own >= 0) open.length = own;
      const frame = open.at(-1)?.text ?? 0;
      if (col < frame) {
        col = frame;
        inFrame = 0;
      }
    } else if (opens) {
      closeOpeners(open, col);
    }
    open.push({ kind: note ? 'note' : 'definition', marker: col, text: col + 4, reach: (open.at(-1)?.text ?? 0) + 4, maybe: !opens, block });
    const extra = note ? noteTextIndent(text) : definitionTextIndent(t, inFrame);
    t = t.slice(note ? t.indexOf(':') + 1 : 1).trimStart();
    col += 4 + extra;
  }
  // A list-marker line with no blank line above it, in a note or a
  // definition, is in it (Pandoc reads the line on lazily), so it ends only
  // the items above the note or the definition. Pandoc reads the line from
  // the margin of the block the note or the definition stands in, as it reads
  // a line after a blank one from four columns past that margin (its
  // `reach`), so the line stands as far past `reach` as it stands past that
  // margin. It reaches the note or the definition there, which closeOpeners
  // then leaves open.
  let frame = -1;
  if (opens && lazy) {
    frame = open.length - 1;
    while (frame >= 0 && open[frame]!.kind === 'item') frame -= 1;
    if (frame >= 0 && open[frame]!.maybe) frame = -1;
  }
  for (let w = listContentColumn(t); w >= 0; w = listContentColumn(t)) {
    if (frame >= 0) {
      const { reach } = open[frame]!;
      if (col < reach) col = reach + Math.max(0, col - (reach - 4));
    }
    if (opens) closeOpeners(open, col);
    open.push({ kind: 'item', marker: col, text: col + w, reach: col + w, maybe: !opens, block });
    const after = indentAndText(t.slice(w));
    t = after.t;
    col += w + after.indent;
  }
}

/**
 * Whether a line of a block under its first (its indentation and text,
 * indentAndText) opens a list item, a definition or a note (pushOpeners), in
 * the openers `open` of the lines above it: Pandoc ends no paragraph at a
 * list marker but a list item's, and there only at one three columns in or
 * less, or three or less past an item's text (`1.   a` / `    1. b` is one
 * paragraph); nor at a note's label but a note's (`- a` / `[^1]: b` is one);
 * and reads a definition under a term of one line (`second`) or in a
 * definition list. Only what lines Pandoc reads as openers opened counts.
 */
function opensInBlock(open: readonly Opener[], { indent, t }: { indent: number; t: string }, second: boolean): boolean {
  if (indent <= 3 && NOTE_OPENS.test(t)) return open.some((o) => !o.maybe && o.kind === 'note');
  if (indent <= 3 && DEFINITION_OPENS.test(t)) return second || open.some((o) => !o.maybe && o.kind === 'definition');
  return open.some((o) => !o.maybe && o.kind === 'item' && (indent <= 3 || (o.text <= indent && indent - o.text <= 3)));
}

/** Take off `open` the openers a line at `indent` stands outside: those it does not reach. */
function closeOpeners(open: Opener[], indent: number): void {
  while (open.length > 0 && open.at(-1)!.reach > indent) open.pop();
}

/**
 * The least column a line after a blank one may stand at and still be in a
 * list item, a definition or a note of `open` that opened three columns in
 * or less (or Infinity): a line indented less is out of the list. Only those
 * still open count, so a list whose later item's text stands further in
 * than an earlier one's (`9.` then `10.`, `- a` then `-   b`) ends at a
 * line indented less than the later item's text, as Pandoc ends it.
 */
function listMarginOf(open: readonly Opener[]): number {
  let margin = Infinity;
  for (const o of open) if (o.marker <= 3) margin = Math.min(margin, o.reach);
  return margin;
}

/**
 * The structure of `md` in one block reading: its code (code blocks, and the
 * inline code spans every reading of a block's backticks agrees on), markup
 * and math; `pandocCode` keeps each inline code span Pandoc's rules give.
 */
function readStructure(
  md: string,
  ls: readonly MdLine[],
  br: BlockReading,
  continuesDefinitions: (line: number) => boolean,
): { code: Range[]; markup: Range[]; links: Range[]; math: Range[]; pandocCode: Range[]; blockCode: Range[]; headings: Heading[] } {
  const blockCode: Range[] = [];
  const headings: Heading[] = [];
  const code: Range[] = []; // inline code spans
  const pandocCode: Range[] = [];
  const markup: Range[] = [];
  const links: Range[] = [];
  const math: Range[] = [];
  const fenceEnds = new Map<number, number>();
  const fenceEnd = (i: number): number => {
    let end = fenceEnds.get(i);
    if (end === undefined) fenceEnds.set(i, (end = fenceCloser(ls, i, ls.length - 1, br.closerIndented, br.rawFormats)));
    return end;
  };

  let afterBlank = true; // the text starts as if after a blank line
  let closed = false; // the previous line ended a block of its own (a heading, a code block)
  // A block starts here where Pandoc starts one for sure: at the start of the
  // text and after a blank line, a code block, a comment, a definition, a
  // heading or a rule. A line of `=`, or of `-` under a paragraph of more
  // lines, ends a block here, and in Pandoc is text.
  let sure = true;
  let headingLine = -1; // the last line of the last setext heading read
  let inList = false; // in a list for sure
  let mayBeInList = false; // in a list, a footnote or a definition, perhaps
  // The list items, definitions and notes the text may still be in, from
  // the outermost: after a blank line, a block in one is code from four
  // columns past its text.
  const openers: Opener[] = [];
  for (let i = 0; i < ls.length;) {
    const text = ls[i]!.text;
    if (BLANK_TEXT.test(text)) { afterBlank = true; closed = false; sure = true; i += 1; continue; }
    // A block at the margin after a blank line ends any list before it, and
    // so does one indented less than the text of every item, definition and
    // note it could still be in (listMarginOf): Pandoc reads on in one only
    // from its text's column.
    if (afterBlank && indentWidth(text) < Math.max(1, listMarginOf(openers)) && !MAY_OPEN_ITEM.test(text)) {
      inList = false;
      mayBeInList = false;
      openers.length = 0;
    }
    // After a blank line, a line is in only the items, definitions and notes
    // it is indented to the text of.
    if (afterBlank) closeOpeners(openers, indentWidth(text));
    const fence = fenceEnd(i);
    if (fence >= 0) {
      blockCode.push([ls[i]!.start, ls[fence]!.end]);
      i = fence + 1;
      afterBlank = false;
      closed = sure = true;
      continue;
    }
    if (br.rawBlocks && HTML_COMMENT_OPENS.test(text)) {
      // The comment ends at its first `-->`; it is a block of its own when
      // nothing follows that on the line.
      const close = md.indexOf('-->', ls[i]!.start + text.indexOf('<!--') + 4);
      let j = i;
      while (close !== -1 && j < ls.length - 1 && ls[j]!.end < close) j += 1;
      if (close !== -1 && BLANK_TEXT.test(md.slice(close + 3, ls[j]!.end).replace(/\r$/, ''))) {
        markup.push([ls[i]!.start, ls[j]!.end]);
        i = j + 1;
        afterBlank = false;
        closed = sure = true;
        continue;
      }
    }
    // Indented code: four columns in at the margin, or, after a blank line,
    // four columns past the text of the list item, definition or note the
    // line is in.
    const codeFrom = !mayBeInList ? 4 : afterBlank && openers.length > 0 ? openers.at(-1)!.text + 4 : Infinity;
    if ((afterBlank || closed) && indentWidth(text) >= codeFrom) {
      // It runs on over lines blank or indented as far.
      let lastLine = i;
      for (let j = i + 1; j < ls.length; j += 1) {
        if (BLANK_TEXT.test(ls[j]!.text)) continue;
        if (indentWidth(ls[j]!.text) < codeFrom) break;
        lastLine = j;
      }
      blockCode.push([ls[i]!.start, ls[lastLine]!.end]);
      i = lastLine + 1;
      afterBlank = false;
      closed = sure = true;
      continue;
    }
    if (OPENS_ITEM.test(text)) inList = true;
    const definition = afterBlank || closed ? LINK_DEFINITION.exec(text) : null;
    if (definition) {
      markup.push([ls[i]!.start + definition[1]!.length, ls[i]!.end]);
      i += 1;
      afterBlank = false;
      closed = false;
      sure = true;
      continue;
    }
    const ctx: BlockContext = {
      heading: ATX_LINE.test(text), endsAtRule: br.rawBlocks, tildeInterrupts: br.tildeInterrupts, rawFormats: br.rawFormats, inList, fenceEnd, continuesDefinitions,
    };
    const block = scanBlock(md, ls, i, ctx, PANDOC_READING);
    append(markup, block.markup);
    append(links, block.links);
    append(math, block.math);
    append(pandocCode, block.code);
    let inline = block.code;
    for (const r of OTHER_READINGS) {
      if (inline.length === 0) break;
      // Out of a list, list items stop nothing: that reading is another's.
      if (!ctx.inList && r.crossLines && !r.listStops) continue;
      inline = intersectRanges(inline, scanBlock(md, ls, i, ctx, r, block.last).code);
    }
    append(code, inline);
    // The setext headings only the reading that follows Pandoc's rules sees:
    // it ends a block at an underline. What the block holds is read as
    // before, a heading with a list marker (`1986. Head`) included: that
    // never lets a quotation after it go unchecked. A heading is a line of
    // text and a line of `=` or `-` under it, and no other line in the block
    // (Pandoc reads one line of text; a longer paragraph's last line is
    // text), at the margin of no list, definition or note. A line of dashes
    // right above the text, other than a heading's underline, opens a table.
    const setext: boolean = br.rawBlocks && sure && !mayBeInList && openers.length === 0 && block.last === i + 1 &&
      SETEXT_UNDERLINE.test(ls[i + 1]!.text) && setextText(text) && !(i > 0 && DASHED_ABOVE.test(ls[i - 1]!.text) && headingLine !== i - 1);
    if (setext) {
      headings.push({
        start: ls[i]!.start, end: ls[i + 1]!.start + ls[i + 1]!.text.length, level: ls[i + 1]!.text.startsWith('=') ? 1 : 2, text: text.trim(), setext: true,
      });
      headingLine = i + 1;
    }
    // A rule alone in its block ends it for Pandoc too.
    const rule: boolean = sure && block.last === i && BULLET_RULE.test(indentAndText(text).t);
    for (let j = i; j <= block.last; j += 1) {
      if (MAY_OPEN_ITEM.test(ls[j]!.text)) mayBeInList = true;
      // A block that opens with no blank line or block end above it may be
      // a paragraph's later lines that only look like a block's.
      const starts = j === i && (afterBlank || closed);
      const indented = indentAndText(ls[j]!.text);
      pushOpeners(openers, ls[j]!.text, indented, starts || opensInBlock(openers, indented, j === i + 1), i, j > i, j > i || !afterBlank);
    }
    i = block.last + 1;
    afterBlank = false;
    closed = ctx.heading || block.fenceNext || block.ruleEnd;
    sure = setext || rule || (br.rawBlocks && sure && ctx.heading);
  }
  return {
    code: mergeRanges([...blockCode, ...code]),
    markup: mergeRanges(markup),
    links,
    math: mergeRanges(math),
    pandocCode: mergeRanges([...blockCode, ...pandocCode]),
    blockCode: mergeRanges(blockCode),
    headings,
  };
}

// Every reader of a draft asks for its structure, often of the same text.
let lastStructure: { md: string; s: Structure } | null = null;

/**
 * What Pandoc does not read as prose in `md`: only what every block reading
 * agrees on, so that a block the grammar misreads (a fence Pandoc pairs with
 * another, a raw block) never hides prose.
 */
function structureOf(md: string): Structure {
  if (lastStructure?.md === md) return lastStructure.s;
  const ls = mdLines(md);
  // A block reading differs from another only at a line that may open a
  // fence (fenceEnd, and the tilde fence that may end a paragraph), open an
  // HTML comment block, or be a rule or a setext underline (endsAtRule). With
  // none, every reading gives the same structure, so one is read.
  const readings = ls.some((l) => FENCE_OPEN.test(l.text) || HTML_COMMENT_OPENS.test(l.text) || RULE_LINE.test(l.text))
    ? BLOCK_READINGS
    : BLOCK_READINGS.slice(0, 1);
  // Every reading asks the same of a block that opens with a definition.
  let definitions: ((line: number) => boolean) | null = null;
  const continuesDefinitions = (line: number): boolean => (definitions ??= definitionBlocks(ls))(line);
  const read = (br: BlockReading): ReturnType<typeof readStructure> => readStructure(md, ls, br, continuesDefinitions);
  const own = readings.map(read);
  const rawFormats = !md.includes('{=') ? [] : RAW_FORMAT_AFTER_RUN.test(md) ? RAW_FORMAT_READINGS.map(read) : own;
  const tables = tableRanges(md);
  const agreed = (rs: ReadonlyArray<ReturnType<typeof read>>): Agreed => {
    const [first, ...rest] = rs;
    // Math outside anything that may be a table (Structure.math).
    const firstMath = first!.math.filter(([a, b]) => !tables.some(([x, y]) => a < y && b > x));
    let { code, markup } = first!;
    let math = firstMath;
    for (const r of rest) {
      code = intersectRanges(code, r.code);
      markup = intersectRanges(markup, r.markup);
      math = intersectRanges(math, r.math);
    }
    return {
      code, math,
      notProse: mergeRanges([...code, ...markup, ...math]),
      pandocNotProse: mergeRanges([...first!.pandocCode, ...first!.markup, ...firstMath]),
    };
  };
  const asRead = agreed([...own, ...rawFormats]);
  const sure = sureIn(md, ls, asRead.notProse);
  const withFailedFences = (a: Agreed): Agreed => sure.failedFences.length === 0 ? a : {
    code: mergeRanges([...a.code, ...sure.failedFences]), math: a.math,
    notProse: mergeRanges([...a.notProse, ...sure.failedFences]), pandocNotProse: mergeRanges([...a.pandocNotProse, ...sure.failedFences]),
  };
  const all = withFailedFences(asRead);
  // Unlike the rest, an address is kept when any reading finds it.
  const links = [...own, ...rawFormats].flatMap((r) => r.links).filter(([a]) => !inSorted(all.code, a));
  const blockCode = mergeRanges(own.flatMap((r) => r.blockCode));
  const s: Structure = {
    ...all, tables, links, blockCode, headings: own[0]!.headings, rawFormats: rawFormats.length > 0 ? withFailedFences(agreed(rawFormats)) : null, sure,
  };
  lastStructure = { md, s };
  return s;
}

/**
 * Character ranges Pandoc reads as code: fenced and indented code blocks, and
 * inline code spans. Pandoc reads no citation there, nor anything else.
 */
export function codeRanges(md: string): Array<[number, number]> {
  return structureOf(md).code.map(([a, b]): [number, number] => [a, b]);
}

/** A heading of a draft: where it stands, its level and its text, and whether it is underlined (setext) or marked with `#`s. */
export interface Heading {
  /** The offset of its first character: its line's, or the `#`s'. */
  start: number;
  /** The offset after its last: the end of its text's line, or of the underline. */
  end: number;
  level: number;
  /** Its text as typed, spaces round it and an ATX heading's closing `#`s taken off. */
  text: string;
  setext: boolean;
}

/**
 * The headings of `md`, in document order: a line that opens with one to six
 * `#`s and a space, or one line of text over a line of `=` (level 1) or `-`
 * (level 2) that is a block of its own, not a longer paragraph's last line, a
 * list item's, a quote's or a table's. None in code is one, nor is a `#` line
 * in math or markup. A `#` line that continues a paragraph is text to Pandoc
 * but a heading to a reader that takes each line alone, as the offline
 * writer does, so it is one here: compile then leaves no such line at the
 * level of the paper's title.
 */
export function headingsOf(md: string): Heading[] {
  const s = structureOf(md);
  const atx = mdLines(md).filter((line) => ATX_LINE.test(line.text) && !inSorted(s.notProse, line.start)).map(atxHeading);
  const setext = s.headings.filter((h) => !s.tables.some(([a, b]) => h.start < b && h.end > a));
  return [...atx, ...setext].filter((h) => !inSorted(s.blockCode, h.start)).sort((a, b) => a.start - b.start);
}

/**
 * Character ranges that are not prose in any reading the grammar makes of
 * `md`: code, math and markup (link destinations and titles, reference
 * definitions, autolinks and raw HTML), sorted and merged.
 */
export function nonProseRanges(md: string): Array<[number, number]> {
  const s = structureOf(md);
  return mergeRanges([...s.notProse, ...s.pandocNotProse]).map(([a, b]): [number, number] => [a, b]);
}

/** A note the author wrote: where its text stands in a draft and where the draft refers to it. */
export interface NoteBody {
  /** A footnote's label (`a` for `[^a]:`); null for an inline note, which has none. */
  label: string | null;
  /** Where its text starts: after the `:` of a definition, after the `^[` of an inline note. */
  start: number;
  /** Where its text ends: with the last line of a definition, before the `]` that closes an inline note. */
  end: number;
  /**
   * Where Pandoc reads it: at the first mark that refers to a footnote (-1
   * where none does, and Pandoc leaves the note out), at the `^` of an
   * inline note.
   */
  at: number;
}

// One mark of a block quote, and the space after it.
const QUOTE_MARK_SRC = String.raw` {0,3}>(?: |(?! ))`;
// A footnote's definition at the margin of the text or in block quotes (one
// in a list item is not read): the quote marks, then up to three spaces and
// `[^label]:`.
const NOTE_DEFINITION_LINE = new RegExp(String.raw`^((?:${QUOTE_MARK_SRC})*) {0,3}\[\^([^\]\s]+)\]:`);
// One mark of a block quote; and all the marks a line starts with.
const QUOTE_MARK = new RegExp(`^${QUOTE_MARK_SRC}`);
const BLOCK_QUOTE_MARKS = new RegExp(`^(?:${QUOTE_MARK_SRC})*`);
// A link reference definition's opening (not a note's `[^label]:`), and a line of a pipe table or a line block, or a grid table's border
// (a `+` that opens a list item is followed by a space).
const REFERENCE_DEFINITION = new RegExp(`^${DEFINITION_LABEL_SRC}`);
const TABLE_LINE = /^(?:\||\+[-=:])/;
// A definition's address and title may stand on the lines under its label: the label with an address and a title
// after it (both optional), the line that is only a title, and an address with a title after it.
const REFERENCE_TITLE_LINE = new RegExp(String.raw`^${DEFINITION_TITLE_SRC}[ \t]*$`);
const REFERENCE_LINE = new RegExp(String.raw`^${DEFINITION_LABEL_SRC}(?:(\S+)(?:[ \t]+(${DEFINITION_TITLE_SRC}))?)?[ \t]*$`);
const REFERENCE_ADDRESS_LINE = new RegExp(String.raw`^\S+(?:[ \t]+(${DEFINITION_TITLE_SRC}))?[ \t]*$`);
// One cell of a pipe table's rule row (`---`, `:-:`), as the readers of pipe tables share it.
const PIPE_RULE_CELL = String.raw`[ \t]*:?-+:?[ \t]*`;
// The delimiter row of a pipe table that has a bar in it (`--|--`, `:-|-:`, `|---|---|`, `--+--`).
const PIPE_DELIMITER_LINE = new RegExp(String.raw`^[ \t]*\|?${PIPE_RULE_CELL}(?:[|+]${PIPE_RULE_CELL})+\|?[ \t]*$`);
// A list marker with nothing after it: an empty item, which no paragraph runs on from. A roman numeral must be
// one (`Mild.` is a word), in capitals or in small letters.
const EMPTY_ORDINAL = String.raw`\d{1,9}|#|[A-Za-z]|${ROMAN}|${ROMAN.toUpperCase()}|@[\w-]*`;
const EMPTY_ITEM = new RegExp(String.raw`^(?:[-*+]|\((?:${EMPTY_ORDINAL})\)|(?:${EMPTY_ORDINAL})[.)])[ \t]*$`);
// A line that ends with a block-level closing tag ends the paragraph or the HTML block it is in, whatever stands before the
// tag, except the tags that Pandoc reads as part of a paragraph unless they open a block (`x</svg>`). One that opens a
// block, and is an element that closes on its line, ends it.
const HTML_INLINE_TAGS = new Set(
  ['applet', 'area', 'audio', 'button', 'del', 'embed', 'iframe', 'ins', 'map', 'noscript', 'object', 'progress', 'script', 'source', 'svg', 'video'],
);
const HTML_CLOSING_LINE = new RegExp(
  String.raw`<\/(?:${HTML_BLOCK_TAGS.split('|').filter((tag) => !HTML_INLINE_TAGS.has(tag)).join('|')})[ \t]*>[ \t]*$`,
  'i',
);
const HTML_ELEMENT_LINE = new RegExp(String.raw`^<(${HTML_BLOCK_TAGS})(?:[ \t][^>]*)?>.*<\/\1[ \t]*>[ \t]*$`, 'i');
// The opening line of a fenced div (three colons or more, then a class or attributes) and its closing line.
const DIV_OPEN = /^ {0,3}:{3,}[ \t]*(?:[^\s:{}]+|\{[^}]*\})[ \t]*:*[ \t]*$/;
const DIV_CLOSE = /^ {0,3}:{3,}[ \t]*$/;
/** `t` with its escapes and code spans blanked, length kept: a bar left in it splits pipe-table cells. */
const maskCellBars = (t: string): string => t.replace(/\\./g, '__').replace(/`[^`]*`/g, (code) => '_'.repeat(code.length));
/** Whether `t` has a bar that splits a pipe table's cells: one that is not escaped and not in a code span. */
const hasCellBar = (t: string): boolean => maskCellBars(t).includes('|');

/** What the lines above a line leave open, as paragraphAfter reads them. */
interface Above {
  /** How many lines the paragraph that the lines above leave open has: 0 where the last of them closed its block. */
  lines: number;
  /** The paragraph is one line with a `|` in it: a pipe table's header, if a delimiter row follows. */
  header: boolean;
  /** A pipe table's rows may follow: its header and delimiter row are read. */
  rows: boolean;
  /** A link reference definition was just read that the line under it may go on with: its address, or its title. */
  definition: 'address' | 'title' | null;
}

const CLOSED: Above = { lines: 0, header: false, rows: false, definition: null };
const paragraphOf = (lines: number, header = false): Above => ({ ...CLOSED, lines, header });

/**
 * Whether a `[^label]:` line, `text` after its block quote marks, can open a
 * note after the lines `above` it: where a block can start, and no block
 * above it takes the line as part of itself (a pipe table's row, a link
 * reference definition's address).
 */
function startsNote(above: Above, text: string): boolean {
  return above.lines === 0 && above.definition !== 'address' && !(above.rows && hasCellBar(text));
}

/**
 * What line `text` leaves open after the lines `above` it, with its block
 * quote marks taken off, and `closesDiv` where it closes a fenced div. A line
 * that closes the block it is in (a blank line, a heading, a fence's line, a
 * rule, a table, a reference definition, an empty list item, a div's closing
 * fence, an HTML block's line) leaves nothing open;
 * any other adds a line to the paragraph. A line that would open such a
 * block runs on from the paragraph above it instead: a heading needs a blank
 * line before it, and a table, a rule, a reference definition and a list
 * item cannot interrupt a paragraph. A line of dashes or equal signs under
 * one line of text heads it, and under one line with a bar in it, with bars
 * in the dashes, is a pipe table's delimiter row: the table's rows are the
 * lines under it that have a bar, and the first that has none ends it.
 */
function paragraphAfter(above: Above, text: string, closesDiv: boolean): Above {
  const { indent, t } = indentAndText(text);
  if (t === '') return CLOSED;
  if (above.definition === 'address' && indent < 4) {
    const address = REFERENCE_ADDRESS_LINE.exec(t);
    if (address) return address[1] ? CLOSED : { ...CLOSED, definition: 'title' };
  }
  if (above.definition === 'title' && indent < 4 && REFERENCE_TITLE_LINE.test(t)) return CLOSED;
  if (closesDiv) return CLOSED;
  if (above.rows && hasCellBar(t)) return { ...CLOSED, rows: true };
  // Four columns in, a line goes on with the paragraph above it, or is code.
  if (indent >= 4) return above.lines > 0 ? paragraphOf(above.lines + 1) : CLOSED;
  const fence = FENCE_OPEN.exec(t);
  if (fence && FENCE_INFO.test(fence[2]!)) return CLOSED;
  if (above.lines === 1 && SETEXT_UNDERLINE.test(t)) return CLOSED;
  if (above.lines === 1 && above.header && PIPE_DELIMITER_LINE.test(t)) return { ...CLOSED, rows: true };
  if (above.lines === 0) {
    if (REFERENCE_DEFINITION.test(t)) {
      const m = REFERENCE_LINE.exec(t);
      return { ...CLOSED, definition: m === null || m[2] ? null : m[1] ? 'title' : 'address' };
    }
    if ((indent === 0 && ATX_LINE.test(t)) || BULLET_RULE.test(t) || TABLE_LINE.test(t) || EMPTY_ITEM.test(t)) return CLOSED;
  }
  if (HTML_BLOCK_LINE.test(t) || HTML_CLOSING_LINE.test(t) || (above.lines === 0 && HTML_ELEMENT_LINE.test(t))) return CLOSED;
  return paragraphOf(above.lines + 1, above.lines === 0 && hasCellBar(t));
}

/**
 * The fenced divs of `lines`: for each opening line (`::: name`,
 * `::: {.class}`) that a closing line (three colons or more alone) closes,
 * the closing line's index. Pandoc reads a div only where one closes: a line
 * of colons is text otherwise, and so is an opening line that a note's
 * definition follows right under it.
 */
function divFences(lines: readonly MdLine[], skip: readonly Range[]): Map<number, number> {
  const closedBy = new Map<number, number>();
  const open: number[] = [];
  lines.forEach((line, i) => {
    if (inSorted(skip, line.start)) return;
    const text = line.text.replace(BLOCK_QUOTE_MARKS, '');
    if (DIV_CLOSE.test(text)) {
      const opener = open.pop();
      if (opener !== undefined) closedBy.set(opener, i);
    } else if (DIV_OPEN.test(text) && !NOTE_DEFINITION_LINE.test(lines[i + 1]?.text ?? '')) {
      open.push(i);
    }
  });
  return closedBy;
}

// The first line of an HTML comment that runs over lines: it opens one, and does not close it.
const COMMENT_OPEN = /^ {0,3}<!--(?!.*-->)/;

/** For each line of `lines`, the first line after it that holds the end of an HTML comment (`-->`), or -1. */
function commentEnds(lines: readonly MdLine[]): number[] {
  const out: number[] = [];
  let next = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    out[i] = next;
    if (lines[i]!.text.includes('-->')) next = i;
  }
  return out;
}

/**
 * The offset of the `]` that closes the bracket opened at `open`, or -1 where
 * none does before the paragraph ends or within INLINE_NOTE_LIMIT characters.
 */
function closingBracket(md: string, open: number, skip: readonly Range[]): number {
  let depth = 0;
  for (let i = open; i < md.length && i < open + INLINE_NOTE_LIMIT; i += 1) {
    const ch = md[i]!;
    if (ch === '\n' && blankLineAt(md, i)) return -1;
    if ((ch !== '\\' && ch !== '[' && ch !== ']') || inSorted(skip, i)) continue;
    if (ch === '\\') i += 1;
    else if (ch === '[') depth += 1;
    else if (--depth === 0) return i;
  }
  return -1;
}

// startsNote reads some `[^label]:` lines with no blank line above them
// otherwise than Pandoc does. Rather than nest blocks as Pandoc does, these
// exact layouts, each measured against it, are read its way. `head` is a
// block's lines above its first `[^label]:` line, and `note` what that line is
// under them.
const PLAIN_TEXT = /^["'“‘([*_]{0,3}[\p{L}\p{N}]/u;
// Pandoc numbers an item with a run of digits or roman letters of any length, longer than ITEM_MARKER knows.
const LONG_MARKER = /^\(?(?:\d+|[ivxlcdm]+|[IVXLCDM]+)[.)](?: |$)/;
const isPlain = (t: string): boolean =>
  PLAIN_TEXT.test(t) && !ITEM_MARKER.test(expandTabs(t)) && !LONG_MARKER.test(expandTabs(t)) && !/<|^\[.*\]:/.test(t);
const isOrdinalMarker = (t: string): boolean => EMPTY_ITEM.test(t) && !/^[-*+]/.test(t);
const BARE_LABEL = new RegExp(String.raw`^${DEFINITION_LABEL_SRC}$`);
const TAGGED_WORD = /^<(a|abbr|b|cite|code|del|em|i|ins|kbd|mark|q|s|small|span|strong|sub|sup|u)>[\p{L}\p{N}][^\s<]*(?:<\/\1>)?$/u;
/** Whether a line of `text` opens with `[`, and it or a line after it holds `]:`. */
const mayHoldDefinition = (text: readonly string[]): boolean => {
  const from = text.findIndex((l) => l.trimStart().startsWith('['));
  return from >= 0 && text.slice(from).some((l) => l.includes(']:'));
};
const LISTED_BLOCKS: ReadonlyArray<{ note: boolean; matches: (head: string[]) => boolean }> = [
  // An empty list marker and its text on the lines under it. A reference definition's label may run over lines
  // and prints nothing, which leaves the item empty.
  { note: false, matches: ([marker, ...text]) => EMPTY_ITEM.test(marker!) && expandTabs(marker!).length <= 4
    && /^(?: {4}|\t)(?![ \t])/.test(text[0] ?? '') && text.every((l) => isPlain(l.trimStart()))
    && !mayHoldDefinition(text) },
  // An ordinal marker over a line of equals signs, which is a heading.
  { note: true, matches: (head) => head.length === 2 && isOrdinalMarker(head[0]!) && /^=+[ \t]*$/.test(head[1]!) },
  // A div with a fence that stands in from the margin, which is text.
  { note: false, matches: (head) => head.length > 2 && DIV_OPEN.test(head[0]!) && DIV_CLOSE.test(head.at(-1)!)
    && (head[0]!.startsWith(' ') || head.at(-1)!.startsWith(' ')) && head.slice(1, -1).every(isPlain) },
  // A tag under a bare label, which is not the label's address.
  { note: false, matches: (head) => head.length === 2 && BARE_LABEL.test(head[0]!) && TAGGED_WORD.test(head[1]!) },
];
// What may leave raw HTML, a div, code or a multiline table open over the lines under it.
const MAY_STAY_OPEN = /<|:::|```|~~~|^[ \t]*-[ \t-]*$/;

/**
 * For each `[^label]:` line of a listed block, whether it opens a note. The
 * block is read so only where it opens the draft or stands under a block of
 * plain text and headings, with nothing above that may still be open.
 */
function listedReadings(lines: readonly MdLine[]): Map<number, boolean> {
  const out = new Map<number, boolean>();
  // Pandoc drops a stray carriage return, so a line that holds one is not the line read here.
  if (lines.some((l) => l.text.includes('\r'))) return out;
  // The label of a line that may open a note at the margin.
  const labelOf = (l: string): string | undefined => {
    const open = NOTE_DEFINITION_LINE.exec(l);
    return open?.[1] === '' && !l.includes('<') && !BLANK_TEXT.test(l.slice(open[0].length)) ? open[2] : undefined;
  };
  // A label defined again, wherever Pandoc reads that, keeps its note whatever this line is. Counted when first asked.
  let counts: Map<string, number> | undefined;
  const countDefinitions = (): Map<string, number> => {
    const found = new Map<string, number>();
    for (const line of lines) {
      for (const [mark] of line.text.toLowerCase().matchAll(NOTE_DEFINED_ANYWHERE)) found.set(mark, (found.get(mark) ?? 0) + 1);
    }
    return found;
  };
  let above: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (BLANK_TEXT.test(lines[i]!.text)) continue;
    let end = i + 1;
    while (end < lines.length && !BLANK_TEXT.test(lines[end]!.text)) end += 1;
    const block = lines.slice(i, end).map((l) => l.text);
    const at = block.findIndex((l) => labelOf(l) !== undefined);
    const listed = at > 0 && above.every((l) => ATX_LINE.test(l) || (/^\S/.test(l) && isPlain(l)))
      && block.slice(at).every((l) => {
        const label = labelOf(l);
        return label === undefined ? isPlain(l.trimStart()) : (counts ??= countDefinitions()).get(`[^${label}]:`.toLowerCase()) === 1;
      })
      ? LISTED_BLOCKS.find((b) => b.matches(block.slice(0, at)))
      : undefined;
    if (listed) {
      // Under the block, a `:` or `~` line makes the note's line a term. Under
      // text the block may go on into an indented line: startsNote's reading is kept.
      let next = end;
      while (next < lines.length && BLANK_TEXT.test(lines[next]!.text)) next += 1;
      const rejects = listed.note ? /^[ \t]*[:~]/ : /^(?:[ \t]*[:~]| {4}| {0,3}\t)/;
      if (!rejects.test(lines[next]?.text ?? '')) {
        for (let j = at; j < block.length; j += 1) if (labelOf(block[j]!) !== undefined) out.set(i + j, listed.note);
      }
    }
    if (block.some((l) => MAY_STAY_OPEN.test(l))) break;
    above = block;
    i = end;
  }
  return out;
}

/**
 * The notes of `md` in the order they stand: each footnote's definition, with
 * the lines that continue it, and each inline note, with the offset where
 * Pandoc reads it. A definition holds the lines after its label that are
 * indented four columns or more, on after blank lines too, and the lines that
 * run on from its paragraph with no blank line between; in a block quote the
 * lines carry its marks. A `[^label]:` line opens one only where a block can
 * start (startsNote, and listedReadings where that reads a block wrongly):
 * under a paragraph's text it is a line of that paragraph, as it is in
 * Pandoc, and so it is under a pipe table's row. A
 * note in code, math or markup is none, nor is a superscript around brackets
 * (opensInlineNote). The text of a note is read as the rest of the draft is:
 * a citation in it stands where `findCitations` finds it.
 */
export function noteBodies(md: string): NoteBody[] {
  // A definition and a footnote mark hold `[^`, an inline note `^[`.
  if (!md.includes('[^') && !md.includes('^[')) return [];
  const skip = structureOf(md).notProse;
  const lines = mdLines(md);
  const out: NoteBody[] = [];
  // The offsets of the labels that open a definition, which refer to nothing.
  const defined = new Set<number>();
  // A div needs its fence's colons and a comment that runs over lines its `<!--`.
  const divs = md.includes(':::') ? divFences(lines, skip) : new Map<number, number>();
  const closers = new Set(divs.values());
  const commentEnd = md.includes('<!--') ? commentEnds(lines) : [];
  const listed = md.includes('[^') ? listedReadings(lines) : new Map<number, boolean>();
  // What the lines above the one read leave open.
  let above = CLOSED;
  for (let i = 0; i < lines.length; i += 1) {
    const text = lines[i]!.text.replace(BLOCK_QUOTE_MARKS, '');
    const open = NOTE_DEFINITION_LINE.exec(lines[i]!.text);
    const label = open ? lines[i]!.start + open[0].indexOf('[') : -1;
    // A div opens only where a block can start: under a paragraph's text its opening line is text and its closing line none.
    if (above.lines > 0 && divs.has(i)) closers.delete(divs.get(i)!);
    if (!open || !(listed.get(i) ?? startsNote(above, text)) || inSorted(skip, label)) {
      // A comment that runs over lines is one block: what stands in it is no note.
      const end = above.lines === 0 && COMMENT_OPEN.test(text) ? commentEnd[i]! : -1;
      if (end > i) {
        const last = lines[end]!.text;
        above = BLANK_TEXT.test(last.slice(last.indexOf('-->') + 3)) ? CLOSED : paragraphOf(1);
        i = end;
      } else {
        above = paragraphAfter(above, text, closers.has(i));
      }
      continue;
    }
    defined.add(label);
    // The note stands as deep in block quotes as its line is marked.
    const depth = open[1]!.split('>').length - 1;
    let end = lines[i]!.end;
    let last = i;
    let blank = false;
    for (let j = i + 1; j < lines.length; j += 1) {
      let text = lines[j]!.text;
      let marks = 0;
      for (let mark = QUOTE_MARK.exec(text); marks < depth && mark; mark = QUOTE_MARK.exec(text)) {
        text = text.slice(mark[0].length);
        marks += 1;
      }
      const { indent, t } = indentAndText(text);
      // A line that has lost a quote mark goes on with the paragraph above it
      // or ends the note; a blank one ends the quote.
      if (marks < depth && (t === '' || blank || !paragraphLine(indent, t))) break;
      if (t === '') {
        blank = true;
        continue;
      }
      // An indented line goes on with the note, after a blank line too; one
      // that is not runs on only from the paragraph above it.
      if (indent < 4 && (blank || !paragraphLine(indent, t))) break;
      end = lines[j]!.end;
      last = j;
      blank = false;
    }
    out.push({ label: open[2]!, start: lines[i]!.start + open[0].length, end, at: -1 });
    // The next line opens a block, whatever the note's last line was.
    above = CLOSED;
    i = last;
  }
  // A footnote is read at the first mark that refers to it.
  const marks = new Map<string, number>();
  // A label is bounded, so a run of marks left open is not read to its end from each.
  for (const m of md.matchAll(/\[\^([^\]\s]{1,200})\]/g)) {
    if (!defined.has(m.index) && !inSorted(skip, m.index) && !escapedAt(md, m.index) && !marks.has(m[1]!)) marks.set(m[1]!, m.index);
  }
  for (const note of out) note.at = marks.get(note.label!) ?? -1;
  for (let i = md.indexOf('^[', 0); i !== -1; i = md.indexOf('^[', i + 2)) {
    if (inSorted(skip, i) || escapedAt(md, i)) continue;
    const close = closingBracket(md, i + 1, skip);
    if (close !== -1 && opensInlineNote(md, i + 1, close + 1, skip)) out.push({ label: null, start: i + 2, end: close, at: i });
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * Whether the brackets `[start, end)` of `md` are an inline note's
 * (`^[...]`). Pandoc tries a `^` as a superscript before it tries it as a
 * note, and a superscript runs to the next `^` with no space between the two
 * outside brackets: the second `^` of `x^2^[@k]` closes one, and `^[@k]^` is
 * one around the brackets, so neither bracket is a note's.
 */
function opensInlineNote(md: string, start: number, end: number, skip: readonly Range[]): boolean {
  const plain = (i: number): boolean => !inSorted(skip, i) && !escapedAt(md, i);
  if (md[start - 1] !== '^' || !plain(start - 1)) return false;
  // How many `^` stand on one side of the brackets, from `from` in steps of
  // `step` (-1 or 1) up to the first space outside brackets.
  const carets = (from: number, step: number): number => {
    const [opens, closes] = step > 0 ? '[]' : '][';
    let n = 0;
    let depth = 0;
    for (let i = from; i >= 0 && i < md.length; i += step) {
      const ch = md[i]!;
      // No bracket pairs with one across a blank line.
      if (ch === '\n' && (step > 0 ? blankLineAt(md, i) : /^[ \t\r]*$/.test(md.slice(md.lastIndexOf('\n', i - 1) + 1, i)))) break;
      if (!plain(i)) continue;
      if (ch === opens) depth += 1;
      else if (ch === closes && depth === 0) break;
      else if (ch === closes) depth -= 1;
      else if (depth > 0) continue;
      else if (/\s/.test(ch)) break;
      else if (ch === '^') n += 1;
    }
    return n;
  };
  // Before the note's own `^`, each two are a superscript and an odd one is
  // still open, to close here. One after the brackets closes a superscript
  // around them.
  return carets(start - 2, -1) % 2 === 0 && carets(end, 1) === 0;
}

/**
 * Whether Pandoc reads what the brackets `[start, end)` of `md` hold as
 * running text and never as one citation: an inline note's brackets, and
 * brackets before a `{`, which are a span's. A key in them is a citation of
 * its own, as it is in the text of a `[^1]:` note.
 */
function holdsRunningText(md: string, start: number, end: number, skip: readonly Range[]): boolean {
  return md[end] === '{' || opensInlineNote(md, start, end, skip);
}

/**
 * The bracketed groups of `md` with no nested brackets and at least one `@`,
 * wholly in prose, not escaped as `\[`, and not a link (a bracket followed by
 * `(`) or a reference link (one followed by `[`, which Pandoc reads as text
 * when the reference is not defined).
 */
function* bracketGroups(md: string, skip: readonly Range[]): Generator<{ start: number; end: number; inner: string }> {
  for (const m of md.matchAll(/\[([^[\]]*@[^[\]]*)\]/g)) {
    const start = m.index;
    const end = start + m[0].length;
    if (inSorted(skip, start) || inSorted(skip, end - 1)) continue;
    if (escapedAt(md, start)) continue;
    if (md[end] === '(' || md[end] === '[') continue;
    yield { start, end, inner: m[1]! };
  }
}

/** A pair of brackets in a text, with the pairs that stand right inside it. */
export interface BracketPair { start: number; end: number; inside: BracketPair[] }

/**
 * The outermost pairs of brackets in `md`, each with the pairs inside it. As
 * in Pandoc, an escaped bracket and one in `skip` are no bracket, and none
 * pairs with one across a blank line: a bracket left open is text, and the
 * pairs inside it are outermost.
 */
export function bracketPairs(md: string, skip: ReadonlyArray<readonly [number, number]>): BracketPair[] {
  const top: BracketPair[] = [];
  let open: Array<{ start: number; inside: BracketPair[] }> = [];
  const leaveOpen = (): void => {
    for (const o of open) append(top, o.inside);
    open = [];
  };
  for (let i = 0; i < md.length; i += 1) {
    const ch = md[i];
    if (ch === '\n') {
      if (open.length > 0 && blankLineAt(md, i)) leaveOpen();
      continue;
    }
    if ((ch !== '[' && ch !== ']') || inSorted(skip, i) || escapedAt(md, i)) continue;
    if (ch === '[') {
      open.push({ start: i, inside: [] });
      continue;
    }
    const o = open.pop();
    if (o) (open.at(-1)?.inside ?? top).push({ start: o.start, end: i + 1, inside: o.inside });
  }
  leaveOpen();
  return top.sort((a, b) => a.start - b.start);
}

// An `@` and the key after it, braced or bare.
const KEY_AFTER_AT = new RegExp(String.raw`@(?:\{([^{}]+)\}|(${KEY_BODY}))`, 'gu');

/**
 * Every `@key` of `md` outside `skip` that opens a citation wherever it
 * stands, inside brackets or out: where its `@` is, where the key ends, and
 * the key. As in Pandoc, an `@` right after a letter, a digit or a full stop
 * is part of a word (an email address, `e.g.@x`), unless that is the end of
 * another citation's key (`@a@b`), and `\@` is an escaped `@`.
 */
function keysAt(md: string, skip: readonly Range[]): Array<{ start: number; end: number; key: string }> {
  const free = freeAts(md, skip);
  const out: Array<{ start: number; end: number; key: string }> = [];
  for (const m of md.matchAll(KEY_AFTER_AT)) {
    const start = m.index;
    if (!free.has(start) && WORD_BEFORE_AT.test(md[start - 1] ?? '')) continue;
    if (inSorted(skip, start) || escapedAt(md, start)) continue;
    out.push({ start, end: start + m[0].length, key: m[1] ?? m[2]! });
  }
  return out;
}

// A bracket that surely closes where its `]` stands: a footnote's mark, or
// plain words, a citation's among them, that hold nothing a `]` could be part
// of (code, math, a tag, quotation marks, emphasis, other brackets). With a
// key right after the `]` it may go on: Pandoc takes `[see]@a, p. 2]` for a
// citation whose prefix is `see`.
const PLAIN_IN_BRACKETS = String.raw`(?:[^\[\]\\\x60$<>"'“”‘’*_^~{}|]|(?<=[\p{L}\p{N}])['’_](?=[\p{L}\p{N}]))*`;
const CLOSED_BRACKETS = new RegExp(String.raw`(?<!\\)\[(?:\^${PLAIN_NOTE_LABEL}|${PLAIN_IN_BRACKETS})\](?!-?@)`, 'gu');

/** What of a paragraph can make a key or a footnote's mark in it uncertain (paragraphsOf). */
interface Paragraph {
  /** Where it starts and ends. */
  from: number;
  to: number;
  /** It may be part of a table, which cuts its lines into cells before it reads them: it has a bar, or a line that may be a table's rule. */
  table: boolean;
  /** The brackets in it that surely close, and where the first that may not opens (Infinity where none does). */
  closed: readonly Range[];
  open: number;
  /** Where the first character stands that may open code, a formula, markup or attributes, or that a tab or a run of spaces sets apart. */
  other: number;
}

/** A reader of the paragraphs of `md`, each read once: the one that holds an offset. */
function paragraphsOf(md: string): (at: number) => Paragraph {
  const breaks = paragraphBreaks(md);
  const known = new Map<number, Paragraph>();
  return (at) => {
    const i = upperBound(breaks, at);
    let p = known.get(i);
    if (!p) {
      const from = i > 0 ? breaks[i - 1]! : 0;
      const to = breaks[i] ?? md.length;
      const text = md.slice(from, to);
      const closed = [...text.matchAll(CLOSED_BRACKETS)].map((m): Range => [from + m.index, from + m.index + m[0].length]);
      let open = text.indexOf('[');
      while (open !== -1 && (escapedAt(text, open) || inSorted(closed, from + open))) open = text.indexOf('[', open + 1);
      const table = text.includes('|') || text.split(/\r?\n/).some((line) => DASHES_END.test(line) && !STARTS_WITH_WORD.test(line));
      const other = text.search(/[\x60$<{\t]| {4}/);
      p = { from, to, table, closed, open: open === -1 ? Infinity : from + open, other: other === -1 ? Infinity : from + other };
      known.set(i, p);
    }
    return p;
  };
}

/** Whether a bracket opened before `at` in its paragraph `p` may still be open there: a citation's, a link's or a note's. */
function mayBeInBrackets(p: Paragraph, at: number): boolean {
  const k = sortedIndex(p.closed, at);
  return at > p.open || (k >= 0 && p.closed[k]![0] < at);
}

/** Whether `md` writes `key` as an example list's marker at the start of a line, wherever the line stands: `(@good) ...`, `@good. ...`. */
export function writtenAsExample(md: string, key: string): boolean {
  const label = escapeRe(key);
  return new RegExp(String.raw`^${CONTAINER_MARKS}(?:\(@${label}\)|@${label}[.)])(?=\s|$)`, 'm').test(md);
}

// What surely ends a key right after it: nothing, or a character that neither
// JavaScript's Unicode tables nor Pandoc's take for a letter or a digit, with
// one of a key's own signs before it or not.
const KEY_ENDS = new RegExp(String.raw`^${KEY_PUNCT}?(?:$|[\x00-\x7F\p{P}\p{S}\s])`, 'u');

/**
 * Where the keys of `keys` stand (keysAt of `md`) that are an example list's
 * label and no citation: the marker that defines it (`(@good) ...`), and each
 * reference to it in running text (`as (@good) shows`), before the marker or
 * after it. Pandoc prints the example's number at both. Only a marker on a
 * line where a block surely opens defines a label (sureBlocks), and a
 * reference counts only where Pandoc surely reads the whole key, outside any
 * bracket (`[@good]` is always a citation) and with none after it: `@good
 * [p. 4]` before the marker is one. A draft in which the grammar passes over
 * a key where that is not sure defines none (sureIn). A label typed inside a
 * cluster of `clusters` that cites other keys (`[see (@good) and @k]`) is a
 * citation wherever the draft writes it: the cluster gives it no row.
 */
function exampleLabelsAt(md: string, keys: ReturnType<typeof keysAt>, clusters: readonly Citation[]): ReadonlySet<number> {
  const { sure } = structureOf(md);
  if (sure.examples.size === 0) return new Set();
  const paragraph = paragraphsOf(md);
  const starts = keys.map((k) => k.start);
  const inside = new Set<string>();
  for (const cluster of clusters) {
    const cited = new Set(cluster.items.map((item) => item.key));
    for (let i = upperBound(starts, cluster.start); i < keys.length && starts[i]! < cluster.end; i += 1) {
      if (!cited.has(keys[i]!.key)) inside.add(keys[i]!.key);
    }
  }
  return new Set(keys.filter(({ start, end, key }) => {
    if (inside.has(key)) return false;
    if (sure.markers.has(start)) return true;
    if (start >= sure.limit || !sure.examples.has(key) || md[start + 1] === '{' || !KEY_ENDS.test(md.slice(end, end + 3))) return false;
    const p = paragraph(start);
    return !p.table && !mayBeInBrackets(p, start) && !/^\s*\[/.test(md.slice(end, p.to));
  }).map(({ start }) => start));
}

/**
 * Every citation in `md`, in document order. A bracketed group is a cluster
 * only when each `;`-separated part cites a key, as in Pandoc; otherwise it is
 * ordinary text. A bracket followed by `(` is a link, not a citation, and an
 * example list's label is none (exampleLabelsAt).
 */
export function findCitations(md: string): Citation[] {
  return citationsIn(md, true);
}

/**
 * Every citation in `text`, words that are no draft of their own (a title, a
 * paragraph taken out of one, a quotation's words): findCitations, but no
 * example list opens in them, so a key at their start is a citation.
 */
export function citationsInFragment(text: string): Citation[] {
  return citationsIn(text, false);
}

/**
 * The bracketed clusters of `md`: the groups each of whose `;`-separated parts
 * cites a key. A bracket left open at a blank line is text to Pandoc, and the
 * keys after it are narrative citations; `leftOpen` holds those groups, each
 * as the cluster it was typed for. The keys of a note's or a span's text are
 * narrative citations too.
 */
function clustersOf(md: string, skip: readonly Range[]): { clusters: Citation[]; leftOpen: Citation[] } {
  const clusters: Citation[] = [];
  const leftOpen: Citation[] = [];
  for (const { start, end, inner } of bracketGroups(md, skip)) {
    if (holdsRunningText(md, start, end, skip)) continue;
    const items = inner.split(';').map(parseItem);
    if (!items.every((item) => item !== null)) continue;
    const into = inner.search(BLANK_LINE) === -1 ? clusters : leftOpen;
    into.push({ start, end, raw: md.slice(start, end), narrative: false, items });
  }
  return { clusters, leftOpen };
}

/** findCitations, taking an example list's label for no citation only where `examples`. */
function citationsIn(md: string, examples: boolean): Citation[] {
  const { notProse: skip, sure } = structureOf(md);
  const { clusters: out, leftOpen } = clustersOf(md, skip);
  // Merged once: a text may hold thousands of clusters and keys.
  const claimed = mergeRanges(out.map(({ start, end }): Range => [start, end]));

  // Narrative citations: `@key`, optionally followed by ` [locator]`.
  const keys = keysAt(md, skip);
  const labels = examples ? exampleLabelsAt(md, keys, out) : new Set<number>();
  for (const { start, end: keyEnd, key } of keys) {
    if (labels.has(start) || inSorted(claimed, start)) continue;
    let end = keyEnd;
    const item: CiteItem = { key };
    const loc = /^ ?\[([^[\]@]*)\]/.exec(md.slice(end));
    if (loc && md[end + loc[0].length] !== '(') {
      Object.assign(item, parseLocator(loc[1]!));
      end += loc[0].length;
    }
    out.push({ start, end, raw: md.slice(start, end), narrative: true, items: [item] });
  }

  // A key that a bracket left open at a blank line was typed for is read in
  // code too, unless that is surely code: it may be a table's cell.
  for (const group of leftOpen) {
    for (const m of group.raw.matchAll(KEY_AFTER_AT)) {
      const start = group.start + m.index;
      const key = m[1] ?? m[2]!;
      if (!inSorted(skip, start) || inSorted(sure.code, start) || !group.items.some((item) => item.key === key)) continue;
      out.push({ start, end: start + m[0].length, raw: m[0], narrative: true, items: [{ key }] });
    }
  }

  return out.sort((a, b) => a.start - b.start);
}

/** The keys `cites` name, deduplicated in first-appearance order. */
export function citedKeys(cites: readonly Citation[]): string[] {
  const seen = new Set<string>();
  for (const c of cites) for (const it of c.items) seen.add(it.key);
  return [...seen];
}

/**
 * How the export reads the citations of `md` against the bibliography's keys:
 * the citations it renders, the narrative `@word`s with no entry that it
 * leaves as ordinary text (a handle, an email-like word, as it would read in
 * the source), and the keys of bracketed citations with no entry, which it
 * refuses. Compile refuses the same keys. It refuses too each bracketed
 * citation that holds a second key (`keyInside`, findUnparseableCitations).
 */
export function exportCitations(
  md: string,
  known: ReadonlySet<string>,
): { cites: Citation[]; ignored: Citation[]; unknownCited: string[]; keyInside: string[] } {
  const all = findCitations(md);
  return {
    cites: all.filter((c) => !c.narrative || known.has(c.items[0]!.key)),
    ignored: all.filter((c) => c.narrative && !known.has(c.items[0]!.key)),
    unknownCited: citedKeys(all.filter((c) => !c.narrative)).filter((k) => !known.has(k)),
    keyInside: findUnparseableCitations(md, all).filter((u) => u.inner !== undefined).map((u) => u.raw),
  };
}

// ---------------------------------------------------------------------------
// Editing citations
// ---------------------------------------------------------------------------

/** The citations in `md` that cite `key`, in any Pandoc form, in document order. */
export function citationsOf(md: string, key: string, cites: readonly Citation[] = findCitations(md)): Citation[] {
  return cites.filter((c) => c.items.some((i) => i.key === key));
}

/**
 * `md` with each of `cites` replaced by `fn` of it. `cites` must be in
 * document order and not overlap. findCitations can give a braced narrative
 * key that wraps a cluster (`@{foo [@bar] baz}`), which overlaps it.
 */
export function replaceCitations(
  md: string,
  fn: (c: Citation) => string,
  cites: readonly Citation[] = findCitations(md),
): string {
  let out = '';
  let at = 0;
  for (const c of cites) {
    out += md.slice(at, c.start) + fn(c);
    at = c.end;
  }
  return out + md.slice(at);
}

/** `@key` or `@{key}` exactly, not the start of a longer key. */
function citedKeyPattern(key: string): RegExp {
  const k = escapeRe(key);
  return new RegExp(String.raw`@(?:\{${k}\}|${k}(?!${KEY_CHAR}|${KEY_PUNCT}${KEY_CHAR}|[:/]/))`, 'gu');
}

/** `md` with every citation of `from` citing `to` instead; prefixes and locators stay. */
export function renameCitedKey(md: string, from: string, to: string): string {
  return replaceCitations(md, (c) => c.raw.replace(citedKeyPattern(from), `@${to}`), citationsOf(md, from));
}

/**
 * The bracketed citation `c` without `key`: `[@a; @key, p. 4]` becomes `[@a]`,
 * and a citation of `key` alone becomes ''. `c` must not be narrative.
 */
export function clusterWithoutKey(c: Citation, key: string): string {
  const kept = c.raw.slice(1, -1).split(';').filter((part) => !citedKeyPattern(key).test(part));
  return kept.length > 0 ? `[${kept.map((p) => p.trim()).join('; ')}]` : '';
}

// ---------------------------------------------------------------------------
// Sentences
// ---------------------------------------------------------------------------

// A full stop after one of these is not the end of a sentence. The repair that
// takes a sentence out of a draft (`forRemoval`) reads two places otherwise
// than the reader of citations and quotations does, since a sentence taken too
// far loses words the writer wrote: "no." may be the word at a sentence's end
// ("The chair said no. Smith wrote"), and a sentence may open with emphasis or
// a parenthesis (OPENS_SET_OFF). The reader keeps both as one sentence: "report
// no. Seven" split there parts a quotation from the citation after it, which
// then goes unchecked.
const NUMBER_ABBREVIATION = /(?<![\p{L}.])nos?$/iu;
const OPEN_PARENTHESIS = /\([^()]*$/;
// A word that starts with a capital and goes on in lower case, a citation key,
// or quoted words: no number (`A-12`, `IV` and a quoted `B-12` are).
const NOT_A_NUMBER = /^(?:\p{Lu}\p{Ll}|@|(?:["“‘«„]|``)\p{L}\p{Ll})/u;
const ABBREVIATIONS: ReadonlySet<string> = new Set([
  'al', 'e.g', 'i.e', 'cf', 'vs', 'viz', 'dr', 'mr', 'mrs', 'ms', 'prof', 'st', 'jr', 'sr',
  'fig', 'figs', 'no', 'nos', 'vol', 'vols', 'p', 'pp', 'ch', 'chap', 'sec', 'eq', 'approx', 'ca',
]);

// What may open a sentence: a capital, a number or an opening mark.
const OPENER = String.raw`[\p{Lu}\p{N}"“‘'[@]`;
// `.`, `!` or `?`, closing quotes or brackets, then space and a capital or an
// opening mark: the end of a sentence.
const SENTENCE_END = new RegExp(String.raw`[.!?]["”’')\]]*(?=\s+${OPENER})`, 'gu');
// In text extracted from a paper with numeric citations, the full stop after a
// word is often followed by its reference marker as plain digits
// ("effective.12,13 The", "effective.(12) The"). That still ends the sentence.
// The marks between the word and the full stop are bounded, so a long run of
// them is read in linear time. The punctuation is matched first, so the
// lookbehind runs only where there is some.
const MARKED_SENTENCE_END =
  /[.!?](?<=[\p{L}\p{M}]["”’')\]]{0,3}[.!?])(?:\d{1,3}(?:[-–,]\d{1,3})*|\(\d{1,3}(?:[-–,]\s?\d{1,3})*\))(?=\s+[\p{Lu}"“‘'])/gu;
// What may open a sentence, matched only where it starts at `lastIndex`.
const OPENS_SENTENCE_AT = new RegExp(OPENER, 'uy');

// A blank line and the whitespace after it, matched whole so that a long run
// of blank lines (a PDF of empty pages) is read once.
const BLANK_RUN = new RegExp(String.raw`${BLANK_LINE.source}\s*`, 'g');

// How far back from a full stop sentenceEnds looks for the word before it:
// further than any abbreviation or initial reaches.
const WORD_LOOKBACK = 32;

// Titles, which a name follows, capital or not.
const TITLES: ReadonlySet<string> = new Set(['dr', 'mr', 'mrs', 'ms', 'prof', 'st']);

/**
 * Whether a number typed after `before` numbers what an abbreviation there
 * names (`p. (i)`, `no. 1)`, `Dr. (1) Smith`) and so opens no list. `after` is
 * what follows the number. An initialism (`U.S.`) may end a sentence before a
 * list, so it, like any abbreviation but a title, counts only where the words
 * go on in lower case.
 */
export function numbersAfterAbbreviation(before: string, after: string): boolean {
  const word = /([\p{L}.]+)\.\s*$/u.exec(before)?.[1]?.toLowerCase() ?? '';
  if (TITLES.has(word)) return true;
  return (ABBREVIATIONS.has(word) || word.includes('.')) && /^[\s*_~"“‘'[]*\p{Ll}/u.test(after);
}

/** Whether `line` opens a list item. */
export function opensListItem(line: string): boolean {
  ITEM_FIRST.lastIndex = 0;
  return ITEM_FIRST.test(line);
}

/** Whether the words `before` end in an abbreviation or an initial, which a full stop after them does not end a sentence at. */
function isAbbreviation(before: string): boolean {
  // Every abbreviation is shorter than WORD_LOOKBACK, so a longer word cut to that is still none.
  const word = /([\p{L}.]+)$/u.exec(before.slice(-WORD_LOOKBACK))?.[1] ?? '';
  return word.length === 1 || ABBREVIATIONS.has(word.toLowerCase());
}

// How far back from a stop of a draft endsDraftSentence reads, in typed
// characters: eight for each of the printed ones WORD_LOOKBACK reads, which is
// what a character reference such as `&period;` takes.
const DRAFT_WORD_LOOKBACK = WORD_LOOKBACK * 8;

/**
 * Whether the stop at `at` in a draft ends a sentence, as sentenceEnds reads
 * one in plain text: a full stop after an abbreviation or an initial does not.
 * The stop and the word before it are read as Pandoc prints them (printedAt,
 * printedBetween), so a stop or an initial typed as a character reference
 * (`et al&period;`, `U&period;S.`) is the abbreviation it prints. `floor` is
 * the offset the word cannot start before, and `next` where what follows the
 * stop and its space starts. With `forRemoval`, "no." and "nos." end a sentence
 * where what follows can open one and is no number, outside a parenthesis.
 */
function endsDraftSentence(md: string, floor: number, at: number, next: number, forRemoval: boolean): boolean {
  if (printedAt(md, at).char !== '.') return true;
  const before = printedBetween(md, Math.max(floor, at - DRAFT_WORD_LOOKBACK), at);
  return !isAbbreviation(before)
    || (forRemoval && NUMBER_ABBREVIATION.test(before) && !OPEN_PARENTHESIS.test(before) && NOT_A_NUMBER.test(printedBetween(md, next, next + DRAFT_WORD_LOOKBACK)));
}

/**
 * Offsets, ascending, where each sentence of plain text ends, such as the text
 * extracted from a source: each `.`, `!` or `?` that ends one, with or without
 * a reference marker after it, and each paragraph break.
 */
export function sentenceEnds(text: string): number[] {
  const out: number[] = [];
  for (const re of [SENTENCE_END, MARKED_SENTENCE_END]) {
    for (const m of text.matchAll(re)) {
      const abbreviated = text[m.index] === '.' && isAbbreviation(text.slice(Math.max(0, m.index - WORD_LOOKBACK), m.index));
      if (!abbreviated) out.push(m.index);
    }
  }
  // A blank line before a capital is a new paragraph or a heading, which ends
  // the sentence before it even with no full stop. A page break that runs on
  // in lower case ends nothing.
  for (const m of text.matchAll(BLANK_RUN)) {
    OPENS_SENTENCE_AT.lastIndex = m.index + m[0].length;
    if (OPENS_SENTENCE_AT.test(text)) out.push(m.index);
  }
  return out.sort((a, b) => a - b);
}

/**
 * The offset just past each blank line of `md`, in order: where each paragraph
 * after the first starts. sentenceSpan takes it, as it takes the citations,
 * so a caller that asks for many sentences of one text reads it once.
 */
export function paragraphBreaks(md: string): number[] {
  return [...md.matchAll(BLANK_LINE)].map((m) => m.index + m[0].length);
}

// A line no sentence runs through: a rule, a line of a div, or a heading of two or more marks.
const PARTS_WORDS = /^(?:#{2,6}[ \t].*|-{3,}|={3,}|\*{3,}|_{3,}|:{3}.*|<\/?div\b[^>]*>)$/;
// A figure on a line of its own.
const FIGURE_LINE = /^!\[.*\)(?:\{[^{}]*\})?$/;
// A line in bold or italics alone, which is a heading where a paragraph starts with it.
const EMPHASISED_LINE = /^([*_]{1,3})(?:(?!\1).)+\1$/;
// What may open a block, a formula or code, wherever it stands; either end of a
// LaTeX environment, or a comment; and a line that opens a code block.
const MAY_OPEN_BLOCK = /`+|~{3,}|\$\$?|<!--|!\[|\\begin\{[^{}\n]+\}/g;
const ENVIRONMENT_MARK = /<!--|\\(begin|end)\{([^{}\n]+)\}/g;
const OPENS_CODE = /^(?:`{3,}(?!`)(?!.*`)|~{3,}(?!~)(?!.*~))/;
// The label or the number of a formula, after its closing mark.
const BLOCK_LABEL = /^[ \t]*(?:\{[^{}]*\}|\(\w{1,6}(?:\.\w{1,6}){0,3}\))?$/;
// The end of words that have ended, with the marks and the notes that close
// them; of a line that a list may stand right under; and of a formula or a
// code block that ends its sentence.
const WORDS_ENDED = /[.!?…][)\]”"’'*_]*(?:[ \t]*\[[^\]]*\])*$/;
const LIST_MAY_FOLLOW = /[.:!?…\])”"][*_]*$/;
const BLOCK_ENDS_SENTENCE = /[.!?…]\s*(?:\\end\{[^{}]*\}\s*)*$/;
// A list numbered `1)` may go on inside a sentence, so it is not one here.
const LIST_LINE = /^[ \t]*(?:[-*+]|\d{1,2}\.)[ \t]/;
// What ITEM_FIRST does not know: an example's number, the mark of a definition
// and the label of a note; and the box of a task.
const OTHER_MARKER = /[ \t]*(?:\(@[\w-]*\)|[:~]|\[\^[^\]\s]+\]:)[ \t]+/y;
const TASK_BOX = /\[[ xX]\][ \t]+/y;
// A year or a page, which numbers no item.
const NO_ITEM = /^[ \t]*(?:\(\d{3}|\d{4})/;
// The first character of a line that goes on with the words above it.
const WORD_RUNS_ON = /^[\p{Ll}(,;]/u;
// How much of a line's end tells how its words end.
const LINE_TAIL = 300;

/** A figure, a formula, a LaTeX environment, a comment or code, [from, to), its label included. */
interface TypedBlock {
  from: number;
  to: number;
  /** A formula or code that stands among words. */
  inline: boolean;
  /** Set where its words are the draft's own: a figure's caption or an environment. */
  prose: boolean;
  /** The end of a formula's or a code block's own text. */
  text: string;
  /** Set where no sentence goes on after it. */
  ends: boolean;
}

/** A line of a draft: where it starts, where its words do past an item's marker, and where they end. */
interface TypedLine {
  start: number;
  words: number;
  end: number;
  marked: boolean;
}

/** The blocks of a draft, in order. */
interface TypedBlocks {
  blocks: readonly TypedBlock[];
  /** The start of each block. */
  starts: readonly number[];
}

/** What typedBlocks reads: the paragraphs too, and the pairs of marks that are no block, from the first's start to the second's end. */
interface TypedDraft extends TypedBlocks {
  breaks: readonly number[];
  pairs: readonly Range[];
}

let lastTyped: (TypedDraft & { md: string }) | null = null;

/** Where the words of the line from `start` start, past the marker of an item, a definition or a note. */
function wordsOfLine(md: string, start: number, end: number): number {
  ITEM_FIRST.lastIndex = start;
  OTHER_MARKER.lastIndex = start;
  const marker = ITEM_FIRST.test(md) ? ITEM_FIRST : OTHER_MARKER.test(md) ? OTHER_MARKER : null;
  const line = md.slice(start, end);
  if (marker === null || NO_ITEM.test(line)) return Math.min(end, start + /^[ \t]*/.exec(line)![0].length);
  TASK_BOX.lastIndex = marker.lastIndex;
  return Math.min(end, TASK_BOX.test(md) ? TASK_BOX.lastIndex : marker.lastIndex);
}

/** The end of each LaTeX environment of `md` by its start, each `\end{...}` read with the last open `\begin{...}` of its name. */
function environmentsOf(md: string, code: readonly Range[]): ReadonlyMap<number, number> {
  const ends = new Map<number, number>();
  const begun = new Map<string, number[]>();
  const lastComment = md.lastIndexOf('-->');
  const marks = new RegExp(ENVIRONMENT_MARK);
  for (let m = marks.exec(md); m !== null; m = marks.exec(md)) {
    const [mark, end, name] = m;
    const next = m.index + mark.length;
    if (inSorted(code, m.index)) continue;
    if (name === undefined) {
      if (next <= lastComment) marks.lastIndex = md.indexOf('-->', next);
    } else if (end === 'end') {
      const from = begun.get(name)?.pop();
      if (from !== undefined) ends.set(from, next);
    } else if (begun.has(name)) begun.get(name)!.push(m.index);
    else begun.set(name, [m.index]);
  }
  return ends;
}

/**
 * Where a draft's blocks stand, whole and with blank lines inside: a formula or
 * code as Pandoc reads one, a LaTeX environment, a comment, and a fence or a
 * figure on lines of its own. A mark that nothing closes opens none. Two marks
 * are only a pair where they stand inside an environment or a caption, or hold
 * a blank line: `$$` is no formula then, and an environment is paragraphs.
 */
function blocksOf(md: string, lines: readonly TypedLine[]): { blocks: TypedBlock[]; pairs: Range[] } {
  const { math, code } = structureOf(md);
  const known = new Map([...math, ...code]);
  const blocks: TypedBlock[] = [];
  const pairs: Range[] = [];
  // Where each closing mark stands next, the shortest fence of each kind that
  // nothing closes, a mark of each kind that opens no block and waits for
  // another like it, and where the environment or the caption around ends.
  const nextAt = new Map<string, number>();
  let around = 0;
  const unclosed = new Map<string, number>();
  const waiting = new Map<string, number>();
  const closing = (mark: string, from: number): number => {
    let at = nextAt.get(mark);
    if (at === undefined || (at !== -1 && at < from)) nextAt.set(mark, at = md.indexOf(mark, from));
    return at;
  };
  const pair = (kind: string, from: number, inside: number): void => {
    const other = waiting.get(kind);
    if (other === undefined) waiting.set(kind, from);
    else {
      pairs.push([other, inside]);
      waiting.delete(kind);
    }
  };
  const environments = environmentsOf(md, code);
  const open = new RegExp(MAY_OPEN_BLOCK);
  let i = 0;
  for (let m = open.exec(md); m !== null; m = open.exec(md)) {
    const [mark] = m;
    const from = m.index;
    const inside = from + mark.length;
    while (lines[i]!.end < from) i += 1;
    const alone = lines[i]!.words === from;
    const line = alone ? md.slice(from, lines[i]!.end) : '';
    let to = known.get(from) ?? -1;
    let inline = false;
    let prose = false;
    let text = '';
    if (to !== -1) {
      inline = mark === '$' || !(mark === '$$' || OPENS_CODE.test(line));
      to = from + md.slice(from, to).trimEnd().length;
      if (!inline) {
        const close = mark === '$$' ? to - 2 : md.lastIndexOf('\n', to - 1);
        text = md.slice(Math.max(inside, close - LINE_TAIL), close);
      }
    } else if (mark === '![') {
      if (FIGURE_LINE.test(line)) to = lines[i]!.end;
      prose = true;
    } else if (mark[0] === '`' || mark[0] === '~') {
      if (OPENS_CODE.test(line) && mark.length < (unclosed.get(mark[0]) ?? Infinity)) {
        let j = i + 1;
        while (j < lines.length && !closesFence(md.slice(lines[j]!.words, lines[j]!.end), mark[0], mark.length)) j += 1;
        if (j === lines.length) unclosed.set(mark[0], mark.length);
        else {
          to = lines[j]!.end;
          text = md.slice(Math.max(lines[i]!.end, lines[j]!.start - LINE_TAIL), lines[j]!.start);
        }
      }
      if (to === -1 && mark.length >= 3) pair(mark[0], from, inside);
    } else if (mark[0] === '$') {
      // It may be `\$` and the mark of a formula after it.
      open.lastIndex = from + 1;
      if (mark === '$$' && md[from - 1] !== '\\') {
        const at = alone ? closing(mark, inside) : -1;
        if (at !== -1 && at < nextBlankLine(md, from)) {
          to = at + 2;
          text = md.slice(Math.max(inside, at - LINE_TAIL), at);
        } else {
          pair(mark, from, inside);
          open.lastIndex = inside;
        }
      }
    } else if (mark === '<!--') {
      const at = inSorted(code, from) ? -1 : closing('-->', inside);
      if (at !== -1) to = at + 3;
    } else {
      const end = environments.get(from) ?? -1;
      if (end > nextBlankLine(md, from)) pairs.push([from, end]);
      else if (end !== -1) {
        to = end;
        prose = true;
        text = md.slice(Math.max(inside, end - LINE_TAIL), end);
      }
    }
    if (to === -1) continue;
    if (from < around) pairs.push([from, to]);
    else blocks.push({ from, to, inline, prose, text, ends: false });
    if (prose) around = Math.max(around, to);
    else open.lastIndex = to;
  }
  return { blocks, pairs };
}

/**
 * The paragraphs and the blocks of `md` for the repair that takes a sentence
 * out. The verifier reads what is typed right under a heading, a rule, a figure,
 * a formula or another block, with no blank line, with the line above. Here it
 * is a paragraph of its own, and so is a list right under words. A block that
 * the words above run on into is a part of their sentence, and ends it only
 * where the block's own text ends in a stop.
 */
function typedBlocks(md: string): TypedDraft {
  if (lastTyped?.md === md) return lastTyped;
  const lines = mdLines(md).map(({ start, text }): TypedLine => {
    const end = start + text.trimEnd().length;
    const words = wordsOfLine(md, start, end);
    return { start, words, end, marked: /\S/.test(md.slice(start, words)) };
  });
  const { blocks, pairs } = blocksOf(md, lines);
  const breaks = paragraphBreaks(md);

  // Whether the words after each block go on with it: read past the blocks right under it.
  const goesOn: boolean[] = blocks.map(() => false);
  const runsOn = (i: number, k: number): boolean => {
    const line = lines[i];
    if (!line || line.marked || line.words >= line.end) return false;
    return blocks[k]?.from === line.words && !blocks[k]!.inline ? goesOn[k]! : WORD_RUNS_ON.test(md.slice(line.words, line.words + 2));
  };
  for (let k = blocks.length - 1, i = lines.length - 1; k >= 0; k -= 1) {
    while (lines[i]!.start >= blocks[k]!.to) i -= 1;
    const rest = md.slice(blocks[k]!.to, lines[i]!.end);
    if (!blocks[k]!.inline && BLOCK_LABEL.test(rest)) blocks[k]!.to = Math.max(blocks[k]!.to, lines[i]!.end);
    goesOn[k] = blocks[k]!.to >= lines[i]!.end ? runsOn(i + 1, k + 1) : WORD_RUNS_ON.test(rest.trimStart());
  }

  // How what stands above the line, or above the block on it, ends: at the
  // start of a paragraph or an item nothing stands there.
  let above: 'start' | 'stop' | 'colon' | 'open' = 'start';
  const read = (words: string): void => {
    const tail = words.trimEnd().slice(-LINE_TAIL);
    if (tail.trim() !== '') above = WORDS_ENDED.test(tail) ? 'stop' : /:[*_]*$/.test(tail) ? 'colon' : 'open';
  };
  let k = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const first = lines[i]!;
    if (first.marked || first.words >= first.end) above = 'start';
    if (first.words >= first.end) continue;
    let at = first.words;
    let block: TypedBlock | undefined;
    for (; k < blocks.length && blocks[k]!.from < lines[i]!.end; k += 1) {
      const { from, to, inline } = blocks[k]!;
      if (!inline) {
        block = blocks[k]!;
        read(md.slice(at, from));
        at = to;
      } else if (to > lines[i]!.end) {
        block = undefined;
        above = 'open';
        at = to;
      }
      while (lines[i]!.end < to) i += 1;
    }
    const under = lines[i + 1];
    if (block !== undefined && at >= lines[i]!.end) {
      const ended: boolean = above === 'start' || (above !== 'open' && !goesOn[k - 1]!);
      block.ends = ended || (!goesOn[k - 1]! && BLOCK_ENDS_SENTENCE.test(block.text));
      above = block.ends ? 'start' : 'open';
      if (block.ends && under) breaks.push(under.start);
      continue;
    }
    const words = md.slice(at, lines[i]!.end);
    const list = under !== undefined && LIST_LINE.test(md.slice(under.start, under.end + 1));
    const heading = at === first.words && (PARTS_WORDS.test(words) || (above !== 'open' && /^#[ \t]/.test(words))
      || (EMPHASISED_LINE.test(words) && ((above === 'start' && !runsOn(i + 1, k)) || (above !== 'open' && list))));
    if (under && (heading || (list && LIST_MAY_FOLLOW.test(words)))) breaks.push(under.start);
    if (heading) above = 'start';
    else read(words);
  }
  const typed = { blocks, starts: blocks.map((b) => b.from) };
  // A blank line inside a block parts nothing.
  lastTyped = { md, breaks: breaks.filter((x) => !blockAround(typed, x)).sort((x, y) => x - y), pairs, ...typed };
  return lastTyped;
}

/** The block that `at` stands inside, past its first character and before its end. */
function blockAround({ blocks, starts }: TypedBlocks, at: number): TypedBlock | undefined {
  const block = blocks[upperBound(starts, at - 1) - 1];
  return block !== undefined && at < block.to ? block : undefined;
}

// A mark that comes in twos, whatever a reader makes of it; or a code span on one
// line or a character after a backslash, where such a mark is only named.
const HALF_MARK = /(?<named>(?<!`)(`{1,2})(?!`)[^\n]*?(?<!`)\2(?!`)|\\[^A-Za-z\n])|\$\$|(?<fence>[`~])\k<fence>{2,}|<!--|-->|\\(?:begin|end)\{[^{}\n]+\}/g;

/** The kinds of mark that `text` holds without their other half. */
function halvesIn(text: string): Set<string> {
  const count = new Map<string, number>();
  for (const { 0: mark, groups } of text.matchAll(HALF_MARK)) {
    if (groups?.named !== undefined) continue;
    const fence = groups?.fence;
    const kind = fence ?? mark.replace(/^\\(?:begin|end)|^<!--$|^-->$/, '');
    const n = count.get(kind) ?? 0;
    count.set(kind, fence !== undefined || mark === '$$' ? 1 - n : /^(?:<|\\b)/.test(mark) ? n + 1 : n - 1);
  }
  return new Set([...count].filter(([, n]) => n !== 0).map(([kind]) => kind));
}

/**
 * Whether taking [s, e) out of `md` would leave one end of a block, a formula or
 * an environment without the other, or is a cut inside code, a comment or a
 * formula. The marks themselves are counted too, so that one the reader pairs
 * with the wrong one is not left alone where `md` has them all in twos.
 */
export function splitsBlock(md: string, [s, e]: readonly [number, number]): boolean {
  const cut = halvesIn(md.slice(s, e));
  if (cut.size > 0) {
    const whole = halvesIn(md);
    for (const kind of cut) if (!whole.has(kind)) return true;
  }
  const { blocks, pairs } = typedBlocks(md);
  const splits = (from: number, to: number): boolean => (from >= s && from < e) !== (to > s && to <= e);
  return blocks.some(({ from, to, prose }) => splits(from, to) || (!prose && from < s && to > e)) || pairs.some(([from, to]) => splits(from, to));
}

/** nextBlankLine as the repair that takes a sentence out reads it: past the blocks that hold a blank line. */
function nextRemovalBreak(md: string, from: number): number {
  const { blocks, starts } = typedBlocks(md);
  let at = nextBlankLine(md, from);
  for (let k = upperBound(starts, from); k < blocks.length && blocks[k]!.from < at; k += 1) {
    if (at < blocks[k]!.to) at = nextBlankLine(md, blocks[k]!.to);
  }
  return at;
}

/** paragraphBreaks as the repair that takes a sentence out reads them (typedBlocks). */
export function removalBreaks(md: string): readonly number[] {
  return typedBlocks(md).breaks;
}

/** Index of the first value of ascending `a` greater than `x` (`a.length` when none is). */
export function upperBound(a: ArrayLike<number>, x: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid]! <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Offset of the paragraph that holds `at`: just after the last blank line that ends at or before it. */
function paragraphStart(breaks: readonly number[], at: number): number {
  const i = upperBound(breaks, at);
  return i > 0 ? breaks[i - 1]! : 0;
}

// What a stop and a space are followed by tells whether a sentence starts:
//  - sure: a capital, a digit, `[` or `@`, a quotation mark of any kind (typed
//    or as a character reference), TeX's ``` `` ``` where they open a
//    quotation and not a code span. After emphasis
//    delimiters only a quotation mark is sure (`*"..."*`): `Inc. *Sponsor*`
//    and `Thm. *2*` look the same as `point. *Nature*`. The sentence ends
//    there, and a quotation after it is the next work's.
//  - runs on: punctuation that continues the sentence.
//  - unsure: a lower-case or uncased letter (`the U.S. government`, `van
//    Leeuwen wrote`), a bracket, code, math, any other character. The sentence
//    is not split there, and neither reading is safe. A split puts a credit
//    before the stop out of reach of a quotation after it, so a later work's
//    words verify although the prose credits the earlier work; a missed split
//    lets the credit run on, so the earlier work's words verify although the
//    sentence credits them to the later one. A quotation that leans on a
//    credit across such a stop, with a work cited after it, is the source of
//    neither work (unsureStopBetween).
// Emphasis delimiters or opening brackets, then a capital: how a sentence that
// is set off opens.
const OPENS_SET_OFF = /^(?:[*_~]{1,3}|[([])+["“‘]?\p{Lu}/u;
const RUNS_ON = /^[,;:.!?)\]}]$/;
const OPENS_SENTENCE = new RegExp(`^${OPENER}$`, 'u');
const EMPHASIS_DELIMITERS = '*_~';

/**
 * Whether two backticks at `at` open a TeX quotation as the quotation reader
 * reads one: not part of a code span, which they would open or close.
 */
function opensTexQuotation(md: string, at: number): boolean {
  return markOpeningAt(md, at, false)?.mark === TEX_QUOTE && !inSorted(structureOf(md).notProse, at);
}

/** What follows a stop and its space at `i`: see above. */
function sentenceStart(md: string, i: number, to: number): 'sure' | 'runs-on' | 'unsure' {
  let at = i;
  let printed = printedAt(md, at);
  let emphasised = false;
  while (EMPHASIS_DELIMITERS.includes(printed.char) && at + printed.width < to) {
    at += printed.width;
    printed = printedAt(md, at);
    emphasised = true;
  }
  const char = printed.char;
  if (OPENING_MARKS.has(char) || opensTexQuotation(md, at)) return 'sure';
  if (!emphasised && OPENS_SENTENCE.test(char)) return 'sure';
  if (RUNS_ON.test(char)) return 'runs-on';
  return 'unsure';
}

// How a line opens a block or shows a figure.
const BLOCK_UNDER = /[ \t]*\r?\n[ \t]*((?:[-*+]|#{1,6})[ \t]|`{3}|~{3}|:{3}|\$\$|!\[|<!--|<\/?div|\\begin\{|[>|]|\[[^\]\s@]+\]:|(?:\*{3,}|_{3,})[ \t]*(?:\r?\n|$))/y;

/**
 * Whether the line that ends at `at` has a block typed right under it, with no
 * blank line. One that goes on with the mark its own line opens with (`>`, `|`)
 * is the same block.
 */
export function blockUnder(md: string, at: number): boolean {
  BLOCK_UNDER.lastIndex = at;
  const block = BLOCK_UNDER.exec(md)?.[1];
  return block !== undefined && md.slice(md.lastIndexOf('\n', at - 1) + 1, at).trimStart()[0] !== block[0];
}

/** A footnote's mark, `[^label]`, which Pandoc prints after the stop it follows. */
const FOOTNOTE_MARK = new RegExp(NOTE_LABEL_PATTERN, 'y');

// What Pandoc prints as the stop of a sentence's words. Its smart punctuation
// prints `...` as `…`, and a stop typed `...` ends at its last full stop, so
// the character does too. The ideographic `。`, `！` and `？` are not read:
// their text has no space after the stop to read a sentence's start from.
const STOP_CHARACTERS: ReadonlySet<string> = new Set(['.', '!', '?', '…']);
// Where a stop may be typed: as itself, or as a character reference, which
// starts with `&`.
const STOP_CANDIDATE = `[${[...STOP_CHARACTERS].join('')}&]`;

// A backslash right before a line break is a line break, as a space is between
// two sentences. So is a `<br>` with a space or a line break after it, which
// Pandoc prints as that space (`point.<br> Next`), and one that follows a
// space or a line break (`point. <br>Next`), which prints nothing of its own.
// One with no space on either side prints nothing (`point.Next` in a docx, in
// LaTeX and in plain text), and is raw HTML like any other.
const LINE_BREAK = /\\\r?\n|<br[ \t]*\/?>/iy;

// An inline note, `^[…]`, is longer than a footnote's mark and may hold
// brackets, so it is passed over to its closing bracket where one is found
// within this many characters.
const INLINE_NOTE_LIMIT = 2000;

/**
 * Where the note mark typed at `i` ends, or -1 where none starts there: a
 * footnote's mark, or an inline note whose brackets do not close in reach
 * (INLINE_NOTE_LIMIT) is none.
 */
function noteMarkEnd(md: string, i: number, to: number): number {
  FOOTNOTE_MARK.lastIndex = i;
  const footnote = FOOTNOTE_MARK.exec(md);
  if (footnote !== null) return i + footnote[0].length;
  if (md[i] !== '^' || md[i + 1] !== '[') return -1;
  let depth = 0;
  for (let j = i + 1; j < to && j < i + INLINE_NOTE_LIMIT; j++) {
    const c = md[j];
    if (c === '\\') j++;
    else if (c === '[') depth++;
    else if (c === ']' && --depth === 0) return j + 1;
  }
  return -1;
}

/**
 * Where the notes, closing marks and brackets that follow a stop ending at `i`
 * end. `closing` holds where the second readings' quotations close.
 */
function afterClosers(md: string, i: number, to: number, closing: ReadonlySet<number>): number {
  let at = i;
  while (at < to) {
    const note = noteMarkEnd(md, at, to);
    if (note !== -1) {
      at = note;
      continue;
    }
    const closer = printedAt(md, at);
    if (!SENTENCE_CLOSERS.has(closer.char) && !closing.has(at)) break;
    at += closer.width;
  }
  return at;
}

/**
 * Where the line break typed at `i` ends, or -1 where none is (see
 * LINE_BREAK). `spaced` is set where a space or a line break stands right
 * before `i`.
 */
function lineBreakEnd(md: string, i: number, spaced: boolean): number {
  LINE_BREAK.lastIndex = i;
  const lineBreak = LINE_BREAK.exec(md);
  if (lineBreak === null) return -1;
  const end = i + lineBreak[0].length;
  return lineBreak[0][0] === '\\' || spaced || /\s/.test(printedAt(md, end).char) ? end : -1;
}

/** Where the spaces and line breaks (a backslash break, `<br>`) that start at `i` end. */
function afterBlank(md: string, i: number, to: number): number {
  let at = i;
  while (at < to) {
    const lineBreak = lineBreakEnd(md, at, at > i);
    if (lineBreak !== -1) {
      at = lineBreak;
      continue;
    }
    const space = printedAt(md, at);
    if (!/\s/.test(space.char)) break;
    at += space.width;
  }
  return at;
}

interface SentenceStop {
  /** Offset of the stop. */
  at: number;
  /** Where the sentence would end: past the notes, closing marks and brackets after the stop. */
  boundary: number;
  /** Set where what follows the stop is no sure start of a sentence. */
  unsure: boolean;
}

/**
 * The stops of the draft `md`, between `from` and `to`, that may end a sentence:
 * the offset of each `.`, `!`, `?` or `…`, and where the sentence would end,
 * past the closing marks, brackets, footnote marks, inline notes and emphasis
 * delimiters after the stop, with a space after those. What stands there is
 * read as Pandoc prints it (printedAt): a stop, a closing mark, a space or an
 * opening mark typed as a character reference is the character it names, as it
 * is to the quotation reader, and a backslash line break or a `<br>` with a
 * space or a line break on either side is a space. A stop is `unsure` when what
 * follows it is no sure start of a sentence (sentenceStart), or is raw HTML
 * with no space between (`.<sup>1</sup>`, which may hide the space Pandoc
 * prints, and `.<br>Next`, which prints none); one that runs on is not yielded,
 * and neither is a full stop after an abbreviation or an initial
 * (endsDraftSentence, which reads the word before it from `from` on).
 */
function* sentenceStops(md: string, from: number, to: number, closing: ReadonlySet<number>, forRemoval = false): Generator<SentenceStop> {
  const candidate = new RegExp(STOP_CANDIDATE, 'g');
  candidate.lastIndex = from;
  for (let m = candidate.exec(md); m !== null && m.index < to; m = candidate.exec(md)) {
    const stop = printedAt(md, m.index);
    if (!STOP_CHARACTERS.has(stop.char)) continue;
    const boundary = afterClosers(md, m.index + stop.width, to, closing);
    const next = afterBlank(md, boundary, to);
    let unsure = true;
    if (next === boundary) {
      // No space: raw HTML right after the stop may hide the one Pandoc prints,
      // and a `<br>` with none after it prints none.
      if (boundary >= to || md[boundary] !== '<') continue;
    } else {
      if (next >= to) continue;
      const start = forRemoval && blockUnder(md, boundary) ? 'sure' : sentenceStart(md, next, to);
      if (start === 'runs-on') continue;
      unsure = start === 'unsure' && !(forRemoval && OPENS_SET_OFF.test(md.slice(next, next + 8)));
    }
    if (endsDraftSentence(md, from, m.index, next, forRemoval)) yield { at: m.index, boundary, unsure };
  }
}

// sentenceSpan asks for the stops of a paragraph once for each quotation in it.
let lastStops: { md: string; from: number; to: number; closing: ReadonlySet<number>; forRemoval: boolean; stops: readonly SentenceStop[] } | null = null;

/** sentenceStops of the paragraph [from, to) of `md`, read once for the quotations that ask in a row. */
function paragraphStops(md: string, from: number, to: number, closing: ReadonlySet<number>, forRemoval: boolean): readonly SentenceStop[] {
  if (lastStops?.md === md && lastStops.from === from && lastStops.to === to && lastStops.closing === closing && lastStops.forRemoval === forRemoval) {
    return lastStops.stops;
  }
  const stops = [...sentenceStops(md, from, to, closing, forRemoval)];
  if (forRemoval) {
    // The end of a block that ends its sentence is a stop too.
    const { blocks, starts } = typedBlocks(md);
    for (let k = upperBound(starts, from - 1); k < blocks.length && blocks[k]!.from < to; k += 1) {
      if (blocks[k]!.ends) stops.push({ at: blocks[k]!.to, boundary: blocks[k]!.to, unsure: false });
    }
    stops.sort((x, y) => x.at - y.at);
  }
  lastStops = { md, from, to, closing, forRemoval, stops };
  return stops;
}

/**
 * Where the writer's sentence ends at the close of the quotation at
 * [start, end): past its closing marks and notes, where the quoted words end in
 * a stop and a sure start of a sentence follows; otherwise null. sentenceSpan,
 * which ends no sentence inside the span it is asked about, runs on past such a
 * stop, as in American punctuation. Read as the repair reads a sentence.
 * `quotes` are the draft's.
 */
export function stopClosingQuotation(md: string, start: number, end: number, breaks: readonly number[], quotes: readonly Quote[]): number | null {
  const stop = paragraphStops(md, paragraphStart(breaks, start), nextRemovalBreak(md, end), quotationIndexOf(quotes).closing, true)
    .find((s) => s.at >= start && s.at < end && s.boundary >= end);
  return stop && !stop.unsure ? stop.boundary : null;
}

/** Where the inline quotations of a list begin and end, to tell whether a stop lies inside one's words. */
interface QuotationIndex {
  /** The start of each, ascending. */
  starts: readonly number[];
  ends: readonly number[];
  /** The furthest end among the quotations from the first up to each one. */
  reach: readonly number[];
  /** Where the second readings among them close (QUOTE_MARKS). */
  closing: ReadonlySet<number>;
}

const NONE_CLOSING: ReadonlySet<number> = new Set();

// sentenceSpan asks once for each quotation of a draft; the index of a list is
// built once, for as long as the list lives (a list is not changed after it is
// first asked about).
const quotationIndexes = new WeakMap<readonly Quote[], QuotationIndex>();

function quotationIndexOf(quotes: readonly Quote[]): QuotationIndex {
  let index = quotationIndexes.get(quotes);
  if (index === undefined) {
    const inline = quotes.filter((q) => q.kind === 'inline').sort((a, b) => a.start - b.start);
    let furthest = -1;
    index = {
      starts: inline.map((q) => q.start),
      ends: inline.map((q) => q.end),
      reach: inline.map((q) => (furthest = Math.max(furthest, q.end))),
      closing: new Set(inline.filter((q) => SECOND_READINGS.has(q)).map((q) => CLOSED_AT.get(q)!)),
    };
    quotationIndexes.set(quotes, index);
  }
  return index;
}

/**
 * Whether a stop at `at`, whose closing marks and brackets end at `boundary`,
 * is inside the words of a quotation of `index`: one that starts at or before
 * it and ends after the marks. A stop that reaches a quotation's end closes it.
 */
function inQuotationWords(index: QuotationIndex, at: number, boundary: number): boolean {
  for (let k = upperBound(index.starts, at) - 1; k >= 0 && index.reach[k]! > boundary; k -= 1) {
    if (index.ends[k]! > boundary) return true;
  }
  return false;
}

// The marker of a list item, as Pandoc reads one (`-`, `*`, `+`; a number, a
// lower-case letter or a roman numeral with `.` or `)` or in brackets; the
// same in capitals but for a single capital with `.`, which is an initial
// unless two spaces follow: `A. Smith`).
const LOWER_ITEM = String.raw`(?:\d{1,9}|[a-z]|[ivx]{2,4}|#)`;
const UPPER_ITEM = String.raw`(?:[A-Z]|[IVX]{2,4})`;
const LIST_ITEM_MARKER = String.raw`(?:[-*+]|\(${LOWER_ITEM}\)|${LOWER_ITEM}[.)]|\(${UPPER_ITEM}\)|${UPPER_ITEM}\)|[IVX]{2,4}\.|[A-Z]\.(?=[ \t]{2}))`;
// A line that starts one, in a block quote or not, indented or not.
const ITEM_START = new RegExp(String.raw`^[ \t]*(?:>[ \t]*)*${LIST_ITEM_MARKER}[ \t]+`, 'gmu');

// The same, at one place: whether a paragraph opens with a list item.
const ITEM_FIRST = new RegExp(ITEM_START.source, 'muy');

/** `at`, or past the list item's marker that starts there, where its paragraph is a list. */
export function afterItemMarker(md: string, at: number, breaks: readonly number[]): number {
  ITEM_FIRST.lastIndex = paragraphStart(breaks, at);
  if (!ITEM_FIRST.test(md)) return at;
  ITEM_FIRST.lastIndex = at;
  return ITEM_FIRST.test(md) ? ITEM_FIRST.lastIndex : at;
}

// Where each blank line of the last draft asked about starts, so that the end
// of a paragraph of thousands of quotations is not searched for from each.
let blankLines: { md: string; at: number[] } | null = null;

/** Where the first blank line at or after `from` starts, or the end of `md`. */
function nextBlankLine(md: string, from: number): number {
  if (blankLines?.md !== md) {
    const at: number[] = [];
    for (const m of md.matchAll(/\n(?=[ \t\r]*\n)/g)) at.push(m.index);
    blankLines = { md, at };
  }
  return blankLines.at[upperBound(blankLines.at, from - 1)] ?? md.length;
}

// What may number an item: digits, a letter or a roman numeral.
export const ITEM_NUMBER = String.raw`\d{1,3}|[ivxl]{1,6}|[a-z]`;
// A list number's one bracket (`1)`) is read with its number.
const BRACKETS = new RegExp(String.raw`\\[^]|\^?\[|[()\]]|(?<!\S)(?:${ITEM_NUMBER})\)(?=\s)`, 'gi');
let lastBrackets: { md: string; pairs: readonly Range[] } | null = null;

/**
 * The pairs of brackets of `md` with a stop inside them, each as [its opening
 * bracket, just past its closing one), in the order they close. An inline
 * note's starts at its `^`. A citation's brackets are none, nor is a pair a
 * blank line parts. Read once for the quotations that ask in a row.
 */
export function bracketsWithStops(md: string, cites: readonly Citation[], breaks: readonly number[]): readonly Range[] {
  if (lastBrackets?.md === md) return lastBrackets.pairs;
  const skip = structureOf(md).notProse;
  const cited = new Set(cites.map((c) => c.start));
  const pairs: Range[] = [];
  // `items`: whether a list numbered with one bracket has started inside it.
  let open: Array<{ at: number; closes: string; items: boolean }> = [];
  let paragraph = 0;
  for (const { index: at, 0: mark } of md.matchAll(BRACKETS)) {
    if (mark.startsWith('\\') || inSorted(skip, at)) continue;
    if (paragraph < breaks.length && breaks[paragraph]! <= at) {
      paragraph = upperBound(breaks, at);
      open = [];
    }
    if (/[[(]$/.test(mark)) {
      open.push({ at, closes: mark === '(' ? ')' : ']', items: false });
      continue;
    }
    // `(see section 2)` and `(2019, p. 4)` close with what looks like a list's
    // number. Inside a parenthesis a list starts after a mark, with its first.
    const last = open.at(-1);
    if (mark.length > 1) {
      if (last?.closes !== ')') continue;
      const before = md.slice(Math.max(last.at, at - 60), at);
      if (!numbersAfterAbbreviation(before, ' a') && (last.items || (/^[1ai]\)/i.test(mark) && /[.,:;!?\n]\s*$/.test(before)))) {
        last.items = true;
        continue;
      }
    }
    let opener = open.length - 1;
    while (opener >= 0 && open[opener]!.closes !== mark.at(-1)) opener -= 1;
    if (opener < 0) continue;
    const from = open[opener]!.at;
    open.length = opener;
    if (!cited.has(from) && /[.!?…]/.test(md.slice(from, at))) pairs.push([from, at + mark.length]);
  }
  lastBrackets = { md, pairs };
  return pairs;
}

/**
 * The sentence of `md` that holds [start, end), as [sentenceStart, sentenceEnd).
 * A sentence never crosses a blank line, and an item of a list starts one. A
 * full stop inside a citation (`p. 5`), after an abbreviation or initial, or
 * inside [start, end) itself does not end one, and one a sure start of a
 * sentence does not follow (sentenceStart) ends none. Nor does one inside the
 * words of any of the inline `quotes`, which ends a sentence of the quoted
 * text, not the writer's (`"short. Then more"`, `"short … Then more"`), unless
 * it closes the quotation (`"a point." "..."`: the sentence ends there).
 * `forRemoval` is for the repair that takes a sentence out: see ABBREVIATIONS.
 * It also reads a stop between brackets the span stands outside of
 * (`He wrote "..." (see one. And two).`) as one that ends no sentence of its own,
 * and so the one that closes an inline note after a comma.
 */
export function sentenceSpan(
  md: string,
  start: number,
  end: number,
  cites: readonly Citation[] = findCitations(md),
  breaks: readonly number[] = paragraphBreaks(md),
  quotes: readonly Quote[] = [],
  forRemoval = false,
): [number, number] {
  const paraStart = paragraphStart(breaks, start);
  const paraEnd = forRemoval ? nextRemovalBreak(md, end) : nextBlankLine(md, end);
  const masked = (i: number): boolean =>
    (i >= start && i < end) || cites.some((c) => i >= c.start && i < c.end);
  const index = quotes.length > 0 ? quotationIndexOf(quotes) : null;

  let s = paraStart;
  let e = paraEnd;
  // Looked for outwards from the span, so that a paragraph of thousands of
  // quotations is not walked from its start for each of them.
  // Their boundaries need not stand in order: that of a stop with an inline
  // note after it lies past the stops inside the note. So the repair searches by
  // where the stops stand. The verifier's search is by boundary, as it was, so
  // that no verdict changes with the repair.
  const stops = paragraphStops(md, paraStart, paraEnd, index?.closing ?? NONE_CLOSING, forRemoval);
  let after = 0;
  for (let hi = stops.length; after < hi;) {
    const mid = (after + hi) >> 1;
    if (forRemoval ? stops[mid]!.at < start : stops[mid]!.boundary <= start) after = mid + 1;
    else hi = mid;
  }
  const brackets = forRemoval ? bracketsWithStops(md, cites, breaks) : [];
  // Nor does one inside a block that the span stands outside of.
  const typed = forRemoval ? typedBlocks(md) : null;
  const inBlock = (at: number): boolean => {
    const block = typed === null ? undefined : blockAround(typed, at);
    return block !== undefined && !(start >= block.from && end <= block.to);
  };
  const ends = ({ at, boundary, unsure }: (typeof stops)[number]): boolean =>
    !unsure && !masked(at) && !inBlock(at) && !(index !== null && inQuotationWords(index, at, boundary))
    && !brackets.some(([o, c]) => at > o && (boundary < c || (boundary === c && /,\^/.test(md.slice(o - 1, o + 1)))) && (start < o || end > c));
  for (let k = after - 1; k >= 0; k -= 1) {
    if ((!forRemoval || stops[k]!.boundary <= start) && ends(stops[k]!)) { s = stops[k]!.boundary; break; }
  }
  for (let k = after; k < stops.length; k += 1) {
    if (stops[k]!.at >= end && ends(stops[k]!)) { e = stops[k]!.boundary; break; }
  }
  // Each item of a list is a sentence of its own, with a stop before it or
  // none. Pandoc reads a marker as an item only in a block whose first line is
  // one (`text` and then `- more` is one paragraph). The text is cut at the
  // paragraph's end, so that no marker after it is searched for.
  ITEM_FIRST.lastIndex = paraStart;
  if (ITEM_FIRST.test(md)) {
    const paragraph = md.slice(0, paraEnd);
    ITEM_START.lastIndex = paraStart;
    let item = ITEM_START.exec(paragraph);
    for (; item !== null && item.index < e; item = ITEM_START.exec(paragraph)) {
      if (masked(item.index - 1)) continue;
      if (item.index <= start) s = Math.max(s, item.index);
      else if (item.index > end) { e = Math.min(e, item.index); break; }
    }
  }
  return [s, e];
}

// ---------------------------------------------------------------------------
// Citations written as text
// ---------------------------------------------------------------------------

/**
 * What kind of identifier or citation a RawCitation is: `numeric` is a marker
 * such as `[1]` or `[2-4]`, `reference` a reference list typed into the draft
 * (its heading or one of its entries), `author-page` a work named with the
 * page alone (`(Smith 45)`), and `latex` a LaTeX citation command
 * (`\cite{key}`), which Pandoc prints as typed.
 */
export type RawCitationKind = 'doi' | 'arxiv' | 'pmid' | 'author-year' | 'author-page' | 'numeric' | 'reference' | 'latex';

/**
 * A citation typed as plain text: a DOI, arXiv ID or PMID, an author-year
 * citation such as `(Smith, 2020)`, a numeric marker, or a reference list.
 * Pandoc renders these as ordinary words, so nothing in them is checked
 * against a bibliography; the verifier blocks them until each is written as a
 * `[@key]` citation (pensmith writes the reference list itself).
 */
export interface RawCitation {
  kind: RawCitationKind;
  start: number;
  end: number;
  raw: string;
  /** An entry read as its whole line: a reference list's heading or one of its entries, or a list item shaped like an entry. */
  whole?: true;
  /** An author and year with no bracket in a citation's own text. */
  bare?: true;
  /**
   * On such a row, its own words, a lead or the words before it mark it as a
   * work: an escaped comma does not make it text.
   */
  namesWork?: true;
  /** A superscript Pandoc reads, whose carets or tags its printed text holds no character of. */
  raised?: true;
  /** A LaTeX command in a formula Pandoc prints as typed, where backticks break the formula. */
  inFormula?: true;
  /** A reference typed in a note, or under a heading that holds notes (noteEntries). */
  note?: true;
  /**
   * On the row of the heading of a list of sources that may name something
   * else (`Sources`), which is read for the entries after it: where the
   * lines it reads for them end.
   */
  scopeEnd?: number;
}

export interface RawCitationOptions {
  /**
   * The TeX of each formula Pandoc's math reader cannot convert, as Pandoc's
   * reading holds it (mathPandocCannotRead in verify/pandoc-reading.ts).
   * Pandoc prints those as typed, so a DOI in one is typed text, whatever
   * commands it holds.
   */
  unconvertedMath?: ReadonlySet<string>;
  /**
   * The paper's citation style (citation-style.ts). Under `mla` a name and a
   * page in parentheses (`(Smith 45)`) is a typed citation wherever it
   * stands; under any other style only after a closing quotation mark.
   */
  style?: string | undefined;
}

/**
 * How to write `row`, a citation typed as text that only looks like one, so
 * that it is read as text: backticks for an identifier or a LaTeX command,
 * `\(` or `\[` for a row with a bracket, and null for the rows whose advice
 * is of another kind (an entry, or a name with no bracket).
 */
export function typedEscape(row: Pick<RawCitation, 'kind' | 'raw' | 'bare' | 'inFormula' | 'raised'>): '`' | '\\(' | '\\[' | '\\^' | null {
  if (row.kind === 'reference' || row.bare || row.inFormula || unescapableRaised(row)) return null;
  if (isIdentifierKind(row.kind) || row.kind === 'latex') return '`';
  if (row.raw.startsWith('^')) return '\\^';
  return bracketEscape(row.raw);
}

/**
 * How to write `row` so that it is read as text, in words, where typedEscape
 * gives a way; null where it gives none.
 */
export function escapeAdvice(row: Pick<RawCitation, 'kind' | 'raw' | 'bare' | 'inFormula' | 'raised'>): string | null {
  const escape = typedEscape(row);
  if (escape === null) return unescapableRaised(row) ? RAISED_ESCAPE : null;
  if (escape === '\\^') return `write its first caret as \\^, which prints the carets as typed, or, for a power, ${RAISED_ESCAPE}`;
  if (escape !== '`') return `write its bracket as ${escape}`;
  return row.kind === 'latex' ? LATEX_ESCAPE : 'put it in backticks';
}

/**
 * The way out of superscript digits or a `<sup>` tag that is no citation: no
 * backslash escapes either, so the number is written as an exponent.
 */
const RAISED_ESCAPE = 'write the number as an exponent in a formula, such as $x^{2}$';

// The superscript digits, for a character class.
const SUPERSCRIPT_DIGIT_CHARS = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const OPENS_RAISED = new RegExp(`^[⁽${SUPERSCRIPT_DIGIT_CHARS}]`, 'u');

/**
 * Whether `row` is a raised number with no character a backslash can escape: a
 * superscript Pandoc reads, or one typed as superscript digits or a tag.
 */
function unescapableRaised(row: Pick<RawCitation, 'kind' | 'raw' | 'raised'>): boolean {
  return row.raised === true || (row.kind === 'numeric' && (row.raw.startsWith('<') || OPENS_RAISED.test(row.raw)));
}

/**
 * The way out of a LaTeX command that is no citation. Code over a line break
 * is not read as code, and backticks make none inside a comment, a tag or a
 * link's address.
 */
const LATEX_ESCAPE = 'put it in backticks, all on one line, or remove it from a comment, a tag or a link\'s address';

/**
 * How to write `row`, a name with no bracket of its own, when it is no
 * citation. An escaped comma clears only a name nothing marks as a work.
 */
export function bareEscape(row: Pick<RawCitation, 'kind' | 'namesWork'>): string {
  const between = `put a word between the name and the ${row.kind === 'author-page' ? 'page' : 'year'}`;
  return row.namesWork ? between : `write \\, before the year, or ${between}`;
}

/**
 * How to write text that only looks like a reference list (a list item that
 * opens with a name and a full stop, a statistic, a place and a year): both
 * escapes already make the reader pass it over.
 */
export const NOT_A_REFERENCE_LIST =
  'if it is not a reference list, write a backslash before its opening bracket, `\\(`, or before the full stop after the first words of the item, `Group A\\.`';

/** How to write an ordinary note or line that has the shape of a reference: each escape makes the reader pass it over. */
export const NOT_A_NOTE_REFERENCE =
  'if it is not a reference, write a backslash before the bracket that holds its year, `\\(`, or before the comma or full stop after its first words, `Smith\\,`';

// The months, and their abbreviations before a full stop.
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTH_ABBREVIATIONS = ['Jan', 'Feb', 'Mar', 'Apr', 'Jun', 'Jul', 'Aug', 'Sep', 'Sept', 'Oct', 'Nov', 'Dec'];
// Words that sit before a year in brackets but are not names: dates, and the
// laws, treaties, events and studies that are named with their year.
const NOT_A_NAME = String.raw`(?!(?:${[
  ...MONTHS,
  ...MONTH_ABBREVIATIONS,
  'Spring', 'Summer', 'Autumn', 'Fall', 'Winter',
  'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday',
  'In', 'On', 'At', 'The', 'This', 'That', 'These', 'Those', 'Since', 'From', 'By', 'Until', 'Till', 'During',
  'Before', 'After', 'Circa', 'Fiscal', 'Year',
  'Figure', 'Fig', 'Table', 'Version', 'Volume', 'Vol', 'Issue', 'Edition', 'Chapter', 'Section', 'Part', 'Release',
  'Act', 'Acts', 'Law', 'Bill', 'Amendment', 'Code', 'Directive', 'Regulation', 'Treaty', 'Accord', 'Agreement',
  'Convention', 'Declaration', 'Protocol', 'Charter', 'Constitution', 'Report', 'Survey', 'Census', 'Study',
  'Trial', 'Cohort', 'Election', 'Elections', 'Referendum', 'War', 'Crisis', 'Revolution', 'Pandemic',
  'Summit', 'Conference', 'Olympics', 'Games', 'Cup', 'Prize', 'Award', 'Plan', 'Program', 'Programme',
  'Project', 'Initiative', 'Strategy', 'Policy', 'Standard', 'Model',
  'Recession', 'Depression', 'Outbreak', 'Epidemic', 'Famine', 'Disaster', 'Earthquake', 'Tsunami',
  'Wildfire', 'Wildfires', 'Massacre', 'Uprising',
].join('|')})(?![\p{L}\p{M}'’-]))`;
// A storm is named after its kind: `Hurricane Katrina (2005)` is not a citation.
const NOT_AFTER = String.raw`(?<!\b(?:Hurricane|Typhoon|Cyclone|Storm)\s+)`;
const PARTICLE = String.raw`(?:(?:van|von|der|den|de|del|della|di|da|du|dos|das|le|la|ten|ter)\s+){0,3}`;
// What a word of a name goes on with. The bound is far past any real name, and
// keeps a long run such as `Aa’Aa’Aa’` from being read again to its end from
// every capital in it, which a pattern may start at.
const NAME_REST = String.raw`[\p{L}\p{M}'’-]{0,60}`;
// A surname in brackets may be an acronym (`WHO`); in running text it must
// have a lower-case letter, so `World War II (1939)` is not a citation.
const SURNAME_ANY = String.raw`${PARTICLE}${NOT_A_NAME}\p{Lu}${NAME_REST}[\p{L}\p{M}]`;
const SURNAME_PROSE = String.raw`${PARTICLE}${NOT_A_NAME}\p{Lu}(?=${NAME_REST}\p{Ll})${NAME_REST}[\p{L}\p{M}]`;
// `et al.`, in emphasis or not (`Smith *et al.*`).
const ET_AL = String.raw`\s+[*_]{0,2}et\s+al[*_]{0,2}\.?[*_]{0,2}`;
const authors = (name: string, more = '*'): string =>
  String.raw`${name}(?:(?:,\s*|\s+)(?:and|&)\s+${name}|,\s+${name}|${ET_AL})${more}`;
// A pattern that may start at any name of a long list reads this many names
// past its first, so a list with no year is not read again from every name to
// its end. A longer list is still found, from a later name.
const SOME_MORE_NAMES = '{0,60}';
// A year (`2020`, `2020a`, `n.d.`, `in press`) inside an author-year bracket,
// where it may be a range (`2019-2021`, `2018–19`); several are comma-separated.
const CITED_YEAR = String.raw`(?:(?:1[5-9]\d\d|20\d\d)(?:\s*[-–—]\s*(?:\d{4}|\d\d))?[a-z]?(?![\p{L}\p{N}])|n\.\s?d\.|in\s+press|forthcoming)`;
const CITED_YEARS = String.raw`${CITED_YEAR}(?:,\s*${CITED_YEAR})*`;
// A page after the year: `, p. 4`, `, ch. 2`, Harvard `: 45`, or a bare `, 45`.
const PAGE_VALUE = String.raw`[\dIVXLCivxlc]+(?:\s*[-–—]\s*[\dIVXLCivxlc]+)?`;
const PAGES = String.raw`(?:,\s*(?:pp?\.|paras?\.|chaps?\.|ch\.|sec\.|§)\s*${PAGE_VALUE}|:\s*\d+(?:\s*[-–—]\s*\d+)?|,\s*\d+(?:\s*[-–—]\s*\d+)?)?`;
// The words that open a cluster item's prefix in an author-year bracket
// (`see`, `e.g.`, `cf.`, `also`), shared with the signals that mark a work a
// bracket adds beside the one a quotation is taken from.
const SIGNAL_WORDS = String.raw`see|e\.g\.|cf\.|also`;
const LEAD = String.raw`(?:(?:${SIGNAL_WORDS}|i\.e\.),?\s+(?:also\s+)?)?`;
// `i.e.` is not a signal: the work it introduces is the one meant, so it
// stays checked. `but see`, `compare` and `contra` open no author-year
// bracket, only a prefix in Pandoc's own syntax.
const SIGNAL = String.raw`(?:${SIGNAL_WORDS}|but\s+see|compare|contra)`;
const SIGNAL_PREFIX = new RegExp(String.raw`^${SIGNAL}(?:[,\s]+${SIGNAL})*[,\s]*$`, 'iu');

/**
 * Whether the text before a cited key is a signal alone (`see`, `see also`,
 * `but see`, `cf.`, `compare`, `e.g.`, `also`, `contra`, `see, e.g.,`): the
 * work stands beside the claim, as a supporting or a contrary reading, and is
 * not the work a quotation in the same bracket is taken from. Any other
 * prefix (`as quoted in`, `see generally`) is not one, so its work is still
 * checked.
 */
export function isSignalPrefix(prefix: string | undefined): boolean {
  return prefix !== undefined && SIGNAL_PREFIX.test(prefix);
}

const ONE_WORK = String.raw`${LEAD}${authors(SURNAME_ANY)},?\s+${CITED_YEARS}${PAGES}`;
// A work named by author and year with no bracket at all, as in a cluster's
// suffix (`[@key, Doe, 2019]`), where it reads as a second citation.
const BARE_WORK = String.raw`(?<![\p{L}\p{N}])${authors(SURNAME_ANY, SOME_MORE_NAMES)},?\s+${CITED_YEARS}${PAGES}`;

// Inside a citation's own text a name and a year after a topic or place word
// (`figures for Japan, 2018`, `on ImageNet 2012`) names no work. The word is
// the one right before the name. A second name and year joined to such a one
// by `and` is a topic too. An article in capitals opens a name (`The Guardian`,
// `A Smith`).
const TOPIC_WORD = /(?:^|[\s(\["'“‘—])(?:[Ff]or|[Oo]n|[Oo]f|[Aa]bout|[Cc]omparing|[Dd]uring|[Aa]cross|[Ww]ithin|[Ee]sp\.|the|a|an) $/u;
// `of`, `for` and `on` are part of a name after a capitalised word (`Bank of
// England`, `Friends of the Earth`). Before `for` and `on` that word must not
// open a sentence (`Figures for Japan`), which a stop after an initial or a
// short title (`U.S.`, `St.`) does not end; a body's own name may
// (`Department for Education`).
const NAMED_WITH = /(?<![\p{L}\p{N}'’-])(?:\p{Lu}[\p{L}'’-]*\p{Ll}[\p{L}'’-]*\.? [Oo]f|(?<!(?:^|\p{Ll}\p{Ll}|[\p{N})\]"”’])[.!?]["”’)\]]* )\p{Lu}[\p{L}'’-]*\p{Ll}[\p{L}'’-]*\.? (?:[Ff]or|[Oo]n)|(?:Department|Office|Centre|Center|Institute|Council|Agency|Ministry|Bureau) (?:[Ff]or|[Oo]n))(?: [Tt]he)? $/u;
const JOINED_BY_AND = /^\s*(?:,\s*)?and\s+$/u;
// The name is a work all the same where its own words say so: `et al.`, `&` or
// `and` between names, a list of names, a page or another locator, a year with
// a letter (a decade such as `1990s` excepted), no date, or a second year.
const WORK_SHAPED = new RegExp([
  String.raw`\bet\s+al\b`,
  String.raw`&|\sand\s`,
  String.raw`,\s*${PARTICLE}\p{Lu}`,
  String.raw`(?:(?:1[5-9]|20)\d\d|[-–—]\s*\d\d)(?:[a-rt-z]|(?<!0)s)(?![\p{L}\p{N}])`,
  String.raw`n\.\s?d\.|in\s+press|forthcoming`,
  // After a year, a comma or a colon opens a page or a second year.
  String.raw`\d[a-z]?(?:\s*[-–—]\s*\d+)?\s*[,:]`,
].join('|'), 'u');
// Pandoc's locator terms (LOCATOR_TERMS) and a few part names it has none for,
// each read with its full stop or without (`p 4`, `pp 3-5`): a locator is one
// of them with a number or a roman numeral after it.
const LOCATOR_WORD = String.raw`(?<![\p{L}\p{N}])(?:${[
  ...LOCATOR_TERMS.map(([term]) => term),
  'tables', 'table', 'equations', 'equation', 'eqs.', 'eq.', 'footnotes', 'footnote', 'fn', 'items', 'item',
]
  .sort((a, b) => b.length - a.length)
  .map((term) => escapeRe(term).replace(/\\\.$/, String.raw`\.?`) + (/\p{L}\.?$/u.test(term) ? String.raw`(?!\p{L})` : ''))
  .join('|')})`;
// A part of a work that no list names: a capitalised word or an abbreviation
// set apart from its value (`Theorem 2`, `App. A`), where a year is no value
// (`Japan 2018`).
const NAMED_PART = String.raw`(?<![\p{L}\p{N}])(?:\p{Lu}\p{Ll}+(?=\s)|\p{Lu}?\p{Ll}+\.)(?!\s*(?:1[5-9]|20)\d\d(?![\p{N}.]))`;
// A part's value: a number or a letter, maybe in brackets (`(3)`) or with a
// part of its own (`A.1`, `III.B`), or a roman numeral.
const PART_VALUE = String.raw`(?:(?:[A-Z]\.?)?\d+(?:\.\d+)*(?:ff|[a-z]|\([a-z\d]{1,4}\))?|\((?:\d+(?:\.\d+)*|[a-z]|[ivxl]+)\)|(?:[ivxlcdm]+|[IVXL]+)(?![\p{L}])(?:\.[A-Z\d](?![\p{L}\p{N}]))*|[A-Z](?![\p{L}]))\.?`;
// What Pandoc prints no character of: the marks of emphasis, subscripts and
// superscripts, and inline HTML tags. They are left out of what stands before a
// name and after its year (`*p. 4*`), and not out of the name (`*Walden*,
// 1854`).
const MARKS = /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>|[*_~^]/g;
// What is left out of the words before a raised or parenthesised number: the
// same, a caret kept (a power) and a tag's length bounded.
const MARKS_BEFORE_NUMBER = /<\/?[A-Za-z][^<>]{0,100}>|[*_~]/g;
// A locator or a named part with its value, read where it starts.
const LOCATOR_HERE = String.raw`${LOCATOR_WORD}\s*(?=\(?\d|(?:${ROMAN})(?![\p{L}\p{N}]))`;
const PART_HERE = String.raw`${NAMED_PART}\s*(?=${PART_VALUE}(?![\p{L}\p{N}]))`;
// What marks a name and year as a work when it stands anywhere after them in
// their clause: a number not run into a word, a locator or a named part.
const VALUES_LATER: readonly RegExp[] = [
  /(?<![\p{L}\p{N}])\p{N}/gu,
  new RegExp(LOCATOR_HERE, 'giu'),
  new RegExp(PART_HERE, 'gu'),
];
// A `;` with one of them right after it ends no clause (`2019; p. 4`).
const GOES_ON: readonly RegExp[] = [
  new RegExp(String.raw`;\s*(?:[(\[]\s*)?${LOCATOR_HERE}`, 'iuy'),
  new RegExp(String.raw`;\s*(?:[(\[]\s*)?${PART_HERE}`, 'uy'),
];
// What marks it only right after the year: a roman page or a year's letter set
// apart by marks (`2019: xii`, `2019, iv`, `2019~a~`).
const RIGHT_AFTER_YEAR = new RegExp([
  String.raw`\s*:\s*(?:${ROMAN})(?![\p{L}\p{N}])`,
  String.raw`\s*,\s*(?:[ivxl]+|[IVXL]{2,})(?![\p{L}\p{N}])`,
  String.raw`[a-z](?![\p{L}\p{N}])`,
].join('|'), 'uy');
// `of` and `on`, with an article or without, are no topic words after a noun or
// participle that takes a work as its object (`a critique of Doe 2019`; this
// list is closed and short), or after a value, whatever word stands before it
// (`p. 3 of`, `appendix B of`, `chapter 3 (pp. 40-60) of`). A year is no value
// (`for Japan 2018 on Korea 2019`), save after a locator's term (`p. 1990 of`),
// and neither are the last letters of a word (`Council of Trent`).
const OF_OR_ON = /(?<=^|[\s(\["'“‘—])(?:of|on)(?: (?:the|a|an))? $/iu;
const TAKES_A_WORK = /(?<![\p{L}\p{N}])(?:critiques?|reviews?|readings?|accounts?|discussions?|analys[ei]s|summar(?:y|ies)|criticisms?|reanalys[ei]s|replications?|extensions?|building|drawing|based|relying|following) (?:\p{Ll}+ly )?(?:\()?$/iu;
// More words that take a work (`a study of Doe 2019`, `replicated for Doe
// 2019`). A place or an event follows them too (`a study of Japan, 2018`), so
// the name is read as a work and the escaped comma still says it is none.
const MAY_TAKE_A_WORK = /(?<![\p{L}\p{N}])(?:findings?|stud(?:y|ies)|results?|works?|papers?|articles?|essays?|books?|chapters?|monographs?|thes[ei]s|dissertations?|reports?|reported|models?|frameworks?|theor(?:y|ies|ems?)|arguments?|claims?|conclusions?|comments?|commentar(?:y|ies)|rejoinders?|overviews?|synthes[ei]s|interpretations?|treatments?|approach(?:es)?|methods?|experiments?|estimates?|versions?|proposals?|hypothes[ei]s|derivations?|proofs?|conjectures?|algorithms?|taxonom(?:y|ies)|typolog(?:y|ies)|classifications?|formulations?|specifications?|views?|ideas?|insights?|notions?|observations?|suggestions?|positions?|contributions?|definitions?|lemmas?|constructions?|techniques?|terminolog(?:y|ies)|notations?|logics?|assumptions?|intuitions?|replicated) (?:\p{Ll}+ly )?(?:\()?$/iu;
const REPLICATED_FOR = /(?<![\p{L}\p{N}])(?:replications?|replicated|reproduced) (?:\p{Ll}+ly )?for (?:(?:the|a|an) )?$/iu;
// `the Smith 2019 study` names a work by its author and year.
const THE_BEFORE = /(?:^|[\s(\["'“‘—])the $/iu;
const WORK_AFTER_YEAR = /^ ?(?:stud(?:y|ies)|papers?|articles?|books?|reports?|models?|experiments?)(?![\p{L}\p{N}])/iu;
// A word after the year that names a work or a topic alike (`the PISA 2018
// results`), so the name may be a work's and an escaped comma says it is none.
const MAY_BE_WORK_AFTER_YEAR = /^ ?(?:results?|findings?|frameworks?|analys[ei]s|estimates?)(?![\p{L}\p{N}])/iu;
const PART_VALUES = String.raw`\s*${PART_VALUE}(?:\s*(?:[-–—,&]|and|to)\s*${PART_VALUE})*(?:\s*ff?\.)?(?:\s*\([^()\n]{0,40}\))?,? $`;
const A_YEAR = String.raw`(?:1[5-9]|20)\d\d[a-z]?(?!\p{N}|\.\d)`;
const PARTS_BEFORE_OF: readonly RegExp[] = [
  new RegExp(`${LOCATOR_WORD}${PART_VALUES}`, 'iu'),
  // Set apart by white space or a comma, or run on to an abbreviation or a
  // sign (`Thm.II`, `§3`).
  new RegExp(String.raw`(?<=^|[\s,§¶]|\p{Ll}\.)(?!\s*\(?${A_YEAR})${PART_VALUES}`, 'u'),
  /^\s*(?:,\s*)?\d{1,4}(?:\s*[-–—]\s*\d{1,4})?,? $/u,
];
// `and of` or `and on` after a work carries on to the next name.
const AND_OF = /^\s*(?:,\s*)?and\s+(?:of|on)(?:\s+(?:the|a|an))?\s+$/iu;
// The leads that introduce a work. One in the same clause before a name keeps
// it a citation, whatever stands between them (`see on Smith, 2019`).
const CITING_LEAD = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${SIGNAL_WORDS}|cf|i\.e\.|compare|contra|cited\s+in|quoted\s+in)(?![\p{L}\p{N}])`, 'giu');
// A lead just before a citation, which leads the names inside it (`see [@k, on
// Smith 2019]`).
const LEAD_BEFORE = new RegExp(String.raw`(?:${CITING_LEAD.source})[,:*_]*\s*(?:\(\s*)?$`, 'iu');
// How far back from a citation it is looked for.
const LEAD_REACH = 40;
// A full stop ends a clause only before a capitalised word: before a number or
// a letter on its own it abbreviates (`Thm. 2`, `App. A`, `Sect. III`).
const ENDS_CLAUSE = /[.!?]["”’')\]]*\s+["“‘'(]?\p{Lu}\p{Ll}/uy;
// How much of the text before a name is read for the words above.
const WORDS_BEFORE = 200;

/** The end of the text before `at`, each run of white space as one space. */
function wordsBefore(text: string, at: number): string {
  // A longer stretch is read only where runs of white space leave too little of it.
  for (let length = WORDS_BEFORE * 2; ; length *= 4) {
    const out = text.slice(Math.max(0, at - length), at).replace(/\s+/gu, ' ');
    if (out.length >= WORDS_BEFORE || length >= at) return out.slice(-WORDS_BEFORE);
  }
}

/** Whether a name between `before` and `after` is named as a work's (`the … study`, by a word of `word`). */
function namedBefore(before: string, after: string, word: RegExp): boolean {
  return THE_BEFORE.test(before.replace(MARKS, '')) && word.test(after.replace(MARKS, '').replace(/\s+/gu, ' '));
}

/**
 * What the words before a name make of it: a work, after `of` or `on`; maybe
 * one, after `of`, `on` or `replicated for`; or nothing.
 */
function workBefore(before: string): 'work' | 'may' | null {
  const printed = before.replace(MARKS, '');
  const of = OF_OR_ON.exec(printed);
  if (of !== null) {
    const head = printed.slice(0, of.index);
    if (TAKES_A_WORK.test(head) || PARTS_BEFORE_OF.some((re) => re.test(head))) return 'work';
    if (MAY_TAKE_A_WORK.test(head)) return 'may';
  }
  return REPLICATED_FOR.test(printed) ? 'may' : null;
}

/** The ends of the sentences of `text` that end a clause: those before a capitalised word. */
function sentenceClauseEnds(text: string): number[] {
  return sentenceEnds(text).filter((i) => {
    ENDS_CLAUSE.lastIndex = i;
    // `esp.` abbreviates a word inside its sentence.
    return ENDS_CLAUSE.test(text) && !/(?<![\p{L}])esp$/iu.test(text.slice(Math.max(0, i - 4), i));
  });
}

/**
 * Whether what follows a name and year of `text` that ends at `end` makes it a
 * work: a roman page or a year's letter right after it, or a number, a locator
 * or a named part before its clause ends that is no part of another of `works`,
 * the names and years of the text, in order. The text is read once, when the
 * first of them is asked about.
 */
function valuesAfter(text: string, works: readonly Range[]): (end: number) => boolean {
  const matches = (re: RegExp, at: number): boolean => {
    re.lastIndex = at;
    return re.test(clean);
  };
  let clean = '';
  let place: ((i: number) => number) | undefined;
  let values: number[] = [];
  let stops: number[] = [];
  return (end) => {
    if (place === undefined) {
      // Where each mark left out starts, and how much is left out before it.
      const starts: number[] = [];
      const gone = [0];
      clean = text.replace(MARKS, (mark: string, at: number) => {
        starts.push(at);
        gone.push(gone[gone.length - 1]! + mark.length);
        return '';
      });
      place = (i) => i - gone[upperBound(starts, i - 1)]!;
      const spans = works.map(([a, b]): Range => [place!(a), place!(b)]);
      const froms = spans.map(([a]) => a);
      values = VALUES_LATER.flatMap((re) => [...clean.matchAll(re)].map((m) => m.index))
        .filter((i) => i >= (spans[upperBound(froms, i) - 1]?.[1] ?? 0))
        .sort((a, b) => a - b);
      stops = [
        ...sentenceClauseEnds(clean),
        ...[...clean.matchAll(/;/g)].map((m) => m.index).filter((i) => !GOES_ON.some((re) => matches(re, i))),
      ].sort((a, b) => a - b);
    }
    const from = place(end);
    if (matches(RIGHT_AFTER_YEAR, from)) return true;
    const value = values[upperBound(values, from - 1)];
    return value !== undefined && value < (stops[upperBound(stops, from - 1)] ?? Infinity);
  };
}

/**
 * Which places of `text` stand behind a lead: after one, and before the end of
 * its clause, which is a `;` or the end of a sentence (sentenceEnds) before a
 * capitalised word. With
 * `carried`, a lead before `text` is still open where it starts. The text is
 * read once, when the first place is asked about.
 */
function ledPlaces(text: string, carried: boolean): (at: number) => boolean {
  let read: { leads: number[]; ends: number[] } | undefined;
  return (at) => {
    if (read === undefined) {
      const leads = [...(carried ? [0] : []), ...[...text.matchAll(CITING_LEAD)].map((m) => m.index + m[0].length)];
      const ends = leads.length === 0 ? [] : [
        ...sentenceClauseEnds(text),
        ...[...text.matchAll(/;/g)].map((m) => m.index),
      ].sort((a, b) => a - b);
      read = { leads, ends };
    }
    const lead = read.leads[upperBound(read.leads, at) - 1];
    if (lead === undefined) return false;
    // The first clause end at or after the lead's last character; a carried
    // lead stands at 0, before any.
    const end = read.ends[upperBound(read.ends, lead - 2)];
    return end === undefined || end >= at;
  };
}

/**
 * `text`, a stretch of a draft, as Pandoc prints its characters: each backslash
 * escape of punctuation and each character reference read as the character it
 * prints (`&nbsp;` a space, and the `;` of `&ndash;` no end of a clause), `--`
 * and `---` as dashes, and a backslash before a space as a space. With
 * it, where in `text` each character of the result starts and ends, and where
 * in the result the escaped commas stand, ascending.
 */
function printedGap(text: string): { read: string; from: number[]; to: number[]; commas: number[] } {
  let read = '';
  const from: number[] = [];
  const to: number[] = [];
  const commas: number[] = [];
  for (let i = 0; i < text.length;) {
    const start = i;
    const at = printedAt(text, i);
    let { char, width } = at;
    if (!at.reference) {
      const next = text[i + 1] ?? '';
      if (char === '\\' && ASCII_PUNCTUATION.test(next)) {
        [char, width] = [next, 2];
        if (char === ',') commas.push(read.length);
      } else if (char === '\\' && next === ' ') {
        [char, width] = ['\u00a0', 2];
      } else if (char === '-' && next === '-') {
        [char, width] = text[i + 2] === '-' ? ['—', 3] : ['–', 2];
      }
    }
    i += width;
    for (let unit = 0; unit < char.length; unit += 1) {
      from.push(start);
      to.push(i);
    }
    read += char;
  }
  return { read, from, to, commas };
}

/** An author and year with no bracket in a stretch of a citation's own text. */
interface BareWork {
  start: number;
  end: number;
  /** Its own words, a lead or the words before it mark it as a work, so no escape says it is none. */
  namesWork: boolean;
}

/**
 * The works typed with no bracket in `gap`, a stretch of a citation's own text
 * between its keys, by their offsets in it, and whether a lead is still open
 * where it ends (`carried`: one is where it starts). A topic is none, and neither is a
 * single name and year whose comma the draft escapes (`WHO\, 2021`) where
 * nothing marks it as a work. `typed` says whether the text is a draft's own,
 * with escapes and character references: Pandoc's printed text holds none.
 */
function bareWorks(gap: string, bare: RegExp, typed: boolean, carried: boolean): { works: BareWork[]; open: boolean } {
  const printed = typed ? printedGap(gap) : null;
  const read = printed?.read ?? gap;
  const led = ledPlaces(read, carried);
  const out: BareWork[] = [];
  // Where the last topic ended, while nothing but topics has followed it, and
  // where the last work ended, while nothing but works has, with whether that
  // one is plainly a work or one that only the word before it marks.
  let topicEnd = -1;
  let workEnd = -1;
  let workNamed = false;
  const joins = (last: number, start: number, by: RegExp): boolean =>
    last >= 0 && start - last < WORDS_BEFORE && by.test(read.slice(last, start));
  // exec on the one regex: matchAll would copy its long pattern for each gap.
  const found: Range[] = [];
  bare.lastIndex = 0;
  for (let m = bare.exec(read); m; m = bare.exec(read)) found.push([m.index, m.index + m[0].length]);
  const valueFollows = valuesAfter(read, found);
  for (const [start, end] of found) {
    const before = wordsBefore(read, start);
    const by = workBefore(before);
    const carriesOn = joins(workEnd, start, AND_OF);
    const namesWork: boolean = WORK_SHAPED.test(read.slice(start, end)) || by === 'work' || valueFollows(end)
      || (carriesOn && workNamed) || led(start) || namedBefore(before, read.slice(end, end + WORDS_BEFORE), WORK_AFTER_YEAR);
    const mayBeWork = !namesWork && (by === 'may' || carriesOn || namedBefore(before, read.slice(end, end + WORDS_BEFORE), MAY_BE_WORK_AFTER_YEAR));
    if (!namesWork && !mayBeWork && (joins(topicEnd, start, JOINED_BY_AND) || (TOPIC_WORD.test(before) && !NAMED_WITH.test(before)))) {
      topicEnd = end;
      workEnd = -1;
      continue;
    }
    topicEnd = -1;
    workEnd = namesWork || mayBeWork ? end : -1;
    workNamed = namesWork;
    if (!namesWork && printed !== null && hasPointWithin(printed.commas, start, end)) continue;
    out.push({ start: printed?.from[start] ?? start, end: printed?.to[end - 1] ?? end, namesWork });
  }
  return { works: out, open: led(read.length) };
}

/** Whether ascending `a` holds a value from `from` up to, not with, `to`. */
function hasPointWithin(a: readonly number[], from: number, to: number): boolean {
  const v = a[upperBound(a, from - 1)];
  return v !== undefined && v < to;
}

// A reference list typed into a section. pensmith writes the paper's
// reference list from CITATIONS.bib, so a section never needs its own. Its
// heading, in English or in the languages a paper is often written in:
const REFERENCE_HEADING_NAMES = [
  'references?', 'reference list', 'references cited', 'notes and references', 'references and notes',
  'bibliography', 'selected bibliography', 'select bibliography', 'works cited', 'works referenced', 'works consulted',
  'literature cited', 'cited literature', 'cited works', 'sources cited', 'sources consulted',
  'further reading', 'suggested readings?', 'recommended readings?',
  'r[ée]f[ée]rences', 'r[ée]f[ée]rences bibliographiques', 'bibliographie', 'literaturverzeichnis',
  'quellenverzeichnis', 'referencias', 'referencias bibliogr[áa]ficas', 'bibliograf[íi]a',
  'refer[êe]ncias', 'refer[êe]ncias bibliogr[áa]ficas', 'riferimenti bibliografici', 'literatuurlijst',
].join('|');
// Headings that also name sections of another kind: a history paper's
// archival "Sources", a bibliometric paper's "Citations", and the German
// "Literatur" and "Quellen" and the Dutch "Literatuur" and "Bronnen"
// (literature, sources). Each heads a reference list only when entries follow it.
const SOURCE_HEADING_NAMES = ['sources', 'citations', 'literatur', 'quellen', 'literatuur', 'bronnen'].join('|');
// And headings that hold notes or a paper's primary sources as often as a list
// of works: what stands under one is an entry only when it is shaped like a
// reference with the signs of one (noteEntries).
const NOTES_HEADING_NAMES = ['notes', 'endnotes', 'end notes', 'primary sources'].join('|');
const MAYBE_REFERENCE_HEADING_NAMES = `${SOURCE_HEADING_NAMES}|${NOTES_HEADING_NAMES}`;
// A section's number before the name (`6.`, `6)`, `2.1`, `VI.`, an
// appendix's `A.1`), and what Pandoc does not print after it (`{-}`,
// `{.unnumbered}`, `{#refs}`).
const HEADING_NUMBER = String.raw`(?:(?:\d{1,3}(?:\.\d{1,3}){0,3}|[a-z](?:\.\d{1,3}){1,3})[.)]?|[ivxl]{1,6}[.)])[ \t]+`;
// A list's mark, which opens a heading's line only before a name in bold or emphasis.
const HEADING_LIST_MARK = String.raw`(?:[-+*]|#\.|[a-z][.)]|\((?:\d{1,3}|[ivxl]{1,6}|[a-z])\))[ \t]+`;
const HEADING_ATTRIBUTES = String.raw`(?:[ \t]*\{[^{}\n]{0,80}\})?`;
const EMPHASIS_MARK = String.raw`(?:\*\*\*|___|\*\*|__|\*|_)`;
/**
 * A line that is a heading named one of `names`, as Pandoc prints it: after
 * `#` marks, in bold or emphasis, with a number (only there or before the
 * bold: a bare `3. References` opens a list item), a colon or a stop inside
 * the emphasis, or the words that qualify a list (Key, Selected, List of, and
 * Further Reading, the style or the order it follows).
 */
const headingLine = (names: string): string =>
  String.raw`^ {0,3}(?:#{1,6}[ \t]+${EMPHASIS_MARK}?(?:${HEADING_NUMBER})?${EMPHASIS_MARK}?`
  + String.raw`|(?:${HEADING_NUMBER}|${HEADING_LIST_MARK}(?=[*_]))?${EMPHASIS_MARK}(?:${HEADING_NUMBER})?)?`
  + String.raw`(?:(?:key|selected|list[ \t]+of)[ \t]+)?(?:${names})(?:[ \t]+and[ \t]+further[ \t]+reading)?`
  + String.raw`(?:[ \t]+\((?:APA|MLA|Chicago|IEEE|AMA|Vancouver|Harvard|in[ \t]+order[ \t]+of)[^()\n]{0,30}\))?`
  + String.raw`(?:\.(?=[*_]))?(?:[ \t]?:)?${EMPHASIS_MARK}?:?${HEADING_ATTRIBUTES}(?:[ \t]+#+)?${HEADING_ATTRIBUTES}[ \t]*$`;
const REFERENCE_HEADING = new RegExp(headingLine(`${REFERENCE_HEADING_NAMES}|${MAYBE_REFERENCE_HEADING_NAMES}`), 'gimu');
const REFERENCE_HEADING_ONLY = new RegExp(headingLine(REFERENCE_HEADING_NAMES), 'iu');
const MAYBE_REFERENCE_HEADING = new RegExp(headingLine(MAYBE_REFERENCE_HEADING_NAMES), 'iu');
const NOTES_HEADING = new RegExp(headingLine(NOTES_HEADING_NAMES), 'iu');
// An entry in one, in the forms that are never prose:
//  - APA or Harvard authors with initials before the year: `Ghost, G., & Phantom, P. (2021)`;
// Initials; `more` bounds how many follow the first.
const initials = (more: string): string => String.raw`\p{Lu}\.(?:[ -]?\p{Lu}\.)${more}`;
const INITIALS = initials('*');
const INITIALED = String.raw`${PARTICLE}\p{Lu}${NAME_REST}[\p{L}\p{M}],\s*${INITIALS}`;
// A place and the abbreviation that follows it (`Washington, D.C.`, `Albany,
// N.Y.`) reads as a surname and its initials too: placeIsAuthor says which.
const PLACES = String.raw`D\.C|N\.Y|L\.A|U\.K|U\.S(?:\.A)?`;
const PLACE_ABBREVIATION = String.raw`(?:${PLACES})\.(?![ \t-]?\p{Lu}\.)`;
const PLACE_AS_AUTHOR = String.raw`^${PARTICLE}\p{Lu}${NAME_REST}[\p{L}\p{M}],\s*${PLACE_ABBREVIATION}\s*\(`;
const APA_ENTRY = String.raw`(?<![\p{L}\p{N}])${INITIALED}(?:,?\s*(?:&|and)\s+${INITIALED}|,\s*${INITIALED}|,?\s*(?:\.\.\.|…)\s*${INITIALED}|,?\s+et\s+al\.)*,?\s*\(\s*(?:(?:1[5-9]\d\d|20\d\d)[a-z]?|n\.\s?d\.)(?:,\s*[^()\n]{1,30})?\s*\)`;
//  - Vancouver year;volume(issue):pages: `2020;4(1):11-20`;
const VANCOUVER_ENTRY = /(?<![\p{L}\p{N}])(?:1[5-9]\d\d|20\d\d)(?:\s+\p{Lu}\p{Ll}{2}(?:\s+\d{1,2})?)?;\s*\d{1,4}(?:\s*\(\s*[\w-]{1,8}\s*\))?:\s*[A-Za-z]?\d+(?:\s*[-–]\s*[A-Za-z]?\d+)?/gu;
//  - a journal's volume(issue), pages: `3(2), 1-10`;
const VOLUME_ISSUE_PAGES = /(?<![\p{L}\p{N}.])\d{1,4}\s*\(\s*\d{1,4}(?:\s*[-–]\s*\d{1,4})?\s*\),\s*(?:pp?\.\s*)?[A-Za-z]?\d+\s*[-–—]\s*[A-Za-z]?\d+/gu;
//  - IEEE or MLA `..., vol. 3, ... pp. 1-10`, the volume after a comma or a
//    full stop as in an entry, not in running text (`in vol. 2 of the series`),
//    and beside another part of an entry (see inEntry);
const VOLUME_PAGES = /(?=[Vv]ol\.)(?<=(?:^|[,.;:(])[ \t]*)\b[Vv]ol\.\s*\d+[^\n]{0,60}?\bpp?\.\s*\d+(?:\s*[-–—]\s*\d+)?/gmu;
// The year right after an entry's pages (`pp. 1-10, 2021`, `pp. 1-10, Jan. 2021`)
// and a title in double quotes before its volume.
const YEAR_AFTER_PAGES = /^[,.]?[ \t]*(?:\p{Lu}\p{Ll}{2,8}\.?[ \t]+)?(?:\d{1,2},?[ \t]+)?(?:1[5-9]\d\d|20\d\d)(?![\p{L}\p{N}])/u;
const QUOTED_TITLE = /["“][^"“”\n]{2,}["”]/u;
//  - Chicago author-date names before the year: `Ghost, Gerald, and Paul Phantom. 2019.`
const GIVEN = String.raw`\p{Lu}(?:\p{Ll}${NAME_REST}|\.)`;
const CHICAGO_ENTRY = String.raw`(?<![\p{L}\p{N}])${PARTICLE}\p{Lu}${NAME_REST}[\p{L}\p{M}],\s+${GIVEN}(?:\s+${GIVEN})*(?:,?\s+(?:and|&)\s+${GIVEN}(?:\s+${GIVEN})*\s+\p{Lu}${NAME_REST}[\p{L}\p{M}])*\.\s+(?:1[5-9]\d\d|20\d\d)[a-z]?\.`;
//  - a list item that leads with its authors (`Smith, John.`, `Smith, J. A.`,
//    Vancouver `Smith JA, Doe A.`), then a title and a year:
//    `- Smith, John. Ghost Title. Phantom Press, 2020.`
// A hyphen parts two given names only after a space or an initial's stop: a
// name holds its own hyphens, and two readings of `Aa-Aa-Aa` would be tried
// one after another, twice as long for each part more.
const GIVEN_NAMES = String.raw`(?:\p{Lu}\p{Ll}${NAME_REST}|\p{Lu}\.)(?:(?:[ \t]+(?:-[ \t]*)?|(?<=\.)-[ \t]*)(?:\p{Lu}\p{Ll}${NAME_REST}|\p{Lu}\.))*`;
const NAME_FIRST = String.raw`${SURNAME_ANY},[ \t]+${GIVEN_NAMES}`;
const GIVEN_FIRST = String.raw`${GIVEN_NAMES}[ \t]+${SURNAME_ANY}`;
const VANCOUVER_NAME = String.raw`${SURNAME_ANY}[ \t]+\p{Lu}{1,3}`;
const ENTRY_AUTHORS = String.raw`(?:${NAME_FIRST}(?:,?[ \t]+(?:and|&)[ \t]+(?:${NAME_FIRST}|${GIVEN_FIRST})|,[ \t]+${NAME_FIRST})*|${VANCOUVER_NAME}(?:,[ \t]+${VANCOUVER_NAME})*)(?:,?[ \t]+et[ \t]+al)?`;
const BULLET_OR_NUMBER = String.raw`[-*+]|\d{1,3}[.)]`;
const LIST_MARKER = String.raw`^ {0,3}(?:${BULLET_OR_NUMBER}|\[\d{1,3}\])[ \t]+`;
/** The marker a typed citation's text may start with: a heading's `#` marks, or a list item's bullet or number. */
export const LINE_MARKER = new RegExp(String.raw`^(?:#{1,6}|${BULLET_OR_NUMBER})[ \t]+`);
// The end of an entry's segment: `.`, `?` or `!`, maybe inside closing quotes or emphasis.
const SEGMENT_END = String.raw`[.?!]["”’*_]*[ \t]+`;
const ENTRY_TAIL = String.raw`\.?(?<=\.)[ \t]+[^\n]{0,300}?${SEGMENT_END}[^\n]{0,300}?(?<![\p{L}\p{N}])(?:1[5-9]\d\d|20\d\d)[a-z]?(?![\p{L}\p{N}])[^\n]*`;
const ENTRY_BODY = String.raw`${ENTRY_AUTHORS}${ENTRY_TAIL}`;
//  - an author-date entry, the names and then the year as its own segment
//    (`Ghost, G. 2021.`, `Gerald Ghost. 2021.`);
const NAMES_FIRST = String.raw`(?:${ENTRY_AUTHORS}|${GIVEN_FIRST}(?:,?[ \t]+(?:and|&)[ \t]+${GIVEN_FIRST})*)`;
const AUTHOR_DATE_BODY = String.raw`${NAMES_FIRST}\.?(?<=\.)[ \t]+\(?(?:1[5-9]\d\d|20\d\d)[a-z]?\)?[.,]`;
//  - a note-style entry, the names, then a title in emphasis or quotes, then
//    a year (`Gerald Ghost, *Phantom Title* (Phantom Press, 2021).`).
const NOTE_BODY = String.raw`${NAMES_FIRST},[ \t]+(?:[*_]{1,2}|["“‘]|'(?=\p{L}))[^\n]*?(?<![\p{L}\p{N}])(?:1[5-9]\d\d|20\d\d)[a-z]?(?![\p{L}\p{N}])`;
// ---- A reference typed in a note ----
//
// A footnote or an inline note that types a reference (`Gary Ghost, *Title*
// (Press, 2021), 45.`) prints beside the real citations. A note also holds
// ordinary remarks, so a shape counts only with the signs of an entry.

// The names before a note's title: given first, one, a list or `et al.`, or as
// an entry leads with them; a title may stand before them, a suffix after
// them, and after those the word for editors or a translator.
const NOTE_NAMES = String.raw`(?:(?:Dr|Prof|Professor|Rev|Sir)\.?[ \t]+)?(?:${ENTRY_AUTHORS}|${GIVEN_FIRST}(?:,[ \t]+${GIVEN_FIRST})*(?:,?[ \t]+(?:and|&)[ \t]+${GIVEN_FIRST})?(?:,?[ \t]+et[ \t]+al\.)?|${SURNAME_ANY}[ \t]+et[ \t]+al\.)`
  + String.raw`(?:,?[ \t]+(?:(?:Jr|Sr)\.|I{2,3}|IV))?(?:,[ \t]+(?:eds?|trans|comps?)\.)?`;
// A title in emphasis or in quotation marks, double or single (an apostrophe
// inside a word closes none), and maybe the text of a link or a span: Pandoc
// prints each of these as a title.
const titleForm = (most: string): string => String.raw`\[?(?:\*{1,2}[^*\n]{2,${most}}\*{1,2}|_{1,2}[^_\n]{2,${most}}_{1,2}|["“][^"“”\n]{2,${most}}["”]`
  + String.raw`|(?<![\p{L}\p{N}])'(?:[^'\n]|'(?=\p{L})){2,${most}}'(?!\p{L})|‘(?:[^‘’\n]|’(?=\p{L})){2,${most}}’(?!\p{L}))`
  + String.raw`(?:\]\([^()\n]{0,300}\)|\]\{[^{}\n]{0,80}\})?`;
const NOTE_TITLE = titleForm('300');
const NOTE_REFERENCE = new RegExp(String.raw`^${NOTE_NAMES},[ \t]+${NOTE_TITLE}`, 'u');
// A whole imprint, `(Place: Press, 2021)`, is as strong a sign as the marks
// around a title.
const IMPRINT = String.raw`[ \t]*\([^():\n]{2,80}:[^()\n]{2,80},[ \t]*(?:1[5-9]|20)\d\d\)`;
// With one, a surname before a title is a reference wherever it stands in the
// note (`Ghost, *Title* (Place: Press, 2021)`, `On this point Gary Ghost, ...`).
const IMPRINTED = new RegExp(String.raw`(?<![\p{L}\p{N}])${SURNAME_ANY},[ \t]+${NOTE_TITLE}${IMPRINT}`, 'gu');
// And where a work starts, the title needs no mark: a plain one, one in a tag
// or in other quotation marks. Pandoc prints a tag as its object mark.
const PLAIN_TITLE_REFERENCE = new RegExp(String.raw`^${NOTE_NAMES},[ \t]+[\p{Lu}\p{N}<«\[\uFFFC][^;()\n]{1,200}?${IMPRINT}`, 'u');
const NOTE_YEAR = /(?<![\p{L}\p{N}])(?:1[5-9]\d\d|20\d\d)[a-z]?(?![\p{L}\p{N}])/u;
// The words in small letters that the imprint between a title and its year holds.
const IMPRINT_WORDS: ReadonlySet<string> = new Set([
  ...'a an and by de der die das du e ed eds edn for in la le n no of on p pp press rd rev repr st nd th the to trans und van vol von y'.split(' '),
  // A place's name, and what says what kind of work it is or when it was read.
  ...'am im sur upon zu accessed at conference diss dissertation doctoral edited last manuscript master modified paper presented reprint reprinted retrieved thesis translated unpublished updated with working'.split(' '),
]);
const TITLES_IN_TAIL = new RegExp(NOTE_TITLE, 'gu');
// What stands right before an entry's year: a bracket, a comma, a colon, a
// semicolon, a month or a journal's season.
const BEFORE_AN_ENTRY_YEAR = new RegExp(String.raw`(?:[(,:;]|(?:${MONTHS.join('|')}|Spring|Summer|Autumn|Fall|Winter)(?:[ \t]+\d{1,2},?)?)[ \t]*$`);
const NOTE_ENTRY = new RegExp(String.raw`^(?<authors>${ENTRY_AUTHORS})(?<rest>${ENTRY_TAIL})`, 'u');
const NOTE_AUTHOR_DATE = new RegExp(String.raw`^${AUTHOR_DATE_BODY}`, 'u');
// Chicago's journal tail: `3, no. 2 (2021): 1–10`.
const JOURNAL_TAIL = /(?<![\p{L}\p{N}.])\d{1,4},[ \t]+no\.[ \t]*\d{1,4}(?:[ \t]*[-–][ \t]*\d{1,4})?[ \t]*\((?:\p{Lu}[\p{L}.]{2,10}[ \t]+(?:\d{1,2},?[ \t]+)?)?(?:1[5-9]|20)\d\d\)(?::[ \t]*\d{1,5}(?:[ \t]*[-–—]{1,2}[ \t]*\d{1,5})?)?/u;
// Where a note's next work may start: after a semicolon, or a word that
// sends the reader to one.
const NEXT_WORK = /;[ \t]+|(?<![\p{L}])(?:see(?:[ \t]+also)?|cf\.|compare|quoted[ \t]+in|cited[ \t]+in)[ \t]+/giu;
// And after a sentence's end: a remark and then the reference is an ordinary
// note, as is a cited key and then a typed work.
const NEXT_SENTENCE = /[.!?]["”’')\]]*[ \t]+(?=["“‘'*_<«[]{0,3}\p{Lu})/gu;
// What may lead a work where it starts.
const WORK_LEAD = /^(?:(?:see(?:[ \t]+also)?|cf\.|compare|also|and|but|especially|generally|for[ \t]+(?:example|instance)|e\.g\.),?[ \t]+){0,3}/iu;
// The marks of a tag or of a span that a work may stand in.
const WORK_MARKUP = /^(?:<[A-Za-z][^<>\n]{0,100}>[ \t]*|\[(?![@^])){0,3}/;
// An escaped bracket in an entry says it is none.
const ESCAPED_BRACKET = /\\[([]/;
// And before a journal's tail, whose entry no shape reads from a start, an
// escaped comma or full stop does too, as the reason says.
const ESCAPED_STOP = /\\[.,]/;
// How much of a note is read from each place a work may start, and how many
// such places: a long note is read in time that grows with its length.
const ENTRY_REACH = 600;
const WORKS_PER_NOTE = 100;

/** Whether the text after a note's title, `tail`, reads as an imprint with the year of an entry. */
function imprintWithYear(tail: string): number {
  const year = NOTE_YEAR.exec(tail.slice(0, 200));
  if (year === null) return -1;
  // `master's thesis`: the `s` is no word of its own.
  const before = tail.slice(0, year.index).replace(/(?<=master)['’]s/giu, '');
  if (!BEFORE_AN_ENTRY_YEAR.test(before)) return -1;
  const words = before.replace(TITLES_IN_TAIL, ' ').match(/(?<![\p{L}\p{N}])\p{Ll}[\p{L}]*/gu) ?? [];
  return words.every((w) => IMPRINT_WORDS.has(w)) ? year.index + year[0].length : -1;
}

/** Where the reference that `work` opens with ends, or -1 where it opens with none. */
function referenceEnd(work: string, authorUnit: RegExp): number {
  const plain = PLAIN_TITLE_REFERENCE.exec(work);
  if (plain) return plain[0].length;
  const note = NOTE_REFERENCE.exec(work);
  if (note) {
    const year = imprintWithYear(work.slice(note[0].length));
    if (year >= 0) return note[0].length + year;
  }
  const entry = NOTE_ENTRY.exec(work);
  if (entry && isReferenceItem(authorUnit, entry.groups!['authors']!, entry.groups!['rest']!)) return entry[0].length;
  const dated = NOTE_AUTHOR_DATE.exec(work);
  // `New York. 1920.` is two sentences: names need a comma or an initial, or a title after the year.
  if (dated && (/,|\p{Lu}\./u.test(dated[0]) || /^[ \t]*[*_"“]/u.test(work.slice(dated[0].length)))) return dated[0].length;
  return -1;
}

/**
 * The references typed in `note`, one paragraph of a note or of an entry under
 * a heading that holds notes, as spans of it: at its start and after each
 * place a next work may start, each title with a whole imprint, and each
 * journal's tail.
 */
function noteEntries(note: string, authorUnit: RegExp): Range[] {
  const starts = [0];
  for (const next of [NEXT_WORK, NEXT_SENTENCE]) {
    let found = 0;
    for (const m of note.matchAll(next)) {
      starts.push(m.index + m[0].length);
      if ((found += 1) >= WORKS_PER_NOTE) break;
    }
  }
  starts.sort((a, b) => a - b);
  const out: Range[] = [];
  let read = 0;
  for (let from of starts) {
    from += /^[ \t]*/.exec(note.slice(from, from + 40))![0].length;
    from += WORK_MARKUP.exec(note.slice(from, from + 400))![0].length;
    from += WORK_LEAD.exec(note.slice(from, from + 60))![0].length;
    if (from < read) continue;
    const work = note.slice(from, from + ENTRY_REACH);
    const end = referenceEnd(work, authorUnit);
    if (end < 0) continue;
    // The rest of its sentence: the pages, the closing bracket.
    const rest = /^[^;]{0,80}?(?:\.(?=\s|$)|(?=;)|$)/u.exec(work.slice(end))?.[0].length ?? 0;
    read = from + end + rest;
    if (!ESCAPED_BRACKET.test(note.slice(from, read))) out.push([from, read]);
  }
  for (const m of note.matchAll(IMPRINTED)) {
    const to = m.index + m[0].length;
    if (!out.some(([a, b]) => m.index < b && to > a) && !ESCAPED_BRACKET.test(m[0])) out.push([m.index, to]);
    if (out.length >= WORKS_PER_NOTE) break;
  }
  const tail = JOURNAL_TAIL.exec(note);
  // `chapter 3, no. 2 (2019)` is no journal: a tail gives its pages or follows a title.
  if (tail && (/:[ \t]*\d/.test(tail[0]) || /["“‘*_]|(?<![\p{L}\p{N}])'\p{L}/u.test(note.slice(0, tail.index)))
    && !out.some(([a, b]) => tail.index < b && tail.index + tail[0].length > a)) {
    const to = tail.index + tail[0].length;
    if (!ESCAPED_BRACKET.test(note.slice(0, to)) && !ESCAPED_STOP.test(note.slice(0, tail.index))) out.push([0, to]);
  }
  return out;
}

// Under a reference list's heading, a list item or a line with a year is an
// entry; under one that may name something else, a list item or a line
// shaped like an entry (`Smith, John. Ghost Title. Phantom Press, 2020.`),
// and once one is, every line with a year.
const LIST_ITEM_LINE = new RegExp(LIST_MARKER, 'u');
const YEAR_IN_LINE = new RegExp(String.raw`${NOTE_YEAR.source}|\bn\.\s?d\.`, 'u');

// A numeric citation marker: `[1]`, `[2-4]`, `[1, 4]`, `[8–10; 12]`, and with
// a lead, a locator, a lettered entry or an `and` list (`[see 1]`,
// `[2, p. 4]`, `[1a]`, `[1, 2, and 5]`: isNumberList). Numbering
// starts at 1, so an interval `[0, 1]` is not one; a reference link
// `[text][1]`, a definition `[1]: url` and a link `[1](url)` are not either.
// Nor is a bracketed number that runs on into a chemistry name (`[2]rotaxane`,
// `[3,3]-sigmatropic`): a letter or a digit follows it at once, or a letter
// after a hyphen or an en dash. A marker is still one there before a script that
// writes no spaces between words, before an English function word (`[1]and`,
// `[1]The`), which starts no name, and before an initial (`[1]J. Smith`), as a
// pasted reference entry opens, and before a capitalised name that a year
// follows (`[1]Smith 2019`, `[1]Smith et al., 2019`). One that opens a line is
// still one before what opens such an entry: a name and a comma or a stop, or
// two names (`[1]Jane Smith, Title`, `[1]Smith and Lee`).
const UNSPACED_SCRIPT = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}]`;
const NAME_CHARACTER = String.raw`(?!${UNSPACED_SCRIPT})[\p{L}\p{Nd}]`;
const FUNCTION_WORDS = 'and or as in to the of for on is are was were be that this these which who by with from at but also has have had it not than can may see a an we its if so when where while though although however';
const WORD_AFTER_MARKER = String.raw`(?:(?:${FUNCTION_WORDS.split(' ').map((w) => `[${w[0]!.toUpperCase()}${w[0]}]${w.slice(1)}`).join('|')})(?![\p{L}\p{N}]|[-‐‑–][\p{L}\[])|\p{Lu}\.(?=\s|\p{Lu}\.))`;
const CAPITALISED = String.raw`\p{Lu}${NAME_REST}`;
// The space between the words of such an entry, a no-break one included, as
// text pasted from a web page has.
const ENTRY_SPACE = String.raw`(?:[ \t\u00a0]|&(?:nbsp|#160|#[xX]0*[aA]0);)`;
const NAME_AND_YEAR = String.raw`${PARTICLE}${CAPITALISED}(?:${ENTRY_SPACE}+(?:and|&|et${ENTRY_SPACE}+al\.?|${PARTICLE}${CAPITALISED})){0,4}(?:,${ENTRY_SPACE}*|${ENTRY_SPACE}+)\(?(?:1[5-9]|20)\d\d[a-z]?(?![\p{L}\p{N}])`;
const ENTRY_OPENS = String.raw`${CAPITALISED}(?:[ \t]+${CAPITALISED}){0,5}(?:[,.](?=\s)|[ \t]+(?:and|&)[ \t]+\p{Lu})`;
// A bracket that may be a marker; isNumberList reads what it holds. It holds
// no other bracket, so a long run of them is read once.
const NUMBERS_IN_BRACKETS = String.raw`(?<!\])\[(?!\^)[^[\]]{1,2000}\]${NO_LINK_AFTER}`;
// A marker glued to a pasted entry's name and year. It is read after the lines
// of a reference list, whose own row stands where one holds it.
const PASTED_MARKER = new RegExp(`${NUMBERS_IN_BRACKETS}(?=${NAME_AND_YEAR})`, 'gu');
const NUMERIC_MARKER = new RegExp(
  String.raw`${NUMBERS_IN_BRACKETS}(?:(?!(?!${WORD_AFTER_MARKER})${NAME_CHARACTER}|[-‐‑–](?!${WORD_AFTER_MARKER})(?!${UNSPACED_SCRIPT})\p{L})|(?<=^ {0,3}\[[^\]\n]{1,40}\])(?=${ENTRY_OPENS}))`,
  'gmu',
);

// ---- Superscripts and numbers in parentheses, under a numeric style ----
//
// AMA prints a citation as a superscript number and Vancouver as `(1)`, so one
// typed so looks in the export like the real citation of that reference. Under
// those styles and IEEE they are numeric markers; under any other style they
// are exponents, counts and numbers, and are not read.
const NUMERIC_STYLES: ReadonlySet<string> = new Set(['ama', 'vancouver', 'ieee']);

// The numbers a marker lists: `3`, `1,3`, `2-5`, with a space after a
// separator, typed or escaped (`1,\ 3`, as a superscript takes one).
const NUMBER_RUN = String.raw`[1-9]\d{0,2}(?:(?:,|;|–|—|-{1,3})(?:\\?[ \u00a0])?[1-9]\d{0,2}){0,30}`;
// AMA's page after a superscript number: `^3(p4)^`, `^3(pp4-6)^`.
const RAISED_PAGE = String.raw`(?:\(pp?\.?(?:\\?[ \u00a0])?\d{1,5}(?:(?:-{1,3}|–|—)\d{1,5})?\))?`;
const ONE_NUMBER_RUN = new RegExp(`^${NUMBER_RUN}${RAISED_PAGE}$`, 'u');
// What may not follow a superscript marker: a letter, where the superscript
// opens a word (`^14^C`, an isotope; `^3^H`), in a script that spaces its words.
const NOT_OPENING_A_WORD = String.raw`(?!(?!${UNSPACED_SCRIPT})[\p{L}])`;
// The same in Pandoc's printed prose, where the mark of an inline element that
// prints nothing may stand between the number and the word (a `</sup>` tag).
const OPENS_A_WORD_IN_PROSE = new RegExp(String.raw`^(?: ?\uFFFC)?(?!${UNSPACED_SCRIPT})\p{L}`, 'u');
// Pandoc's `^3^` (`^**3**^` prints the same) and the HTML tag.
const RAISED_NUMBERS = String.raw`(?:\(${NUMBER_RUN}\)|${NUMBER_RUN}${RAISED_PAGE})`;
const CARET_MARKER = new RegExp(String.raw`(?<!\^)\^[*_]{0,3}${RAISED_NUMBERS}[*_]{0,3}\^${NOT_OPENING_A_WORD}`, 'gu');
const TAG_MARKER = new RegExp(String.raw`<[Ss][Uu][Pp](?:\s[^<>]{0,100})?>\s{0,3}[*_]{0,3}${RAISED_NUMBERS}[*_]{0,3}\s{0,3}</[Ss][Uu][Pp]\s{0,3}>${NOT_OPENING_A_WORD}`, 'gu');
// Superscript digits, joined as a list or a range (`¹,³`, `²⁻⁵`); one that runs
// on into a charge (`Fe³⁺`) is none.
const SUPERSCRIPT_DIGITS = `[${SUPERSCRIPT_DIGIT_CHARS}]`;
const RAISED_MARKER = new RegExp(
  String.raw`(?<!${SUPERSCRIPT_DIGITS}|⁽)⁽?${SUPERSCRIPT_DIGITS}+(?:(?:,[ ]?|⁻|–|-)${SUPERSCRIPT_DIGITS}+){0,30}(?![${SUPERSCRIPT_DIGIT_CHARS}⁺⁻])⁾?${NOT_OPENING_A_WORD}`,
  'gu',
);
// `(2)`, `(1, 2)`, `(3-5)`, `(1 and 2)`, `(2, 3, and 5)`, `(Ref. 3)`.
const PARENTHESISED_MARKER = /\(\s{0,3}(?:[Rr]efs?\.?\s{0,3})?[1-9]\d{0,2}(?:\s{0,3}(?:[,;]\s{0,3}(?:and|&)|,|;|–|—|-{1,3}|and|&)\s{0,3}[1-9]\d{0,2}){0,30}\s{0,3}\)/gu;

// Words a number is raised after as a power or an index: units, functions and
// the few formulas of two capitals a subscript is mistyped in (`CO²`).
const RAISED_AFTER: ReadonlySet<string> = new Set([
  ...'mm cm km dm nm µm μm um pm kg mg µg μg ug ng pg mol mmol µmol μmol nmol pmol mM µM μM nM pM mL ml µL μL uL dL Pa kPa MPa GPa bar mbar atm mmHg Hz kHz MHz GHz'.split(' '),
  ...'yr yrs wk mo hr min sec ms µs μs ns eV keV MeV GeV kV mV kW MW kJ MJ cal kcal ft in mi yd ha lb oz bp kb Mb Da kDa Sv mSv Gy Bq Wb rpm ppm ppb sq cu rad sr cd lm lx au AU'.split(' '),
  ...'sin cos tan cot sec csc sinh cosh tanh arcsin arccos arctan ln log lg exp max min det mod var std adj mc'.split(' '),
  ...'CO NO SO PO NH CH OH'.split(' '),
]);

// Units spelled out, which take a power only after a dash typed for its minus
// sign (`5 mg kg–¹ day–¹`): `each day²` is a citation.
const SPELLED_OUT_UNITS: ReadonlySet<string> = new Set('second minute hour day week month year metre meter litre liter gram'.split(' '));

/** Where the bracket that closes at the end of `before` opens, or -1. */
function opensAt(before: string): number {
  const close = before.at(-1);
  const open = close === ')' ? '(' : '[';
  let depth = 0;
  for (let i = before.length - 1; i >= 0; i -= 1) {
    if (before[i] === close) depth += 1;
    else if (before[i] === open && (depth -= 1) === 0) return i;
  }
  return -1;
}

// What a formula in brackets holds: an operator, a charge or a raised number,
// or single letters and numbers alone.
const HOLDS_AN_OPERATOR = /[=+×÷*/<>^|−⁺⁻²³]| [-–] /u;
const LETTERS_AND_NUMBERS_ALONE = /^(?:(?<!\p{L})\p{L}(?!\p{L})|\d+(?:\.\d+)?|[\s,.-])+$/u;

// A name that ends in a number (`COVID-19`, `GPT-4`, `SARS-CoV-2`), which is
// a word: a number raised right after it raises nothing.
const NUMBERED_NAME = /(?<![\p{L}\p{N}])\p{L}{2,20}(?:[-‐‑]\p{L}{1,20}){0,3}[-‐‑]\d{1,4}$/u;

const PUNCTUATION_BEFORE_NUMBER = '.,;:!?"”’\'»…—–';

// A dash, or the hyphens Pandoc prints as one, right before a number.
const DASH_BEFORE = /(?:[–—]|-{2,3})$/u;

/**
 * Whether the superscript number at `start` in `text` stands where a citation's
 * does: after a word or closing punctuation. After a digit, a unit, a variable
 * of one letter, a Greek letter, an operator or a formula in brackets it is a
 * power, an index, an isotope or a charge, also with a dash typed for its minus
 * sign (`10–³`, `m–²`).
 */
function raisedAsMarker(text: string, start: number, raw: string): boolean {
  // Right after punctuation it is a marker, with nothing before it to read; a
  // dash may stand for a minus sign, so what is before one is read.
  const previous = text[start - 1] ?? ' ';
  if (previous !== '–' && previous !== '—' && PUNCTUATION_BEFORE_NUMBER.includes(previous)) return true;
  let before = text.slice(Math.max(0, start - 200), start);
  // Each pattern below reads the whole slice, so it runs only where it can match.
  if (/[<>*_~]/.test(before)) before = before.replace(MARKS_BEFORE_NUMBER, '');
  if (/\s$/.test(before)) before = before.replace(/(?:[ \t]|\r?\n(?![ \t]*\r?\n))+$/, '');
  const last = before.at(-1);
  if (last === undefined) return false;
  const dash = DASH_BEFORE.exec(before);
  if (dash !== null) {
    // With no space before the dash, a number or the word a power follows
    // makes it a minus sign.
    const rest = before.slice(0, dash.index);
    if (/\d$/.test(rest)) return false;
    return !/[\p{L}\p{M})\]]$/u.test(rest) || citesAfter(rest, raw, dash[0] !== '—' && dash[0] !== '---');
  }
  if (PUNCTUATION_BEFORE_NUMBER.includes(last) || (/\d/.test(last) && NUMBERED_NAME.test(before))) return true;
  return citesAfter(before, raw);
}

/**
 * Whether a number raised after `before`, which ends in no punctuation, cites:
 * after a word or a bracket that no power follows. `minus`: a dash that may
 * stand for a minus sign parts them.
 */
function citesAfter(before: string, raw: string, minus = false): boolean {
  const last = before.at(-1);
  if (last === ')' || last === ']') {
    const open = opensAt(before);
    if (open === -1) return true;
    // A link's address, whatever it holds.
    if (last === ')' && before[open - 1] === ']') return true;
    const inside = before.slice(open + 1, -1);
    return !HOLDS_AN_OPERATOR.test(inside) && !LETTERS_AND_NUMBERS_ALONE.test(inside);
  }
  const word = /(?<![\p{L}\p{M}])[\p{L}\p{M}]{1,60}$/u.exec(before)?.[0];
  if (word === undefined) return /\p{L}$/u.test(before);
  if ([...word].length === 1 || /\p{Script=Greek}/u.test(word)) return false;
  // One number after such a word is its power or index; a list or a range is a marker.
  return !((RAISED_AFTER.has(word) || (minus && SPELLED_OUT_UNITS.has(word))) && !/[,;–—⁻-]/u.test(raw));
}

// Words a number in parentheses names an equation after (`Eq. (3)`,
// `Eqs. (1) and (2)`).
const NAMES_AN_EQUATION = /(?<!\p{L})(?:[Ee]qs?\.?|[Ee]qns?\.?|[Ee]quations?|[Ff]ormula[es]?|[Ee]xpressions?|[Ii]nequalit(?:y|ies)|[Ii]dentit(?:y|ies))\s*(?:\(\d{1,3}\)\s*(?:,|and|&|to|or|[-–—]{1,2})\s*)*$/u;
// A function or a group applied to a number with no space (`O(1)`, `SU(2)`).
const APPLIED = /(?:(?<![\p{L}\p{M}])\p{L}|(?<!\p{L})(?:log|ln|lg|exp|sin|cos|tan|max|min|det|mod|var|std|sqrt|abs|SO|SU|GL|SL|Sp|PSL|PGL))$/u;
// A paragraph's lines, to read an enumeration and an equation in.
const BLANK_LINE_BREAKS = /\n[ \t]*\r?\n/g;
// What an item opens with: no conjunction, which joins two numbers.
const ITEM_OPENING = String.raw`(?!(?:and|or)(?!\p{L}))[\p{L}\p{N}"“‘$*_[]`;
// What an enumeration's item opens with, after its number.
const ITEM_FOLLOWS = new RegExp(String.raw`^[ \t\r\n]+${ITEM_OPENING}`, 'u');
// What joins an enumeration's item to the one before it.
const ITEM_JOINED = /(?:[,;:]|(?<!\p{L})(?:and|or|then|versus|vs\.)(?:\s+(?:whether|that|to|then|finally|second(?:ly)?|third(?:ly)?|lastly|how|why|also))?)\s*$/u;
const SENTENCE_BETWEEN = /[.!?]["”’)\]]*\s+(?=[\p{Lu}(])/u;
// What ends a sentence right before a number. A numeric style puts a citation
// before the full stop, so a number there is no citation of that sentence.
// The space may be a no-break one, which Pandoc prints after an abbreviation.
const AFTER_SENTENCE = /[.!?]["”’)\]]*[*_]{0,3}\s+$/u;
// What a first item opens after: a paragraph's, a line's or a sentence's
// start, with a list's, a quotation's or a heading's marks, or a colon.
const OPENS_A_RUN = new RegExp(String.raw`(?:^|\n[ \t>#]*(?:(?:${BULLET_OR_NUMBER})[ \t]+)?|[.!?:]["”’)\]]*\s+)[*_]{0,3}$`, 'u');
// Abbreviations that stand before a number in parentheses, beside those no
// sentence ends at (isAbbreviation), dotted ones such as `U.S.` among them.
const BEFORE_A_NUMBER = /(?<!\p{L})(?:eqs|eqns?|refs?|(?:\p{L}\.)+\p{L})$/iu;

/**
 * Whether `before`, the text up to a number, ends a sentence there, where
 * `shape` matches its end. The full stop of an abbreviation ends none: the
 * number after `et al.` or `Eq.` is a citation or an equation's, and taking it
 * for an item would let every number after it pass.
 */
function endsSentenceBefore(before: string, shape: RegExp): boolean {
  const m = shape.exec(before);
  if (m === null) return false;
  if (m[0][0] !== '.') return true;
  const words = before.slice(0, m.index).replace(/[*_~]+/g, '');
  return !isAbbreviation(words) && !BEFORE_A_NUMBER.test(words);
}

// A short item that the next number stands straight after (`(1) speed (2)
// range`): a few words with no stop or mark among them, which do not open a
// clause (`Rates fell (1) as costs rose (2)`, two citations).
const SHORT_ITEM = /^[ \t\r\n]*(?!(?:as|while|when|whereas|because|but|which|that|where|who|although|though|before|after|since|until|so|in|on|at|of|for|to|by|with|from|than|is|are|was|were|has|have|had)(?![\p{L}\p{N}]))(?:[\p{L}\p{N}’'-]+[ \t\r\n]+){1,3}$/iu;
// A number in parentheses, or the mark that stands for a list item's `(n)`
// marker in the text Pandoc prints (enumerationText): `\u0001` and the number.
const ENUMERATOR = /\((\d{1,2})\)|\u0001([\s\S])/g;
const ITEM_NUMBER_MARK = '\u0001';
// How far back the signs of an item are looked for.
const ITEM_REACH = 60;
// A full stop, `!` or `?` right before a number on its line, but for `vs.`,
// which joins two items; and what a sentence opens with after the number: a
// capital, a digit or a letter of a script with no case, maybe inside a
// quotation or emphasis mark. A numeric style puts a citation before a stop or
// inside its sentence, so a number that no sentence follows cites something.
const AFTER_STOP = /(?<!(?<!\p{L})vs)[.!?]["”“’'»›)\]*_]*[\p{Zs}\t]*$/u;
const OPENS_A_SENTENCE_ITEM = /^[ \t\r\n]+(?:["“”‘'„‚«‹»›*_]\p{Zs}?){0,4}[\p{Lu}\p{Lt}\p{Lo}\p{Lm}\p{N}]/u;

/**
 * Where each number of an enumeration in `paragraph` stands (`we tested (1)
 * speed and (2) range`): `(1)`, `(2)` and so on, each with its item after it,
 * and each after the first joined to the one before. Where `(1)` opens a
 * paragraph, a line or a sentence or follows a colon, a number may also stand
 * straight after the short item before it, or after a sentence's end.
 */
function enumerators(paragraph: string): ReadonlySet<number> {
  const out = new Set<number>();
  let run: number[] = [];
  let end = 0;
  // Whether the run's first number opens a sentence or an item of its own.
  let opens = false;
  const close = (): void => {
    if (run.length > 1) for (const at of run) out.add(at);
    run = [];
  };
  // The number the run's next one follows.
  let last = 0;
  for (const m of paragraph.matchAll(ENUMERATOR)) {
    // A list item's own number, which Pandoc's text no longer holds (PrintedProse's `numberedItems`).
    const marker = m[2] !== undefined;
    const n = marker ? m[2]!.charCodeAt(0) : Number(m[1]);
    const after = m.index + m[0].length;
    const before = paragraph.slice(Math.max(0, m.index - 20), m.index);
    const words = paragraph.slice(after, after + 20);
    const item = marker || (ITEM_FOLLOWS.test(words) && (OPENS_A_SENTENCE_ITEM.test(words) || !AFTER_STOP.test(before)));
    const next = run.length > 0 && n === last + 1;
    // An equation's own `(1)` opens no enumeration.
    if (!next && !marker && NAMES_AN_EQUATION.test(paragraph.slice(Math.max(0, m.index - ITEM_REACH), m.index).replace(/[*_~]+/g, '').trimEnd())) {
      close();
      continue;
    }
    const joined = next && (
      (ITEM_JOINED.test(before) && !SENTENCE_BETWEEN.test(paragraph.slice(end, m.index)))
      // A sentence that is an item, or a short item before this one. Each
      // needs its own item after it: a number with none is a citation.
      || (item && opens && (endsSentenceBefore(before, AFTER_SENTENCE) || (m.index - end <= ITEM_REACH && SHORT_ITEM.test(paragraph.slice(end, m.index))))));
    if (!joined) close();
    if (item && (joined || n === 1 || marker)) {
      // A list that starts at another number counts from no `(1)`, so the
      // numbers in that item's words are read as in any sentence.
      if (!joined) opens = marker ? n === 1 : endsSentenceBefore(paragraph.slice(Math.max(0, m.index - ITEM_REACH), m.index), OPENS_A_RUN);
      run.push(m.index);
      last = n;
      end = after;
    } else if (joined) {
      // Tested up to here, so a run of joined numbers with no item is read
      // once. The stop of a `vs.` before this number stays to be seen: with the
      // number's own bracket after it, it ends a sentence.
      end = m.index - (/\.[ \t\r\n]+$/.exec(paragraph.slice(Math.max(0, m.index - 20), m.index))?.[0].length ?? 0);
    }
  }
  close();
  return out;
}

// What may stand before a number that opens its line: a quotation's, a
// heading's or a list item's marks.
const LINE_LEAD = String.raw`[ \t>#]*(?:(?:${BULLET_OR_NUMBER})[ \t]+)?[*_]{0,3}`;
const ONLY_LINE_LEAD = new RegExp(`^${LINE_LEAD}$`);
// A line that a number in parentheses opens.
const OPENS_WITH_NUMBER = new RegExp(String.raw`^(?<marks>${LINE_LEAD})\((?<n>\d{1,3})\)`);
// What the line of an item holds after its number.
const ITEM_ON_ITS_LINE = new RegExp(String.raw`^[*_]{0,3}[ \t]+${ITEM_OPENING}`, 'u');
// A line after which a block starts: a blank one, a quotation's blank one, a
// heading, or what Pandoc's text holds in place of a block.
const BLOCK_ENDS = /^(?:[ \t>]*|[ \t]*#{1,6}[ \t].*|[ \t]*￼)\r?$/;

/**
 * Where each number in `paragraph` stands that opens a line as an item does:
 * its item follows on that line, and the line opens a block, or the number is
 * `(1)`, or an earlier line of the paragraph opens with the number before it.
 * Any other number at the start of a line is where the editor broke a
 * sentence, which Pandoc prints as one line.
 */
function lineItems(paragraph: string): ReadonlySet<number> {
  const out = new Set<number>();
  const opened = new Set<number>();
  let at = 0;
  let blockStart = true;
  for (const line of paragraph.split('\n')) {
    const m = OPENS_WITH_NUMBER.exec(line);
    if (m !== null) {
      const n = Number(m.groups!['n']);
      const item = ITEM_ON_ITS_LINE.test(line.slice(m[0].length, m[0].length + 20));
      // A list item and a heading open their own block.
      const opens = blockStart || /#|(?:[-+*]|\d[.)])[ \t]/.test(m.groups!['marks']!);
      if (item && (opens || n === 1 || opened.has(n - 1))) {
        out.add(at + m.groups!['marks']!.length);
        opened.add(n);
      }
    }
    blockStart = BLOCK_ENDS.test(line);
    at += line.length + 1;
  }
  return out;
}

type ParagraphReader = (paragraph: string) => ReadonlySet<number>;

// For each reader, the paragraphs of the text it read last, and what it read
// of those asked about: the readers are asked about two texts in turn.
const lastParagraphs = new Map<ParagraphReader, {
  text: string;
  ends: number[];
  found: Map<number, ReadonlySet<number>>;
}>();

/** Whether `read` finds the number at `start` in `text`, reading its paragraph once. */
function inParagraph(text: string, start: number, read: ParagraphReader): boolean {
  let last = lastParagraphs.get(read);
  if (last?.text !== text) {
    lastParagraphs.set(read, last = { text, ends: [...text.matchAll(BLANK_LINE_BREAKS)].map((m) => m.index), found: new Map() });
  }
  const { ends } = last;
  const k = upperBound(ends, start);
  // A paragraph starts after the blank line that ends the one before.
  const from = k === 0 ? 0 : ends[k - 1]!;
  let found = last.found.get(k);
  if (found === undefined) last.found.set(k, found = read(text.slice(from, ends[k] ?? text.length)));
  return found.has(start - from);
}

// What ends a display formula, whose number may stand on the next line.
const ENDS_DISPLAY = /(?:\$\$|\\\]|\\end\{[A-Za-z]{1,20}\*?\}|￼)[ \t]*[.,;:]?$/;

// ---- A number alone in a pipe table's cell ----

// A column that names where its rows come from.
const SOURCE_COLUMN = /^(?:(?:refs?\.?|references?|sources?|citations?)(?:[ \t]+(?:nos?\.?|numbers?|#))?|cited(?: (?:by|in))?|stud(?:y|ies)|evidence|literature|reported (?:by|in))$/iu;
// Words that make a column, or a row, one of counts, measures or numbers of its own.
const COUNTED = /[%#]|(?<!\p{L})(?:n|no\.?|nos?\.|numbers?|counts?|freq(?:uency|uencies)?|totals?|sums?|means?|medians?|sd|se|s\.[de]\.|std|ci|iqr|ranges?|scores?|ranks?|percent(?:ages?)?|rates?|ratios?|values?|df|p|cases?|events?|participants?|patients?|subjects?|samples?|sizes?|ages?|years?|months?|days?|hours?|weights?|doses?|points?|levels?|grades?|stages?|phases?|steps?|rounds?|trials?|items?|ratings?|estimates?|errors?|deviations?|amounts?|costs?|prices?|obs|observations?|models?|eqs?\.?|equations?|rows?|columns?)(?!\p{L})/iu;
// A cell that holds nothing but markers of the same kind.
const MARKERS_ALONE = /^(?:\(\d{1,3}(?:[-,–; ]{1,3}\d{1,3}){0,30}\)|\^[^^ ]{1,40}\^|<sup>[^<>]{1,40}<\/sup>|[⁰¹²³⁴-⁹⁽⁾,⁻–-]{1,40})?$/iu;

/** A cell of a pipe table: its text, with the marks of emphasis taken off, and where it stands. */
interface Cell { text: string; from: number; to: number }

/** The cells of the pipe table row `line`, which stands at `at`. */
function cellsOf(line: string, at: number): Cell[] {
  const masked = maskCellBars(line);
  const cells: Cell[] = [];
  let from = 0;
  for (let i = 0; i <= masked.length; i += 1) {
    if (i < masked.length && masked[i] !== '|') continue;
    cells.push({ text: line.slice(from, i).replace(/[*_~]{1,3}(?=\s*$)|^(\s*)[*_~]{1,3}/g, '$1').trim(), from: at + from, to: at + i });
    from = i + 1;
  }
  if (masked.trimStart().startsWith('|')) cells.shift();
  if (masked.trimEnd().endsWith('|')) cells.pop();
  return cells;
}

/** A pipe table of a draft: its heading row, the rows under the delimiter row, and where each row's line starts. */
interface PipeTable { heading: Cell[]; rows: Cell[][]; starts: number[]; columns: Map<number, Column> }

/** How many cells of a column under the heading hold text, a number among other words, or more than markers. */
interface Column { filled: number; numbered: number; worded: number }

const isNumbered = (t: string): boolean => /\d/.test(t) && !MARKERS_ALONE.test(t);

/** Column `i` of `table`, counted once. */
function columnOf(table: PipeTable, i: number): Column {
  let column = table.columns.get(i);
  if (column !== undefined) return column;
  table.columns.set(i, column = { filled: 0, numbered: 0, worded: 0 });
  for (const cells of table.rows) {
    const t = cells[i]?.text ?? '';
    if (t === '') continue;
    column.filled += 1;
    if (isNumbered(t)) column.numbered += 1;
    if (!MARKERS_ALONE.test(t)) column.worded += 1;
  }
  return column;
}

/** The index of the last of `cells`, in order, that starts at or before `at`, or -1. */
function cellAt(cells: readonly Cell[], at: number): number {
  let lo = 0;
  let hi = cells.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cells[mid]!.from <= at) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** The pipe tables of `text`, and where each stands, in order. */
function pipeTables(text: string): { at: Range[]; tables: PipeTable[] } {
  const lines = mdLines(text);
  const at: Range[] = [];
  const tables: PipeTable[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    if (!PIPE_TABLE_RULE.test(lines[i]!.text) || !lines[i - 1]!.text.includes('|')) continue;
    const rows: Cell[][] = [];
    const starts: number[] = [];
    let j = i + 1;
    for (; j < lines.length && lines[j]!.text.includes('|'); j += 1) {
      starts.push(lines[j]!.start);
      rows.push(cellsOf(lines[j]!.text, lines[j]!.start));
    }
    at.push([lines[i - 1]!.start, rows.length > 0 ? lines[j - 1]!.end : lines[i]!.end]);
    tables.push({ heading: cellsOf(lines[i - 1]!.text, lines[i - 1]!.start), rows, starts, columns: new Map() });
    i = j;
  }
  return { at, tables };
}

let lastPipeTables: ({ text: string } & ReturnType<typeof pipeTables>) | undefined;

/**
 * Whether the marker from `start` to `end` in `text`, alone in a pipe table's
 * cell, is a citation; undefined where it is not alone in one. A column of
 * sources holds citations. A heading, a row's label or other cells that count
 * or measure make it a number, and so does a first column of numbers, which
 * numbers its rows. A column with no heading and no other cell has nothing to
 * tell by, and its number is not read.
 */
function aloneInCell(text: string, start: number, end: number): boolean | undefined {
  if (lastPipeTables?.text !== text) lastPipeTables = { text, ...pipeTables(text) };
  const k = sortedIndex(lastPipeTables.at, start);
  if (k < 0) return undefined;
  const table = lastPipeTables.tables[k]!;
  const raw = text.slice(start, end);
  const holds = (c: Cell | undefined): boolean => c !== undefined && c.from <= start && end <= c.to && c.text === raw;
  // A number in the heading row labels its column.
  if (holds(table.heading[cellAt(table.heading, start)])) return false;
  const row = table.rows[upperBound(table.starts, start) - 1];
  if (row === undefined) return undefined;
  const i = cellAt(row, start);
  if (!holds(row[i])) return undefined;
  const heading = table.heading[i]?.text ?? '';
  if (SOURCE_COLUMN.test(heading)) return true;
  if (COUNTED.test(heading) || /^\(?\d+\)?$/.test(heading) || (i > 0 && COUNTED.test(row[0]!.text))) return false;
  // The other cells of the column: its counts, less this cell's part in them.
  const column = columnOf(table, i);
  const others = column.filled - 1;
  if (column.numbered > (isNumbered(raw) ? 1 : 0)) return false;
  if (i === 0 && others > 0 && column.worded === (MARKERS_ALONE.test(raw) ? 0 : 1)) return false;
  return heading !== '' || others > 0;
}

/**
 * Whether the number in parentheses from `start` to `end` in `text` stands as
 * a citation: not a function's argument or a subsection's number, not a
 * link's address, not an equation's number, and not one that opens an item of
 * a list or of an enumeration. A table's cell is a line of its own, so a
 * number that opens one there opens no sentence.
 */
function parenthesisedAsMarker(text: string, start: number, end: number, r: TypedReading): boolean {
  const inTable = r.inTable(start);
  if (inTable) {
    const cell = aloneInCell(text, start, end);
    if (cell !== undefined) return cell;
  }
  // The line is searched for only as far back as anything below reads it: a
  // line of markers would otherwise be walked again from each of them.
  const from = Math.max(0, start - 301);
  const lineStart = from + text.slice(from, start).lastIndexOf('\n') + 1;
  const before = text.slice(Math.max(lineStart, start - 200), start);
  if (/[\p{N})}\]]$/u.test(before) || APPLIED.test(before)) return false;
  let words = before.replace(/[*_~]+/g, '').trimEnd();
  let formulaLine = text.slice(lineStart, start);
  const ends = /^[ \t]*[.,;:]?[ \t]*(?:\r?\n|$)/.test(text.slice(end, end + 40));
  // Only a list's or a quotation's marks, or a heading's, stand before it on its line.
  if (start - lineStart <= 200 && ONLY_LINE_LEAD.test(before)) {
    if (inTable || inParagraph(text, start, lineItems)) return false;
    // The sentence goes on from the line before, where an equation may be
    // named (`Eq.` and then `(3)`) or stand, its number under it.
    const above = text.slice(Math.max(0, lineStart - 301), Math.max(0, lineStart - 1));
    const previous = above.slice(above.lastIndexOf('\n') + 1);
    words = BLOCK_ENDS.test(previous) && !previous.includes(OBJECT_MARK)
      ? ''
      : previous.replace(MARKS_BEFORE_NUMBER, '').trimEnd();
    if (ends) {
      if (ENDS_DISPLAY.test(words)) return false;
      formulaLine = previous;
    }
  }
  if (/[=+×÷/^<>≤≥±−~|]$/u.test(words)) return false;
  if (NAMES_AN_EQUATION.test(words)) return false;
  // An equation's number ends the equation's line: a formula, or a short one
  // of symbols with an `=`.
  if (ends) {
    const rest = formulaLine.replace(/\${1,2}[^$]{0,300}\${1,2}/g, ` ${OBJECT_MARK} `);
    if (formulaLine.length <= 300 && /[$=≈≤≥￼]/u.test(formulaLine) && !/\p{L}{4}/u.test(rest)) return false;
  }
  return !inParagraph(r.enumerationText, start, enumerators);
}

/**
 * How to write the bracket a typed citation has so that it is read as text:
 * `\(` or `\[`, or null for a row with no bracket.
 */
export function bracketEscape(raw: string): '\\(' | '\\[' | null {
  if (raw.startsWith('[')) return '\\[';
  return raw.includes('(') ? '\\(' : null;
}

/** A pattern of a citation typed as text. */
interface RawPattern {
  kind: RawCitationKind;
  re: RegExp;
  /**
   * What a match inside a Pandoc citation is. `skip`: nothing, for the forms
   * of an entry that a citation's locator can take, a volume and its pages
   * above all (`[@kant1781, vol. 2, p. 45]`), which Pandoc reads as its
   * locator. `author-year`: a second work cited as text, for an entry that
   * names its authors and year. Otherwise a match of its own kind.
   */
  insideCitation?: 'skip' | 'author-year';
  /**
   * Whether a match in math is passed over: a bare `10.dddd/...` and the
   * volume, issue and page forms of an entry, which a formula holds as often
   * (`$x = 10.0001/n$`). Elsewhere in math a typed citation still counts:
   * Pandoc prints a prefixed identifier or an author and year there too.
   */
  mathlike?: true;
  /** Whether a match from `start` to `end` counts, in the reading `r` (a formula Pandoc prints as typed). */
  accept?: (md: string, start: number, end: number, r: TypedReading) => boolean;
  /** Whether a match is a reference list's heading, read only where a line may be one (TypedReading's `mayHead`). */
  heading?: true;
  /** A marker only a numeric style prints a citation as (NUMERIC_STYLES). */
  numberedStylesOnly?: true;
}

/** The patterns findRawCitations reads a draft with. */
interface TypedPatterns {
  /** What reads one `;` part of a bracket (typedPart). */
  part: PartPatterns;
  /**
   * In priority order: a match that overlaps an earlier one is dropped, so a
   * DOI inside a doi.org link is reported once, as the link. A bracket
   * escaped as `\(` or `\[` says the text is not a citation.
   */
  raw: readonly RawPattern[];
  /** A list item that leads with its authors, then a title and a year: the authors are its `authors` group, the rest its `rest`. */
  listEntry: RegExp;
  /** One author as an entry names them: `Smith, John` or `Smith JA`. */
  authorUnit: RegExp;
  /** A line shaped like an entry: title then year, author-date, or note style. */
  entryLine: RegExp;
  /** An author and year with no bracket. */
  bareWork: RegExp;
  /** A place and its abbreviation read as one author before a bracket (`Washington, D.C. (`): placeIsAuthor. */
  placeAsAuthor: RegExp;
  /** An author and a year before a volume on the line: `Smith (2019)`, `Smith, J. (2019)`, `Smith, 2019`. */
  authorAndYear: RegExp;
}

// The patterns that hold the author grammar take tens of milliseconds to
// compile, and every `pensmith` run loads this module, so they are compiled
// when a draft is first read for typed citations.
let typedPatterns: TypedPatterns | undefined;

// The slash between a DOI's registrant and its suffix, as it is typed or as a
// link's address spells it (`10.1007%2Fs00123-020-01234-5`, which Springer
// serves).
const DOI_SLASH = String.raw`(?:\/|%2F)`;

// A DOI: `10.`, the registrant's digits, a slash and its suffix. The three
// readings of a typed DOI (bare, after `doi:`, in an address's path) share it,
// so that what counts as a DOI is changed in one place.
const DOI_BODY = String.raw`10\.\d{4,9}${DOI_SLASH}\S+`;

// A bare DOI.
const BARE_DOI = new RegExp(String.raw`(?<![\p{L}\p{N}_./])${DOI_BODY}`, 'giu');

// Where a host name may start in text with no scheme before it: not inside a
// word or a host name that goes on (`mydoi.org`, `my-doi.org`, `x.doi.org`),
// but after any other mark: a typed dash (`--`), a slash (`//host`) and the
// mark of emphasis (`_doi.org/...`).
const BEFORE_HOST = String.raw`(?<![\p{L}\p{N}]|[\p{L}\p{N}][_.-])`;

// The scheme that starts an address.
const SCHEME = String.raw`https?:\/\/`;

// Where an address starts: at its scheme wherever that stands
// (`e.g.https://doi.org/...`), or at a host name.
const ADDRESS_START = String.raw`(?:${SCHEME}|${BEFORE_HOST})`;

// An address that holds a DOI in its path (`https://link.springer.com/article/10.1234/x`,
// `doi.org/10.1234/x`): a host, up to eight path parts, the DOI and what
// follows it. A path part may be empty (`.com//article//10.1234/x`): most
// servers resolve a doubled slash, so the link works as the single one does.
// Once a scheme is typed the host is whatever stands up to the next slash (an
// international name, an IP address, `localhost:3000`, user information); with
// none it is a dotted name, as a name before a slash is otherwise a file or a
// framework (`Node.js`): its labels may hold an underscore after the first
// mark, its last may be punycode, and a dot may end it. Every quantifier is
// bounded, so a long run of dotted names or path parts is read in linear time.
const ADDRESS_WITH_DOI = String.raw`(?:${SCHEME}[^\s\/]{1,253}|${BEFORE_HOST}(?:[\p{L}\p{N}-][\p{L}\p{N}_-]{0,62}\.){1,8}(?:xn--[a-z\d-]{1,59}|\p{L}{2,24})\.?(?::\d{1,5})?)(?:\/[^\s\/]{0,200}){0,8}?\/${DOI_BODY}`;

// A LaTeX citation command with its brace: the export prints it as typed. A
// command with no brace names no work. A character reference prints as the
// backslash or the brace it names, and a brace may open the next line.
const TEX_BACKSLASH = String.raw`(?:\\+|&(?:#0{0,6}92|#[xX]0{0,6}5[cC]|bsol);)`;
const TEX_BRACE = String.raw`(?:\\?\{|&(?:#0{0,6}123|#[xX]0{0,6}7[bB]|lbrace|lcub);)`;
const TEX_CLOSE = String.raw`(?:\\\}|&(?:#0{0,6}125|#[xX]0{0,6}7[dD]|rbrace|rcub);)`;
const TEX_COMMANDS_THAT_CITE = String.raw`(?:[Cc]ite(?:p|t|s|author|year|yearpar|alt|alp|num|title)?|nocite|(?:[Pp]aren|[Tt]ext|[Aa]uto|[Ff]oot|[Ss]uper|[Ss]mart)cites?|[Ff](?:oot(?:full)?|ull)cite)`;
const LATEX_CITATION = new RegExp(
  String.raw`(?<!\\)${TEX_BACKSLASH}${TEX_COMMANDS_THAT_CITE}\*?(?:[ \t]*\[[^[\]\n]{0,100}\]){0,2}[ \t]*(?:\r?\n[ \t]*)?${TEX_BRACE}(?:(?!${TEX_CLOSE})[^{}\n]){0,200}(?:\}|${TEX_CLOSE})?`,
  'gu',
);

// ---------------------------------------------------------------------------
// A bracket read part by part
// ---------------------------------------------------------------------------

// The patterns above take a bracket only when every work in it has one plain
// shape, so one extra word (`Table 3`, `for a review`, a body's name) hid the
// whole bracket, the plain works in it too. Here each `;` part of a bracket is
// read on its own: a lead, the names, the year, and then nothing or what only
// a citation puts there. A part is read from its start, so a date or a title
// in parentheses (`Treaty of Versailles, 1919`, `Figure 2, Lyon 2019`) is
// none; further in, only a shape prose does not take counts.

// A round or square bracket holding no other of its own kind but a body's
// initials. A round one after `]` is a link's address. The two are looked for
// apart, so a round bracket inside a square one or an inline note
// (`^[(Smith, 2020, Table 3)]`) is read as a bracket of its own. The last
// pattern takes a round bracket that holds parentheses (`Fig. 2(a)`), after
// the ones inside it have been read. The bound is past any real string of
// works; each class stops at its own bracket, so the scan stays linear.
const TYPED_BRACKETS = [
  /(?<!\])\((?:[^()]|\(\p{Lu}{2,12}\)){1,5000}\)/gu,
  new RegExp(String.raw`\[(?!\^)(?:[^[\]]|\[\p{Lu}{2,12}\]){1,5000}\]${NO_LINK_AFTER}`, 'gu'),
  /(?<!\])\((?:[^()]{0,5000}\([^()]{0,100}\)){1,20}[^()]{0,5000}\)/gu,
];
// A parenthesis inside a bracket that is not a body's initials.
const INNER_ASIDE = /\((?!\p{Lu}{2,12}\))[^()]*\)/gu;

// A name a part may open with: initials before it or after a comma (but not a
// place's or an era's: `Washington, D.C.`), `Van` or `Von`, `Jr.`.
const PART_INITIALS = initials('{0,3}');
const NOT_INITIALS = String.raw`(?!(?:${PLACES}|N\.J|N\.H|N\.C|N\.M|N\.D|S\.C|S\.D|R\.I|E\.U|B\.C|A\.D|a\.m|p\.m)\.)`;
const PART_SURNAME = String.raw`(?:(?:Van|Von)\s+(?:(?:der|den|de)\s+)?)?${SURNAME_ANY}`;
const PERSON = String.raw`(?:${PART_INITIALS}\s*)?${PART_SURNAME}(?:,?\s+(?:Jr|Sr)\.?(?!\p{L}))?(?:,\s*${NOT_INITIALS}${PART_INITIALS})?`;
const OTHERS = String.raw`(?:,?\s+et\s+al\.?|,?\s+and\s+(?:colleagues|others|co-?authors)(?!\p{L}))`;
const PEOPLE = String.raw`${PERSON}(?:(?:,\s*|,?\s+(?:and|&)\s+)${PERSON}){0,12}(?:${OTHERS})?`;

// The letters that tell one year's works apart (`2020a, b, c`).
const YEAR_LETTERS = String.raw`[a-z](?:,\s*[a-z](?![\p{L}\p{N}]))*`;
// `n.d.`, maybe lettered (`n.d.-a`).
const NO_DATE = String.raw`n\.\s?d\.(?:-[a-z](?![\p{L}\p{N}]))?`;

// A year in one of `century`, maybe with its first printing's (`1900/1953`),
// `range` or letters (`2020a, b`); or what stands for one.
const yearForm = (century: string, range = ''): string =>
  String.raw`(?:${century}\d\d(?:\s*/\s*\d{4})?${range}(?:${YEAR_LETTERS})?(?![\p{L}\p{N}])|${NO_DATE}|in\s+press|forthcoming)`;
// A year, maybe with a range, and several of them.
const ONE_YEAR = yearForm('(?:1[5-9]|20)', String.raw`(?:\s*[-–—]\s*(?:\d{4}|\d\d))?`);
const PART_YEARS = String.raw`${ONE_YEAR}(?:,\s*${ONE_YEAR})*`;

// Words that are a remark or a locator only where they end their part:
// `this volume was a record` is prose.
const ENDS_PART = String.raw`(?=\s*(?:[,;)]|$))`;

// What only a citation puts after its year: a locator with its value, a page
// list to the end of the part, or a remark about the work. A part of a work
// spelled as an ordinary word after a place and a year (`book 3`, `part 2`,
// `volume 2`) is not one.
const PART_LOCATOR = String.raw`(?:(?:(?:[Pp]p?|[Pp]aras?|[Cc]haps?|[Cc]h|[Ss]ecs?|[Ss]ect|[Ff]igs?|[Tt]ab|[Aa]pp|[Ee]qs?|[Vv]ols?|[Ff]ols?|[Cc]ols?|[Nn]os?|[Pp]ts?|[Bb]ks?|vv?|ll?|nn?)\.|(?:[Pp]ages?|[Pp]aragraphs?|[Ff]olios?|[Cc]hapters?|[Ss]ections?|[Ff]igures?|[Tt]ables?|[Aa]ppendix|[Ee]quations?|[Nn]otes?|[Tt]heorem|[Ll]emma|[Bb]ox|[Pp]anel|[Ll]ines?|[Ss]tud(?:y|ies)|[Ee]xperiments?|[Ff]ootnotes?|[Ss]upplement(?:ary|al) (?:[Tt]able|[Ff]igure|[Mm]aterial)s?)(?!\p{L})|§§?|¶)\s*(?=[\p{Lu}\d(]|[ivxl]+(?!\p{L}))|[Ss]upplement(?:ary|al) [Mm]aterials?${ENDS_PART})`;
const PART_PAGES = String.raw`\d{1,4}(?:ff?\.?)?(?:\s*[-–—]\s*\d{1,4}(?:ff?\.?)?)?(?=\s*(?:,|$))`;
// Words about the quotation, not about the work.
const QUOTATION_REMARK = String.raw`(?:emphasis (?:added|in (?:the )?original|mine)|italics (?:added|in (?:the )?original|mine)|my (?:translation|emphasis|italics)|translation mine)`;
const PART_REMARK = String.raw`(?:for (?:a |an |further |more )?(?:reviews?|overview|discussion|details|meta-analysis)(?!\p{L})|among others|${QUOTATION_REMARK}|see also|as (?:cited|quoted) in|(?:cited|quoted) in|personal communication|this volume${ENDS_PART})`;
const PART_END = String.raw`(?=$|\s*[,:]\s*(?:${PART_LOCATOR}|${PART_PAGES}|${PART_REMARK})|\s+${PART_LOCATOR}|\s+as (?:cited|quoted) in )`;

// The words a part may open with before its first name. `after` and
// `following` are none: a date follows them as often (`after Waterloo, 1815`).
const PART_LEAD = String.raw`(?:see(?:,? for (?:example|instance)| also| especially| esp\.)?|but see|citing|according to|cf\.|compare|contra|also|e\.g\.|i\.e\.|especially|esp\.|(?:as )?(?:cited|quoted|reviewed) (?:in|by)|as (?:reported|discussed|summari[sz]ed|noted|shown|argued|described) (?:in|by)|(?:adapted|modified|reproduced|redrawn) from|for (?:a |an )?(?:recent |full )?(?:reviews?|overview|discussion|meta-analysis|survey)(?: of)?|reviews? (?:in|by)|qtd\. in)`;
const PART_LEADS = new RegExp(String.raw`^(?:${PART_LEAD}(?!\p{L})[ ,:]*)*`, 'iu');
// A lead further in, after a comma or a dash, which starts the names again.
const LATER_LEAD = /(?:,|—|–| -)\s*(?=(?:see|but see|citing|cf\.|as (?:cited|quoted) in|(?:cited|quoted|reviewed) in)(?!\p{L}))/giu;

// What a numeric marker holds, each run of white space one space: after its
// leads, numbers from 1 to 999, each maybe lettered as one of a group's
// entries (`1a`, `1a-c`; the letters stop at `c`, since `3d` and `12 h` are
// ordinary) and maybe with locators, joined as a list or a range, then maybe
// a remark. A number with a unit, a decimal or a word after it is none. A
// locator's value stops before what joins the next number, so a list is read
// one way only: an unspaced `&` too, where whole numbers follow it to such a
// join or the end, and otherwise it is the value's own.
const NUMBER_LEADS = new RegExp(String.raw`^(?:(?:${PART_LEAD}|(?:see )?refs?\.?)(?!\p{L})[ ,:]*){0,3}`, 'iu');
const ENTRY_LETTER = String.raw`[a-c](?![\p{L}\p{N}])`;
const MARKER_NUMBER = String.raw`[1-9]\d{0,2}(?![\p{N}])(?:${ENTRY_LETTER}(?: ?[-–—,] ?${ENTRY_LETTER}){0,3})?`;
const NUMBER_ENDS = String.raw`(?=$| ?[;,&]| ?[-–—] ?\d| and )`;
// Whole numbers joined by `&` alone, up to where the list surely goes on.
const JOINED_BY_AMPERSAND = String.raw`(?: ?& ?(?:(?:see also|see|cf\.) )?${MARKER_NUMBER})+(?=$| ?[;,]| ?[-–—] ?\d| and )`;
const MARKER_LOCATOR = String.raw`(?: ?, ?${PART_LOCATOR}(?:(?! and | & |[-–—] ?\d|${JOINED_BY_AMPERSAND})[^;,]){1,30}${NUMBER_ENDS})`;
const MARKER_ITEM = String.raw`${MARKER_NUMBER}${MARKER_LOCATOR}{0,4}`;
const MARKER_JOIN = String.raw` ?(?:[,;] ?(?:and |& )?|[-–—&] ?|and ?)(?:(?:see also|see|cf\.) )?`;
const MARKER_REMARK = String.raw`(?:,? ?(?:and )?(?:the )?references? (?:cited )?therein| for (?:a |an )?(?:[a-z]+ )?(?:reviews?|overview|details|discussion))`;
const NUMBER_LIST = new RegExp(String.raw`^${MARKER_ITEM}(?:${MARKER_JOIN}${MARKER_ITEM})*${MARKER_REMARK}?$`, 'u');

/** Whether `bracket`, a `[...]` as typed, holds a numeric marker. */
function isNumberList(bracket: string): boolean {
  const inner = bracket.slice(1, -1);
  // Every marker holds a digit, and no blank line.
  if (!/[1-9]/.test(inner) || /\n[ \t]*\r?\n/.test(inner)) return false;
  return NUMBER_LIST.test(inner.replace(/\s+/g, ' ').trim().replace(NUMBER_LEADS, ''));
}

// A body that signs its own work: words with one that says it is a body.
const BODY_WORD = String.raw`\p{Lu}[\p{L}\p{M}'’.-]{0,60}`;
const BODY_PART = new RegExp(
  String.raw`^(?:[Tt]he )?(?<body>${BODY_WORD}(?:(?: (?:of|for|the|on|and|&|in)){0,3} ${BODY_WORD}){1,9})(?: ?(?:\[\p{Lu}{2,12}\]|\(\p{Lu}{2,12}\)))?(?:,\s*|\s+)${yearForm('(?:19|20)')}${PART_END}`,
  'u',
);
// An event, a text or a place that a year dates, which a body's word may stand in.
const NO_BODY = /(?<!\p{L})(?:Treaty|Act|War|Battle|Conference|Congress|Summit|Agreement|Accord|Convention|Declaration|Charter|Protocol|Revolution|Prize|Award|Games|Olympics|Cup|Law|Massacre|Crisis|Election|League|Founding|Trade Cent(?:er|re)|Shopping Cent(?:er|re)|(?:West|East|Left|South) Bank|Great Society|Vatican Council|Electoral College|Post Office|Control Panel)(?!\p{L})/u;
// A body named by its last word (`World Bank`) or by one before what it is
// for (`Department of Health`); `Council of Trent` is named by neither.
const BODY_LAST = /(?:^United Nations(?!\p{L})| (?:Council|Organi[sz]ation|Association|Society|Institute|Institution|Foundation|Agency|Commission|Committee|Bureau|Department|Ministry|Office|Bank|Cent(?:er|re)|University|College|Academy|Consortium|Laborator(?:y|ies)|Observatory|Panel|Fund|Trust|Corporation|Collaboration|Coalition|International|Board|Health Service|Drug Administration)$)/u;
const BODY_FOR = /(?<!\p{L})(?:Department|Ministry|Office|Bureau|Institutes?|Institution|Cent(?:er|re)s?|Academy|Society|Association|Organi[sz]ation|University|College|Bank|Committee|Commission|Foundation|Agency|Panel|Fund|(?<=\p{L} )(?:Council|Board)) (?:of|for|on) /u;

/** What makes a part a citation: from its start (`work`, `authorPage`) or further in (`within`). */
interface PartPatterns {
  work: RegExp;
  /**
   * Further in: names with `et al.` or `&`, or a year with a page after it.
   * Not `&` after a small word (`a subsidiary of Procter & Gamble, 2005`),
   * which a firm's name takes as often as an author's.
   */
  within: RegExp;
  authorPage: RegExp;
}

// A first word before a number that names no one: a part of a text, a thing
// that is numbered, a book of the Bible that no one is named after, a word
// that measures.
const NO_AUTHOR = new RegExp(String.raw`^(?:${[
  'Table', 'Figure', 'Fig', 'Chapter', 'Ch', 'Section', 'Sec', 'Step', 'Part', 'Vol', 'Volume', 'Phase', 'Study', 'Group',
  'Appendix', 'Annex', 'Equation', 'Eq', 'Box', 'Panel', 'Line', 'Page', 'Item', 'Question', 'Model', 'Experiment', 'Sample',
  'Cohort', 'Wave', 'Grade', 'Level', 'Type', 'Class', 'Stage', 'Unit', 'Room', 'Apartment', 'Apt', 'Suite', 'Port', 'Gate', 'Goal', 'Target', 'Objective', 'Task', 'Day', 'Week', 'Month', 'Season', 'Episode',
  'Book', 'Scene', 'Canto', 'Stanza', 'Verse', 'Sonnet', 'Article', 'Art', 'Rule', 'Case', 'Theorem', 'Lemma', 'Definition',
  'Proposition', 'Corollary', 'Example', 'Exhibit', 'Scheme', 'Algorithm', 'Listing', 'Plate', 'Poster', 'Gallery', 'Track',
  'Map', 'Chart', 'Graph', 'Column', 'Row', 'Option', 'Scenario', 'Condition', 'Session', 'Round', 'Iteration', 'Build',
  'Windows', 'Android', 'Python', 'Java', 'Apollo', 'Boeing', 'Covid', 'Route', 'Highway', 'Interstate', 'Clause',
  'Paragraph', 'Axis', 'Cluster', 'Factor', 'Component', 'Block', 'Site', 'Subject', 'Participant', 'Patient', 'Respondent',
  'Category', 'Tier', 'Zone', 'District', 'Ward', 'Area', 'Number', 'Sector', 'Terminal', 'Title', 'Schedule',
  'Amendment', 'Psalm', 'Genesis', 'Exodus', 'Leviticus', 'Deuteronomy', 'Proverbs', 'Isaiah', 'Jeremiah', 'Ezekiel',
  'Romans', 'Corinthians', 'Galatians', 'Ephesians', 'Revelation', 'Top', 'Only', 'About', 'Over', 'Under',
  'Approximately', 'Nearly', 'Some', 'Total', 'Mean', 'Median', 'Range', 'Age', 'Aged', 'Score', 'Max', 'Min', 'Almost',
  'Roughly', 'Around', 'Another', 'Just', 'Exactly', 'Each', 'All', 'Both', 'Every', 'Per',
  // Who or what an excerpt quoted before the bracket comes from.
  'Interview', 'Interviewee', 'Informant', 'Int', 'Resp', 'Response', 'Teacher', 'Student', 'Pupil', 'Lecturer', 'Instructor',
  'Nurse', 'Doctor', 'Physician', 'Clinician', 'Therapist', 'Parent', 'Mother', 'Father', 'Carer', 'Caregiver', 'Child',
  'Adult', 'Boy', 'Girl', 'Woman', 'Women', 'Man', 'Men', 'Male', 'Female', 'Family', 'Household', 'Manager', 'Director',
  'Supervisor', 'Leader', 'Employee', 'Worker', 'Staff', 'Officer', 'Volunteer', 'Resident', 'Client', 'User', 'Speaker',
  'Theme', 'Hypothesis', 'Reviewer', 'Expert', 'Rater', 'Coder', 'Time', 'Company', 'Firm', 'Hospital', 'Clinic',
  'Village', 'Region', 'Trial', 'Version', 'Draft', 'Professor', 'Engineer',
  'Witness', 'School', 'Team', 'Survey', 'Questionnaire', 'Transcript', 'Document', 'Letter', 'Memo', 'Email', 'Diary',
  'Note', 'Fieldnote', 'Footnote', 'Endnote', 'Comment', 'Post', 'Excerpt', 'Extract', 'Quote', 'Source', 'Entry', 'Observation',
  // Roles of a quoted speaker or informant. Those that are common surnames
  // (Judge, Farmer, Baker) are left to be read as names.
  'Midwife', 'Midwives', 'Researcher', 'Member', 'Founder', 'Principal', 'Tutor', 'Learner', 'Trainee', 'Facilitator',
  'Moderator', 'Practitioner', 'Administrator', 'Coordinator', 'Consultant', 'Pharmacist', 'Surgeon', 'Dentist',
  'Psychologist', 'Counsellor', 'Counselor', 'Paramedic', 'Assistant', 'Owner', 'Colleague', 'Customer', 'Survivor',
  'Veteran', 'Activist', 'Journalist', 'Editor', 'Author', 'Lawyer', 'Attorney', 'Policymaker', 'Official',
  'Headteacher', 'Interviewer', 'Narrator', 'Attendee', 'Applicant', 'Tenant', 'Farmworker',
].join('|')})s?(?![\p{L}\p{N}])`, 'u');

/** The part reader's patterns, compiled with the rest (typedCitationPatterns). */
function partPatterns(): PartPatterns {
  const pageName = String.raw`(?:${PART_INITIALS}\s*)?(?:(?:Van|Von)\s+)?${SURNAME_PROSE}`;
  const pages = String.raw`\d{1,4}(?:ff?\.?|n\d{0,3})?(?:\s*[-–—]\s*\d{1,4}(?:ff?\.?)?)?`;
  return {
    work: new RegExp(String.raw`^(?:${PEOPLE}(?:,\s*|\s+)${PART_YEARS}${PART_END}|${PEOPLE},\s*personal communication(?!\p{L}))`, 'u'),
    within: new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${PERSON},?\s+et\s+al\.?,?\s*${PART_YEARS}|(?<!(?<!\p{L})(?:of|with|by|at|from|for|and|the|to|between)\s)${PERSON}\s*&\s*${PERSON},\s*${PART_YEARS}|${PERSON},\s*${ONE_YEAR},\s*pp?\.\s*\d)`, 'u'),
    authorPage: new RegExp(String.raw`^${pageName}(?:(?:,\s*|,?\s+(?:and|&)\s+)${pageName}){0,3}(?:,?\s+et\s+al\.?)?\s+${pages}(?:\s*,\s*${pages})*(?:\s*,\s*${PART_REMARK})?$`, 'u'),
  };
}

// What every form with a year holds, so a part without one is not read for them.
const PART_DATED = /(?:1[5-9]|20)\d\d|n\.\s?d|in\s+press|forthcoming|personal/u;

/** The kind of citation one `;` part of a bracket is, or null; `pages` where a name and a page alone count. */
function typedPart(part: string, pages: boolean, patterns: PartPatterns): 'author-year' | 'author-page' | null {
  // Every form names someone.
  const dated = PART_DATED.test(part);
  if (!(dated || (pages && /\d/u.test(part))) || !/\p{Lu}/u.test(part)) return null;
  const isWork = (from: string): boolean => {
    const names = from.replace(PART_LEADS, '');
    if (patterns.work.test(names)) return true;
    const body = BODY_PART.exec(names)?.groups!['body'];
    return body !== undefined && !NO_BODY.test(body) && (BODY_LAST.test(body) || BODY_FOR.test(body));
  };
  const whole = part.trim();
  if (dated) {
    if (isWork(whole) || patterns.within.test(whole)) return 'author-year';
    for (const m of whole.matchAll(LATER_LEAD)) if (isWork(whole.slice(m.index + m[0].length))) return 'author-year';
  }
  if (!pages) return null;
  const names = whole.replace(PART_LEADS, '');
  return !NO_AUTHOR.test(names) && patterns.authorPage.test(names) ? 'author-page' : null;
}

// `et al.` in emphasis. The marks are bounded: an unbounded run of them before
// `et` is read again from every place in it.
const EMPHASISED_ET_AL = /(?<![\p{L}\p{N}])[*_]{0,3}et(\s+)al[*_]{0,3}(\.?)[*_]{0,3}/gu;

/** `part` as the reader of a part takes it: `et al.` with no emphasis, each run of white space one space. */
const plainPart = (part: string): string => part.replace(EMPHASISED_ET_AL, 'et al$2').replace(/\s+/g, ' ');

// Words in emphasis inside a bracket. Pandoc prints them bare, so a name or a
// locator set so is read as it prints; where one run of emphasis holds every
// letter of a bracket beside a year it is a title (`*Hamlet*, 1603`), as
// Pandoc's reading takes it.
const EMPHASIS = /(?<![\p{L}\p{N}])([*_]{1,3})(?=[^\s*_])([^*_]{1,200})(?<=\S)\1(?![\p{L}\p{N}])/gu;

// What may stand between a closing quotation mark and the bracket that cites
// it: a stop, emphasis, a footnote's mark or `[sic]`, and one line break.
const AFTER_QUOTE = String.raw`[*_]{0,3}[.,;:]?[*_]{0,3}(?:[ \t]*(?:\[\^[^\]\n]{1,40}\]|\[sic\])[.,;:]?)?[ \t]*(?:\r?\n[ \t]*)?[*_]{0,3}$`;
// A closing quotation mark right before a bracket: any mark the readers close
// a quotation with (QUOTE_MARKS), typed as itself or, once decoded, as a
// character reference. An apostrophe after an `s` is a possessive (`the
// students' (Grade 5) work`) unless a single mark opened a quotation that
// nothing has closed since. A `‘`, a `«` or a single guillemet closes only
// where the mark it answers opened before it in the paragraph, since each
// more often opens a quotation, or points the way in a menu path.
const QUOTE_BEFORE = new RegExp(String.raw`(?:["”“»」』〞〟＂]|(?<![sS])['’])${AFTER_QUOTE}`, 'u');
const QUOTE_AFTER_S = new RegExp(String.raw`(?<=[sS])['’]${AFTER_QUOTE}`, 'u');
const PAIRED_BEFORE = new RegExp(String.raw`[‘«‹›]${AFTER_QUOTE}`, 'u');
const ANSWERS: Readonly<Record<string, RegExp>> = { '‘': /‚(?=\S)/u, '«': /»(?=\S)/u, '‹': /›(?=\S)/u, '›': /‹/u };
const OPEN_SINGLE_QUOTE = /(?<![\p{L}\p{N}])(?:[‘'‚]|’(?!(?:em|tis|twas|til|cause|n|round)(?!\p{L})))(?=\p{L})(?:[^‘'’\n]|(?<=\p{L})['’](?=\p{L})|\n(?![ \t]*\r?\n))*$/u;
// The furthest back the mark that opened a quotation is looked for.
const OPENER_REACH = 600;

/** Whether a quotation closes right before `at`. */
function quoteCloses(text: string, at: number): boolean {
  const from = Math.max(0, at - 64);
  const near = decodeEntities(text.slice(from, at));
  if (QUOTE_BEFORE.test(near)) return true;
  // What stands before the mark at `i` in `near`, back to the last blank line.
  const before = (i: number): string => {
    const typed = decodeEntities(text.slice(Math.max(0, from - OPENER_REACH), from)) + near.slice(0, i);
    return typed.split(/\n[ \t]*\r?\n/).at(-1)!;
  };
  const paired = PAIRED_BEFORE.exec(near);
  if (paired !== null) return ANSWERS[paired[0][0]!]!.test(before(paired.index));
  const single = QUOTE_AFTER_S.exec(near);
  return single !== null && OPEN_SINGLE_QUOTE.test(before(single.index));
}

/** The brackets of `text` in which some part is a citation, each given to `add` as `r` reads it; `rowed` says where a row already stands. */
function typedBrackets(
  text: string,
  r: TypedReading,
  patterns: PartPatterns,
  rowed: (start: number, end: number) => boolean,
  add: (kind: RawCitationKind, start: number, raw: string, opts?: { bare?: boolean; namesWork?: boolean }) => void,
): void {
  for (const m of TYPED_BRACKETS.flatMap((re) => [...text.matchAll(re)])) {
    const inner = m[0].slice(1, -1);
    // Every form names someone, and holds a digit but `personal communication`
    // and a work with no year yet; a character reference may spell either.
    if (!(inner.includes('&') || (/\p{Lu}/u.test(inner) && /\d|personal|n\.\s?d|in\s+press|forthcoming/u.test(inner)))) continue;
    if (/\n[ \t]*\r?\n/.test(inner)) continue;
    // A citation's own text is read between its keys (bareWorks).
    if (r.inCitation(m.index)) continue;
    const cluster = inner.includes('@');
    // A row the patterns above gave the bracket, or a part of it, stands.
    if (!cluster && rowed(m.index, m.index + m[0].length)) continue;
    // The work a bracket cites is read with its asides left out (`2020 (Table 3)`);
    // a name and a page alone are not read across one.
    const bare = inner.replace(INNER_ASIDE, '');
    const pages = m[0].startsWith('(') && bare === inner && (r.style === 'mla' || quoteCloses(text, m.index));
    // A bracket with a key in it (`(see [@a]; Smith, 2019)`) cannot be one
    // row, as a key's own text is taken: each typed part of it is a row.
    if (cluster) {
      if (m[0].startsWith('[')) continue;
      let at = m.index + 1;
      for (const part of inner.split(';')) {
        const typed = part.trim();
        const kind = typed.includes('@') ? null : typedPart(plainPart(typed.replace(EMPHASIS, '$2')), pages, patterns);
        if (kind !== null) add(kind, at + part.indexOf(typed), typed, { bare: true, namesWork: true });
        at += part.length + 1;
      }
      continue;
    }
    const printed = r.escapes && /[\\&]|--/.test(bare) ? printedGap(bare).read : bare;
    // Asked only of a part with a year, and once.
    let title: boolean | undefined;
    const isTitle = (): boolean =>
      title ??= [...printed.matchAll(EMPHASIS)].some((span) => !/\p{L}/u.test(printed.replace(span[0], '')));
    for (const part of plainPart(printed.replace(EMPHASIS, '$2')).split(';')) {
      const kind = typedPart(part, pages, patterns);
      if (kind === null || (kind === 'author-year' && isTitle())) continue;
      add(kind, m.index, m[0]);
      break;
    }
  }
}

// What the parenthesis after a name in running text holds for one work: its
// years, maybe with a first printing's or letters (`1900/1953`, `2020a, b`),
// a page, and a locator or a remark as a bracket's part takes them. Single
// years only: a range there is far more often a lifespan or a period
// (`Darwin (1809–1882)`, `Weimar Republic (1919–1933)`) than a citation.
const NARRATIVE_YEAR = yearForm('(?:1[5-9]|20)');
const NARRATIVE_WORK = String.raw`${NARRATIVE_YEAR}(?:,\s*${NARRATIVE_YEAR})*${PAGES}(?:\s*,\s*(?:${PART_LOCATOR}|${PART_REMARK})[^();]{0,60})?`;

// Two years on end with a slash are a season or a school year (`2019/2020`),
// not a work and its first printing.
function notTwoSeasons(text: string, start: number, end: number): boolean {
  return [...text.slice(start, end).matchAll(/(\d{4})\s*\/\s*(\d{4})/g)].every((m) => Number(m[2]) - Number(m[1]) > 1);
}

const raisedAccept: NonNullable<RawPattern['accept']> = (text, start, end, r) =>
  (r.inTable(start) ? aloneInCell(text, start, end) : undefined) ?? raisedAsMarker(text, start, text.slice(start, end));
// A caret or a tag the draft typed: in Pandoc's text it is one the draft escaped.
const typedMarkupAccept: NonNullable<RawPattern['accept']> = (text, start, end, r) => r.escapes && raisedAccept(text, start, end, r);

function typedCitationPatterns(): TypedPatterns {
  return typedPatterns ??= {
    part: partPatterns(),
    raw: [
      // An identifier's own host, with its scheme or without (`doi.org/10.1234/x`).
      { kind: 'doi', re: new RegExp(String.raw`${ADDRESS_START}(?:www\.|dx\.)?doi\.org\/\S+`, 'giu') },
      { kind: 'arxiv', re: new RegExp(String.raw`${ADDRESS_START}(?:www\.|export\.)?arxiv\.org\/{1,8}(?:abs|pdf|html)\/\S+`, 'giu') },
      { kind: 'pmid', re: new RegExp(String.raw`${ADDRESS_START}(?:www\.)?(?:pubmed\.ncbi\.nlm\.nih\.gov|ncbi\.nlm\.nih\.gov\/{1,8}(?:pubmed|pmc\/{1,8}articles))\/\S+`, 'giu') },
      // A DOI in the path of any other address: a publisher's own page.
      { kind: 'doi', re: new RegExp(ADDRESS_WITH_DOI, 'giu') },
      { kind: 'doi', re: new RegExp(String.raw`\bdoi:\s*${DOI_BODY}`, 'giu') },
      { kind: 'doi', re: BARE_DOI, mathlike: true },
      { kind: 'arxiv', re: /\barxiv:\s*(?:\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[a-z]{2})?\/\d{7}(?:v\d+)?)/giu },
      { kind: 'pmid', re: /\bPMID:?\s*\d{1,9}\b/giu },
      { kind: 'pmid', re: /\b(?:PMCID:?\s*)?PMC\d{4,9}\b/giu },
      // A heading that may name something else is reported with its entries.
      { kind: 'reference', re: REFERENCE_HEADING, insideCitation: 'author-year', heading: true },
      { kind: 'reference', re: new RegExp(APA_ENTRY, 'gu'), insideCitation: 'author-year', accept: placeIsAuthor },
      { kind: 'reference', re: VANCOUVER_ENTRY, insideCitation: 'skip', mathlike: true },
      { kind: 'reference', re: VOLUME_ISSUE_PAGES, insideCitation: 'skip', mathlike: true, accept: volumeIssueInEntry },
      { kind: 'reference', re: VOLUME_PAGES, insideCitation: 'skip', mathlike: true, accept: inEntry },
      { kind: 'reference', re: new RegExp(CHICAGO_ENTRY, 'gu'), insideCitation: 'author-year' },
      { kind: 'author-year', re: new RegExp(String.raw`\(\s*${ONE_WORK}(?:\s*;\s*${ONE_WORK})*\s*\)`, 'gu') },
      // `[Smith, 2020]`, but not a link (`[Smith, 2020](url)`, `[...][ref]`, `[...]: url`).
      { kind: 'author-year', re: new RegExp(String.raw`\[\s*${ONE_WORK}(?:\s*;\s*${ONE_WORK})*\s*\]${NO_LINK_AFTER}`, 'gu') },
      { kind: 'author-year', re: new RegExp(String.raw`(?<![\p{L}\p{N}])(?=\p{L})${NOT_AFTER}${authors(SURNAME_PROSE, SOME_MORE_NAMES)}(?:['’]s)?\s+\(\s*${NARRATIVE_WORK}(?:\s*;\s*${NARRATIVE_WORK}){0,12}\s*\)`, 'gu'), accept: notTwoSeasons },
      // In a formula `\\` is a line break, so `\\cite` there names no command.
      { kind: 'latex', re: LATEX_CITATION, mathlike: true, accept: (text, start, _end, r) => !(text.startsWith('\\\\', start) && r.numericInMath(start)) },
      { kind: 'numeric', re: NUMERIC_MARKER, accept: (text, start, end) => isNumberList(text.slice(start, end)) },
      // Pandoc's printed text holds no caret or tag of a superscript it reads,
      // so one there is a character the draft escaped.
      { kind: 'numeric', re: CARET_MARKER, numberedStylesOnly: true, accept: typedMarkupAccept },
      { kind: 'numeric', re: TAG_MARKER, numberedStylesOnly: true, accept: typedMarkupAccept },
      { kind: 'numeric', re: RAISED_MARKER, numberedStylesOnly: true, accept: raisedAccept },
      { kind: 'numeric', re: PARENTHESISED_MARKER, numberedStylesOnly: true, accept: parenthesisedAsMarker },
    ],
    listEntry: new RegExp(String.raw`${LIST_MARKER}(?<authors>${ENTRY_AUTHORS})(?<rest>${ENTRY_TAIL})`, 'gmu'),
    authorUnit: new RegExp(String.raw`${NAME_FIRST}|${VANCOUVER_NAME}`, 'gu'),
    entryLine: new RegExp(String.raw`^(?:${ENTRY_BODY}|${AUTHOR_DATE_BODY}|${NOTE_BODY})`, 'u'),
    bareWork: new RegExp(BARE_WORK, 'gu'),
    placeAsAuthor: new RegExp(PLACE_AS_AUTHOR, 'u'),
    authorAndYear: new RegExp(String.raw`(?<![\p{L}\p{N}])${SURNAME_ANY},?[ \t]+(?:(?:\p{Lu}\.|&|and)[ \t]*)*\(?(?:1[5-9]\d\d|20\d\d)[a-z]?\)?`, 'u'),
  };
}

// Words a title holds in lower case.
const TITLE_SMALL_WORDS: ReadonlySet<string> = new Set([
  'a', 'an', 'and', 'the', 'of', 'in', 'on', 'for', 'to', 'at', 'by', 'with', 'from', 'or', '&',
  'de', 'des', 'du', 'la', 'le', 'les', 'der', 'die', 'das', 'und', 'für', 'von', 'van', 'y', 'e', 'di', 'del',
]);

// Words that open a sentence as adverbs or conjunctions (`However, vol. 2,
// p. 45 says ...`), not as a title; an adverb in -ly is one too, after a
// sentence's stop. After a name, a colon or in a bracket a word in -ly may
// be a title (`G. Ghost, Monthly`, `In: Quarterly`, `London: Monthly`).
const SENTENCE_OPENERS: ReadonlySet<string> = new Set([
  'however', 'moreover', 'furthermore', 'further', 'thus', 'hence', 'therefore', 'here', 'there', 'then', 'now',
  'also', 'indeed', 'again', 'still', 'yet', 'instead', 'meanwhile', 'nevertheless', 'nonetheless', 'otherwise',
  'likewise', 'besides', 'rather', 'elsewhere', 'earlier', 'later', 'next', 'first', 'second', 'third', 'last',
  'overall', 'conversely', 'alternatively', 'accordingly', 'consequently', 'but', 'and', 'or', 'so',
]);

/**
 * What a text opens after: a sentence's stop or a block's start, or a
 * colon, where a listed opener starts a sentence but a word in -ly may be
 * a title (`In: Quarterly`). Undefined where neither surely stands before it.
 */
type Opening = 'sentence' | 'colon' | undefined;

/**
 * Whether `segment` reads as a title or a name, not as a clause: each word
 * capitalised or a word a title holds in lower case, one at least
 * capitalised (`Phantom Letters`, `Journal of Things`, but not `Kant argues`,
 * nor a lone `However`, nor a lone `Specifically` that opens a sentence).
 */
function titleLike(segment: string, opens?: Opening): boolean {
  const words = segment.replace(/[*_"“”‘’]/g, ' ').split(/\s+/).filter(Boolean);
  if (opens && words.length === 1 && (SENTENCE_OPENERS.has(words[0]!.toLowerCase()) || (opens === 'sentence' && /ly$/i.test(words[0]!)))) return false;
  return words.some((w) => /^\p{Lu}/u.test(w)) && words.every((w) => /^\p{Lu}/u.test(w) || TITLE_SMALL_WORDS.has(w));
}

/**
 * Whether the volume and pages from `start` to `end` stand in an entry, not
 * in running prose (`Kant argues, vol. 2, p. 45, that ...`): on a list
 * item's line, after a quoted title on their line, with a year among them
 * or right after them, after a title or a name (`See Phantom Letters, vol.
 * 3, pp. 1-10`), or in a bracket of their own (`(vol. 3, pp. 1-10)`).
 */
function inEntry(md: string, start: number, end: number): boolean {
  const before = md.slice(md.lastIndexOf('\n', start - 1) + 1, start);
  if (LIST_ITEM_LINE.test(before) || QUOTED_TITLE.test(before) || YEAR_IN_LINE.test(md.slice(start, end)) || YEAR_AFTER_PAGES.test(md.slice(end))) return true;
  const lead = before.trimEnd();
  if (/[([]$/.test(lead)) return /^[ \t]*[,.;]?[ \t]*[)\]]/.test(md.slice(end));
  // The words between the punctuation before the volume and the boundary
  // before them: a comma, a semicolon, a colon, a bracket or a full stop.
  const m = /(^|[,;:([]|\.\s)([^,;:([]*)[,.]$/.exec(lead);
  const lineStart = start - before.length;
  return titleLike(m?.[2] ?? '', m?.[1] === ':' ? 'colon' : m?.[1] === '' ? sentenceOpensAt(md, lineStart) : undefined);
}

// What stands right before a place in a sentence that carries on (`held in`,
// a comma, a bracket), in the block of the place: spaces, and the one line
// break of a soft wrap. A blank line ends the block, so a heading or a line
// with no stop before it carries nothing on.
const SENTENCE_CARRIES_ON = /[\p{Ll},(][ \t*_"“‘']*(?:\r?\n[ \t*_"“‘']*)?$/u;

/**
 * Whether an APA entry's match from `start` to `end` is an entry and not a
 * place and its abbreviation before a year (`Washington, D.C. (2019)`). A
 * place read as one author, with no other author before the bracket, is an
 * entry only at the start of a sentence, and when the bracket is followed by
 * the entry's title (`Smith, D.C. (2019). A study.`): a place stands after a
 * word that carries on a sentence (`held in`, a comma) and is followed by
 * the rest of it (`(2019) agreed a plan`, `(2019).` and the end). A block
 * that opens with it (after a heading, a label or a line with no stop, and a
 * blank line) carries no sentence on to it. What stands before and after is
 * the same text in the draft and in Pandoc's prose, whichever block the place
 * stands in.
 */
function placeIsAuthor(md: string, start: number, end: number): boolean {
  if (!typedCitationPatterns().placeAsAuthor.test(md.slice(start, end))) return true;
  return /^\.?[ \t]+[*_"“‘]*\p{Lu}/u.test(md.slice(end, end + 8)) && !SENTENCE_CARRIES_ON.test(md.slice(Math.max(0, start - 16), start));
}

// What follows a range of pages that is no part of an entry: a percent sign,
// a month, or a unit or a count's noun (`5-15 mg`, `21-80 years`, `1-10 per
// cent`, `2-40 ng/ml`). An entry's pages end its line, or a stop, a bracket, a year, or a
// word that carries on a sentence (`12(3), 45-67 shows`), so only the words
// that name what was counted stand for a statistic. The test that decides is
// the context before the volume (volumeIssueInEntry); this one keeps a
// statistic out even where a list marker or a title-like word precedes it.
const UNIT_WORDS: ReadonlySet<string> = new Set([
  'ng', 'pg', 'mol', 'nmol', 'iu', 'mg', 'g', 'kg', 'µg', 'ug', 'ml', 'l', 'dl', 'mm', 'cm', 'm', 'km', 'mmol', 'mmhg', 'bpm', 'kcal', 'hz', 'khz', 'ms',
  's', 'sec', 'secs', 'second', 'seconds', 'min', 'mins', 'minute', 'minutes', 'h', 'hr', 'hrs', 'hour', 'hours',
  'day', 'days', 'week', 'weeks', 'month', 'months', 'yr', 'yrs', 'year', 'years', 'old', 'percent', 'percentage',
  'point', 'points', 'pts', 'item', 'items', 'unit', 'units', 'time', 'times', 'case', 'cases', 'patient', 'patients',
  'participant', 'participants', 'subject', 'subjects', 'respondent', 'respondents', 'person', 'persons', 'people',
  'child', 'children', 'adult', 'adults', 'woman', 'women', 'man', 'men', 'student', 'students', 'event', 'events',
]);
const MONTH_WORDS: ReadonlySet<string> = new Set([...MONTHS, ...MONTH_ABBREVIATIONS].map((m) => m.toLowerCase()));

/** Whether `after`, what stands after a range, starts with a percent sign, `per cent`, a month, or a unit. */
function unitFollows(after: string): boolean {
  const m = /^[ \t]*(?:(%)|(\p{L}+))/u.exec(after);
  if (!m) return false;
  if (m[1] !== undefined || /^[ \t]*\p{Ll}{1,4}\/\p{L}/u.test(after)) return true;
  const word = m[2]!;
  if (/^\p{Lu}/u.test(word)) return MONTH_WORDS.has(word.toLowerCase());
  return UNIT_WORDS.has(word) || (word === 'per' && /^[ \t]*per[ \t]+cent\b/u.test(after));
}

// An emphasised or a quoted title that ends right before what follows it: `*Phantom Letters*, `.
const TITLE_BEFORE = new RegExp(String.raw`${titleForm('')}[ \t]*[,.;:]?[ \t]*$`, 'u');

// What introduces a source right before a volume: `See`, `as`, a marker or a
// bracket and `and` (`[2] and 12(3), 45-67`), a DOI or a link, or a typed
// locator (`vol. 2, pp. 4-5,`). A statistic's lead is a verb, a noun or a
// label (`was`, `grew`, `range:`, `Group A:`), and `and` after a word joins
// two measures (`54 (12), 21-80 in group A and 51 (11), 20-79`).
const SOURCE_LEAD = /(?<![\p{L}\p{N}])(?:see(?:[ \t]+also)?|as)[ \t]*[,:]?[ \t]*$|[\])][ \t,]*(?:and|or)[ \t]*$/iu;
const IDENTIFIER_BEFORE = new RegExp(String.raw`(?:\b10\.\d{4,9}\/\S+|${SCHEME}\S+|\bwww\.\S+)[ \t]*[,;]?[ \t]*$`, 'u');
const LOCATOR_BEFORE = /\b(?:vol|no|pp?)\.[ \t]*[\w–-]+[ \t]*[,;][ \t]*$/iu;

/**
 * Whether the words right before a volume are a title: a run of capitalised
 * words (`Ghost Monthly`, `See Phantom Letters`), the words a title holds in
 * lower case among them, ending where `before`, the text up to the volume,
 * ends. One capitalised word is a journal's name too (`Nature 12(3)`),
 * except as a label that opens the text before a year in brackets
 * (`Session 3 (2021), 10-12`): `yearIssue` says the volume has one.
 */
function afterTitleWords(before: string, yearIssue: boolean): boolean {
  // A label (`Group A:`, `Mean Age:`) names what a number measures.
  if (/[:;][ \t]*$/.test(before)) return false;
  const words = before.trimEnd().replace(/[,;]$/, '').split(/[ \t]+/).filter(Boolean);
  // A title never ends in a small word (`Group A and 51 (11), 20-79`).
  if (TITLE_SMALL_WORDS.has(words.at(-1) ?? '')) return false;
  let i = words.length;
  while (i > 0 && (/^[*_"“'‘([]*\p{Lu}/u.test(words[i - 1]!) || TITLE_SMALL_WORDS.has(words[i - 1]!))) i -= 1;
  // A small word that opens the run belongs to the sentence, not to the title.
  const first = words.findIndex((w, k) => k >= i && !TITLE_SMALL_WORDS.has(w));
  return first !== -1 && (words.length - first > 1 || first > 0 || !yearIssue);
}

// How far before a volume its context is read.
const CONTEXT_CHARS = 300;
// What opens a block of its own: a list item's marker, an ATX heading.
const BLOCK_OPENER = new RegExp(String.raw`^[ \t>]*(?:#{1,6}[ \t]|(?:${BULLET_OR_NUMBER}|\[\d{1,3}\])[ \t])`);
// A line that no paragraph runs on from or into: blank, a heading, a rule, a fence or a table's row.
const PARAGRAPH_BREAK = /^[ \t>]*(?:$|#{1,6}[ \t]|[-*_=][ \t]*[-*_=][ \t]*[-*_=][-*_= \t]*$|```|~~~|\|)/;

/**
 * The text before a volume at `start`: its own line and, when the line
 * wraps, the lines of its paragraph before it (a block quote's marks off, a
 * list item's marker off and said, `item`), up to CONTEXT_CHARS, on one
 * line. In a table Pandoc prints each cell as a line of its own, so the
 * context is the cell: what a pipe, a tab or a gap of spaces ends is no
 * title of this volume (`Mean Age    54 (12), 21-80`).
 */
function contextBefore(md: string, start: number, inTable: boolean): { text: string; item: boolean } {
  // The line that ends at `at`, cut to its last CONTEXT_CHARS: where it starts, and whether that is its start.
  const lineEndingAt = (at: number): { from: number; whole: boolean } => {
    const windowStart = Math.max(0, at - CONTEXT_CHARS);
    const nl = md.slice(windowStart, at).lastIndexOf('\n');
    return nl >= 0 ? { from: windowStart + nl + 1, whole: true } : { from: windowStart, whole: windowStart === 0 };
  };
  let { from, whole } = lineEndingAt(start);
  let text = md.slice(from, start);
  if (inTable) return { text: text.split(/\||\t| {2,}/).pop()!, item: false };
  while (whole && from > 0 && text.length < CONTEXT_CHARS && !BLOCK_OPENER.test(md.slice(from, from + 12))) {
    const previous = lineEndingAt(from - 1);
    const line = md.slice(previous.from, from - 1);
    if (PARAGRAPH_BREAK.test(line)) break;
    text = `${line.replace(/^[ \t>]*/, '')} ${text.replace(/^[ \t>]*/, '')}`;
    ({ from, whole } = previous);
  }
  text = text.replace(/^[ \t>]*/, '');
  const marker = whole ? LIST_ITEM_LINE.exec(text) : null;
  return { text: marker ? text.slice(marker[0].length) : text, item: marker !== null };
}

/**
 * Whether the volume, issue and pages from `start` to `end` stand in an
 * entry, not in a statistic (`mean (SD), range: 34 (8), 21-60 years`): in a
 * list item with a sentence before it, after a title in emphasis or in
 * quotes, after the title-like words of a journal (`Ghost Monthly 12(3)`),
 * after an author and year, or after what introduces a source (SOURCE_LEAD,
 * a DOI, a typed locator). Never before a unit, a month or a percent sign.
 * Text Pandoc prints as typed that the draft read as part of a formula is
 * typed text, whatever stands before it. A statistic in a table's cell has
 * none of that context in its own cell, so a table needs no rule of its own,
 * and a one-column table that Pandoc prints around a formula the grammar
 * misread still holds a typed entry.
 */
function volumeIssueInEntry(md: string, start: number, end: number, r: TypedReading): boolean {
  if (r.volumeInMath(start, end)) return true;
  if (unitFollows(md.slice(end, end + 40))) return false;
  const { text: before, item } = contextBefore(md, start, r.inTable(start));
  // A list item whose text has ended a sentence before the volume (`Authors.
  // Title. journal 12(3), 45-67`) is an entry; a bullet that names a measure
  // and its value (`- Age, mean (SD), range: 34 (8), 21-60`) is none.
  const itemWithSentence = item && /[.?!]["”’*_)]*[ \t]/.test(before);
  const yearIssue = /^\d{1,4}\s*\(\s*(?:1[5-9]\d\d|20\d\d)\s*\)/.test(md.slice(start, end));
  return (
    itemWithSentence || TITLE_BEFORE.test(before) || afterTitleWords(before, yearIssue) || typedCitationPatterns().authorAndYear.test(before) ||
    SOURCE_LEAD.test(before) || IDENTIFIER_BEFORE.test(before) || LOCATOR_BEFORE.test(before)
  );
}

// The year of an entry that stands right after its authors: `Doe J. (2020).`, `Doe, J. 2020.`
const YEAR_AFTER_AUTHORS = /^\.?[ \t]*\(?(?:(?:1[5-9]\d\d|20\d\d)[a-z]?|n\.[ \t]?d\.)\)?[.,]/u;
// What marks the segment that holds a year as a publication's own: a volume,
// an issue or pages (a range of years is none), `pp.`, a DOI or a link, or
// `Place: Publisher`.
const PUBLICATION_MARK = new RegExp([
  String.raw`\b(?:vol|no|pp?)\.[ \t]*\d`,
  String.raw`(?<![\p{L}\p{N}])(?!(?:1[5-9]|20)\d\d\b)\d{1,4}[ \t]*\([ \t]*[\w-]{1,8}[ \t]*\)`,
  String.raw`(?<![\p{L}\p{N}/])(?!(?:1[5-9]|20)\d\d[ \t]*[-–—][ \t]*(?:\d{4}|\d\d)\b)[A-Za-z]?\d{1,5}[ \t]*[-–—][ \t]*[A-Za-z]?\d{1,5}(?![\p{L}\p{N}])`,
  String.raw`\b10\.\d{4,9}\/\S+`,
  String.raw`${SCHEME}|\bwww\.`,
  String.raw`\p{Lu}[\p{L}.'’-]*(?:[ \t]+\p{Lu}[\p{L}.'’-]*)*[ \t]*:[ \t]*\p{Lu}`,
].join('|'), 'u');
// The segments of an entry: each ends in a stop, maybe inside closing marks.
const SEGMENT_BREAK = /(?<=[.?!]["”’*_]*)[ \t]+/u;

// A part of a publication's tail that names the kind of work it is (`PhD
// diss.`, `Technical report`, `Working paper`, `arXiv preprint`, `2nd ed.`):
// a kind of work, with at most two words before it, each of them one that
// qualifies a work. The set is closed on purpose: `The final report`, `See
// the report`, `A working paper` and `Second edition` are the words of a
// sentence of prose, which a list item may hold before a year.
const KIND_OF_WORK = /^((?:\S+[ \t]+){0,2}?)(thesis|dissertation|diss\.|report|working[ \t]+paper|discussion[ \t]+paper|preprint|manuscript|eds?\.|edition)$/iu;
const KIND_QUALIFIERS: ReadonlySet<string> = new Set([
  'phd', 'ph.d.', 'dphil', 'msc', 'mphil', 'ma', 'mba', 'bsc', 'ba', "master's", 'master', 'masters', "bachelor's", 'bachelor', 'bachelors',
  'doctoral', 'honours', 'honors', 'undergraduate', 'graduate', 'technical', 'unpublished', 'arxiv', 'biorxiv', 'medrxiv',
]);

/**
 * Whether `part`, one of the comma-separated parts of a publication's tail,
 * is a kind of work: `thesis`, `dissertation`, `diss.`, `report`, `working
 * paper`, `discussion paper`, `preprint`, `manuscript`, `ed.`, `eds.` or
 * `edition`, after at most two words of a closed set (`PhD`, `Master's`,
 * `Doctoral`, `Technical`, `Unpublished`, `arXiv`, an ordinal such as `2nd`,
 * the name of a series in capitals such as `NBER`).
 */
function kindOfWork(part: string): boolean {
  const m = KIND_OF_WORK.exec(part);
  if (m === null) return false;
  return m[1]!.split(/[ \t]+/).filter(Boolean).every((word) =>
    KIND_QUALIFIERS.has(word.toLowerCase().replaceAll('’', "'")) || /^\d{1,2}(?:st|nd|rd|th)$/iu.test(word) || /^\p{Lu}{2,}$/u.test(word));
}

// What may follow a year that ends the segment of a publication's tail: a
// closing bracket, pages after a comma (a segment breaks after `pp.`), and
// the stop.
const AFTER_TAIL_YEAR = /^[)\]]?(?:[,;:][ \t]*(?:pp?\.[ \t]*)?(?:[A-Za-z]?\d[\d\-–—, ]*)?)?[.?!"”’*_)]*$/u;

/**
 * Whether a segment of `rest`, what a list item holds after its authors,
 * that holds a year is the tail of a publication: a mark of one
 * (PUBLICATION_MARK), or words before the year that read as a title or a
 * name (`Phantom Press, 2020`, `Nature, 2019`, and `Phantom Lett. 2021`,
 * where the year opens its segment and the segment before it is the
 * journal's), or, for the parts the comma sets apart, each a title or a name
 * or a kind of work (`PhD diss., University of Hull, 2021`, `Technical
 * report, MIT, 2020`, `Working paper, 2019`), where the year ends its segment
 * (kindOfWork). The year of a later sentence of prose is none.
 */
function publicationTail(rest: string): boolean {
  const segments = rest.replace(/^\./, '').trim().split(SEGMENT_BREAK);
  return segments.some((segment, k) => {
    const year = YEAR_IN_LINE.exec(segment);
    if (!year) return false;
    if (PUBLICATION_MARK.test(segment)) return true;
    const lead = segment.slice(0, year.index).trim().replace(/^[([]+/, '').replace(/[\s,;:([]+$/, '');
    if (lead === '') {
      // The year is a segment of its own, after a journal's name.
      const journal = (segments[k - 1] ?? '').replace(/[.?!*_"”’]+$/, '');
      return journal !== '' && titleLike(journal);
    }
    if (titleLike(lead)) return true;
    const parts = lead.split(/[ \t]*,[ \t]*/);
    const kinds = parts.map(kindOfWork);
    // A kind of work is a tail when the year ends its segment, as a tail's
    // year does (`Working paper, 2019.`); `A working paper, 2019, describes
    // it.` is a sentence.
    return parts.every((part, j) => kinds[j] || titleLike(part)) && (!kinds.includes(true) || AFTER_TAIL_YEAR.test(segment.slice(year.index + year[0].length).trim()));
  });
}

/**
 * Whether a list item outside a reference list's heading, read as its
 * `authors` and the `rest` after them (ENTRY_BODY), is an entry of one and not
 * prose that opens with a name and a full stop (`Group A. ...`, `Edward VI.
 * ...`) and holds a year in a later sentence. It needs evidence of a
 * bibliography: two authors or `et al.`, the year right after the authors, or
 * a year segment that is a publication's tail (publicationTail).
 */
function isReferenceItem(authorUnit: RegExp, authors: string, rest: string): boolean {
  return /\bet[ \t]+al\b/.test(authors) || [...authors.matchAll(authorUnit)].length >= 2 || YEAR_AFTER_AUTHORS.test(rest) || publicationTail(rest);
}

// An item of a list of sources that ends in a year or a range of years after
// a comma, with up to three words of its own: `, 1840-1855`, `, minutes 1851-1880.`
const SOURCE_TAIL = /,[ \t]*(?:\p{Ll}[\p{L}.]*[ \t]+){0,3}(?:1[5-9]\d\d|20\d\d)(?:[ \t]*[-–—][ \t]*(?:\d{4}|\d\d))?[a-z]?\.?[ \t]*$/u;

/**
 * Whether `item`, a list item under a heading that may name something else
 * (Sources, Citations), with its marker off and when no pattern read it as an
 * entry, is a source: it ends in a year or years after a comma (SOURCE_TAIL),
 * or its first words are a title or a name (`Parish Registers`).
 */
function isSourceItem(item: string): boolean {
  return SOURCE_TAIL.test(item) || titleLike(item.split(/[.:][ \t]|[ \t][-–—][ \t]/, 1)[0]!);
}

// The underline of a setext heading.
const SETEXT_UNDERLINE_LINE = /^ {0,3}(?:=+|-+)[ \t]*$/;

/**
 * Whether the line `i` of `rows`, which opens a block, is a heading that ends
 * the scope of a reference list's heading as an ATX heading does: a line with
 * an underline of its own (a setext heading), or a block of that one short
 * line of title-like words with no final stop, which is how Pandoc prints a
 * heading in bold (`**Findings**`) and how a draft writes it.
 */
function endsHeadingScope(rows: readonly MdLine[], i: number): boolean {
  const line = rows[i]!.text;
  if (LIST_ITEM_LINE.test(line)) return false;
  const next = rows[i + 1]?.text ?? '';
  if (SETEXT_UNDERLINE_LINE.test(next)) return true;
  if (next.trim() !== '') return false;
  const text = line.trim();
  return text.length <= 80 && text.split(/\s+/).length <= 10 && !/[.?!;,]["”’*_)]*$/u.test(text) && titleLike(text);
}

/**
 * Whether the block after the heading-like line `i` of `rows` (and its
 * underline, and the blank lines) opens with a line shaped like an entry: a
 * label in the middle of a list of sources (`Parish Registers of Hull`,
 * `**Secondary**`) has the list go on after it, where a heading has prose.
 */
function entryFollows(rows: readonly MdLine[], i: number): boolean {
  let j = i + 1;
  if (SETEXT_UNDERLINE_LINE.test(rows[j]?.text ?? '')) j += 1;
  while (j < rows.length && rows[j]!.text.trim() === '') j += 1;
  const text = rows[j]?.text.trim() ?? '';
  const item = LIST_ITEM_LINE.exec(text);
  return text !== '' && isEntryLine(item ? text.slice(item[0].length) : text);
}

// A capitalised word, an initial with its full stop, or joined initials
// (`G.H.`, `J.R.R.`, `J.-P.`).
const NAME_TOKEN = String.raw`(?:\p{Lu}\.(?:-?\p{Lu}\.)+|\p{Lu}[\p{L}'’-]*\.?)`;
// The space between a byline's names: a no-break or a narrow no-break space
// may keep initials together (`G.\u00a0H.`).
const NAME_SPACE = String.raw`[ \t\u00a0\u202f]`;
// The end of a byline, its closing marks taken off (sentenceOpensAt), where
// a full stop after a capitalised word ends a name, not a sentence: `et
// al.`, given names or initials after a comma (`Ghost, G.`, `Ghost, Gerald
// H.`, `Smith, J.R.R.`), or two capitalised words or more (`Gerald Ghost.`,
// `Smith J.`).
const BYLINE_END = new RegExp(
  String.raw`(?:\bet al\.|,${NAME_SPACE}*${NAME_TOKEN}(?:${NAME_SPACE}+${NAME_TOKEN})*|(?:^|[^\p{L}\p{N}.'’-])${NAME_TOKEN}(?:${NAME_SPACE}+${NAME_TOKEN})+)$`,
  'u',
);
// A date and the stop after it at the end of a line, its closing marks
// taken off: a year (`2020.`, `2020a.`, `the 1780s.`), `n.d.`, or a round or
// square bracket that holds a year, `n.d.` or `in press` (`(2020).`, `(2020,
// March 3).`, `(March 2020).`, `[2020].`). A square bracket that cites
// (`[@k, 2020].`) is a citation, not a date.
const YEAR = String.raw`(?<![\p{L}\p{N}])(?:1\d|20)\d{2}[a-z]?(?!\p{N})`;
// What stands for the date of a work that has none yet.
const UNDATED = String.raw`(?:n\.[ \t]?d\.|in press|forthcoming)`;
const DATED = String.raw`(?:${YEAR}|${UNDATED})`;
const DATE_END = new RegExp(
  String.raw`(?:${YEAR}[.!?]|(?<![\p{L}\p{N}])n\.[ \t]?d\.|(?:\([^()]*${DATED}[^()]*\)|\[[^[\]@]*${DATED}[^[\]@]*\])[.!?])$`,
  'u',
);
// A bracket that says only that a work has no date yet (`(in press).`,
// `[forthcoming].`, `(n.d.).`): an entry's, whatever word stands before it.
const UNDATED_END = new RegExp(String.raw`[([][ \t]*${UNDATED}[ \t]*[)\]][.!?]$`, 'u');
// An editor's mark, which stands where a name would before a date (`Ghost,
// G. (ed.) 2020.`).
const EDITOR_MARK = /^[([]eds?\.[)\]]$/iu;
// A month, and its day, before a year (`in March 1781.`).
const MONTH_BEFORE = new RegExp(String.raw`\b(?:${MONTHS.join('|')}|(?:${MONTH_ABBREVIATIONS.join('|')})\.)(?:[ \t]+\d{1,2},?)?[ \t]*$`);

/**
 * Whether a sentence surely opens at `at`, the start of a line, and after
 * what (Opening): the line opens a block, or the line before ends in a
 * colon, or ends a sentence with a stop after a word in lower case (`... is
 * old.`), a number (`Fig. 2.`), a closing bracket (`[@k].`, `(see above).`)
 * or a capitalised word (`by Kant.`). In an entry the stop may end something
 * else, so it does not count there:
 * - after a byline's names or `et al.` (`Ghost, G.`, `Smith, J.R.R.`);
 * - after a date that follows a stop, a comma, a name or a title word, the
 *   author-date shape (`Ghost, G. 2020.`, `Ghost GH (2020).`, `Phantom
 *   letters. 2020.`), where `in 1781.` and `in March 1781.` end a sentence;
 * - after a bracket of title words, as a publisher (`(Phantom Press).`), but
 *   not an acronym (`(CPR).`).
 */
function sentenceOpensAt(md: string, at: number): Opening {
  const eol = md.indexOf('\n', at);
  if (opensBlock(md, at, md.slice(at, eol === -1 ? md.length : eol))) return 'sentence';
  const prev = md.slice(md.lastIndexOf('\n', at - 2) + 1, at).trimEnd();
  // The line before without the quote marks or emphasis that close it.
  const bare = prev.replace(/["'”’*_]+$/u, '');
  if (bare.endsWith(':')) return 'colon';
  const date = DATE_END.exec(bare);
  if (date) {
    if (UNDATED_END.test(bare)) return undefined;
    const last = /\S*$/.exec(bare.slice(0, date.index).replace(MONTH_BEFORE, '').trimEnd())![0];
    return last === '' || last === 'al' || /[.,;:]$/.test(last) || /^\p{Lu}/u.test(last) || EDITOR_MARK.test(last) ? undefined : 'sentence';
  }
  const bracket = /(?:\(([^()]*)\)|\[([^[\]]*)\])[.!?]$/u.exec(bare);
  const inBracket = bracket?.[1] ?? bracket?.[2];
  if (inBracket !== undefined && titleLike(inBracket) && !/^\s*\p{Lu}+\s*$/u.test(inBracket)) return undefined;
  if (/[\p{N})\]][.!?]$/u.test(bare)) return 'sentence';
  if (/(?:^|[^\p{L}\p{N}])\p{Ll}[\p{L}\p{N}]*[.!?][)\]"'”’*_]*$/u.test(prev)) return /\bet al\.$/u.test(prev) ? undefined : 'sentence';
  return /\p{Lu}[\p{L}\p{N}'’-]*[.!?]$/u.test(bare) && !BYLINE_END.test(bare) ? 'sentence' : undefined;
}

/** Whether `text`, one line, is the heading of a reference list (`References`, `## Bibliography`, `Works Cited`). */
export function isReferenceHeading(text: string): boolean {
  const title = `# ${text.trim().replace(/^#{1,6}[ \t]+/, '')}`;
  return REFERENCE_HEADING_ONLY.test(title) || REFERENCE_HEADING_ONLY.test(withoutEmphasis(title).text);
}

/**
 * Whether the line `line` at `at` is a heading: an ATX `#` heading, or a line
 * of its own after a blank line (or at the start), not a word that a wrapped
 * paragraph happens to put alone on a line.
 */
function opensBlock(md: string, at: number, line: string): boolean {
  if (line.trimStart().startsWith('#')) return true;
  // Read back to the line before only, so a run of headings is not copied for each.
  let above = lineBefore(md, at);
  if (above !== null && !BLANK_TEXT.test(above.text)) return false;
  // A heading's name under a list's mark is one item of a list of names
  // where another item stands above it. Pandoc's printed text parts the items
  // of a list with blank lines, so the draft is read the same way.
  if (!LIST_MARKED_NAME.test(line)) return true;
  while (above !== null && BLANK_TEXT.test(above.text)) above = lineBefore(md, above.start);
  return above === null || !LIST_ITEM_LINE.test(above.text);
}

// A list's mark before a heading's name.
const LIST_MARK_BEFORE_NAME = new RegExp(String.raw`^ {0,3}(?:\d{1,3}[.)][ \t]|[ivxl]{1,6}[.)][ \t]|${HEADING_LIST_MARK})`, 'i');
// The next line with anything on it, and the lines that go on with it.
const NEXT_WORDS = /\S[^\n]*(?:\n(?![ \t\r]*(?:\n|$)|[ \t]*(?:[-*+]|\d{1,3}[.)])[ \t])[^\n]*){0,5}/g;
// How an entry that wraps over lines may open: with names, or a title in quotes.
const OPENS_AN_ENTRY = new RegExp(String.raw`^(?:${NOTE_NAMES}[.,]|${SURNAME_ANY},[ \t]+[*_"“‘]|["“])`, 'u');

/**
 * Whether the heading's line `line`, which ends at `end`, can head anything: a
 * name under a list's mark is one item of a list of names unless an entry
 * follows it, a line that holds a year or a wrapped one that does.
 * `-`, `+` and `*` are one mark: Pandoc prints each as `-`.
 */
function namesAList(md: string, end: number, line: string): boolean {
  if (!LIST_MARK_BEFORE_NAME.test(line)) return true;
  NEXT_WORDS.lastIndex = end;
  const next = NEXT_WORDS.exec(md)?.[0] ?? '';
  const first = next.split('\n', 1)[0]!.replace(LINE_MARKER, '').slice(0, ENTRY_REACH);
  return YEAR_IN_LINE.test(first) || (YEAR_IN_LINE.test(next) && entryViews(first).some((v) => OPENS_AN_ENTRY.test(v.text)));
}

// A heading's line that a number or a bullet opens.
const LIST_MARKED_NAME = new RegExp(String.raw`^ {0,3}(?:\d|[a-z]\.\d|[ivxl]{1,6}[.)]|${HEADING_LIST_MARK})`, 'i');

/** The line of `text` before the one that starts at `at`, and where it starts; null at the start. */
function lineBefore(text: string, at: number): { start: number; text: string } | null {
  if (at === 0) return null;
  const start = at === 1 ? 0 : text.lastIndexOf('\n', at - 2) + 1;
  return { start, text: text.slice(start, at - 1).replace(/\r$/, '') };
}

/** The `@key` of each item `c` cites (with a `-` that suppresses the author), as spans of the text. */
function keySpans(c: Citation): Range[] {
  if (c.narrative) return [[c.start, c.start + 1 + (KEY_RE.exec(c.raw.slice(1))?.[0].length ?? 0)]];
  const out: Range[] = [];
  let off = c.start + 1;
  for (const part of c.raw.slice(1, -1).split(';')) {
    const loc = locateKey(part);
    if (loc) out.push([off + loc.from, off + loc.keyStart + (loc.km?.[0].length ?? 0)]);
    off += part.length + 1;
  }
  return out;
}

// TeX commands whose argument Pandoc prints as words (TEXT_COMMANDS), or as
// letters set upright, not as a formula.
const TEXT_COMMAND = new RegExp(String.raw`\\(?:${[...TEXT_COMMANDS, 'mathrm', String.raw`operatorname\*?`, 'mathtt', 'mathsf'].join('|')})\s*\{`, 'g');

/** TeX with each run of white space read as one space and none at the ends, as a span of the draft and Pandoc's reading of it compare. */
const spacedTex = (tex: string): string => tex.replace(/\s+/g, ' ').trim();

// A block quote's markers at the start of a line: Pandoc reads them as the
// quote's, so a formula or a phrase that wraps in a block quote holds none
// of them.
export const QUOTE_MARKERS = /\n[ \t]*(?:>[ \t]?)+/g;

/**
 * The TeX of the span of math `body` inside one pair of delimiters: `$$` when
 * the span opens with `$$`, else `$`, so an escaped `\$` before the closing
 * `$` stays.
 */
function mathTex(body: string): string {
  const open = body.startsWith('$$') ? 2 : body.startsWith('$') ? 1 : 0;
  const close = body.length >= 2 * open && body.endsWith('$'.repeat(open)) ? open : 0;
  return body.slice(open, body.length - close);
}

/**
 * Whether Pandoc prints the span of math `body` (its `$` signs included) as
 * the TeX it was typed as, not as a formula, because texmath cannot convert
 * the TeX between its delimiters (mathTex): it holds a command, read as TeX
 * reads it, that is not one texmath converts (unlistedMathCommands), a
 * siunitx unit outside a unit's argument (unitsOutsideUnitArgument), or,
 * with its `%` comments read, structure texmath cannot read
 * (structureTexmathCannotRead): a `\\` anywhere but between the rows of an
 * environment (`$x \\ref 10.1234/abcd$`, which TeX reads as a line break and
 * three letters, and `$\text{50%} \\ 10.1234/abcd$`, whose `%` is a percent
 * sign), a brace texmath cannot pair, or a comment that hides text; or
 * Pandoc said so (`unconverted`, empty without Pandoc). That set is looked up by the TeX as spacedTex reads
 * it, both as typed and with a block quote's markers left out after each
 * line break: the grammar does not know whether the span is in a block
 * quote, and looking up one more form only reads more math as typed.
 * Pandoc's answer is needed too because the list says nothing of where a
 * command stands: `\right` is on it, but texmath cannot convert it with no
 * delimiter after it.
 */
function printedAsTyped(body: string, unconverted: ReadonlySet<string>): boolean {
  const tex = mathTex(body);
  return structureTexmathCannotRead(tex, { inline: !body.startsWith('$$') }) || unlistedMathCommands(tex).length > 0 ||
    unitsOutsideUnitArgument(tex).length > 0 ||
    (unconverted.size > 0 && [tex, tex.replace(QUOTE_MARKERS, '\n')].some((t) => unconverted.has(spacedTex(t))));
}

/**
 * The spans of `math` that Pandoc prints as a formula: math texmath can
 * convert (printedAsTyped), outside the argument of a text command such as
 * `\text{...}` or `\operatorname{...}`. A bare DOI-like number or a volume
 * and its pages there is part of the formula (`$x = 10.0001/n$`); in math
 * Pandoc prints as typed (`$\jobname 10.1234/abcd$`) it is typed text.
 */
function mathOutsideText(md: string, math: readonly Range[], unconverted: ReadonlySet<string>): Range[] {
  const out: Range[] = [];
  for (const [a, b] of math) {
    let from = a;
    const body = md.slice(a, b);
    if (printedAsTyped(body, unconverted)) continue;
    TEXT_COMMAND.lastIndex = 0;
    for (let m = TEXT_COMMAND.exec(body); m; m = TEXT_COMMAND.exec(body)) {
      const open = a + m.index + m[0].length;
      const end = argumentEnd(body, m.index + m[0].length - 1);
      const close = end < 0 ? b : a + end - 1;
      out.push([from, open]);
      from = close;
      TEXT_COMMAND.lastIndex = Math.max(close - a, m.index + m[0].length);
    }
    if (b > from) out.push([from, b]);
  }
  return out;
}

/** Drop sentence punctuation, an ellipsis, a closing `$`, `}` or `>` and unbalanced closing brackets from the end of an identifier. */
function trimIdentifier(raw: string): string {
  return trimIdentifierTail(raw, '!?’”>}$…');
}

/** Whether `kind` is an identifier typed as text: a DOI, an arXiv ID or a PubMed ID, bare, prefixed or as a link. */
export const isIdentifierKind = (kind: RawCitationKind): boolean => kind === 'doi' || kind === 'arxiv' || kind === 'pmid';

/** The text of a match of a typed citation's pattern: an identifier trimmed as one (trimIdentifier), anything else without trailing space. */
const matchedText = (kind: RawCitationKind, s: string): string => (isIdentifierKind(kind) ? trimIdentifier(s) : s.trimEnd());

/**
 * The text Pandoc prints as prose in a draft (verify/pandoc-reading.ts), with
 * what the grammar needs to read typed citations in it as it reads them in
 * the draft (rawCitationsInProse).
 */
export interface PrintedProse {
  /**
   * The text: each block on lines of its own, a heading after its `#` marks
   * and a list item's first line after `- `, as a draft writes them, and an
   * object mark (OBJECT_MARK) wherever Pandoc prints something other than
   * the words on its two sides between them: an inline formula, a code
   * span, raw markup, a citation, a note's number, the edge of a table's
   * cell. Code blocks, a citation's key and a link's address are left out.
   */
  text: string;
  /** The spans of `text` that are a citation's own text: each citation's prefix and its suffix. */
  citationTexts: Array<[number, number]>;
  /**
   * The spans of `text` that Pandoc reads as a quotation: a quoted span or
   * a block quote, without the text of a note whose mark stands in it.
   */
  quotations: Array<[number, number]>;
  /**
   * The spans of `text` between quotation marks Pandoc prints as they stand,
   * reading no quotation in them (quotationsInPlainMarks): guillemets,
   * low-high marks, corner brackets, TeX's quotes, and out of its own
   * quotations the marks it pairs itself, where it printed them plain. Each
   * without the text of a note whose mark stands in it; in order, none
   * inside another.
   */
  plainQuotations: Array<[number, number]>;
  /**
   * The spans of `text` that stand in an inline element (emphasis, a link's
   * text, a span). Pandoc prints its words run together with those around
   * it, which the draft keeps apart: a title in emphasis and the year after
   * it are no author and year (`*Origin of Species* (1859)`).
   */
  elements: Array<[number, number]>;
  /**
   * The spans of `text` Pandoc prints raised: each superscript, and what a
   * `<sup>` tag and its end hold.
   */
  superscripts: Array<[number, number]>;
  /**
   * The spans of `text` that stand in a table or a figure. Pandoc prints
   * each cell and caption there on a line of its own, which the draft holds
   * in a row or after a marker, so no line there is a reference list's
   * heading (a column named `Reference`, a caption `: Sources`).
   */
  tables: Array<[number, number]>;
  /**
   * Where the `- ` of each list item Pandoc read a `(n)` marker for stands, with
   * its number: the text no longer shows that an enumeration began there.
   */
  numberedItems: Array<[number, number]>;
  /** The spans of the text of each note, in order: a reference typed in one is read in it. */
  notes: Array<[number, number]>;
  /** The spans Pandoc prints in italics or bold, whose marks the text does not hold. */
  emphases: Array<[number, number]>;
}

// The characters the readers put into a text as marks of their own: a list
// item's number (ITEM_NUMBER_MARK), what Pandoc prints as no words
// (OBJECT_MARK), a footnote's mark left out (MARK_LEFT_OUT), and markup taken
// out of a line (mayRunOn).
const STAND_INS = /[\u0001\uFFFC\uFFFE\uFFFF]/g;

/**
 * `text` with any of those characters that was typed in it replaced, one for
 * one, so that every offset stays: a typed one would be taken for a mark, and
 * hide what stands beside it. Every reader of a draft takes them out first, and
 * Pandoc's reading takes them out of all it prints.
 */
export const withoutStandIns = (text: string): string => text.replace(STAND_INS, '\uFFFD');

/**
 * Whether a string in `json` may hold one of them, typed or escaped. Pandoc
 * escapes U+0001 and writes the others as they are; JSON allows either.
 */
export const jsonMayHoldStandIns = (json: string): boolean => /[\uFFFC\uFFFE\uFFFF]|\\u(?:0001|fff[cef])/i.test(json);

// OBJECT_MARK, and what a typed stand-in became.
const NOT_OF_A_NUMBER = /[\uFFFC\uFFFD]/g;

/** What stands in PrintedProse's text where Pandoc prints something that is not prose: the object replacement character. */
export const OBJECT_MARK = '￼';

/** How a text is read for typed citations (readTypedCitations): a draft, Pandoc's printed prose, or the TeX of a formula. */
interface TypedReading {
  /** The spans that hold no typed citation: code and the keys of citations. */
  taken: Range[];
  /** Whether a match of a pattern that a formula holds as often (`mathlike`) at `i` is part of a formula. */
  inFormula(i: number): boolean;
  /** Whether a numeric marker at `i` stands in math, where it is an interval as often (`[1, 2]`) and is passed over. */
  numericInMath(i: number): boolean;
  /**
   * Whether the volume, issue and pages from `start` to `end` are text in the
   * draft's own reading of a formula: Pandoc prints them as typed where its
   * reading of the draft is no formula, so they are a typed entry whatever
   * stands before them.
   */
  volumeInMath(start: number, end: number): boolean;
  /** Whether `i` stands in a table, where each cell is a line of its own in Pandoc's text. */
  inTable(i: number): boolean;
  /**
   * `text` as the enumerations in it are read: Pandoc's printed text holds `-`
   * where a list item's `(1)` stood, which a mark of the same length names.
   */
  enumerationText: string;
  /** The spans of `text` that are the text of a note, in order. */
  notes: ReadonlyArray<readonly [number, number]>;
  /**
   * The text from `start` to `end` with the marks of its emphasis, which
   * Pandoc's printed prose drops, and where each of its characters stands in
   * `text`.
   */
  marked(start: number, end: number): { text: string; at(i: number): number };
  /** The spans of `text` a superscript of Pandoc's holds (PrintedProse's `superscripts`); none in a draft, whose own marks are read. */
  superscripts: ReadonlyArray<readonly [number, number]>;
  /** Whether a numeric marker at `i` stands in a quotation, where it is the source's own and is passed over. */
  inQuotation(i: number): boolean;
  /** Whether `i` stands in a citation's own text. */
  inCitation(i: number): boolean;
  /** The paper's citation style (RawCitationOptions). */
  style: string | undefined;
  /** The citation texts in which an author and year with no bracket count, each with the keys it holds; `led` where a lead stands just before it. */
  texts(): Array<{ start: number; end: number; keys: Range[]; led?: boolean }>;
  /** Whether a bracket escaped as `\(` or `\[` says the text is no citation: Pandoc's printed text holds no escape. */
  escapes: boolean;
  /** Whether a line at `i` may be a reference list's heading: not one of a table's cell or caption (PrintedProse's `tables`). */
  mayHead(i: number): boolean;
  /**
   * Whether the text from `start` to `end` is no typed citation of `kind`
   * for what parts it in Pandoc's printed prose: an object mark, whose two
   * sides Pandoc prints apart, or for an author and year an inline element
   * that holds the whole name (PrintedProse's `elements`). A whole entry is
   * read across both.
   */
  parted(kind: RawCitationKind, start: number, end: number): boolean;
}

/**
 * The typed citations in `text`, read as `r` says, in document order: the
 * patterns of typedCitationPatterns, then the entries under a reference
 * list's heading, list items shaped like an entry, and an author and year
 * with no bracket in a citation's own text. `quotedMarkers` is filled with
 * each numeric marker passed over as a quotation's own, in order.
 */
function readTypedCitations(text: string, r: TypedReading, quotedMarkers?: string[]): RawCitation[] {
  const patterns = typedCitationPatterns();
  // The spans a row may not overlap, sorted, none overlapping another: a long
  // note has thousands of rows, each looked up and put in its place.
  const taken = new SpanList(mergeRanges(r.taken));
  const overlaps = (a: number, b: number): boolean => (taken.firstEndingAfter(a)?.[0] ?? b) < b;
  const out: RawCitation[] = [];
  // Where each row of a reference starts: a line under a heading is asked
  // whether one already stands on it.
  const referenceStarts = new SpanList();
  // `whole`: an entry read as its whole line, whatever formulas, code or
  // inline elements it holds.
  const add = (
    kind: RawCitationKind,
    start: number,
    raw: string,
    opts: { mathlike?: boolean; whole?: boolean; scopeEnd?: number; bare?: boolean; namesWork?: boolean; raised?: boolean; note?: boolean } = {},
  ): void => {
    const end = start + raw.length;
    if (raw.length === 0 || overlaps(start, end) || (opts.mathlike && r.inFormula(start))) return;
    if (r.escapes && '([^<'.includes(text[start]!) && escapedAt(text, start)) return;
    if (kind === 'numeric') {
      if (r.numericInMath(start)) return;
      if (r.inQuotation(start)) {
        quotedMarkers?.push(raw);
        return;
      }
    }
    if (!opts.whole && r.parted(kind, start, end)) return;
    out.push({
      kind, start, end, raw,
      ...(opts.whole ? { whole: true as const } : {}),
      ...(opts.scopeEnd !== undefined ? { scopeEnd: opts.scopeEnd } : {}),
      ...(opts.bare ? { bare: true as const } : {}),
      ...(opts.namesWork ? { namesWork: true as const } : {}),
      ...(opts.raised ? { raised: true as const } : {}),
      ...(opts.note ? { note: true as const } : {}),
      ...(kind === 'latex' && r.numericInMath(start) ? { inFormula: true as const } : {}),
    });
    taken.add([start, end]);
    if (kind === 'reference') referenceStarts.add([start, start + 1]);
  };
  // The references typed in the text from `start` to `end`, a note's or an
  // entry's under a heading that holds notes, paragraph by paragraph.
  const typedInNote = (start: number, end: number): Range[] => {
    // Every shape holds a year, and most notes hold none.
    if (!NOTE_YEAR.test(text.slice(start, end))) return [];
    const marked = r.marked(start, end);
    const out: Range[] = [];
    let from = 0;
    // A block quote's marks and the line breaks of a paragraph are spaces, a
    // break typed with a backslash too.
    const quoted = marked.text.replace(/(?<=^|\n)(?:[ \t]*>)+|(?<!\\)\\(?=\r?\n)/g, (marks) => ' '.repeat(marks.length));
    for (const paragraph of quoted.split(/(\n[ \t\r]*\n)/)) {
      // Pandoc prints a no-break space after an abbreviation (`Dr. Ghost`).
      for (const view of entryViews(paragraph.replace(/[\r\n\u00a0]/g, ' '))) {
        for (const [a, b] of noteEntries(view.text, patterns.authorUnit)) {
          // A row read without its marks starts at those that open it.
          let at = marked.at(from + view.at(a));
          while (at > start && (text[at - 1] === '*' || text[at - 1] === '_')) at -= 1;
          out.push([at, marked.at(from + view.at(b - 1)) + 1]);
        }
      }
      from += paragraph.length;
    }
    return out;
  };
  const numbered = r.style !== undefined && NUMERIC_STYLES.has(r.style);
  // A heading is read with the marks of its emphasis, which Pandoc's printed
  // text drops: a number, a stop or a list's mark stands before or after a
  // name only in bold. And without them: emphasis on a part of a name hides
  // no heading (`## References *and Notes*`).
  const view = r.marked(0, text.length);
  const headingLines = [...view.text.matchAll(REFERENCE_HEADING)].map((m) => {
    const line = m[0].trimEnd();
    const start = view.at(m.index);
    let end = view.at(m.index + line.length - 1) + 1;
    // A mark put back at the line's end stands for the line break, which the
    // heading does not hold: the line under it is its list's first.
    while (end > start && /\s/.test(text[end - 1]!)) end -= 1;
    return { start, end, line };
  });
  const plain = withoutEmphasis(view.text);
  if (plain.text !== view.text) {
    const lineStartOf = (i: number): number => (i === 0 ? 0 : text.lastIndexOf('\n', i - 1) + 1);
    const found = new Set(headingLines.map((h) => lineStartOf(h.start)));
    for (const m of plain.text.matchAll(REFERENCE_HEADING)) {
      const start = lineStartOf(view.at(plain.at(m.index)));
      if (found.has(start)) continue;
      const eol = text.indexOf('\n', start);
      const end = start + text.slice(start, eol === -1 ? text.length : eol).trimEnd().length;
      headingLines.push({ start, end, line: m[0].trimEnd() });
    }
    headingLines.sort((a, b) => a.start - b.start);
  }
  const headable = headingLines.filter((h) => r.mayHead(h.start) && opensBlock(text, h.start, h.line) && namesAList(text, h.end, h.line));
  const headings = headable
    .map((h) => ({ start: h.start, raw: text.slice(h.start, h.end), sure: !MAYBE_REFERENCE_HEADING.test(h.line), notes: NOTES_HEADING.test(h.line) }));
  for (const p of patterns.raw) {
    if (p.numberedStylesOnly && !numbered) continue;
    // The heading's own row: one that surely heads a list is reported.
    const matches = p.heading
      ? headings.filter((h) => h.sure).map((h) => ({ index: h.start, raw: h.raw }))
      : [...text.matchAll(p.re)].map((m) => ({ index: m.index, raw: m[0] }));
    for (const m of matches) {
      const within = r.inCitation(m.index);
      if (within && p.insideCitation === 'skip') continue;
      if (p.accept && !p.accept(text, m.index, m.index + m.raw.length, r)) continue;
      const kind = within && p.insideCitation === 'author-year' ? 'author-year' : p.kind;
      add(kind, m.index, matchedText(p.kind, m.raw), p.mathlike ? { mathlike: true } : {});
    }
  }
  // The entries under a reference list's heading, up to the next heading. A
  // heading that may name something else is a reference list's only when an
  // entry follows it: a list item, or a line shaped like an entry, which an
  // entry's pattern may already have found. A heading that surely heads one
  // is reported with the patterns below.
  // For each heading, the next one that ends what stands under it, found from
  // the end, so that a run of headings is not searched again from each.
  const next: Array<(typeof headings)[number] | undefined> = [];
  let after: (typeof headings)[number] | undefined;
  let listAfter: typeof after;
  let sureListAfter: typeof after;
  for (let hi = headings.length - 1; hi >= 0; hi -= 1) {
    const h = headings[hi]!;
    next[hi] = h.notes ? after : h.sure ? sureListAfter : listAfter;
    after = h;
    if (!h.notes) listAfter = h;
    if (!h.notes && h.sure) sureListAfter = h;
  }
  const addNoted = (start: number, end: number): void => {
    for (const [a, b] of typedInNote(start, end)) add('reference', a, text.slice(a, b), { whole: true, note: true });
  };
  for (const [hi, h] of headings.entries()) {
    const from = h.start + h.raw.length;
    // Up to the next heading, or the next reference list's heading, whose
    // own lines those are (a reference list may hold a "Sources" part). Any
    // heading ends it, as it ends the section it heads: a `#` heading, a
    // setext one, or a bold line of title-like words (endsHeadingScope). A
    // heading of notes ends none here: `Primary Sources` labels a part of a list.
    // Under a heading of notes the next one reads the rest just as this one
    // would, so this one stops at the end of that heading's line.
    const ends = next[hi];
    let until = ends?.start ?? text.length;
    if (ends?.notes) {
      const eol = text.indexOf('\n', ends.start + ends.raw.length);
      until = eol === -1 ? text.length : eol;
    }
    const rows = mdLines(text.slice(from, until)).slice(1);
    const lines: Array<{ at: number; text: string; entry: boolean; paragraph: number }> = [];
    let paragraph = 0;
    let blockStart = true;
    // Whether a line read so far is an entry.
    let listed = false;
    // Under a heading of notes, the list item or paragraph being read, from its
    // words' start to its last line's end: a reference may run over its lines.
    let block: { from: number; to: number } | undefined;
    const readBlock = (): void => {
      if (block !== undefined) addNoted(block.from, block.to);
      block = undefined;
    };
    for (const [i, line] of rows.entries()) {
      if (ATX_HEADING.test(line.text)) break;
      const trimmed = line.text.trim();
      if (trimmed === '') {
        blockStart = true;
        continue;
      }
      // Under a heading that may name something else, a heading-like line ends
      // the scope once an entry has been read; before that it is a label of
      // the list (`**Books**`, `Primary Sources`). A reference list's own
      // heading is divided by such labels, so only a `#` heading ends it.
      if (blockStart && !h.sure && listed && endsHeadingScope(rows, i) && !entryFollows(rows, i)) break;
      const afterBlank = blockStart;
      if (blockStart) paragraph += 1;
      blockStart = false;
      const at = from + line.start + line.text.indexOf(trimmed);
      const item = LIST_ITEM_LINE.exec(trimmed);
      const body = item ? trimmed.slice(item[0].length) : trimmed;
      const flagged = (): boolean => (referenceStarts.firstEndingAfter(at)?.[0] ?? Infinity) < from + line.end;
      // Pandoc's text holds no mark of the emphasis a note-style entry's title is in.
      const bodyAt = at + trimmed.length - body.length;
      const shaped = (): boolean => isEntryLine(r.marked(bodyAt, at + trimmed.length).text) || flagged();
      // Under a heading that holds notes, only what has the signs of an entry is one.
      if (h.notes) {
        // A blank line or a list's mark ends the text; any other line goes on with it.
        if (block !== undefined && !afterBlank && item === null) block.to = at + trimmed.length;
        else {
          readBlock();
          block = { from: bodyAt, to: at + trimmed.length };
        }
        continue;
      }
      // Under a heading that surely heads a reference list every list item
      // and every line with a year is an entry. Under one that may name
      // something else, a list item is one only when it is shaped like one
      // or is a source (isSourceItem), and a line when it is shaped like one.
      const entry = h.sure
        ? item !== null || YEAR_IN_LINE.test(trimmed)
        : shaped() || (item !== null && isSourceItem(body));
      listed ||= entry;
      lines.push({ at, text: trimmed, entry, paragraph });
    }
    readBlock();
    if (!h.sure && listed) {
      const last = lines.at(-1)!;
      add('reference', h.start, h.raw, { whole: true, scopeEnd: last.at + last.text.length });
    }
    // Under a heading that may name something else, the lines with a year
    // that are no entry count only in a paragraph that holds an entry: prose
    // that follows the list is about something else, and an introduction
    // before the first entry, or a label between two, ends nothing.
    const withEntry = new Set(lines.filter((l) => l.entry).map((l) => l.paragraph));
    for (const l of lines) {
      if (l.entry || ((h.sure ? listed : withEntry.has(l.paragraph)) && YEAR_IN_LINE.test(l.text))) add('reference', l.at, l.text, { whole: true });
    }
  }
  for (const m of text.matchAll(patterns.listEntry)) {
    const entry = m[0].trim();
    if (!isReferenceItem(patterns.authorUnit, m.groups!['authors']!, m.groups!['rest']!)) continue;
    add('reference', m.index + m[0].indexOf(entry), entry, { whole: true });
  }
  for (const [start, end] of r.notes) addNoted(start, end);
  for (const [a, b] of numbered ? r.superscripts : []) {
    // Neither what Pandoc prints as no words nor a typed mark of the readers'
    // own (withoutStandIns) is part of the number.
    const held = text.slice(a, b);
    const inner = held.replace(NOT_OF_A_NUMBER, '').trim();
    if (!ONE_NUMBER_RUN.test(inner) || OPENS_A_WORD_IN_PROSE.test(text.slice(b, b + 4)) || !raisedAsMarker(text, a, inner)) continue;
    add('numeric', a + held.indexOf(inner[0]!), inner, { raised: true });
  }
  for (const m of text.matchAll(PASTED_MARKER)) {
    if (isNumberList(m[0])) add('numeric', m.index, m[0]);
  }
  typedBrackets(text, r, patterns.part, overlaps, add);
  // An author and year written in a citation's own text, between its keys.
  const bare = patterns.bareWork;
  for (const t of r.texts()) {
    let from = t.start;
    let led = t.led === true;
    for (const [a, b] of [...t.keys, [t.end, t.end] as Range]) {
      const gap = text.slice(from, a);
      const { works, open } = bareWorks(gap, bare, r.escapes, led);
      led = open;
      for (const w of works) {
        add('author-year', from + w.start, gap.slice(w.start, w.end), { bare: true, namesWork: w.namesWork });
      }
      from = b;
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

// A run of `*` or of `_`, a backslash before any of them included: Pandoc
// prints an escaped mark bare, and its text is read without it.
const EMPHASIS_RUN = /(?:\\?\*)+|(?:\\?_)+/g;
// Where a note's or an entry's title starts after its names, marked as one.
const BEFORE_A_TITLE = /,[ \t]+(?=[*_"“‘])/g;
// How far before such a title the names are looked for.
const NAMES_REACH = 120;

/**
 * `text` without the marks of its emphasis, or without those in `within`, and
 * where each character left stands in it: a run of `*` or `_`, typed bare or
 * escaped, that touches a word on one side, an underscore inside one aside.
 */
function withoutEmphasis(text: string, within?: ReadonlyArray<readonly [number, number]>): ReturnType<TypedReading['marked']> {
  let out = '';
  let from = 0;
  // Where each run taken out stood in the result, and how much was gone by then.
  const cuts: number[] = [];
  const gone: number[] = [0];
  for (const m of text.matchAll(EMPHASIS_RUN)) {
    const before = text[m.index - 1] ?? ' ';
    const after = text[m.index + m[0].length] ?? ' ';
    if (before === '\\' || (/\s/.test(before) && /\s/.test(after))) continue;
    if (m[0].endsWith('_') && /[\p{L}\p{N}]/u.test(before) && /[\p{L}\p{N}]/u.test(after)) continue;
    if (within !== undefined && !inSorted(within, m.index)) continue;
    out += text.slice(from, m.index);
    cuts.push(out.length);
    gone.push(gone.at(-1)! + m[0].length);
    from = m.index + m[0].length;
  }
  return { text: out + text.slice(from), at: (i) => i + gone[upperBound(cuts, i)]! };
}

/**
 * The ways the shapes of an entry are tried on `text`, typed with emphasis: as
 * it stands, without the marks around the names before a title (`**Gary
 * Ghost**, *The Book*`), and without any, as Pandoc prints it (`**Smith,
 * John.** Ghost Title.`). An author in bold hides no entry.
 */
function entryViews(text: string): Array<ReturnType<TypedReading['marked']>> {
  const views = [{ text, at: (i: number) => i }];
  if (!/[*_]/.test(text)) return views;
  const names = mergeRanges([...text.matchAll(BEFORE_A_TITLE)].map((m): Range => [Math.max(0, m.index - NAMES_REACH), m.index]));
  for (const view of [withoutEmphasis(text, names), withoutEmphasis(text)]) {
    if (views.every((v) => v.text !== view.text)) views.push(view);
  }
  return views;
}

/** Whether `text`, a line with its marks, is shaped like an entry in any of the ways it is read (entryViews). */
const isEntryLine = (text: string): boolean => entryViews(text).some((v) => typedCitationPatterns().entryLine.test(v.text));

/** A span of a draft, which holds its own marks. */
const asTyped = (text: string, start: number, end: number): ReturnType<TypedReading['marked']> =>
  ({ text: text.slice(start, end), at: (i) => start + i });

/** The span of Pandoc's prose from `start` to `end`, with a `*` at each of `marks`, where an emphasis of it starts or ends. */
function markedText(text: string, marks: readonly number[], start: number, end: number): ReturnType<TypedReading['marked']> {
  let out = '';
  let from = start;
  // Where each `*` stands in the marked text.
  const added: number[] = [];
  for (let k = upperBound(marks, start - 1); k < marks.length && marks[k]! <= end; k += 1) {
    out += text.slice(from, marks[k]);
    from = marks[k]!;
    added.push(out.length);
    out += '*';
  }
  out += text.slice(from, end);
  return { text: out, at: (i) => start + i - upperBound(added, i - 1) };
}

/**
 * The typed citations in `prose`, the text Pandoc prints as prose in a
 * draft, read as findRawCitations reads the draft, in order. Pandoc's text
 * holds no code, no math it converts and no citation key, so only what is
 * left needs its context: a citation's prefix and suffix, where a locator
 * (`vol. 2, p. 45`) is no entry and an author and year with no bracket is a
 * second work; Pandoc's quotations, where a numeric marker is the source's
 * own (one between marks Pandoc reads no quotation in, PrintedProse's
 * `plainQuotations`, is given like any other, for Pass 1 to say whether the
 * grammar read it in a quotation); the object marks, whose two sides Pandoc
 * prints apart (`Smith [@k]
 * (2020)`); the tables and figures, where a cell or a caption on its line
 * is no reference list's heading; and the inline elements, where a name or a title in an element
 * of its own and the year out of it are no author and year (`*Origin of
 * Species* (1859)`, and `*Smith* (2020)` with it: the two cannot be told
 * apart). Everything else is read through inline elements as Pandoc prints
 * it: an author and year with a part of the name out of the element (`Smith
 * *et al.* (2020)`), and a numeric marker or a volume in emphasis. A typed
 * citation found here that the grammar does not report in the draft is one
 * it read differently from Pandoc, or one the draft escapes, which Pandoc
 * prints bare; Pass 1 reports the first kind. `quotedMarkers` is filled with
 * each numeric marker passed over in a quotation of Pandoc's, in order.
 */
export function rawCitationsInProse(
  prose: PrintedProse,
  quotedMarkers?: string[],
  volumeInDraftMath?: (printed: string) => boolean,
  opts: Pick<RawCitationOptions, 'style'> = {},
): RawCitation[] {
  const { text, citationTexts, quotations, elements, tables } = prose;
  // Whether an inline element holds every letter of the text from `start` to
  // `end` that is no part of the year, and not the whole of that text.
  const nameInElement = (start: number, end: number): boolean =>
    elements.some(([a, b]) => b > start && a < end && (a > start || b < end)
      && !/\p{L}/u.test(text.slice(start, Math.max(start, a)) + text.slice(Math.min(end, b), end)));
  // The items stand in order, so the text is pieced together once.
  const pieces: string[] = [];
  let done = 0;
  for (const [at, n] of prose.numberedItems) {
    pieces.push(text.slice(done, at), ITEM_NUMBER_MARK, String.fromCharCode(n));
    done = at + 2;
  }
  const enumerationText = pieces.join('') + text.slice(done);
  const inTable = within(() => tables);
  const marks = prose.emphases.flatMap(([a, b]) => [a, b]).sort((a, b) => a - b);
  return readTypedCitations(text, {
    taken: [],
    enumerationText,
    notes: prose.notes,
    marked: (start, end) => markedText(text, marks, start, end),
    superscripts: prose.superscripts,
    inFormula: () => false,
    numericInMath: () => false,
    volumeInMath: (start, end) => volumeInDraftMath?.(text.slice(start, end)) ?? false,
    inTable,
    inQuotation: within(() => quotations),
    inCitation: within(() => citationTexts),
    style: opts.style,
    texts: () => citationTexts.map(([start, end]) => ({ start, end, keys: [] })),
    escapes: false,
    mayHead: (i) => !inTable(i),
    parted: (kind, start, end) => text.slice(start, end).includes(OBJECT_MARK) || (kind === 'author-year' && nameInElement(start, end)),
  }, quotedMarkers);
}

/**
 * How many copies of each volume, issue and pages `md` types inside a formula
 * that no copy typed outside a formula balances, by the text without its
 * spaces; a text with none left is absent or has a count of zero or less.
 * Where the grammar reads a formula and Pandoc prints the same characters as
 * text, the draft's reading passes them over (a formula holds `12(3), 45-67`
 * as often as an entry), so they are the entries Pandoc's prose must still
 * read, whatever stands before them there: text typed in a formula the
 * grammar misread. A copy typed outside a formula is read by the context it
 * stands in, which Pandoc's text has the same.
 */
export function volumesInFormulas(md: string): Map<string, number> {
  const { code, math } = structureOf(md);
  const net = new Map<string, number>();
  if (math.length === 0) return net;
  for (const m of md.matchAll(VOLUME_ISSUE_PAGES)) {
    if (inSorted(code, m.index)) continue;
    const key = m[0].replace(/\s+/g, '');
    net.set(key, (net.get(key) ?? 0) + (inSorted(math, m.index) ? 1 : -1));
  }
  return net;
}

/**
 * The typed citations in `tex`, the TeX of a formula as Pandoc's reading
 * holds it, in order: each kind findRawCitations reports in math, a bare
 * DOI-like number and the volume, issue and page forms of an entry included,
 * which the grammar takes for part of a formula where Pandoc prints one
 * (mathOutsideText). In a formula Pandoc prints as typed they are typed
 * citations, so Pass 1 reads Pandoc's own TeX of each such formula with
 * this: a formula whose span in the draft the grammar reads differently from
 * Pandoc then still blocks. A numeric marker in math is an interval as
 * often (`[1, 2]`), and is not read, as in a draft.
 */
export function rawCitationsInTypedMath(tex: string): RawCitation[] {
  return readTypedCitations(tex, {
    taken: [],
    enumerationText: tex,
    notes: [],
    marked: (start, end) => asTyped(tex, start, end),
    superscripts: [],
    inFormula: () => false,
    numericInMath: () => true,
    volumeInMath: () => true,
    inTable: () => false,
    inQuotation: () => false,
    inCitation: () => false,
    style: undefined,
    texts: () => [],
    escapes: true,
    mayHead: () => true,
    parted: () => false,
  });
}

// An autolink with no scheme, which Pandoc reads as an address to mail.
const EMAIL_ADDRESS = /^[^\s<>@:]+@[^\s<>@]+\.[^\s<>@]+$/;
// What may lead a line of a link reference definition: a block quote's `>`
// and a list item's marker, as many as nest.
const DEFINITION_LEAD = /(?:[ \t>]|(?:[-*+]|\d{1,9}[.)])(?=[ \t]))*/y;
// A definition's label.
const DEFINITION_LABEL = new RegExp(DEFINITION_LABEL_SRC, 'y');
// What follows a label: the address, in angle brackets or as the words up to
// a title (Pandoc reads `[vs]: //host/a b` as the address `//host/a b`), then
// an optional title and attributes, and nothing else. A first word that opens
// with a quote mark or `(` is a title, so the definition has no address.
const DEFINITION_ADDRESS = new RegExp(
  String.raw`(?:<([^<>\n]*)>|([^\s"'(<{]\S*(?:[ \t]+(?!\{[^{}\n]*\}[ \t]*$)[^\s"'(]\S*)*))(?:[ \t]+${DEFINITION_TITLE_SRC})?(?:[ \t]+\{[^{}\n]*\})?[ \t]*$`,
  'y',
);

// A fence that closes a code block (an opening one is code with the lines after it).
const FENCE_LINE = /^(?:`{3,}|~{3,})[ \t]*$/;

/** Whether the block after the line `before` starts there: it is a heading, a rule, a setext underline or a closing fence. */
const startsBlockAfter = (before: string): boolean => ATX_HEADING.test(before) || RULE_LINE.test(before) || FENCE_LINE.test(before.trimStart());

/**
 * The address of each link reference definition in `md`, as Pandoc reads
 * one, with the offset where the line of its label starts: a label, then the
 * address on its line or the next, an optional title and attributes, and
 * nothing else. The definition may stand in a block quote or a list item. A
 * footnote's label is none. An address of more than one word is read only
 * where a block starts, as the grammar's own markup reading has it (a line
 * like that in the middle of a paragraph is text); one word is read on any
 * line, which over-reads where Pandoc reads text. Where the draft's code or
 * markup holds the label, it is none.
 */
function definitionAddresses(md: string, notProse: readonly Range[]): Array<{ address: Range; definition: number }> {
  const out: Array<{ address: Range; definition: number }> = [];
  const lines = mdLines(md);
  // The line `i` with a block quote's marks and indentation taken off, and where that text starts.
  const bare = (i: number): { text: string; at: number } => {
    const line = lines[i]!;
    const lead = /^[ \t>]*/.exec(line.text)![0].length;
    return { text: line.text.slice(lead), at: line.start + lead };
  };
  let previousDefinition = -2;
  for (const [i, line] of lines.entries()) {
    if (!line.text.includes(']:')) continue;
    DEFINITION_LEAD.lastIndex = 0;
    const lead = DEFINITION_LEAD.exec(line.text)![0].length;
    DEFINITION_LABEL.lastIndex = lead;
    const label = DEFINITION_LABEL.exec(line.text);
    if (!label || inSorted(notProse, line.start + lead)) continue;
    // The address stands after the label, or on the next line.
    let text = line.text.slice(lead + label[0].length);
    let at = line.start + lead + label[0].length;
    if (text.trim() === '') {
      if (i + 1 >= lines.length) continue;
      ({ text, at } = bare(i + 1));
    }
    DEFINITION_ADDRESS.lastIndex = 0;
    const m = DEFINITION_ADDRESS.exec(text);
    if (!m) continue;
    const angle = m[1] !== undefined;
    const address = angle ? m[1]! : m[2]!;
    if (/\s/.test(address) && !angle) {
      const before = i === 0 ? '' : bare(i - 1).text;
      if (before.trim() !== '' && previousDefinition !== i - 1 && !startsBlockAfter(before)) continue;
    }
    previousDefinition = i;
    const from = at + (angle ? 1 : 0);
    out.push({ address: [from, from + address.length], definition: line.start });
  }
  return out;
}

/** An address a link, an image, an autolink, a reference definition or a tag's attribute gives. */
export interface LinkDestination {
  /** Where the address stands in the draft, as typed. */
  start: number;
  end: number;
  /** The address as Pandoc reads it: each backslash escape and character reference decoded, and an e-mail autolink's `mailto:` put in. */
  url: string;
  /** Where the line of the label starts, when the address is a reference definition's (one a link or an autolink gives too is still one). */
  definition?: number;
}

/**
 * Every address `md` links to, in order, as Pandoc reads it: the target of a
 * link or an image (a destination may hold spaces and up to eight line
 * breaks, which are spaces, stand in angle brackets, or sit on a line of its
 * own), an autolink of any scheme (`<tel:+4912345>`, `<irc://host>`: Pandoc
 * links the schemes it knows, and a reader that waited for the list would miss
 * the next one), a link reference definition (its address, which may hold
 * words, on the line or the next, in a block quote or a list item), and the
 * `href`, `src` and like attributes of raw HTML. Code, math and comments hold
 * none, and a citation is no address. A character reference or backslash
 * escape in an address is decoded, so `https&#58;//host` is `https://host`; a
 * percent-encoded character is not (a draft's reader of typed citations stops
 * short of that). An empty address is none. Where the readings of the draft's
 * blocks disagree, an address any of them reads counts, and a one-word
 * definition counts on any line: this reads more than Pandoc, not less, on
 * every shape tests/verify-pandoc-crosscheck.test.ts puts to Pandoc itself.
 * What it leaves out: an address with more than eight line breaks, a
 * definition whose label runs over a line break, and a tag whose attribute
 * holds a blank line.
 *
 * An address is read only where Pandoc reads a link. A title that a line
 * break follows, an address in angle brackets that one follows, and a blank
 * line after the opening parenthesis make no link: what stands there is text,
 * and a quotation or a citation in it is read as any other.
 */
export function linkDestinations(md: string): LinkDestination[] {
  if (lastDestinations?.md === md) return lastDestinations.out;
  const out = readDestinations(md);
  lastDestinations = { md, out };
  return out;
}

// The addresses of the draft read last: a check reads them for its citations
// and again for its links.
let lastDestinations: { md: string; out: LinkDestination[] } | undefined;

function readDestinations(md: string): LinkDestination[] {
  if (!/[<\]]/.test(md)) return [];
  const { links, notProse } = structureOf(md);
  // Each address once, whichever readings found it, in order: null for one that is empty.
  const found = new Map<string, LinkDestination | null>();
  const candidates = [
    ...links.map((address): { address: Range; definition?: number } => ({ address })),
    ...definitionAddresses(md, notProse),
  ].sort((a, b) => a.address[0] - b.address[0] || a.address[1] - b.address[1]);
  for (const { address: [from, to], definition } of candidates) {
    // The address, with no space round it, as a quoted attribute may hold it.
    const span = md.slice(from, to);
    const typed = span.trim();
    const start = from + span.length - span.trimStart().length;
    const end = start + typed.length;
    const key = `${start}:${end}`;
    if (end <= start) continue;
    const earlier = found.get(key);
    if (earlier !== undefined) {
      if (earlier && definition !== undefined) earlier.definition ??= definition;
      continue;
    }
    // A tag's attribute holds character references only: raw HTML has no backslash escapes.
    let k = start - 1;
    while (k >= 0 && (md[k] === ' ' || md[k] === '\t' || md[k] === '\n')) k -= 1;
    const html = md[k] === '"' || md[k] === "'" || md[k] === '=';
    const decoded = html ? decodeEntities(typed) : typed.replace(ADDRESS_ESCAPES, (m, escaped: string | undefined) => escaped ?? decodeEntities(m));
    // A line break in an address is a space to Pandoc, and the block quote marks that start the lines after it are no part of the address.
    let url = decoded.replace(html ? /\s*\n\s*/g : /\s*\n[\s>]*/g, ' ').trim();
    if (url === '') {
      found.set(key, null);
      continue;
    }
    // Pandoc reads `<someone@example.com>` as a link to the address by mail.
    if (md[start - 1] === '<' && md[end] === '>' && EMAIL_ADDRESS.test(url)) url = `mailto:${url}`;
    found.set(key, { start, end, url, ...(definition !== undefined ? { definition } : {}) });
  }
  return [...found.values()].filter((d): d is LinkDestination => d !== null);
}

/**
 * The identifiers `url`, a link's address, holds, each with the text that
 * names it, in order: a DOI, an arXiv ID or a PubMed ID, on its own host or
 * in the path of any other address. An address holds a typed citation
 * wherever the text round it is another reader's to read, as the target of
 * a link in Pandoc's reading is.
 *
 * It runs the identifier patterns alone, and does not read the address
 * through readTypedCitations: that also runs the author and year, entry,
 * numbered and heading patterns, whose rows would be dropped, and their time
 * grows with the square of a long list of names (tests/link-destinations.test.ts).
 * Pass 1 reads each link's address once.
 */
export function identifiersInAddress(url: string): Array<[RawCitationKind, string]> {
  const found: Array<{ at: number; kind: RawCitationKind; raw: string }> = [];
  const taken: Range[] = [];
  for (const p of typedCitationPatterns().raw) {
    if (!isIdentifierKind(p.kind)) continue;
    for (const m of url.matchAll(p.re)) {
      const raw = matchedText(p.kind, m[0]);
      const end = m.index + raw.length;
      if (raw === '' || taken.some(([a, b]) => m.index < b && end > a)) continue;
      taken.push([m.index, end]);
      found.push({ at: m.index, kind: p.kind, raw });
    }
  }
  return found.sort((a, b) => a.at - b.at).map((f): [RawCitationKind, string] => [f.kind, f.raw]);
}

// A line of a fenced div.
const DIV_LINE = /^ {0,3}:{3}/;

/**
 * Whether the block quote read from the line at `start` in `md` may be one:
 * its `>` opens a block, or a list item's text. Pandoc takes a `>` line right
 * under a paragraph's line for text of that paragraph, so what follows it is
 * the writer's. A line of backticks or tildes above it closes a block only
 * where it is code's (`code`).
 */
function mayOpenBlockQuote(md: string, start: number, code: readonly Range[]): boolean {
  if (start === 0 || LEADS_WITH_ITEM_MARKER.test(md.slice(start, start + 40))) return true;
  const from = md.lastIndexOf('\n', start - 2) + 1;
  const above = md.slice(from, start - 1).replace(/\r$/, '');
  return BLANK_TEXT.test(above) || HTML_BLOCK_LINE.test(above) || DIV_LINE.test(above) ||
    (FENCE_LINE.test(above.trimStart()) ? inSorted(code, from) : startsBlockAfter(above));
}

/**
 * Every DOI, arXiv ID, PMID, author-year citation, numeric marker and
 * reference list typed as text in `md`, in document order. The text of a
 * Pandoc citation's prefix, locator and suffix is read like any other (only
 * a cited key, which may look like a DOI, is not), except for the forms of an
 * entry a locator takes (`vol. 2, p. 45`); in a citation's own text, and
 * beside a narrative citation in a bracket that is no cluster (`[@k; Doe,
 * 2019]`, which Pandoc prints as words), an author and year with no bracket
 * count too. Code, a bracket escaped as `\(` or `\[`, a numeric marker in
 * math (`$[1, 2]$`), and one inside a direct quotation (the source's own
 * reference marker, quoted) are skipped. Pandoc prints what is typed in
 * math too, so a prefixed identifier, a link or an author and year there is
 * typed text; only a bare DOI-like number and the volume and page forms of
 * an entry are taken for part of a formula, and then only where Pandoc
 * prints a formula (mathOutsideText). `quotedMarkers` is filled with each
 * numeric marker passed over as a quotation's own, in order: the markers
 * that the check of the quotation against its source covers.
 */
export function findRawCitations(
  md: string,
  cites: readonly Citation[] = findCitations(md),
  opts: RawCitationOptions = {},
  quotedMarkers?: string[],
): RawCitation[] {
  md = withoutStandIns(md);
  const { code, math, notProse, tables, rawFormats } = structureOf(md);
  const spans = cites.map(keySpans);
  const taken: Range[] = [...code, ...spans.flat()];
  // An address a character reference or an escape spells differently from
  // the characters of its identifier is read from its decoded text, and
  // named as typed, whole: the patterns below read the typed characters, and
  // would find none, or only part of it. They find no second row in it.
  const seeded: RawCitation[] = [];
  for (const d of linkDestinations(md)) {
    const typed = md.slice(d.start, d.end);
    if (d.url === typed || taken.some(([a, b]) => d.start < b && d.end > a)) continue;
    const found = identifiersInAddress(d.url)[0];
    if (!found) continue;
    seeded.push({ kind: found[0], start: d.start, end: d.end, raw: typed });
    taken.push([d.start, d.end]);
  }
  const unconverted = new Set([...(opts.unconvertedMath ?? [])].map(spacedTex));
  // Whether `i` falls where Pandoc prints a formula (mathOutsideText), each
  // span of math read only when a match falls in it.
  const formulaParts = new Map<number, Range[]>();
  const inFormula = (i: number): boolean => {
    const k = sortedIndex(math, i);
    if (k < 0) return false;
    let parts = formulaParts.get(k);
    if (parts === undefined) formulaParts.set(k, parts = mathOutsideText(md, [math[k]!], unconverted));
    return inSorted(parts, i);
  };
  // Where the source's own markers are: in a quotation, but for a block quote
  // that may be none. A reader that takes a raw format has no quotation mark
  // in its block: a quotation that opens in one is followed to the block's end
  // only, and one that closes in a block it did not open in is none.
  const block = rawFormats?.code ?? [];
  // A second reading hides a marker only where a citation credits its words
  // and they are enough to check: elsewhere the marker is all that names a
  // source.
  const credited = (q: Quote): boolean =>
    q.citation !== null && wordCount(q.text.replace(/\[[^\]]*\]|\.{3}|…/g, ' ')) >= MIN_SHORT_WORDS;
  const quotations = (): Range[] => findQuotes(md, cites)
    .filter((q) => !SECOND_READINGS.has(q) || credited(q))
    .filter((q) => q.kind === 'inline' || mayOpenBlockQuote(md, q.start, code))
    .flatMap(({ start, end }): Range[] => {
      const opens = sortedIndex(block, start);
      if (opens >= 0) return [[start, Math.min(end, block[opens]![1])]];
      return inSorted(block, end - 1) ? [] : [[start, end]];
    });
  const typedRows = readTypedCitations(md, {
    taken,
    enumerationText: md,
    // Nothing in a note is an entry without a year.
    notes: NOTE_YEAR.test(md) ? noteBodies(md).map((n): Range => [n.start, n.end]) : [],
    marked: (start, end) => asTyped(md, start, end),
    superscripts: [],
    inFormula,
    numericInMath: (i) => inSorted(math, i),
    volumeInMath: (start) => inSorted(math, start),
    inTable: within(() => tables),
    inQuotation: within(quotations),
    inCitation: within(() => cites.map((c): Range => [c.start, c.end])),
    style: opts.style,
    // A citation's own text, and a bracket that is no cluster around a
    // narrative citation, read between their keys.
    texts: () => {
      const led = (start: number): boolean => LEAD_BEFORE.test(md.slice(Math.max(0, start - LEAD_REACH), start));
      const texts = cites.map((c, ci) => ({ start: c.start, end: c.end, keys: spans[ci]!, led: led(c.start) }));
      // Looked up by where they start: each bracket is asked about.
      const clusterStarts = new Set(cites.filter((c) => !c.narrative).map((c) => c.start));
      const narrative = cites.flatMap((c, ci) => (c.narrative ? [{ at: c.start, ci }] : [])).sort((a, b) => a.at - b.at);
      const narrativeStarts = narrative.map((n) => n.at);
      for (const g of bracketGroups(md, notProse)) {
        if (clusterStarts.has(g.start)) continue;
        const inside: Range[] = [];
        for (let k = upperBound(narrativeStarts, g.start); k < narrative.length && narrative[k]!.at < g.end; k += 1) inside.push(...spans[narrative[k]!.ci]!);
        if (inside.length > 0) texts.push({ start: g.start + 1, end: g.end - 1, keys: inside, led: led(g.start) });
      }
      return texts;
    },
    escapes: true,
    mayHead: () => true,
    parted: () => false,
  }, quotedMarkers);
  return seeded.length === 0 ? typedRows : [...typedRows, ...seeded].sort((a, b) => a.start - b.start);
}

/**
 * A bracketed group that was meant as a citation but cannot be read as one:
 * it has no key that parses, or it holds a second key inside one citation.
 */
export interface UnparsedCitation {
  start: number;
  end: number;
  raw: string;
  /** The second key inside one citation of the brackets (`b` in `[@a, @b]`), when that is what is wrong. */
  inner?: string;
}

/**
 * Bracketed groups with an `@` where a citation key should start (`[@ key]`,
 * `[@]`, `[-@]`) that parse as no citation. Pandoc would print them as they
 * stand, so they must not pass as text. An `@` inside a word, as in an email
 * address, is not a citation.
 *
 * And bracketed citations with a second key in one `;`-separated part
 * (`[@a, @b]`, `[see @a and @b]`). Pandoc reads a citation within the
 * citation there. This grammar reads the first key and takes the rest for
 * its suffix, so the export it renders would print the raw `@b`, and the one
 * Pandoc renders would look for a work the paper's reference list was never
 * given.
 */
export function findUnparseableCitations(md: string, cites: readonly Citation[] = findCitations(md)): UnparsedCitation[] {
  // Every bracket reported here holds an `@`.
  if (!md.includes('@')) return [];
  const skip = structureOf(md).notProse;
  const keys = keysAt(md, skip);
  const out: UnparsedCitation[] = [];
  for (const { start, end, inner } of bracketGroups(md, skip)) {
    const cluster = cites.find((c) => !c.narrative && c.start === start);
    if (cluster) {
      // The first `@key` in the brackets that is not the key of one of its parts.
      const own = keySpans(cluster);
      const second = keys.find((k) => k.start > start && k.start < end && !inRanges(own, k.start));
      if (second) out.push({ start, end, raw: md.slice(start, end), inner: second.key });
      continue;
    }
    // An `@` where a key starts (the group's start, a space or `;`, then
    // `-?@`) that opens no narrative citation.
    const unparsed = [...inner.matchAll(/(^|[\s;])-?@/g)]
      .some((a) => !cites.some((c) => c.narrative && c.start === start + a.index + a[0].length));
    if (unparsed) out.push({ start, end, raw: md.slice(start, end) });
  }
  // Brackets that hold other brackets, which the groups above leave out. Where
  // the outer pair is no citation, a pair inside it may be one.
  const within = (pair: BracketPair): void => {
    if (pair.inside.length === 0) return;
    const second = secondKeyAround(md, pair, keys, skip);
    if (second !== null) out.push({ start: pair.start, end: pair.end, raw: md.slice(pair.start, pair.end), inner: second });
    else for (const p of pair.inside) within(p);
  };
  for (const pair of bracketPairs(md, skip)) within(pair);
  return out.sort((a, b) => a.start - b.start);
}

/**
 * The second key in one citation of the brackets `pair`, which hold other
 * brackets (`[@a, p. 3 [emphasis added], and @b]`), or null. Pandoc reads
 * such brackets as a citation when each part between the semicolons outside
 * the inner brackets has a key outside them. It reads none when a key stands
 * right after an inner bracket that is plain text (`[@a, [sic]@b]`), a
 * bracket before `(` or `[` is a link's text, and a note's or a span's
 * brackets hold running text (holdsRunningText). Every other key of `keys`
 * in the brackets, inside an inner bracket or out, is a citation within that
 * citation.
 */
function secondKeyAround(md: string, pair: BracketPair, keys: ReturnType<typeof keysAt>, skip: readonly Range[]): string | null {
  if (md[pair.end] === '(' || md[pair.end] === '[' || holdsRunningText(md, pair.start, pair.end, skip)) return null;
  const held = keys.filter((k) => k.start > pair.start && k.start < pair.end);
  if (held.length < 2) return null;
  const inInner = (i: number): boolean => pair.inside.some((p) => i >= p.start && i < p.end);
  // An inner bracket before `(`, `[` or `{` is a link's or a span's text, not plain text.
  const plainEnds = new Set(pair.inside.filter((p) => !'([{'.includes(md[p.end] ?? ' ')).map((p) => p.end));
  if (held.some((k) => plainEnds.has(md[k.start - 1] === '-' ? k.start - 1 : k.start))) return null;
  const own = new Set<number>();
  let from = pair.start + 1;
  for (let i = from; i < pair.end; i += 1) {
    const partEnds = i === pair.end - 1 || (md[i] === ';' && !inInner(i) && !inSorted(skip, i) && !escapedAt(md, i));
    if (!partEnds) continue;
    const key = held.find((k) => k.start >= from && k.start < i && !inInner(k.start));
    if (!key) return null;
    own.add(key.start);
    from = i + 1;
  }
  return held.find((k) => !own.has(k.start))?.key ?? null;
}

// ---------------------------------------------------------------------------
// Direct quotations
// ---------------------------------------------------------------------------

/**
 * A quotation this long that cites nothing is reported as unattributed (the
 * quote extractor), and one this long between a credited work and a later
 * quotation is read as another quotation, not a term set off in marks.
 */
export const MIN_WORDS = 10;
/** The fewest quoted words Pass 3 checks against a cited work. */
export const MIN_SHORT_WORDS = 3;

// An ellipsis marking words left out: `...`, `…` or `[...]`.
const WORD_BREAK = /\s+|\[?(?:\.{3,}|…)\]?/;

/** The words in `s`: an ellipsis (`...`, `…`, `[...]`) or a lone dash is not one. */
export function wordCount(s: string): number {
  return s.split(WORD_BREAK).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

/** A direct quotation and the citation it is attributed to. */
export interface Quote {
  kind: 'inline' | 'block';
  /** Span of the quotation, quote marks or `>` markers included. */
  start: number;
  end: number;
  /** The quoted words: citations inside removed, whitespace collapsed, closing punctuation dropped. */
  text: string;
  /** The citation the quotation is attributed to, or null when there is none. */
  citation: Citation | null;
  /**
   * The labels of the footnote marks in it that its text leaves out, since
   * Pandoc prints a note's number there (noteMarksOf), when there are any.
   */
  notes?: readonly string[];
  /**
   * Set when the sentence credits `citation` before the quotation, cites
   * another work after it, and a sign between the credit and the quotation may
   * have ended the credit: the citation after it. The sentence does not say
   * which of the two the quotation is from, so neither is its source (see
   * ambiguousCredit). Which works of each citation count as sources, a work a
   * bracket adds with a signal not among them, is the extractor's rule
   * (sourceKeys in quote-extractor.ts), not this reader's.
   */
  rival?: Citation;
  /**
   * Set when `citation` is a note's: the citation as typed in the note. The
   * note's work is credited where its mark stands, which is where `citation`
   * stands.
   */
  noteCitation?: Citation;
  /** `rival` is the work of a note right after the quotation, not one typed in its sentence. */
  rivalFromNote?: true;
  /**
   * `rival` is the work of the dash line under a block quotation, and
   * `citation` that of the sentence that introduces it.
   */
  rivalFromLine?: true;
  /** It cites nothing, and a note that cites nothing follows it: it is listed at any length. */
  noted?: true;
  /**
   * It is credited to nobody although a citation stands beside it, where a
   * reader would take that work as its source: where the citation stands.
   * Such a quotation blocks (creditBeside).
   */
  beside?: Beside;
}

/** Where a citation stands beside a quotation that no rule credits. */
export type Beside =
  /** In the sentence before a block quotation, or before a quotation that is a whole sentence. */
  | 'sentence before it'
  /** On a source line after it: `See [@key, p. 3].`, `(source: [@key])`, or a dash line under a quoted paragraph. */
  | 'source line after it'
  /** In a note whose definition the note reader does not read. */
  | 'note';

/** Where a note is referred to in the text: a footnote's mark or a whole inline note. */
interface NoteMark {
  end: number;
  /** Null for a label whose definition has a citation that the note reader does not read. */
  note: NoteBody | null;
}

/**
 * The notes of a draft as its quotations are credited through them. Pandoc
 * prints a note's text elsewhere and leaves a mark, so a quotation of the text
 * is attributed in `view`, the draft with every note's text blanked, where a
 * note stands for its first citation at its mark, as `[@key]` typed there
 * would. A quotation inside a note is attributed in the draft as typed.
 */
interface DraftNotes {
  view: string;
  /** Each note's own text, sorted and merged. */
  spans: Range[];
  marks: ReadonlyMap<number, NoteMark>;
  /** Where each mark starts, ascending. */
  starts: readonly number[];
  /** Those of the marks with a note that is read, and of those without. */
  citing: readonly number[];
  unread: readonly number[];
  /** Spans in which a note credits nothing on another line: table rows and headings. */
  lineBound: Range[];
}

// A footnote's mark, or what opens its definition. The label is bounded, so
// that a run of marks left open is not read to its end from each.
const ANY_NOTE_MARK = /\[\^([^\]\s]{1,200})\]/g;
const ANY_NOTE_DEFINITION = /\[\^([^\]\s]{1,200})\]:/g;
// How much of a definition the reader does not read is looked at for a citation.
const UNREAD_NOTE_LOOKAHEAD = 1000;

/** `md` with each of `spans` blanked: its line breaks stay, and every other character is `fill`. */
function blanked(md: string, spans: ReadonlyArray<readonly [number, number, string]>): string {
  let out = '';
  for (const [a, b, fill] of spans) {
    if (a < out.length) continue;
    out += md.slice(out.length, a) + md.slice(a, b).replace(/[^\s]/g, fill);
  }
  return out + md.slice(out.length);
}

// The notes of the last draft asked about, so that its callers, one after
// another, map them once.
let lastNotes: { md: string; notes: DraftNotes | null } | null = null;

/** The notes of `md`, or null when it refers to none. */
function draftNotes(md: string): DraftNotes | null {
  if (lastNotes?.md !== md) lastNotes = { md, notes: readDraftNotes(md) };
  return lastNotes.notes;
}

function readDraftNotes(md: string): DraftNotes | null {
  if (!md.includes('[^') && !md.includes('^[')) return null;
  const bodies = noteBodies(md);
  // Pandoc prints the last definition of a label.
  const defined = new Map<string, NoteBody>();
  // Each note's own text, as [from, to, what blanks it]: a definition leaves
  // blank lines, an inline note a word with no stop or comma in it.
  const own: Array<[number, number, string]> = [];
  const inline: NoteBody[] = [];
  let inlineEnd = 0;
  for (const body of bodies) {
    if (body.label !== null) {
      defined.set(body.label, body);
      own.push([md.lastIndexOf('[^', body.start - 1), body.end, ' ']);
    } else if (body.start >= inlineEnd) {
      inline.push(body);
      inlineEnd = body.end;
      own.push([body.start, body.end, 'x']);
    }
  }
  own.sort((a, b) => a[0] - b[0]);
  const spans = mergeRanges([
    ...own.filter(([, , fill]) => fill === ' ').map(([a, b]): Range => [a, b]),
    ...inline.map((b): Range => [b.start - 2, b.end + 1]),
  ]);
  const skip = structureOf(md).notProse;
  const unread = new Set<string>();
  for (const m of md.matchAll(ANY_NOTE_DEFINITION)) {
    if (defined.has(m[1]!) || inSorted(skip, m.index)) continue;
    const text = md.slice(m.index + m[0].length, m.index + m[0].length + UNREAD_NOTE_LOOKAHEAD);
    const blank = text.search(BLANK_LINE);
    if ((blank === -1 ? text : text.slice(0, blank)).includes('@')) unread.add(m[1]!);
  }
  const marks = new Map<number, NoteMark>();
  for (const m of md.matchAll(ANY_NOTE_MARK)) {
    // A mark inside a note is no note: Pandoc prints it as typed.
    if (escapedAt(md, m.index) || inSorted(skip, m.index) || inSorted(spans, m.index)) continue;
    const note = defined.get(m[1]!) ?? null;
    if (note !== null || unread.has(m[1]!)) marks.set(m.index, { end: m.index + m[0].length, note });
  }
  for (const note of inline) {
    const at = note.start - 2;
    if (inSorted(spans, at - 1)) continue;
    marks.set(at, { end: note.end + 1, note });
  }
  if (marks.size === 0 && own.length === 0) return null;
  const view = blanked(md, own);
  const lines = mdLines(view);
  const headings = lines.flatMap((l, i): Range[] =>
    (ATX_HEADING.test(l.text) || (!BLANK_TEXT.test(l.text) && SETEXT_UNDERLINE_LINE.test(lines[i + 1]?.text ?? '')) ? [[l.start, l.end]] : []));
  const starts = [...marks.keys()].sort((a, b) => a - b);
  return {
    view, spans, marks, starts,
    citing: starts.filter((at) => marks.get(at)!.note !== null),
    unread: starts.filter((at) => marks.get(at)!.note === null),
    lineBound: mergeRanges([...tableRanges(view), ...headings]),
  };
}

/** The citations of a draft's text as its notes add to them, for one list of the citations typed in it. */
interface NotedCitations {
  /** The citations typed outside every note. */
  typed: readonly Citation[];
  /** Those and, at each mark, its note's first citation, in order. */
  all: readonly Citation[];
  /** For each citation that stands for a note, the one typed in the note. */
  note: ReadonlyMap<Citation, Citation>;
  /** For each mark whose note cites a work, what stands for it. */
  at: ReadonlyMap<number, Citation>;
  /** Those that stand for a note which gives its work as the source, and does not only remark on it. */
  sources: ReadonlySet<Citation>;
}

// What stands before the first citation of a note that gives a source: nothing
// (`[^1]: @b, p. 3.`), or words that introduce one (`See @b`, `Qtd. in @b`,
// `zitiert nach @b`), after a few of the writer's own at most: up to four that a
// stop ends (`My translation; see @b`, `Fuente: @b`), or a remark on the
// quotation (`Emphasis added, @b`). Any others make it a remark: `Compare @b`,
// `See also @b`, `@b` in a sentence.
// The marks that may open a note are taken whole: none is given back to the words.
const NOTE_OPENER = String.raw`[\s([*_-]`;
const BEFORE_NOTE_WORDS = String.raw`${NOTE_OPENER}*(?!${NOTE_OPENER})`;
// Words that compare are none of the writer's own. `compare` and `contra` do so
// where they open the note's words, or are the whole of their last clause
// (`Emphasis added; compare @b`): `Hard to compare: @b` compares nothing.
const NOTE_COMPARES = String.raw`(?:cfr?|vgl|e\.\s*g|z\.\s*b|s\.\s*a|but\s+see|see\s+also|siehe\s+auch|voir\s+aussi|véase\s+también|vedi\s+anche|zie\s+ook)(?![\p{L}\p{N}])`;
const NOTE_OPPOSES = String.raw`(?:but\s+)?(?:compare|contra)(?![\p{L}\p{N}])`;
const NOTE_OWN_WORD = String.raw`(?![([*_"“„«]*(?:${NOTE_COMPARES}|(?<=[.;:,)—–-][\s)\]([*_-]*)${NOTE_OPPOSES}[\s.;:,)\]([*_-]*$))[^\s.;:]+`;
const NOTE_OWN_WORDS = String.raw`(?:${NOTE_OWN_WORD}(?:[.;:]+,?)?\s+){0,3}${NOTE_OWN_WORD}[.;:]+,?[\s)\]([*_-]*`;
const NOTE_SOURCE_LEAD = String.raw`(?:see(?:\s+(?:especially|esp\.))?|siehe|voir|vedi|véase|zie|from|in|aus|dans|en|n\.|sources?|quelle` +
  String.raw`|(?:as\s+)?(?:quoted|qtd\.|cited|reported|printed)\s+(?:in|by|from)|(?:zitiert|zit\.)\s+(?:nach|in)` +
  String.raw`|cité\s+(?:dans|par)|citado\s+(?:en|por)|citato\s+in|geciteerd\s+(?:in|door))[\s:([*_-]*`;
const SOURCE_NOTE = new RegExp(
  String.raw`^${BEFORE_NOTE_WORDS}(?!${NOTE_OPPOSES})(?:${NOTE_OWN_WORDS}|${QUOTATION_REMARK}[\s,)\]([*_—–-]+)?(?:${NOTE_SOURCE_LEAD})?$`, 'iu');
// Longer than any of those: what stands before the citation is a remark.
const SOURCE_NOTE_LENGTH = 200;

function notedCitations(md: string, notes: DraftNotes, cites: readonly Citation[]): NotedCitations {
  const typed = cites.filter((c) => !inSorted(notes.spans, c.start));
  const starts = cites.map((c) => c.start);
  const note = new Map<Citation, Citation>();
  const at = new Map<number, Citation>();
  const sources = new Set<Citation>();
  for (const [start, mark] of notes.marks) {
    if (mark.note === null) continue;
    const first = cites[upperBound(starts, mark.note.start - 1)];
    if (first === undefined || first.end > mark.note.end) continue;
    const stands: Citation = {
      start, end: mark.end, raw: md.slice(start, mark.end), narrative: false,
      items: first.items.map((i) => ({ ...i, suppressAuthor: false })),
    };
    note.set(stands, first);
    at.set(start, stands);
    if (first.start - mark.note.start <= SOURCE_NOTE_LENGTH &&
      SOURCE_NOTE.test(md.slice(mark.note.start, first.start) + (first.items[0]?.prefix ?? '').slice(0, SOURCE_NOTE_LENGTH))) sources.add(stands);
  }
  return { typed, all: [...typed, ...note.keys()].sort((a, b) => a.start - b.start), note, at, sources };
}

/** What attribution asks of a draft's notes; a draft with none asks nothing. */
type Noting = { notes: DraftNotes; cited: NotedCitations } | null;

// The punctuation that may stand between a closing mark, a note's mark and a citation.
const MARKS_AT = /[\s,.;:*_~]*/y;
// What may stand between a note's mark inside a quotation and the quotation's end.
const ONLY_MARKS = /^[\p{P}\s*_~]*$/u;

/**
 * Past the note marks that start at `from`, and the punctuation between them:
 * where they end, and the citation of the first note among them that gives a
 * source, or else that cites a work.
 */
function pastMarks(md: string, from: number, noting: Noting): { at: number; noted?: Citation; any: boolean } {
  let at = from;
  let noted: Citation | undefined;
  let any = false;
  for (let mark = noting?.notes.marks.get(at); mark; mark = noting?.notes.marks.get(at)) {
    const cited = noting!.cited.at.get(at);
    if (cited && (!noted || (noting!.cited.sources.has(cited) && !noting!.cited.sources.has(noted)))) noted = cited;
    any = true;
    MARKS_AT.lastIndex = mark.end;
    at = mark.end + (MARKS_AT.exec(md)?.[0].length ?? 0);
  }
  return { at, ...(noted ? { noted } : {}), any };
}

/** The marks of `noting` that start in [from, to). */
function marksIn(noting: Noting, from: number, to: number): number[] {
  if (!noting) return [];
  const { starts } = noting.notes;
  return starts.slice(upperBound(starts, from - 1), upperBound(starts, to - 1));
}

/** Whether one of the ascending `at` is in [from, to). */
function anyIn(at: readonly number[], from: number, to: number): boolean {
  const first = at[upperBound(at, from - 1)];
  return first !== undefined && first < to;
}

/** `text` with the note marks and space at its end taken off. */
function withoutEndMarks(text: string, noting: Noting): string {
  let out = text.trimEnd();
  if (!noting) return out;
  for (;;) {
    // Marks do not overlap, so only the last one to start can end the text.
    const last = noting.notes.starts[upperBound(noting.notes.starts, out.length - 1) - 1];
    if (last === undefined || noting.notes.marks.get(last)!.end !== out.length) return out;
    out = out.slice(0, last).trimEnd();
  }
}


/**
 * A quotation mark: the marks that close it, and whether a space may stand
 * inside it. `twoCharacters`: its closer is the one mark `closers` spells in
 * two characters (TeX's `''`), not one of the characters it lists.
 */
interface QuoteMark {
  closers: string;
  spaced: boolean;
  twoCharacters?: true;
  /** A mark that reads only where its shape says it opens and closes (markOpeningAt, markClosesAt). */
  tight?: true;
  /** No other use has the character, so it opens wherever it is tight against what follows. */
  directed?: true;
  /** The closing mark is also the apostrophe, so it closes only where no apostrophe could stand. */
  apostrophe?: true;
}

/**
 * A mark's readings: how it is read first, with no closer where it opens
 * nothing that way, and how it is read over the text those readings leave
 * (`later`).
 */
interface QuoteMarkReadings extends QuoteMark { later?: QuoteMark }

// Straight and curly marks, and the marks other languages quote with:
// guillemets (French « », German » «, and the single ones), low-high marks
// (German „ “, Polish „ ”, and the single ‚ ‘) and corner brackets. Pandoc
// prints all of them as they stand, so a reader takes each for a quotation.
// Guillemets and corner brackets are never apostrophes, and French sets them
// off with spaces.
// Swedish and Finnish open and close with the same mark (”…”, ’…’, »…»),
// some typists double the opening mark (“…“), and ‟…”, 〝…〞 and ＂…＂ are
// marks a word processor or an East Asian keyboard types. Most of those
// characters mostly close a quotation or stand for an apostrophe, so each is a
// second reading, which opens only tight against a word and closes only tight
// against one, and which never replaces a first reading (quotesIn).
const ONLY_LATER = { closers: '', spaced: false } as const;
const tight = (closers: string): QuoteMark => ({ closers, spaced: false, tight: true });
const QUOTE_MARKS: Readonly<Record<string, QuoteMarkReadings>> = {
  '"': { closers: '"”', spaced: false },
  '“': { closers: '”"', spaced: false, later: tight('“') },
  "'": { closers: "'’", spaced: false },
  '‘': { closers: '’\'', spaced: false },
  '„': { closers: '“”"', spaced: false },
  '‚': { closers: '‘’\'', spaced: false },
  '«': { closers: '»', spaced: true },
  '»': { closers: '«', spaced: true, later: tight('»') },
  '‹': { closers: '›', spaced: true },
  '›': { closers: '‹', spaced: true },
  '「': { closers: '」', spaced: true },
  '『': { closers: '』', spaced: true },
  '”': { ...ONLY_LATER, later: tight('”') },
  '’': { ...ONLY_LATER, later: { closers: '’', spaced: false, tight: true, apostrophe: true } },
  '‟': { ...ONLY_LATER, later: { ...tight('”'), directed: true } },
  '〝': { ...ONLY_LATER, later: { ...tight('〞〟'), directed: true } },
  '＂': { ...ONLY_LATER, later: tight('＂') },
};
// TeX's ``double quotes'', which Pandoc prints as two backticks and two apostrophes.
const TEX_QUOTE: QuoteMark = { closers: "''", spaced: false, twoCharacters: true };
// The same as Pandoc's printed prose holds them, each `'` curled.
const PRINTED_TEX_QUOTE: QuoteMark = { closers: '’’', spaced: false, twoCharacters: true };
// The mark Pandoc prints for each straight `"` in a citation's prefix or
// suffix that stands in a double quotation it reads: it can open no second
// one in it, so it prints the closing mark, at an opening and at a closing.
const PRINTED_NESTED_DOUBLE: QuoteMark = { closers: '”', spaced: false };
const NESTED_DOUBLE_OPENING = { mark: PRINTED_NESTED_DOUBLE, width: 1, key: '”' };

// A character reference typed at a given offset, as decodeEntities reads one.
const REFERENCE_AT = new RegExp(CHARACTER_REFERENCE.source, 'y');

/**
 * The character a character reference typed at `i` in `md` names (`&ldquo;`,
 * `&#8220;`, `&#x201C;`), as Pandoc prints it, with the reference's length;
 * null where none is typed there, it is escaped (`\&ldquo;`, which Pandoc
 * prints as typed) or it names no character.
 */
function referenceAt(md: string, i: number): { char: string; width: number } | null {
  if (md[i] !== '&' || escapedAt(md, i)) return null;
  REFERENCE_AT.lastIndex = i;
  const ref = REFERENCE_AT.exec(md)?.[0];
  if (ref === undefined) return null;
  const char = decodeEntities(ref);
  return char === ref ? null : { char, width: ref.length };
}

/**
 * The character at `i` in `md` as Pandoc prints it, and how many characters
 * spell it: the character typed there, or the one a character reference typed
 * there names (referenceAt). A reference that is escaped or names no character
 * is printed as typed, so its `&` is the character. Every reader of a mark or
 * a sign looks through this one function, so a mark or a sign is the same
 * whichever way it is typed: the quotation reader (markOpeningAt,
 * markClosesAt), the sentence reader (sentenceStops) and the credit reader
 * (printedBetween).
 */
function printedAt(md: string, i: number): { char: string; width: number; reference: boolean } {
  const ref = referenceAt(md, i);
  return ref ? { ...ref, reference: true } : { char: md[i] ?? '', width: 1, reference: false };
}

/**
 * `md` from `from` to `to` as Pandoc prints it: each character reference that
 * names a character is that character (`&semi;` is a `;`, `&mdash;` a dash,
 * `&nbsp;` a space), and text that only looks like one (`AT&T;`, `1&2;`) or is
 * escaped (`\&nbsp;`) stays as typed.
 */
function printedBetween(md: string, from: number, to: number): string {
  return md.slice(from, to).replace(CHARACTER_REFERENCE, (m, _name: string, at: number) => referenceAt(md, from + at)?.char ?? m);
}

// Every mark that opens a quotation in a first reading, and every character
// that closes one there.
const OPENING_MARKS: ReadonlySet<string> = new Set(Object.keys(QUOTE_MARKS).filter((m) => QUOTE_MARKS[m]!.closers !== ''));
const CLOSING_MARKS: ReadonlySet<string> = new Set(Object.values(QUOTE_MARKS).flatMap((m) => [...m.closers]));
// What may stand between a stop and the space that follows it, after the
// stop's own words: a closing mark, a closing bracket or an emphasis
// delimiter (`point.”`, `point.)`, `*point.*`). A mark that only a second
// reading closes with (`＂`) is not among them: stray after a stop, it would
// take away the sentence's end, and with it the credit of a quotation read
// without it. It stands after a stop only where it closes a quotation that was
// read (afterClosers' `closing`).
const SENTENCE_CLOSERS: ReadonlySet<string> = new Set([...CLOSING_MARKS, ')', ']', ...EMPHASIS_DELIMITERS]);

// What a second reading's mark may open right after and right before. Before
// it: nothing, space, a bracket, a dash, a slash, a comma, a colon, emphasis,
// a block quote's `>`, another opening mark or a letter of a script written
// without spaces; never another letter, a digit or a stop, which is what the
// same character follows where it closes a quotation, ends a measurement
// (12”) or is an apostrophe (dogs’). After it: anything but space, closing
// punctuation or another closing mark, so that a lone closing mark opens
// nothing.
const TIGHT_BEFORE = /^[\s([{<>,;:*_~/=\-—–‒―«‹“‘„‚"'\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u;
const TIGHT_AFTER = /^(?:\.\.|(?![\s.,;:!?)\]}”»›|>=/\\])[^])/u;
// What no closing mark stands right after: there it opens a quotation.
const NOT_BEFORE_CLOSER = /^[\s([{]?$/u;
// What `’` sets off as an apostrophe at a word's start: English, Dutch and
// other clipped words (’em, ’tis, ’round, ’s avonds, ’t Hooft), and a decade
// or any number (’60s, ’90).
// A single letter, `is`, `re` and `ere` are clipped words only in lower case:
// in capitals they open a sentence (`’Is it …?’`, `’Re-reading …’`).
const CLIPPED_AFTER_APOSTROPHE = /^(?:\p{N}|(?:is|re|ere|[nstkmrd]|[Ee]m|[Ii]m|[Ee]r|[Tt]is|[Tt]was|[Tt]il|[Cc]ause|[Bb]out|[Nn]uff|[Rr]ound|[Cc]ept|[Nn]eath|[Gg]ainst|[Ss]cuse|[Ff]raid|[Aa]ve|[Ee]llo|[Oo]use|[Ee]ad|[Oo]w|[Ll][Ll]|[Vv][Ee]|N(?=[’']))(?![\p{L}\p{N}]))/u;

/** The character right before `i`, a character reference that ends there read as the one it names. */
function printedBefore(md: string, i: number): string {
  if (md[i - 1] === ';') {
    // Only as far back as a reference reaches: a search of the whole draft at
    // every mark takes time that grows with the square of its length.
    const from = Math.max(0, i - 40);
    const k = md.slice(from, Math.max(0, i - 1)).lastIndexOf('&');
    const ref = k >= 0 ? referenceAt(md, from + k) : null;
    if (ref && from + k + ref.width === i) return ref.char;
  }
  return md[i - 1] ?? '';
}

/**
 * The quotation mark that may open a quotation at `i` in `md`, with how many
 * characters spell it, the name of its kind (the mark it is, however it is
 * typed) and whether it is typed as a character reference; null where none
 * may. `later` asks for the mark's second reading (QUOTE_MARKS). In a draft
 * (`references`) a mark may be typed as a character reference; Pandoc's
 * printed prose holds none. No mark opens at the end of a line, or before a
 * space unless its language sets it off with one. A note right after the mark
 * (`notes`, as quotationsInPlainMarks has them) prints its number there, so
 * the mark opens.
 */
function markOpeningAt(
  md: string,
  i: number,
  references: boolean,
  notes?: ReadonlyMap<number, number>,
  later = false,
): { mark: QuoteMark; width: number; key: string; reference: boolean } | null {
  let key = md[i]!;
  let width = 1;
  let mark: QuoteMark | undefined;
  let reference = false;
  if (key === '`') {
    if (later || md[i + 1] !== '`' || md[i + 2] === '`' || md[i - 1] === '`') return null;
    [key, width, mark] = ['``', 2, TEX_QUOTE];
  } else {
    if (references) ({ char: key, width, reference } = printedAt(md, i));
    const readings = QUOTE_MARKS[key];
    mark = later ? readings?.later : readings?.closers ? readings : undefined;
  }
  if (!mark) return null;
  if (mark.tight && !mark.directed && !tightBefore(references ? printedBefore(md, i) : md[i - 1] ?? '')) return null;
  if (notes?.has(i + width)) return { mark, width, key, reference };
  const next = md[i + width];
  if (next === undefined || next === '\n' || (!mark.spaced && /\s/.test(next))) return null;
  if (mark.tight) {
    const printed = references && next === '&' ? printedAt(md, i + width).char : md.slice(i + width, i + width + 12);
    if (!tightAfter(printed, mark.apostrophe)) return null;
  }
  return { mark, width, key, reference };
}

const tightBefore = (before: string): boolean => before === '' || TIGHT_BEFORE.test(before);
const tightAfter = (after: string, apostrophe?: boolean): boolean =>
  TIGHT_AFTER.test(after) && !(apostrophe && CLIPPED_AFTER_APOSTROPHE.test(after));

/**
 * Whether the mark at `i` in Pandoc's printed prose stands tight against the
 * words after it, as an opening mark does, and against those before it, as a
 * closing mark does. `apostrophe`: it is also the apostrophe.
 */
export function markShape(text: string, i: number, apostrophe: boolean): { opens: boolean; closes: boolean } {
  const before = text[i - 1] ?? '';
  return {
    opens: tightBefore(before) && tightAfter(text.slice(i + 1, i + 13), apostrophe),
    closes: tightlyCloses(text, i, 1, before, apostrophe),
  };
}

/**
 * Whether the mark at `j`, `width` characters long and after `before`, stands
 * where a second reading's quotation may close. A double mark closes even
 * before a letter, as “…” does; `’` (`apostrophe`) is an apostrophe there.
 */
function tightlyCloses(md: string, j: number, width: number, before: string, apostrophe?: boolean): boolean {
  return !NOT_BEFORE_CLOSER.test(before) && !(apostrophe && (isWordChar(md[j + width]) || mayBeApostrophe(md, j, width, before)));
}

// The sign that leaves open whether a `’` closes a quotation: words go on
// after it on the same line or the next, with no stop or bracket between
// (the workers’ councils, the clans’, and the bosses’). A full stop, a
// question or exclamation mark, a bracket or the end of the block right after
// it is no apostrophe's.
const WORDS_GO_ON = /^[*_~]{0,3}[,;:]?[*_~]{0,3}(?:[ \t]+|[ \t]*\r?\n[ \t]*(?![ \t\r\n]))[*_~]{0,3}[\p{L}\p{N}]/u;

/**
 * Whether the `’` at `j`, after `before`, may be an apostrophe that ends a
 * word, so that it closes no quotation: it follows a letter or a digit and
 * words go on. A possessive (`the students’ work`), a clipped word (`goin’
 * home`, `ol’ boys`), a transliterated one (`the ’ulama’ of`) and another
 * language's (`un po’ diversa`) all look like this.
 */
function mayBeApostrophe(md: string, j: number, width: number, before: string): boolean {
  const last = /[*_~]/.test(before) ? md.slice(Math.max(0, j - 8), j).replace(/[*_~]+$/, '').slice(-1) : before;
  return isWordChar(last) && WORDS_GO_ON.test(md.slice(j + width, j + width + 24));
}

// A word that ends this way may be a plural possessive or a clipped word
// (`students’`, `goin’`), so a `’` after it does not show that a term closed.
const MAY_DROP_A_LETTER = /(?:s|in)[^\p{L}\p{N}]*$/iu;

/**
 * Reads the `’`s of a `’…’` reading whose words start at `from`, given each
 * offset in turn, and tells where one closed a term set off on its own, so
 * that the opening mark is no quotation's: the offset to go on from, else -1.
 * A `’` that may be an apostrophe (mayBeApostrophe) closed a term where the
 * one word before it cannot have dropped a letter (`’robust’ and`), and
 * where another opening mark follows it within two words held (`’bias’ and
 * ’variance’`, `’deep learning’ and the ’rest’`). A quotation is not checked
 * below three words, so two terms read apart lose no check; read as one they
 * block ordinary prose.
 */
export function apostropheTerm(md: string, from: number, references: boolean): (j: number) => number {
  let ended = -1;
  let words = 0;
  return (j) => {
    if (md[j] !== '’' && !(references && md[j] === '&')) return -1;
    const { char, width } = references ? printedAt(md, j) : { char: md[j], width: 1 };
    if (char !== '’') return -1;
    const before = references ? printedBefore(md, j) : md[j - 1] ?? '';
    if (ended >= 0) {
      return words <= 2 && tightBefore(before) && tightAfter(md.slice(j + width, j + width + 12), true) ? ended : -1;
    }
    if (isWordChar(md[j + width]) || !mayBeApostrophe(md, j, width, before)) return -1;
    const held = printedBetween(md, from, j);
    words = wordCount(held);
    ended = j + width - 1;
    return words === 1 && !MAY_DROP_A_LETTER.test(held) ? ended : -1;
  };
}

/**
 * How many characters spell a mark that closes a quotation `mark` opened, at
 * `j` in `md`, or -1 where none does: one of its closers (typed as a
 * character reference too, in a draft: `references`) after no space unless
 * its language sets it off with one. A closing single mark before a letter
 * is an apostrophe (`'s`); a double one closes even there, as in Pandoc.
 */
function markClosesAt(md: string, j: number, mark: QuoteMark, references: boolean): number {
  let char = md[j]!;
  let width = 1;
  if (mark.twoCharacters) {
    if (!md.startsWith(mark.closers, j)) return -1;
    width = mark.closers.length;
  } else {
    if (references) ({ char, width } = printedAt(md, j));
    if (char.length !== 1 || !mark.closers.includes(char)) return -1;
  }
  if (mark.tight) {
    return tightlyCloses(md, j, width, references ? printedBefore(md, j) : md[j - 1] ?? '', mark.apostrophe) ? width : -1;
  }
  const closesBeforeWord = char === '"' || char === '”';
  return mark.spaced || !(/\s/.test(md[j - 1]!) || (isWordChar(md[j + width]) && !closesBeforeWord)) ? width : -1;
}

// The marks Pandoc pairs itself: a quotation between them is one it reads
// (`Quoted`). It prints one as a plain character where the draft names it
// with a character reference (`&ldquo;`, `&quot;`) or escapes it, and where
// it leaves one unpaired (curled), so the words between two such marks are a
// quotation it reads none in. A straight `'` it prints only where the draft
// escapes or names it, as an apostrophe (`\'`, the escape the verifier's
// reasons advise), so that one opens none.
const PANDOC_PAIRED_MARKS = '"“\'‘';
// A mark that may open a quotation Pandoc reads none in, of those it does not pair.
const PLAIN_OPENING_MARK = new RegExp(`[${[...OPENING_MARKS].filter((m) => !PANDOC_PAIRED_MARKS.includes(m)).join('')}]|\`\``);
// A mark with a second reading that may open one there: after no letter,
// digit or stop.
const LATER_MARKS = Object.keys(QUOTE_MARKS).filter((m) => QUOTE_MARKS[m]!.later).join('');
const LATER_OPENING_MARK = new RegExp(String.raw`(?<![\p{L}\p{N}.,;!?])[${LATER_MARKS}](?=\S)`, 'u');
// A mark it pairs that may open one, out of the quotations it reads.
const PAIRED_OPENING_MARK = new RegExp(`[${PANDOC_PAIRED_MARKS.replace("'", '')}]`, 'g');

/**
 * Whether one of `quotations`, those Pandoc reads, holds the words from `a` to
 * `b` as its own. The words in a citation's own text (`own`: its prefix and
 * suffix) are no part of the quotation around the citation, so there only a
 * quotation that opens in the same text holds them.
 */
export function quotationHolds(
  quotations: ReadonlyArray<readonly [number, number]>,
  a: number,
  b: number,
  own?: readonly [number, number],
): boolean {
  return quotations.some(([x, y]) => x <= a && b <= y && (own === undefined || own[0] <= x));
}

/** A quotation between marks Pandoc prints as they stand, in its printed prose (quotationsInPlainMarks). */
export interface PlainQuotation {
  /** Its spans in order, its marks included, around each note in it. */
  parts: Range[];
  /** Where its words start, past its opening mark, and end, at its closing mark. */
  words: Range;
  /** The citation's own text (`citationTexts`) it stands in, if any. */
  within: readonly [number, number] | undefined;
}

/**
 * The quotations in `text`, Pandoc's printed prose, between quotation marks
 * Pandoc prints as they stand, reading no quotation in them: guillemets,
 * low-high marks, corner brackets and TeX's quotes, and, out of the
 * quotations Pandoc reads (`quotations`), the double and single marks it
 * pairs itself (PANDOC_PAIRED_MARKS), paired by the rules a draft's are
 * (quotesIn). `stops` are the offsets where a block starts or ends, which no
 * quotation runs past. `notes` maps where each note's text starts in `text`
 * to where it ends: it is no part of a quotation its mark stands in, and is
 * read for quotations of its own. In a citation's own text (`citationTexts`)
 * a quotation closes there; out of one, a mark in a citation's text closes
 * nothing. A quotation Pandoc reads holds a mark as its own only when it
 * opens in the same text (the words of a citation's prefix and suffix are no
 * part of the quotation around it), and where it holds a citation's text, a
 * `”` that opens in it is a quotation too: it is how Pandoc prints a straight
 * `"` typed there. The quotations are given in order, and none stands inside
 * another.
 */
export function quotationsInPlainMarks(
  text: string,
  stops: ReadonlySet<number>,
  notes: ReadonlyMap<number, number>,
  citationTexts: ReadonlyArray<readonly [number, number]>,
  quotations: ReadonlyArray<readonly [number, number]>,
): PlainQuotation[] {
  const pandocQuoted = mergeRanges(quotations);
  const citationHull = mergeRanges(citationTexts);
  // The citation's own text that holds `i`, if one does. Most of the prose is
  // in none, and then there is nothing to search for.
  const citationTextAt = (i: number): readonly [number, number] | undefined =>
    inSorted(citationHull, i) ? citationTexts.find(([a, b]) => i >= a && i < b) : undefined;
  // Whether a quotation Pandoc reads holds the mark at `i` as its own.
  const heldByPandoc = (i: number): boolean => {
    const own = citationTextAt(i);
    return own === undefined ? inSorted(pandocQuoted, i) : quotationHolds(quotations, i, i + 1, own);
  };
  // Whether a citation's own text stands in a quotation Pandoc reads.
  const inPandocQuotation = ([a, b]: readonly [number, number]): boolean => quotations.some(([x, y]) => x < a && b <= y);
  // Whether the `”` at `i`, in the citation's own text `within`, opens a
  // quotation Pandoc prints there: it is what it prints for a straight `"`
  // typed in a quotation it reads, after a space or a bracket, before a word.
  const opensNestedDouble = (i: number, within: readonly [number, number] | undefined): boolean => {
    if (!within || (i > within[0] && !/[\s(\[,;:]/.test(text[i - 1]!))) return false;
    const next = text[i + 1];
    return next !== undefined && (notes.has(i + 1) || !/[\s”]/.test(next)) && inPandocQuotation(within);
  };
  // Most prose holds none of those marks, or only in quotations Pandoc reads,
  // and then no character need be read.
  const secondReadings = LATER_OPENING_MARK.test(text);
  if (!PLAIN_OPENING_MARK.test(text) && !secondReadings
    && [...text.matchAll(PAIRED_OPENING_MARK)].every((m) => heldByPandoc(m.index))
    && !citationTexts.some(([a, b]) => text.slice(a, b).includes('”') && inPandocQuotation([a, b]))) return [];
  const out: PlainQuotation[] = [];
  // The quotations of the first readings, which the second ones leave as they
  // are: what they hold, and where they close.
  const first = { parts: [] as Range[], closers: new Set<number>() };
  let firstSpans: Range[] = [];
  const read = (from: number, to: number, later: boolean): void => {
    // Where a mark out of any citation's text found no closer, up to where
    // its block ends: a later mark of its kind there finds none either.
    const unclosed = new Map<string, { from: number; to: number }>();
    for (let i = from; i < to; i += 1) {
      const noteEnd = notes.get(i);
      if (noteEnd !== undefined) {
        read(i + 1, noteEnd, later);
        i = noteEnd - 1;
        continue;
      }
      const plain = markOpeningAt(text, i, false, notes, later);
      if (!plain && (later || text[i] !== '”')) continue;
      const within = citationTextAt(i);
      const opening = plain ?? (opensNestedDouble(i, within) ? NESTED_DOUBLE_OPENING : null);
      if (!opening) continue;
      // A second reading stands in no quotation read before it, Pandoc's own
      // included.
      if (later && (heldByPandoc(i) || inSorted(firstSpans, i))) continue;
      const { width, key } = opening;
      // In a quotation Pandoc reads, a double or single mark is its own.
      if (key === "'" || (PANDOC_PAIRED_MARKS.includes(key) && heldByPandoc(i))) continue;
      const mark = opening.mark === TEX_QUOTE ? PRINTED_TEX_QUOTE : opening.mark;
      if (width === 2 && isWordChar(text[i - 1])) continue;
      const known = within ? undefined : unclosed.get(key);
      if (known && i > known.from && i < known.to) continue;
      const limit = within ? within[1] : to;
      // The quotation's parts so far, around each note in it, and those notes.
      const parts: Range[] = [];
      const inside: Range[] = [];
      let start = i;
      let close = -1;
      let j = i + width;
      const term = mark.apostrophe ? apostropheTerm(text, j, false) : undefined;
      let past = -1;
      for (; j < limit; j += 1) {
        const end = notes.get(j);
        if (end !== undefined) {
          parts.push([start, j]);
          inside.push([j + 1, end]);
          start = end;
          j = end - 1;
          continue;
        }
        if (stops.has(j)) break;
        past = term === undefined ? -1 : term(j);
        if (past >= 0) break;
        // No mark here is typed as a reference, so its closer is as wide as it is.
        if (markClosesAt(text, j, mark, false) < 0 || (!within && inRanges(citationTexts, j))) continue;
        // A second reading takes no mark that closes a quotation of its own.
        if (later && (first.closers.has(j) || heldByPandoc(j))) continue;
        close = j;
        break;
      }
      if (past >= 0) {
        i = past;
        continue;
      }
      if (close === -1) {
        if (!within) unclosed.set(key, { from: i, to: j });
        continue;
      }
      const end = close + width;
      // A second reading of fewer than two words is a mark set around a term.
      if (!later || wordCount(text.slice(i + width, close)) >= 2) {
        out.push({ parts: [...parts, [start, end]], words: [i + width, close], within });
        if (!later) {
          first.parts.push(...parts, [start, end]);
          first.closers.add(close);
        }
      }
      for (const [a, b] of inside) read(a, b, later);
      i = end - 1;
    }
  };
  read(0, text.length, false);
  if (secondReadings) {
    // Searched at every mark of the second readings, which add nothing to it;
    // a note's quotations come out of order, so it is sorted first.
    firstSpans = mergeRanges(first.parts);
    read(0, text.length, true);
  }
  return out.sort((a, b) => a.parts[0]![0] - b.parts[0]![0]);
}

// Words clipped with a leading apostrophe ('em, 'tis, rock 'n' roll) and a
// decade ('90s): the apostrophe is part of the word, not an opening quote
// mark. A capital after the mark opens a quotation (`'Cause and effect ...'`,
// `'Til the end ...'`), except in 'Tis and 'Twas, which open a sentence
// clipped as well. Pandoc opens a single mark before any other character but
// a space, a bracket, an ellipsis, a digit or emphasis included, so the
// grammar does too.
const CLIPPED_WORD = /^(?:em|tis|twas|til|cause|n|bout|nuff|Tis|Twas|\d\ds)(?![\p{L}\p{N}])/u;
// Where Pandoc may close a single quotation: a ' or ’ after a non-space and
// before no letter or digit.
const MAY_CLOSE_SINGLE = /(?<=\S)['’](?![\p{L}\p{N}])/gu;

// A backslash before ASCII punctuation, which prints the character it escapes.
export const ESCAPED_PUNCT = new RegExp(String.raw`\\([${ASCII_PUNCT}])`, 'g');
// An address reads a backslash escape or a character reference as the
// character it names.
const ADDRESS_ESCAPES = new RegExp(`${ESCAPED_PUNCT.source}|${CHARACTER_REFERENCE.source}`, 'g');
// What Pandoc prints otherwise than typed in a quotation's text, code and
// math included: a backslash escape, and a character reference (`&rsquo;`,
// `&#8209;`) as decodeEntities reads one, outside a code span. A code span, an
// escaped `\&` and a name HTML does not define are printed as typed. A run of
// backticks that no run as long closes is not code, though its last backtick
// may open a shorter span, as in Pandoc.
const CODE_SPAN_SRC = String.raw`(\x60+)(?!\x60)[\s\S]*?(?<!\x60)\1(?!\x60)`;
const TYPED_CHARACTER = new RegExp(`${CODE_SPAN_SRC}|${ESCAPED_PUNCT.source}|${CHARACTER_REFERENCE.source}`, 'g');
const printedCharacters = (text: string): string => text.replace(TYPED_CHARACTER, (m, code: string | undefined, escaped: string | undefined) =>
  code !== undefined ? m : escaped ?? decodeEntities(m));
// And in prose alone: Pandoc's smart punctuation prints `--` as an en dash and
// `---` as an em dash, and a `<br>` with a space or a line break on a side as
// that space (LINE_BREAK). In a formula a `-` is a minus sign.
const TYPED_IN_PROSE = new RegExp(
  `${CODE_SPAN_SRC}|${String.raw`\$\$?(?![\s$])(?:[^$\\]|\\[\s\S])*?(?<!\s)\$\$?(?!\d)`}|${ESCAPED_PUNCT.source}|${CHARACTER_REFERENCE.source}|-{2,3}|<br[ \\t]*\\/?>`,
  'gi',
);

/** `text`, words of a quotation, as Pandoc prints it. */
function printedWords(text: string): string {
  return text.replace(TYPED_IN_PROSE, (m, ...rest: unknown[]) => {
    if (m === '---') return '—';
    if (m === '--') return '–';
    if (m[0] !== '<') return printedCharacters(m);
    const at = rest.find((x): x is number => typeof x === 'number')!;
    return /\s/.test(text[at - 1] ?? '') || /\s/.test(text[at + m.length] ?? '') ? ' ' : m;
  });
}

// What stands for a footnote's mark that a quotation leaves out, one for each
// of its characters, until its dashes are read: a character no text holds.
const MARK_LEFT_OUT = '\uFFFE';
// A footnote's definition, or a line that may be one, wherever it stands; and
// one with no text on its line, which takes the block under it.
const NOTE_DEFINED = /\[\^[^\]\n]*\]:/;
const NOTE_DEFINED_BELOW = /\[\^[^\]\n]*\]:\s*$/;
// Footnote marks side by side.
const NOTE_MARKS = new RegExp(String.raw`(?:\[\^${PLAIN_NOTE_LABEL}\])+`, 'gu');

/**
 * The spans of the lines `ls` that may be a footnote's text, read widely:
 * from any line that holds what looks like a definition to the end of its
 * block, the block under it where it has no text of its own, and every later
 * block that is indented. Pandoc prints a mark there as typed.
 */
function mayBeNoteText(ls: readonly MdLine[]): Range[] {
  // For each line, the first line of the block under its own, and the last
  // line of its block and of the indented ones right under it.
  const under = new Int32Array(ls.length + 1).fill(ls.length);
  const last = new Int32Array(ls.length + 1).fill(ls.length - 1);
  for (let i = ls.length - 1, next = ls.length; i >= 0; i -= 1) {
    if (BLANK_TEXT.test(ls[i]!.text)) continue;
    const inBlock = next === i + 1 && next < ls.length;
    under[i] = inBlock ? under[next]! : next;
    last[i] = inBlock || (next < ls.length && indentWidth(ls[next]!.text) > 0) ? last[next]! : i;
    next = i;
  }
  const out = ls.flatMap(({ start, text }, i): Range[] =>
    (NOTE_DEFINED.test(text) ? [[start, ls[NOTE_DEFINED_BELOW.test(text) ? last[under[i]!]! : last[i]!]!.end]] : []));
  return mergeRanges(out);
}

/**
 * The footnote marks of `md` (`[^1]`) that surely print as a note's number
 * and nothing else: the label is one a definition surely defines
 * (sureBlocks), the mark stands above anything that may run on, outside code,
 * markup, a table, any bracket and any text that may itself be a note's, and
 * leaving it out joins no two words, digits or a sign and its number. Pandoc
 * prints every other mark as typed, or may, and there it is part of the words.
 */
function noteMarksOf(md: string): Array<{ start: number; end: number; labels: string[] }> {
  const { sure, notProse, pandocNotProse } = structureOf(md);
  if (sure.notes.size === 0) return [];
  const noteText = mayBeNoteText(mdLines(md));
  const paragraph = paragraphsOf(md);
  const out: Array<{ start: number; end: number; labels: string[] }> = [];
  for (const m of md.matchAll(NOTE_MARKS)) {
    const start = m.index;
    const end = start + m[0].length;
    const labels = [...m[0].matchAll(/\[\^([^\]]+)\]/g)].map((l) => l[1]!);
    const before = md[start - 1] ?? ' ';
    const after = md.slice(end, end + 8);
    if (end > sure.limit || !labels.every((l) => sure.notes.has(l)) || escapedAt(md, start) || '^!]['.includes(before) || /^[([{]/.test(after)) continue;
    if (!/[\s"“‘«„‚»‹›>]/u.test(before) && /^(?:[\p{L}\p{N}]|[^\s\p{L}\p{N}]+\p{N})/u.test(after)) continue;
    if ([notProse, pandocNotProse, noteText].some((ranges) => inSorted(ranges, start))) continue;
    const p = paragraph(start);
    if (p.table || p.other < start || mayBeInBrackets(p, start)) continue;
    out.push({ start, end, labels });
  }
  return out;
}

/** A draft as its quotations are read with the footnote marks they leave out. */
interface NotedDraft {
  /** The draft with each of those marks as MARK_LEFT_OUT, as long as it was. */
  worded: string;
  /** The labels of the marks from `a` to `b`, where there are any. */
  notesIn: (a: number, b: number) => Pick<Quote, 'notes'>;
}

/** `md` with the marks noteMarksOf finds in it. */
function notedDraft(md: string): NotedDraft {
  const marks = noteMarksOf(md);
  const markStarts = marks.map((m) => m.start);
  let worded = '';
  for (const m of marks) worded += md.slice(worded.length, m.start) + MARK_LEFT_OUT.repeat(m.end - m.start);
  worded += md.slice(worded.length);
  const notesIn = (a: number, b: number): Pick<Quote, 'notes'> => {
    const notes = marks.slice(upperBound(markStarts, a - 1), upperBound(markStarts, b - 1)).flatMap((m) => m.labels);
    return notes.length > 0 ? { notes } : {};
  };
  return { worded, notesIn };
}

/**
 * The words of a quotation, typed as `inner`, as Pandoc prints them, so that
 * Pass 3 compares what the reader sees ("Horton&rsquo;s" is "Horton’s", and
 * `1479--1495` has an en dash): the citations in it and the footnote marks
 * left out (MARK_LEFT_OUT) removed.
 */
function quoteText(inner: string): string {
  // Last first, on the text already edited, and not through replaceCitations:
  // a braced narrative key can wrap a cluster (`@{foo [@bar] baz}`), and
  // walking overlapping citations forward puts part of one back. A text with
  // no `@` cites nothing, and the structure memo keeps the draft's.
  let text = inner;
  const saved = lastStructure;
  const cites = inner.includes('@') ? citationsInFragment(inner) : [];
  lastStructure = saved;
  for (const c of cites.reverse()) text = text.slice(0, c.start) + text.slice(c.end);
  // The marks are removed once the dashes are read, so that one joins no two hyphens beside it.
  return printedWords(text).replaceAll(MARK_LEFT_OUT, '').replace(/\s+/g, ' ').trim().replace(/[\s.,;:]+$/u, '');
}

// A block quote's `>`: after at most three spaces, or in a list item, after
// its markers and indentation (`- > ...`, `1. > ...`, `    > ...`).
const ITEM_MARKER_AND_SPACE = String.raw`(?:(?:[-*+]|\(?(?:${ORDINAL})[.)])[ \t]+)`;
const QUOTE_LINE = new RegExp(String.raw`^[ \t]*${ITEM_MARKER_AND_SPACE}*> ?`);
// A line that leads with a list item's marker: a `>` line that does starts
// that item's own block quote.
const LEADS_WITH_ITEM_MARKER = new RegExp(String.raw`^[ \t]*${ITEM_MARKER_AND_SPACE}`);

/**
 * Markdown block quotes: runs of `>` lines and the lines that continue them
 * up to a blank line. A `>` line that opens a new list item starts that
 * item's own block quote.
 */
function blockQuoteSpans(md: string, notProse: (i: number) => boolean): Array<{ start: number; end: number; inner: string }> {
  const lines = mdLines(md);
  const out: Array<{ start: number; end: number; inner: string }> = [];
  for (let i = 0; i < lines.length; i += 1) {
    const first = lines[i]!;
    const opening = QUOTE_LINE.exec(first.text);
    if (!opening || notProse(first.start + opening[0].trimEnd().length - 1)) continue;
    const body: string[] = [];
    let j = i;
    for (; j < lines.length; j += 1) {
      const l = lines[j]!;
      const marker = QUOTE_LINE.exec(l.text);
      if (marker && j > i && LEADS_WITH_ITEM_MARKER.test(l.text)) break;
      if (marker) body.push(l.text.slice(marker[0].length));
      // As in Pandoc, any line up to a blank one continues the quote.
      else if (l.text.trim() !== '') body.push(l.text);
      else break;
    }
    const last = lines[j - 1]!;
    out.push({ start: first.start, end: last.end, inner: body.join('\n') });
    i = j - 1;
  }
  return out;
}

/**
 * The citation typed at `at`, right where a quotation's work may stand. A bare
 * `-@key` begins at its `@` here: Pandoc reads a hyphen and a narrative
 * citation and prints `-Author (year)` (only in `[-@key]` does the `-` leave
 * the author out). A dash of another kind is not passed over.
 */
function citationAt(md: string, cites: readonly Citation[], at: number): Citation | undefined {
  const found = cites[firstFrom(cites, at)];
  return found && (found.start === at || (found.start === at + 1 && md[at] === '-' && md[at + 1] === '@')) ? found : undefined;
}

/** A citation of the prose, and where what it stands in ends: its parenthesis, or itself. */
type CitedThere = { citation: Citation; end: number };

/**
 * The citation that opens the parenthesis at `at`, where the parenthesis holds
 * nothing but citations and their locators: `(@b)`, `(-@b, p. 4)`,
 * `(@b [p. 4]; @c)`. It is the work named there, however long the parenthesis
 * is. One that goes on in words (`(@b disagrees)`) is a remark about that
 * work, and `(see @b)` opens with words: neither names the quotation's source.
 */
function openingParenthesis(md: string, cites: readonly Citation[], at: number): CitedThere | undefined {
  if (md[at] !== '(') return undefined;
  const past = (re: RegExp, from: number): number => {
    re.lastIndex = from;
    return from + (re.exec(md)?.[0].length ?? 0);
  };
  const first = citationAt(md, cites, past(/\s*/y, at + 1));
  for (let c = first; c !== undefined;) {
    let i = past(/\s*/y, c.end);
    // A comma and a locator, with nothing after it.
    const typed = /,([^();]*)(?=[);])/y;
    typed.lastIndex = i;
    const m = typed.exec(md);
    if (m) {
      const { locator, suffix } = parseLocator(m[0]);
      if (locator !== undefined && suffix === undefined) i += m[0].length;
    }
    if (md[i] === ')') return { citation: first!, end: i + 1 };
    c = md[i] === ';' ? citationAt(md, cites, past(/\s*/y, i + 1)) : undefined;
  }
  return undefined;
}

// The sentence goes on after a citation with a word: `@b disagrees`,
// `@b, however,`, `@b's reply`, `*@b* disagrees`.
const SENTENCE_GOES_ON = /^[*_~]*(?:['’]s)?[ \t\r]*,?[ \t\r]*\n?[ \t]*[*_~]*\p{L}/u;

// Words about the quotation after its source, which end there: `@b, emphasis added.`
const REMARK_ENDS = new RegExp(String.raw`^${QUOTATION_REMARK}\s*(?:[.,;:)\]]|$)`, 'iu');

// The end of the clause a place in a work stands in.
const PLACE_ENDS = String.raw`(?=(?:\.(?!\s+\p{Ll})|[;)\]|])(?:[\s*_)\]|^[]|$)|[\^[]|\s*$|\s*\n\s*\n)`;
// A place the locators do not read, up to the end of its clause: `S. 4.`,
// `pp. 4ff.`, `xii.`, `passim.` The names are a closed list, and a roman numeral
// with none is a small one of two letters at least, of i, v, x and l: `mi`, `di`
// and `mix` are words, and so is what stands before a number (`in 1999.`,
// `found 12.`, `c. 1999.`).
const PLACE_NAME = String.raw`(?:(?:S|Ss|pp?|p[áa]gs?|fols?|Bl|Sp|Rn|Rz|Abb|Anm|Kap|Bd|cap|locs?|sigs?|str|blz|ll?|vv?|nn?|art)\.|§§?|¶¶?|(?:Seiten?|Blatt|pages?|p[áa]ginas?|pagin[ae]|bladzijden?)(?!\p{L}))`;
// `f.` and `ff.`, whose stop may stand before another mark.
const PLACE_FOLLOWING = String.raw`\s*ff?(?!\p{L})(?:\.(?=;))?`;
const PLACE_NUMBER = String.raw`(?:\p{Lu}{0,2}\d{1,5}[a-z]{0,2}|${ROMAN})(?![\p{L}\p{N}])`;
const IBID = String.raw`ibid(?:em)?|ebd|ebenda`;
const OTHER_PLACE = new RegExp(
  String.raw`^(?:passim|${IBID}|(?:${PLACE_NAME}\s*|(?=\d|[ivxl]{2,}(?!\p{L})))${PLACE_NUMBER}(?:\s*[-–—,&]\s*${PLACE_NUMBER})*(?:${PLACE_FOLLOWING})?)${PLACE_ENDS}`, 'u');
// What may stand before a place that is no bare number: `@b, esp. p. 4`.
const PLACE_LEAD = /^(?:esp\.|especially|bes\.|besonders|here|hier|at)\s+(?!\d)/u;
const PLACE_CLOSES = new RegExp(String.raw`^${PLACE_ENDS}`, 'u');
const FOLLOWING_PAGES = new RegExp(String.raw`^${PLACE_FOLLOWING}${PLACE_ENDS}`, 'u');

/** What is left of `text`, which follows a citation, after the place in the work it opens with; null where it opens with none. `comma`: a comma stood before it. */
function afterPlace(text: string, comma: boolean): string | null {
  const typed = splitLabel(text);
  if (typed.value !== '') return typed.remainder.replace(FOLLOWING_PAGES, '');
  if (!comma) return null;
  const words = text.replace(PLACE_LEAD, '');
  const { label, remainder } = splitLabel(words);
  if (label !== undefined && PLACE_CLOSES.test(remainder)) return remainder;
  const other = OTHER_PLACE.exec(words);
  return other ? words.slice(other[0].length) : null;
}

/** Where a bare citation that ends at `end` is over: past the marks of its emphasis, and past a locator in brackets that they part from its key (`*@b* [p. 4]`). */
function pastKey(md: string, end: number): number {
  return end + /^(?:[*_~]+(?:[ \t]*\[(?!\^)[^\]@\n]{0,60}\](?!\())?)?/.exec(md.slice(end, end + 80))![0].length;
}

/**
 * Whether the bare citation `c` (`@b`, `-@b [p. 4]`) is followed by words of
 * its sentence, as its subject is. A place in the work typed there (`@b, p. 4`)
 * is none, and neither are words about the quotation (`@b [p. 4], emphasis added.`).
 */
function goesOn(md: string, c: Citation): boolean {
  if (!c.narrative) return false;
  const past = pastKey(md, c.end);
  // The end of the look is no end of the clause.
  const rest = md.slice(past, past + 80) + (past + 80 < md.length ? 'x' : '');
  if (!SENTENCE_GOES_ON.test(rest)) return false;
  const words = rest.replace(/^\s*,?\s*/, '');
  return afterPlace(words, /^\s*,/.test(rest)) === null && !REMARK_ENDS.test(words);
}

// What may follow the last of a quotation's words: its closing mark and what
// stands with it. A second reading may close with a mark that in a first
// reading's words is one of the words' own.
const afterLastWord = (more: string): RegExp => new RegExp(String.raw`(?:\[\^[^\]]*\]|[\s*_~)\]"'“”‘’«»‹›${more}])+$`, 'u');
const AFTER_LAST_WORD = afterLastWord('');
const AFTER_LAST_WORD_LATER = afterLastWord('‟〝〞〟＂');

/**
 * The mark that ends the quoted words of the inline quotation at [start, end):
 * the last character Pandoc prints inside its closing mark.
 */
function lastQuoted(md: string, start: number, end: number, secondReading: boolean): string {
  return printedBetween(md, Math.max(start, end - 80), end).replace(secondReading ? AFTER_LAST_WORD_LATER : AFTER_LAST_WORD, '').slice(-1);
}

// A dash that opens a source line, typed or as a character reference.
const SOURCE_DASH = String.raw`(?:---?(?!-)|[—–]|&(?:mdash|ndash|#821[12]);)`;
// What opens a source line under a quotation: a dash, in emphasis or not
// (`*— Ada Lovelace [@k]*`), then a name or a citation.
const DASH_LINE = new RegExp(String.raw`[*_]{0,3}${SOURCE_DASH}[ \t]*(?=[^\s\-—–|])`, 'y');

/** Where the words of a source line that starts at `at` start, past its dash, or null where none starts there. */
export function afterSourceDash(md: string, at: number): number | null {
  DASH_LINE.lastIndex = at;
  return DASH_LINE.test(md) ? DASH_LINE.lastIndex : null;
}

/** Where the paragraph that holds `at` ends: the start of the next one, or `length`. */
function paragraphBreakAfter(breaks: readonly number[], at: number, length: number): number {
  return breaks[upperBound(breaks, at)] ?? length;
}

/** The first citation in the paragraph that opens at `at`, where that opens with a dash. */
function dashLineCitation(md: string, at: number, cites: readonly Citation[], breaks: readonly number[]): Citation | undefined {
  DASH_LINE.lastIndex = at;
  if (!DASH_LINE.test(md)) return undefined;
  const to = paragraphBreakAfter(breaks, at, md.length);
  const first = cites[firstFrom(cites, at)];
  return first !== undefined && first.start < to ? first : undefined;
}

/** The index of the first of `cites`, in order, that starts at or after `at`. */
function firstFrom(cites: readonly Citation[], at: number): number {
  let lo = 0;
  for (let hi = cites.length; lo < hi;) {
    const mid = (lo + hi) >> 1;
    if (cites[mid]!.start < at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The citations of `cites`, in order, that start at or after `from` and before `to`. */
function startingIn(cites: readonly Citation[], from: number, to: number): Citation[] {
  return cites.slice(firstFrom(cites, from), firstFrom(cites, to));
}

/**
 * The citation in the paragraph before `at` that introduces what follows it:
 * the last one, where the paragraph ends in a colon or a comma
 * (`As @key argues:`, `In their words [@key, p. 3],`).
 */
function introducedBy(md: string, at: number, cites: readonly Citation[], breaks: readonly number[], noting: Noting): Citation | undefined {
  const before = md.slice(0, at).trimEnd();
  if (!/[:,]$/.test(withoutEndMarks(before, noting))) return undefined;
  const from = paragraphStart(breaks, before.length);
  for (let k = firstFrom(cites, before.length + 1) - 1; k >= 0 && cites[k]!.start >= from; k -= 1) {
    if (cites[k]!.end <= before.length) return cites[k];
  }
  return undefined;
}

/**
 * The sentence of `md` that ends where the text before the quotation at
 * `start` does, its introduction; `forRemoval` as sentenceSpan takes it.
 */
export function introductionSpan(
  md: string, start: number, cites: readonly Citation[], breaks: readonly number[], forRemoval = false,
): [number, number] {
  const end = md.slice(0, start).trimEnd().length;
  return sentenceSpan(md, end - 1, end, cites, breaks, [], forRemoval);
}

/** The citation a block quotation is attributed to. */
function blockAttribution(
  md: string,
  start: number,
  end: number,
  cites: readonly Citation[],
  breaks: readonly number[],
  noting: Noting,
): { citation: Citation | null; rival?: Citation; rivalFromLine?: true } {
  // A citation inside the block, usually on its last line.
  const inside = startingIn(cites, start, end);
  if (inside.length > 0) {
    // One typed right before a note's mark is the block's own, not the note's.
    const last = inside.at(-1)!;
    const before = inside.at(-2);
    return { citation: before && noting?.cited.note.has(last) && !noting.cited.note.has(before) && ONLY_MARKS.test(md.slice(before.end, last.start))
      ? before : last };
  }
  // A source line under it: a paragraph that opens with a dash and names the work.
  const next = end + (/^\s*/.exec(md.slice(end))?.[0].length ?? 0);
  const named = dashLineCitation(md, next, cites, breaks);
  if (named) {
    // The sentence that introduces the block may name another work: two works
    // could be the source. A citation in an earlier sentence introduces nothing.
    const intro = introducedBy(md, start, cites, breaks, noting);
    const other = intro && !intro.items.some((i) => named.items.some((n) => n.key === i.key));
    return other && intro.start >= introductionSpan(md, start, cites, breaks)[0]
      ? { citation: intro, rival: named, rivalFromLine: true }
      : { citation: named };
  }
  const intro = introducedBy(md, start, cites, breaks, noting);
  // A citation that opens the next paragraph: `[@key, p. 4]` on its own line.
  // A bare one that is the subject of a sentence there (`@b disagrees`) leaves
  // an introduced quotation to its introduction.
  const bare = citationAt(md, cites, next + /^[*_~]{0,3}/.exec(md.slice(next, next + 3))![0].length);
  const opening = bare ?? openingParenthesis(md, cites, next)?.citation;
  if (opening && !(intro && bare && goesOn(md, bare))) return { citation: opening };
  return { citation: intro ?? null };
}

// What may stand before a quotation that opens its paragraph: emphasis, or a list item's marker.
const OPENS_PARAGRAPH = new RegExp(String.raw`^[ \t\n]*${ITEM_MARKER_AND_SPACE}?[*_~]*$`);

// A parenthesis short enough to be a page note or an aside (`(p. 4)`,
// `(emphasis added)`), one that holds no clause of its own. The reader skips
// it after a quotation's closing mark and does not read it as a sign before
// the opening one.
const SHORT_PAREN = String.raw`\([^()\n]{0,40}\)`;
// What may stand between a quotation's closing mark and the citation it takes.
const MARKS_AFTER = String.raw`^[\s,.;:*_~]*`;
const BEFORE_PAREN = new RegExp(MARKS_AFTER);
const AFTER_MARK = new RegExp(String.raw`${MARKS_AFTER}(?:${SHORT_PAREN}[\s,.;:]*)?`);
const SHORT_PARENS = new RegExp(SHORT_PAREN, 'g');

// How far a clause's end is looked for after a citation.
const CLAUSE_LOOKAHEAD = 400;
// The end of a clause after a citation: a stop that opens no ellipsis, a
// semicolon, a table cell's edge, the next item of a list, or the end of the
// paragraph.
const CLAUSE_ENDS_HERE = /^[\s*_~)\]"'”’»›\\]*?(?:[.?!](?!\.)|[;|]|\n[ \t]*(?:(?:[-*+]|#{1,6}|\d+[.)])[ \t]|\r?\n)|$)/;

/** Whether nothing but a locator, note marks and closing marks stands between a citation that ends at `end` and the end of its clause. */
function endsItsClause(md: string, end: number, breaks: readonly number[], noting: Noting): boolean {
  // No further than a locator and the marks after a note's mark may reach.
  const last = paragraphBreakAfter(breaks, end, md.length);
  const to = Math.min(last, end + CLAUSE_LOOKAHEAD);
  let at = Math.min(last, pastKey(md, end));
  const rest = md.slice(at, to);
  const typed = rest.replace(/^\s*,\s*/, '');
  const left = typed === rest ? null : afterPlace(typed, true);
  if (left !== null) at += rest.length - left.length;
  for (let mark = noting?.notes.marks.get(at); mark; mark = noting?.notes.marks.get(at)) at = mark.end;
  // Where the look ends before the paragraph does, its end is no clause's.
  const seen = Math.min(last, at + CLAUSE_LOOKAHEAD);
  return CLAUSE_ENDS_HERE.test(md.slice(at, seen) + (seen < last ? 'x' : ''));
}

/**
 * Whose a quotation that ends at `end` is, where its note cites a work and
 * the citation `c` is found right after it too: a `[...]`, a `@b` typed in the
 * prose, or the first in a parenthesis of citations (`inParens`), which ends at
 * `there.end`. `last` is the mark the quoted words end in.
 *
 * - `typed`: `c` was typed for it, right after the closing mark, or after the
 *   mark of a note that remarks on it: `"..." [@b][^1]`, `"..."[^1] [@b, p. 4]`
 *   with `[^1]: Compare @c.`
 * - `note`: `c` opens the next clause, sentence or paragraph, whatever stands
 *   after it: `"..."[^1] @b disagrees`, `"...",[^1] @b, @c and others`,
 *   `"..."[^1]. [@b] is ...`.
 * - `either`: the note gives a source and `c` another, or the sentence goes on
 *   after a bracket that may open it: `"...".[^1] [@b] is ...`.
 */
function creditBesideNote(
  md: string,
  end: number,
  there: CitedThere,
  noted: Citation,
  inParens: boolean,
  last: string,
  breaks: readonly number[],
  noting: Noting,
): 'typed' | 'note' | 'either' {
  const c = there.citation;
  // The text between them, the notes' own left out: before the last mark, and after it.
  let from = end;
  let before = '';
  const marks = marksIn(noting, end, c.start);
  for (const mark of marks) {
    before += md.slice(from, mark);
    from = noting!.notes.marks.get(mark)!.end;
  }
  const endsClause = (text: string): boolean => /[.:;]|\n[ \t\r]*\n/.test(text.replace(SHORT_PARENS, ' '));
  if (endsClause(md.slice(from, c.start))) return 'note';
  const ends = endsItsClause(md, there.end, breaks, noting);
  const stopped = /[.?!\u2026]/.test(last) || endsClause(before);
  // `"...".[^1] @b` starts a sentence, and `"...".[^1] -@b` names its source.
  if (!inParens && c.narrative && !(ends && (!stopped || c.items.some((i) => i.suppressAuthor)))) return 'note';
  if (marks.length === 0) return 'typed';
  return !noting!.cited.sources.has(noted) && (ends || !stopped) ? 'typed' : 'either';
}

/**
 * The citation an inline quotation is attributed to, and the one it is
 * ambiguous with. `quotes` are the quotations of the draft, the one asked
 * about among them.
 */
function inlineAttribution(
  md: string,
  start: number,
  end: number,
  cites: readonly Citation[],
  breaks: readonly number[],
  quotes: readonly Quote[],
  secondReading: boolean,
  noting: Noting,
): { citation: Citation | null; rival?: Citation; rivalFromNote?: true } {
  // Right after the closing mark: `"..." [@key, p. 4]`, `"...," [@key]`,
  // `"..." (p. 4) [@key]`, `*"..."* [@key]`, `"..." -@key`. Where none starts
  // there, one that opens a parenthesis there does, before the page note or
  // after it: `"..." (@key)`, `"..." (p. 4) (@key, ch. 2)`.
  // A note's mark there stands for the note's work, after any citation typed
  // there: `"..."[^1]`, `"...[^1]"`, `"..."^[@key]`.
  const rest = md.slice(end);
  const after = end + (AFTER_MARK.exec(rest)?.[0].length ?? 0);
  const beforeParen = end + (BEFORE_PAREN.exec(rest)?.[0].length ?? 0);
  const marked = pastMarks(md, beforeParen, noting);
  const markedAfter = pastMarks(md, after, noting);
  const pastNotes = [marked, markedAfter].filter((m) => m.any).map((m) => m.at);
  const typedCites = noting ? noting.cited.typed : cites;
  const firstAt = <T>(places: readonly number[], read: (md: string, cites: readonly Citation[], at: number) => T | undefined): T | undefined => {
    for (const at of places) {
      const found = read(md, typedCites, at);
      if (found) return found;
    }
    return undefined;
  };
  const beside = firstAt([after, ...pastNotes], citationAt);
  const inParens = beside ? undefined : firstAt([beforeParen, after, ...pastNotes], openingParenthesis);
  const besideOrIn = beside ?? inParens?.citation;
  const noted = marked.noted ?? markedAfter.noted ?? marksIn(noting, start, end)
    .filter((m) => ONLY_MARKS.test(md.slice(noting!.notes.marks.get(m)!.end, end)))
    .map((m) => noting!.cited.at.get(m))
    .find((c) => c !== undefined);
  // A note that cites a work belongs to the quotation it stands at. A citation
  // typed there too wins over it only where it surely is the quotation's.
  const whose = noted && besideOrIn
    ? creditBesideNote(md, end, { citation: besideOrIn, end: inParens?.end ?? besideOrIn.end }, noted, inParens !== undefined, lastQuoted(md, start, end, secondReading), breaks, noting)
    : 'typed';
  if (whose === 'either') return { citation: besideOrIn!, rival: noted!, rivalFromNote: true };
  const bare = whose === 'note' ? undefined : beside;
  const typed = whose === 'note' ? undefined : besideOrIn;
  const direct = typed ?? noted;
  // A bare `@b` that goes on as a sentence's subject is not this quotation's
  // where the quoted sentence ended before it and the writer's sentence names
  // an earlier work. After a `?` or `!` of the quoted words the sentence may
  // run on, so the two are ambiguous.
  const subject = bare !== undefined && goesOn(md, bare);
  const between = subject ? md.slice(end, bare.start).replace(SHORT_PARENS, ' ') : '';
  const last = subject ? lastQuoted(md, start, end, secondReading) : '';
  const stopped = subject && (/\.|\n[ \t\r]*\n/.test(between) || last === '.' || last === '\u2026');
  const asked = !stopped && (last === '?' || last === '!');
  if (typed && !stopped && !asked) return { citation: typed };
  const inner = startingIn(cites, start + 1, end).filter((c) => c.end <= end);
  const [s, e] = sentenceSpan(md, start, end, cites, breaks, quotes);
  // A footnote's mark in a table's row or a heading credits nothing on another
  // line. An inline note's citation (`^[@key]`) is typed there, like any other.
  const bound = lineOfRowOrHeading(md, start, end, noting);
  const near = (c: Citation): boolean =>
    !bound || !noting!.cited.note.has(c) || md[c.start] === '^' || (c.start >= bound[0] && c.start < bound[1]);
  const preceding = startingIn(cites, s, start).filter((c) => c.end <= start && near(c));
  if (direct && !stopped && !asked) {
    // A note right after the quotation, and a work the sentence names as
    // the words' author that the note does not cite: two works could be the
    // source, so the quotation is neither's.
    const credit = preceding.at(-1);
    if (credit && (credit.narrative || credit.items.some((i) => i.suppressAuthor))) {
      const named = new Set(credit.items.map((i) => i.key));
      if (!direct.items.some((i) => named.has(i.key))) return { citation: credit, rival: direct, rivalFromNote: true };
    }
    return { citation: direct };
  }
  if (direct) {
    const earlier = inner.at(-1) ?? preceding.at(-1);
    if (!earlier) return { citation: direct };
    const named = new Set(earlier.items.map((i) => i.key));
    return asked && direct.items.some((i) => !named.has(i.key)) ? { citation: earlier, rival: direct } : { citation: earlier };
  }
  if (inner.length > 0) return { citation: inner.at(-1)! };
  const following = startingIn(cites, end, e).find(near);
  // A work the sentence names before the quotation as its author (`@key`,
  // `[-@key]`: the prose says who wrote the words) keeps it over a citation
  // that only comes later in the sentence, while the clause that names it
  // runs on into the quotation.
  const credited = preceding.at(-1);
  if (credited && (credited.narrative || credited.items.some((i) => i.suppressAuthor))) {
    if (following && ambiguousCredit(md, credited, following, start, quotes, cites)) return { citation: credited, rival: following };
    return { citation: credited };
  }
  // One that opens its paragraph takes the introduction before it.
  const opens = OPENS_PARAGRAPH.test(md.slice(paragraphStart(breaks, start), start));
  return { citation: following ?? credited ?? (opens ? introducedBy(md, paragraphStart(breaks, start), cites, breaks, noting) ?? null : null) };
}

/**
 * The line of the quotation at [start, end) where it is a table's row or a
 * heading, which a footnote on another line is not a note on; otherwise null.
 */
function lineOfRowOrHeading(md: string, start: number, end: number, noting: Noting): Range | null {
  if (!noting || !inSorted(noting.notes.lineBound, start)) return null;
  const to = md.indexOf('\n', end);
  return [md.lastIndexOf('\n', start) + 1, to === -1 ? md.length : to];
}

// The words that join one clause to another, anywhere between a work a
// sentence credits and a quotation. English only: the reader has no list for
// another language, so a sentence in one has no sign of this kind.
const CLAUSE_JOINER = /(?<![\p{L}\p{N}])(?:and|but|whereas|while)(?![\p{L}\p{N}])/iu;

/**
 * Whether the sentence leaves it open which of two works a quotation is from:
 * it credits `credited` before the quotation (`@key` or `[-@key]`), cites
 * `following` after it, and a sign stands between the credit and the opening
 * mark where the clause that names the credited work may have ended. The
 * signs are a `;`, a joining word (`and`, `but`, `whereas`, `while`), a comma
 * or a colon that opens a new clause (one with words after it, not the one
 * right before the mark, in a number or in a locator), a dash, another
 * quotation of MIN_WORDS words or more between them (one of `quotes`; a
 * shorter span is a term the writer sets off), and a stop a lower-case letter
 * follows, which may end a sentence (unsureStopBetween). A short parenthesis
 * is not read. The prose is read as Pandoc prints it (printedBetween): a character reference is the character
 * it names, so `&semi;`, `&#59;`, `&mdash;` and `&ndash;` are signs, and
 * `&nbsp;` and `&#8209;` are none. Text that only looks like a reference
 * (`1&2;`, `AT&T;`, `&#12ab;`) or is escaped (`\&nbsp;`) is printed as typed,
 * and its `;` is a sign like any other.
 *
 * Neither reading of such a sentence is safe: the credit running on into the
 * quotation verifies a later work's words credited to the earlier one, and the
 * credit ending verifies the earlier work's words credited to the later one
 * (`@a [p. 1] grants the point but "..." in [@b]`, `As @a showed, B wrote
 * "..." in [@b]`). So the quotation is attributed to neither: Pass 3 blocks
 * it and tells the writer to cite its source right after the closing mark,
 * which findQuotes reads first. A citation of the credited work alone after
 * the quotation leaves nothing to tell apart, and every work the credited
 * citation lists is named by it here, one it adds with a signal
 * (`[-@a; see also @c]`) included, though the extractor checks a signalled
 * work against no quotation of that bracket. This is a reading of the prose,
 * not a parse of it: a sentence that moves to another subject with none of
 * these signs is read as running on from the credited work. A quotation of the
 * later work in it is then blocked against the credited one, and a quotation
 * of the credited work verifies although the sentence credits it to the later
 * one: a limit docs/guide/verifier.md and docs/guide/verifier-rules.md state.
 */
function ambiguousCredit(
  md: string,
  credited: Citation,
  following: Citation,
  start: number,
  quotes: readonly Quote[],
  cites: readonly Citation[],
): boolean {
  const named = new Set(credited.items.map((i) => i.key));
  if (following.items.every((i) => named.has(i.key))) return false;
  // The prose as Pandoc prints it: a real reference is the character it names
  // (a `;` typed `&semi;` is a sign, `&nbsp;` is a space), and text only
  // shaped like one, or escaped, is as typed: the `;` of `cases 1&2;` is a
  // sign, and masking it let a quotation of one work pass under a sentence
  // that credits another.
  const prose = printedBetween(md, credited.end, start).replace(SHORT_PARENS, ' ');
  // A comma, a colon or emphasis marks right before the opening mark open nothing.
  const between = prose.replace(/[\s,:*_~]+$/, '');
  return /[;—]|[,:]\s/.test(between)
    || /\s(?:–|--+)\s/.test(prose)
    || CLAUSE_JOINER.test(between)
    || quotes.some((q) => q.kind === 'inline' && q.start >= credited.end && q.end <= start && wordCount(q.text) >= MIN_WORDS)
    || unsureStopBetween(md, credited.end, start, cites, quotes);
}

/**
 * Whether a stop that may end a sentence stands between `from` and `to`: one
 * that no sure start of a sentence follows (sentenceStart: `made a point. van
 * Leeuwen wrote`, `of Acme Inc. (the sponsor)`, `the U.S. government`), which
 * the reader takes for no sentence end because an abbreviation it does not
 * know (`Ph.D. students`) looks the same. Not one in a citation, in a
 * quotation or in a short parenthesis, or after an abbreviation it knows.
 */
function unsureStopBetween(md: string, from: number, to: number, cites: readonly Citation[], quotes: readonly Quote[]): boolean {
  const parens = [...md.slice(from, to).matchAll(SHORT_PARENS)].map((m): Range => [from + m.index, from + m.index + m[0].length]);
  const covered = (i: number): boolean =>
    cites.some((c) => i >= c.start && i < c.end)
    || quotes.some((q) => i >= q.start && i < q.end)
    || inRanges(parens, i);
  for (const { at, unsure } of sentenceStops(md, from, to, quotationIndexOf(quotes).closing)) {
    if (unsure && !covered(at)) return true;
  }
  return false;
}

/**
 * Every direct quotation in `md`, in document order: block quotes (in a list
 * item too), and text in quote marks: straight or curly, double or single,
 * guillemets, low-high marks, corner brackets and TeX ``quotes'', each typed
 * as itself or as a character reference (`&ldquo;`, `&#8220;`), which Pandoc
 * prints as the mark. Over the text those leave, ”…”, »…», ’…’, “…“, ‟…”,
 * 〝…〞 and ＂…＂ are read too, where each mark stands tight against the words
 * (QUOTE_MARKS' second readings). A straight mark opens after anything but a letter or a
 * digit, so emphasis (`*"..."*`) and a colon (`wrote:"..."`) open one. Each is
 * attributed to the citation right after it or a citation inside it; else, in
 * the same sentence, to the work credited before it (the last citation before
 * it, when written `@key` or `[-@key]`), else the nearest citation after it,
 * then the nearest before it. A stop inside the words of another quotation
 * (`"short … Then more"`) ends no sentence, whichever quotation comes first.
 * Where a sign between the credited work and the quotation may have ended the
 * credit and a citation follows (see ambiguousCredit), the quotation keeps the
 * credited work in `citation` and the later one in `rival`, and is the source
 * of neither. A quotation in a citation's own prefix or suffix is attributed
 * to that citation. A block
 * quote takes the citation inside it, a citation opening the next paragraph,
 * or one in a paragraph that introduces it with a colon. Apostrophes
 * (`don't`, `authors'`, `'em`, `don&rsquo;t`), quote marks inside code, link
 * titles, raw HTML and math, and an escaped reference (`\&ldquo;`), which
 * Pandoc prints as typed, are not quotations.
 */
export function findQuotes(md: string, cites: readonly Citation[] = findCitations(md)): Quote[] {
  md = withoutStandIns(md);
  // A span the grammar reads as prose may be code to Pandoc, and a quote mark
  // in it pairs with the next: a quotation either reading finds is checked.
  const structure = structureOf(md);
  const { math, tables, rawFormats } = structure;
  // Inline math ends a word where it ends, as in Pandoc, when a space or an
  // opening mark stands before it (after a letter it may be part of a
  // citation key, `@k$G$`), and it opens and closes on one line (a list item
  // or a definition may end inside it). Display math `$$...$$` ends no word
  // in Pandoc. (No math the structure reads stands in a table.)
  const mathEnds = new Set(math
    .filter(([a, b]) => (a === 0 || CLEAN_BEFORE.test(md[a - 1]!)) && !/\n|\$\$/.test(md.slice(a, b)))
    .map(([, b]) => b));
  const breaks = paragraphBreaks(md);
  const noted = notedDraft(md);
  const notes = draftNotes(md);
  const noteBreaks = notes ? paragraphBreaks(notes.view) : breaks;
  const readings = (sources: readonly Citation[], a: Agreed): Quote[] => {
    const credit = { breaks, noteBreaks, noting: notes ? { notes, cited: notedCitations(md, notes, sources) } : null };
    const first = quotesIn(md, noted, sources, a.notProse, mathEnds, tables, credit);
    return [...first, ...quotesIn(md, noted, sources, a.pandocNotProse, mathEnds, tables, credit, first)];
  };
  const found = readings(cites, structure);
  // A bracket left open at a blank line is text to Pandoc, but was typed for
  // one citation (clustersOf), and a fence with a raw format opens a code block
  // to a reader that takes the format. Where a draft holds either, its
  // quotations are read that way too, and checked against each work that one of
  // the readings credits.
  const typed = rawFormats ?? structure;
  const { leftOpen } = clustersOf(md, typed.notProse);
  if (rawFormats || leftOpen.length > 0) {
    const held = (c: Citation): boolean => inSorted(typed.notProse, c.start) || leftOpen.some((o) => c.start >= o.start && c.start < o.end);
    found.push(...readings([...cites.filter((c) => !held(c)), ...leftOpen].sort((a, b) => a.start - b.start), typed));
  }
  const credited = new Set(found.filter((q) => q.citation).map(quoteId));
  const keysOf = (c: Citation | null | undefined): string => c?.items.map((i) => i.key).join(' ') ?? '';
  const out = new Map<string, Quote>();
  for (const q of found) {
    const id = `${quoteId(q)} ${keysOf(q.citation)}; ${keysOf(q.rival)}`;
    if ((q.citation || !credited.has(quoteId(q))) && !out.has(id)) out.set(id, q);
  }
  return [...out.values()].sort((a, b) => a.start - b.start);
}

// What may stand right before an opening emphasis delimiter, or before math,
// for the grammar to be sure where the word after it starts. A single quote
// mark there opens a quotation (`'*every* point ...'`) in the grammar as in
// Pandoc; where Pandoc may still hold one open, quotesIn reads the ' after the
// word as an opening mark all the same.
const CLEAN_BEFORE = /[\s([{«‹—–/'‘]/u;

// The lines that mark a table whose cells Pandoc splits before it reads
// their text: a grid table's borders (`+---+---+`, `+===+`), a pipe table's
// separator (`|---|:--:|`, `--|--`), and the dashed line of a simple or a
// multiline table of two or more columns (`---- ------`), which splits by
// column, so that one space can end a cell.
export const GRID_TABLE_RULE = /^[ \t]*\+(?:[-=:]+\+)+[ \t]*$/;
export const PIPE_TABLE_RULE = new RegExp(String.raw`^[ \t]*\|?${PIPE_RULE_CELL}(?:[|+]${PIPE_RULE_CELL})*\|?[ \t]*$`);
export const COLUMNS_RULE = /^[ \t]*-+(?:[ \t]+-+)+[ \t]*$/;
export const DASHED_LINE = /^[ \t]*-+(?:[ \t]+-+)*[ \t]*$/;

/**
 * The spans of `md` that may be tables: from the start of the block that
 * holds a table's rule to the block's end. A multiline table's rows are
 * blocks of their own, so where the rule may belong to one (it opens its
 * block, or a dashed line does), the span runs on to the next dashed line,
 * or to the end of the text. A dashed line alone in its block is a thematic
 * break and opens none.
 */
function tableRanges(md: string): Range[] {
  const ls = mdLines(md);
  const out: Range[] = [];
  let blockStart = 0;
  for (let i = 0; i < ls.length; i += 1) {
    const text = ls[i]!.text;
    if (BLANK_TEXT.test(text)) { blockStart = i + 1; continue; }
    const columns = COLUMNS_RULE.test(text);
    if (!columns && !GRID_TABLE_RULE.test(text) && !(text.includes('|') && PIPE_TABLE_RULE.test(text))) continue;
    // A dashed line that is a block of its own (`- - -`) is a thematic break to
    // Pandoc, never the top of a table: a table's rule has its rows right after it.
    if (columns && i === blockStart && (i + 1 >= ls.length || BLANK_TEXT.test(ls[i + 1]!.text))) continue;
    let end = i;
    if (columns && (i === blockStart || DASHED_LINE.test(ls[blockStart]!.text))) {
      while (end + 1 < ls.length && !DASHED_LINE.test(ls[end + 1]!.text)) end += 1;
      if (end + 1 < ls.length) end += 1;
    } else {
      while (end + 1 < ls.length && !BLANK_TEXT.test(ls[end + 1]!.text)) end += 1;
    }
    out.push([ls[blockStart]!.start, ls[end]!.end]);
    i = end;
    blockStart = end + 1;
  }
  return out;
}

/** The spans of `md` that may be tables (tableRanges): the repair that takes a sentence out cuts no table apart. */
export function tableSpans(md: string): Array<[number, number]> {
  return tableRanges(md).map(([a, b]): [number, number] => [a, b]);
}

/**
 * Whether `md` from `from` to `to`, on one line, stays in one inline context
 * for sure: no `|` (where a pipe table's cell may end) and its brackets
 * balanced, so that it neither leaves nor enters a link's or an image's
 * text, a note or a citation. As in Pandoc, escaped brackets and those in
 * code, markup or math do not count.
 */
function oneInlineContext(md: string, from: number, to: number, skip: readonly Range[]): boolean {
  let depth = 0;
  for (let k = from; k < to; k += 1) {
    const ch = md[k]!;
    if ((ch !== '[' && ch !== ']' && ch !== '|') || inSorted(skip, k) || escapedAt(md, k)) continue;
    if (ch === '|') return false;
    depth += ch === '[' ? 1 : -1;
    if (depth < 0) return false;
  }
  return depth === 0;
}

/** The emphasis delimiters of a draft, as emphasisOf reads them. */
interface Emphasis {
  /** Each run that surely closes emphasis: the offset just past it, mapped to where it starts. */
  closers: Map<number, number>;
  /** Where each run of `*` or `_` that may delimit emphasis starts, ascending. */
  runs: number[];
  /** The start of each run in a sure pair, mapped to the pair's span: its opener's start to its closer's end. */
  pairOf: Map<number, Range>;
}

/**
 * The emphasis delimiters of `md`. A run surely closes emphasis in a
 * paragraph whose delimiters so far pair off plainly, when it closes the one
 * before it on the same line and in the same inline context, of the same
 * character and length, with no space inside either (`*Nature*`, `**Table
 * 1**`, `*see [@k] here*`). Pandoc splits runs of different lengths (`*
 * ***x***`), does not open `_` right after a word (`Ph.D._x_`), and an
 * underscore inside a word is no delimiter; it reads a `*` opened in a
 * link's text, a note or a bracket as literal after it, and across list
 * items, a heading's end, a definition or a table's cells. So a run in a
 * table opens nothing, and once a paragraph holds any run that does not pair
 * off plainly, or a line ends with emphasis open, no later run in it is taken
 * to close.
 */
function emphasisOf(md: string, skip: readonly Range[], tables: readonly Range[]): Emphasis {
  const out: Emphasis = { closers: new Map(), runs: [], pairOf: new Map() };
  let open: { ch: string; n: number; start: number } | null = null;
  let unsure = false;
  for (let i = 0; i < md.length; i += 1) {
    const ch = md[i]!;
    if (ch === '\n') {
      if (blankLineAt(md, i)) { open = null; unsure = false; }
      else if (open !== null) unsure = true;
      continue;
    }
    if (ch !== '*' && ch !== '_') continue;
    let start = i;
    let n = runLength(md, i, ch);
    i += n - 1;
    if (escapedAt(md, start)) { start += 1; n -= 1; }
    if (n === 0 || inSorted(skip, start)) continue;
    const before = md[start - 1];
    const after = md[start + n];
    const spaceBefore = before === undefined || /\s/.test(before);
    const spaceAfter = after === undefined || /\s/.test(after);
    if (spaceBefore && spaceAfter) continue; // a lone `*` between words is text
    if (ch === '_' && isWordChar(before) && isWordChar(after)) {
      if (open?.ch === '_') unsure = true;
      continue;
    }
    out.runs.push(start);
    if (unsure) continue;
    if (open === null && !spaceAfter && (before === undefined || CLEAN_BEFORE.test(before))) {
      if (inSorted(tables, start)) unsure = true;
      else open = { ch, n, start };
    } else if (open !== null && open.ch === ch && open.n === n && !spaceBefore && oneInlineContext(md, open.start + n, start, skip)) {
      out.closers.set(start + n, start);
      const pair: Range = [open.start, start + n];
      out.pairOf.set(open.start, pair);
      out.pairOf.set(start, pair);
      open = null;
    } else unsure = true;
  }
  return out;
}

// Where each inline quotation's closing mark stands, and which quotations are
// second readings of their marks.
const CLOSED_AT = new WeakMap<Quote, number>();
const SECOND_READINGS = new WeakSet<Quote>();
// Whether a draft may hold a mark with a second reading, as itself or as a
// character reference.
const MAY_HOLD_LATER_MARK = new RegExp(`[${LATER_MARKS}&]`);
const LATER_MARK_AT = new RegExp(MAY_HOLD_LATER_MARK.source, 'g');

const quoteId = (q: Quote): string => `${q.kind}:${q.start}:${q.end}`;

/** Whether a note follows the quotation, in it, right after it or later in its sentence. */
function followedByNote(
  md: string,
  quote: Quote,
  breaks: readonly number[],
  cites: readonly Citation[],
  quotes: readonly Quote[],
  noting: Noting,
): boolean {
  const end = quote.kind === 'block'
    ? quote.end + (/^\s*/.exec(md.slice(quote.end))?.[0].length ?? 0) + 1
    : lineOfRowOrHeading(md, quote.start, quote.end, noting)?.[1] ?? sentenceSpan(md, quote.start, quote.end, cites, breaks, quotes)[1];
  return noting !== null && anyIn(noting.notes.citing, quote.start, end);
}

// A last line of a block quotation that opens with a dash.
const DASH_LAST_LINE = new RegExp(String.raw`\n[ \t]*[*_]{0,3}${SOURCE_DASH}[^\n]*$`);

/**
 * A block quotation's text without its source line, where that line holds no
 * word once its citation is taken out (`--- [@key, p. 3]`): the dash is no
 * part of what is quoted.
 */
function withoutBareDash(inner: string): string {
  const line = DASH_LAST_LINE.exec(inner);
  return line && !/[\p{L}\p{N}]/u.test(quoteText(line[0])) ? inner.slice(0, line.index) : inner;
}

// What opens a line that only names a source.
const SOURCE_LINE_LEAD = /\(?[ \t]*(?:see(?:[ \t]+also)?|source:?|cf\.?|from|quoted[ \t]+(?:in|from)|(?:as[ \t]+)?cited[ \t]+in)(?:[ \t]+|(?=\[\^|\^\[))/iy;
// What may follow the citation of such a line.
const SOURCE_LINE_END = /[\s)\].,;:*_~]*?(?:\n|$)/y;
// A note's mark in a sentence, its text blanked: `[^label]` or `^[xxx]`.
const BLANKED_MARK = String.raw`(?:\[\^[^\]\s]*\]|\^\[[x\s]*\])`;
// The space and marks a sentence opens with, and a list item's marker.
const BARE_LEAD = new RegExp(
  String.raw`(?:${BLANKED_MARK}|\s)*(?:(?:[-*+]|\d(?:${BLANKED_MARK}*\d)*${BLANKED_MARK}*[.)])${BLANKED_MARK}*[ \t])?`, 'y');
// Where a footnote's mark may open, an inline note's blanked mark, or a word.
const MARK_OR_WORD = /(\[\^)|\^\[[x\s]*\]|[\p{L}\p{N}]/gu;
// What ends a footnote's label.
const LABEL_END = /[\]\s]/g;
// White space and stops, up to what follows a sentence.
const SPACE_AND_STOPS = /[\s.!?]*/y;
// A paragraph that introduces nothing: a heading, a block quotation.
const HEADING_OR_QUOTE = /^[ \t]*[#>]/;

/**
 * Whether [from, to) of `md` holds no word, its note marks and its list marker
 * apart. It stops at the first word, so that the rest of a long sentence is not
 * read for each quotation in it.
 */
function noWordIn(md: string, from: number, to: number): boolean {
  const text = md.slice(from, to);
  BARE_LEAD.lastIndex = 0;
  BARE_LEAD.exec(text);
  MARK_OR_WORD.lastIndex = BARE_LEAD.lastIndex;
  // Where the last label looked at ends, so that a run of `[^` left open is
  // not read to its end from each.
  let end = -1;
  for (let m = MARK_OR_WORD.exec(text); m !== null; m = MARK_OR_WORD.exec(text)) {
    if (m[1] === undefined) {
      if (m[0][0] !== '^') return false;
      continue;
    }
    if (end < m.index + 2) {
      LABEL_END.lastIndex = m.index + 2;
      end = LABEL_END.exec(text)?.index ?? text.length;
    }
    // Closed, it is a mark; left open, its `[` is no word, and the `^` is read next.
    MARK_OR_WORD.lastIndex = text[end] === ']' ? end + 1 : m.index + 1;
  }
  return true;
}

/**
 * Whether a citation stands beside a quotation of the text that nothing
 * credits, where a reader would take it as the source; where it stands, or
 * null. The positions are these and no others:
 *
 * - a quotation that is a whole sentence after a sentence that cites a work,
 *   or a block quotation after one that names a work in its prose (`@key`,
 *   `[-@key]`) or carries a note that cites one: the sentence before it in
 *   its paragraph, or, where it opens its paragraph, the last one of the
 *   paragraph before (not past a heading or a block quotation);
 * - a source line after it: a line that is nothing but a lead such as `See`
 *   or `Source:` and a citation, opening the paragraph after a block
 *   quotation or after a quotation that ends its paragraph, or following a
 *   quotation that ends its sentence (there with a locator, or in a note);
 *   and a dash line under a quotation that is a whole paragraph;
 * - a note, in its sentence, whose definition the note reader does not read.
 *
 * A note's first citation counts as one typed at its mark.
 */
function creditBeside(
  md: string,
  quote: Quote,
  breaks: readonly number[],
  cites: readonly Citation[],
  quotes: readonly Quote[],
  noting: Noting,
): Beside | null {
  const { start, end } = quote;
  const inline = quote.kind === 'inline';
  if (noting && inSorted(noting.notes.lineBound, start)) return null;
  const [s, e] = inline ? sentenceSpan(md, start, end, cites, breaks, quotes) : [start, end];
  if (inline && noting && anyIn(noting.notes.unread, s, e)) return 'note';
  // A stop inside the closing mark (`"..."` in American punctuation) ends the
  // writer's sentence too, although sentenceSpan runs on past it.
  const stopped = inline && /[.!?\u2026]/.test(lastQuoted(md, start, end, SECOND_READINGS.has(quote)));
  const endsSentence = !inline || stopped || noWordIn(md, end, e);
  // Whether a sentence's words are the quotation alone.
  const alone = !inline || (noWordIn(md, s, start) && endsSentence);
  const paragraph = paragraphStart(breaks, start);
  const opens = !inline || OPENS_PARAGRAPH.test(md.slice(paragraph, start));
  // A citation in the sentence before. A list set off in a block is no
  // passage that the sentence before it quotes.
  if (alone && !(!inline && LEADS_WITH_ITEM_MARKER.test(quote.text))) {
    const before = md.slice(0, inline && !opens ? s : start).trimEnd();
    const words = withoutEndMarks(before, noting);
    const from = paragraphStart(breaks, before.length);
    if (words.length > from && !(opens && HEADING_OR_QUOTE.test(md.slice(from)))) {
      const [sentence] = sentenceSpan(md, words.length - 1, words.length, cites, breaks, quotes);
      // Before a block, one that names the work in its prose (`@key`) or
      // carries a note: a citation in parentheses there supports the claim it
      // follows. Before a quoted sentence, any.
      const named = (c: Citation): boolean => inline || c.narrative || c.items.some((i) => i.suppressAuthor)
        || (noting?.cited.note.has(c) ?? false);
      for (let k = firstFrom(cites, sentence); k < cites.length && cites[k]!.start <= before.length; k += 1) {
        if (cites[k]!.end <= before.length && named(cites[k]!)) return 'sentence before it';
      }
    }
  }
  // A source line after it.
  const past = stopped ? end : e;
  SPACE_AND_STOPS.lastIndex = past;
  const next = past + SPACE_AND_STOPS.exec(md)![0].length;
  const newParagraph = paragraphBreakAfter(breaks, end, md.length) <= next;
  const sourceLine = (locator: boolean): boolean => {
    SOURCE_LINE_LEAD.lastIndex = next;
    const lead = SOURCE_LINE_LEAD.exec(md);
    if (!lead) return false;
    const at = next + lead[0].length;
    const cite = citationAt(md, cites, at);
    if (!cite) return false;
    SOURCE_LINE_END.lastIndex = cite.end;
    const noted = noting?.cited.note.has(cite) ?? false;
    // A locator typed after a bare key stands outside the citation.
    const page = /[ \t]*,?[ \t]*(?:pp?\.[ \t]*)\d[\d–-]*/y;
    page.lastIndex = cite.end;
    const paged = page.exec(md) !== null;
    if (paged) SOURCE_LINE_END.lastIndex = page.lastIndex;
    return (!locator || noted || paged || cite.items.some((i) => i.locator !== undefined)) && SOURCE_LINE_END.exec(md) !== null;
  };
  if (endsSentence && sourceLine(!newParagraph)) return 'source line after it';
  if (inline && alone && opens && newParagraph && dashLineCitation(md, next, cites, breaks)) return 'source line after it';
  return null;
}

/**
 * The quotations of `md`, reading nothing in `skip` as prose; `mathEnds` are
 * the offsets just past each span of math that ends a word, `tables` the
 * spans that may be tables, and `breaks` the paragraph breaks. A quotation in
 * `known`, one an earlier reading found, is passed over, not given again.
 * Each is attributed once all are found, as the stops inside the words of
 * one, before or after another, end no sentence of the writer's
 * (sentenceSpan).
 */
function quotesIn(
  md: string,
  { worded, notesIn }: NotedDraft,
  cites: readonly Citation[],
  skip: readonly Range[],
  mathEnds: ReadonlySet<number>,
  tables: readonly Range[],
  { breaks, noteBreaks, noting }: { breaks: readonly number[]; noteBreaks: readonly number[]; noting: Noting },
  known: readonly Quote[] = [],
): Quote[] {
  const notProse = (i: number): boolean => inSorted(skip, i);
  const found = new Set(known.map(quoteId));
  const out: Quote[] = [];
  // The quotations outside any citation, whose sentence tells their work.
  const unattributed: Quote[] = [];
  const blocks = blockQuoteSpans(worded, notProse);
  for (const b of blocks) {
    if (found.has(`block:${b.start}:${b.end}`)) continue;
    out.push({ kind: 'block', start: b.start, end: b.end, text: quoteText(withoutBareDash(b.inner)), ...notesIn(b.start, b.end), citation: null });
  }
  const inBlock = (i: number): boolean => blocks.some((b) => i >= b.start && i < b.end);
  const citeAt = (i: number): Citation | undefined => cites.find((c) => i >= c.start && i < c.end);
  // Right after a citation or an `@word`, a mark stands after it, not after a word.
  const free = freeAts(md, skip);
  const afterCite = (i: number): boolean => free.has(i) || cites.some((c) => c.end === i);
  // As in Pandoc, a word ends in closing emphasis (`*Nature*'s`), in the full
  // stop of an abbreviation (`U.S.'s`, `Ph.D.'s`) or in inline math
  // (`$G$'s`), so a `'` there is an apostrophe. Only emphasis and math that
  // Pandoc surely reads as such count (see emphasisOf and findQuotes):
  // after a `*` or `$` it reads as literal, and after display math, the `'`
  // opens a quotation. After strikeout, raw HTML or a bracket it opens one
  // too, as it does in Pandoc. A `"` is never an apostrophe, and Pandoc prints
  // it as a quote mark wherever it stands, so it opens after all of these.
  const emphasis = emphasisOf(md, skip, tables);
  const closers = emphasis.closers;
  // Where a mark out of any citation found no closer, up to the end of its
  // paragraph: a later mark of its kind there, out of a citation, finds none
  // either, since every closer it could take the first could too.
  const unclosed = new Map<string, { from: number; to: number }>();
  // Set once the first readings are done: the marks are then read their
  // second way (QUOTE_MARKS), over what those readings left.
  let later = false;
  // The quotations of the first readings and of this pass, and where each
  // closes: a second reading changes none of them.
  const first: Quote[] = known.filter((q) => q.kind === 'inline' && !SECOND_READINGS.has(q));
  const closedAt = new Set<number>(first.map((q) => CLOSED_AT.get(q)!));
  let firstSpans: Range[] = [];
  // Whether `at` stands in one of them. A quotation inside a citation's own
  // text is no part of the quotation around the citation.
  const readBefore = (at: number): boolean => {
    if (!inSorted(firstSpans, at)) return false;
    const cite = citeAt(at);
    return cite === undefined || first.some((q) => q.start >= cite.start && q.start <= at && at < q.end);
  };
  const endsWord = (at: number): boolean => {
    let j = at;
    if (md[j - 1] === '.' && md[j - 2] !== '.') j -= 1;
    j = closers.get(j) ?? j;
    return isWordChar(md[j - 1]) || mathEnds.has(j);
  };
  // Up to where Pandoc may still hold a single quotation open that the
  // grammar did not open, or closed where Pandoc may not. Inside such a
  // quotation, Pandoc reads a ' after emphasis, an abbreviation or math as an
  // apostrophe, and the words after it as quoted: there the grammar opens a
  // quotation at that ', so that a made-up one is still checked.
  //   - From a clipped word or a decade, which Pandoc opens when a closer
  //     follows, up to the first mark that may close it (`'n'` closes at
  //     once): a ' or ’ after a non-space and before no letter or digit.
  //   - From a quotation whose closer stands inside emphasis, a link's text
  //     or a bracket that opened after it, to the end of the paragraph.
  let maybeOpenUntil = -1;
  const paragraphEnd = (at: number): number => breaks[upperBound(breaks, at)] ?? md.length;
  const holdOpen = (to: number): void => {
    maybeOpenUntil = Math.max(maybeOpenUntil, to);
  };
  const holdToCloser = (at: number): void => {
    const end = paragraphEnd(at);
    MAY_CLOSE_SINGLE.lastIndex = at + 1;
    const closer = MAY_CLOSE_SINGLE.exec(md);
    holdOpen(closer && closer.index < end ? closer.index : end);
  };
  // Whether a single quotation from `o` closes for sure at `c`: no bracket or
  // `|` between leaves the inline context it opened in, and every emphasis
  // delimiter between pairs off between them.
  const surelyCloses = (o: number, c: number): boolean => {
    if (!oneInlineContext(md, o + 1, c, skip)) return false;
    for (let k = upperBound(emphasis.runs, o); k < emphasis.runs.length && emphasis.runs[k]! < c; k += 1) {
      const pair = emphasis.pairOf.get(emphasis.runs[k]!);
      if (!pair || pair[0] <= o || pair[1] > c) return false;
    }
    return true;
  };

  // Reads the quotation that opens at `i`, if one does, and gives the offset
  // to go on from: the last one it spans, or `i` where none opens.
  const readAt = (i: number): number => {
    // A mark may be typed as a character reference (`&ldquo;`), which Pandoc
    // prints as the mark: its kind (`open`) is the mark it names, and its
    // width how many characters spell it. Its closer's width may differ
    // (`&ldquo;` and `&#x201D;`, or `“`), so each is read where it stands.
    const opening = markOpeningAt(md, i, true, undefined, later);
    if (!opening || notProse(i) || (later && readBefore(i))) return i;
    const { mark, width, key: open, reference } = opening;
    const tex = mark === TEX_QUOTE;
    if ((open === '"' || open === "'" || tex) && !afterCite(i)
      && (isWordChar(md[i - 1]) || (open === "'" && i >= maybeOpenUntil && endsWord(i)))) return i;
    const single = open === "'" || open === '‘';
    // Pandoc opens no quotation at a mark typed as a reference, so it holds
    // none open from there.
    const pandocMayOpen = !reference;
    // A `‘` typed as a reference is the opening mark the author chose, not a
    // clipped word's apostrophe (that is `&rsquo;`): the export prints it as
    // an opening mark, and the quotations read in Pandoc's printed prose take
    // it as one before any word, so it is read like any other here.
    if (single && !(reference && open === '‘') && CLIPPED_WORD.test(md.slice(i + width, i + width + 7))) {
      if (pandocMayOpen) holdToCloser(i);
      return i;
    }
    const within = citeAt(i);
    // A block quote is checked whole, but its citations' own text is not in it.
    if (inBlock(i) && !within) return i;
    // In a citation's prefix or suffix, a quotation closes there too; out of
    // one, a mark inside a citation closes nothing.
    const limit = within ? within.end : md.length;
    const known = within ? undefined : unclosed.get(open);
    if (known && i > known.from && i < known.to) return i;
    let close = -1;
    let closeWidth = 0;
    let j = i + width;
    const term = mark.apostrophe ? apostropheTerm(md, j, true) : undefined;
    for (; j < limit; j += 1) {
      if (md[j] === '\n' && blankLineAt(md, j)) break;
      const past = term === undefined || notProse(j) ? -1 : term(j);
      if (past >= 0) return past;
      const w = markClosesAt(md, j, mark, true);
      if (w < 0 || notProse(j) || (!within && citeAt(j)) || (later && closedAt.has(j))) continue;
      close = j;
      closeWidth = w;
      break;
    }
    if (close === -1) {
      if (!within) unclosed.set(open, { from: i, to: j });
      return i;
    }
    if (single && pandocMayOpen && !surelyCloses(i, close)) holdOpen(paragraphEnd(i));
    const end = close + closeWidth;
    if (!later) closedAt.add(close);
    if (!found.has(`inline:${i}:${end}`)) {
      const text = quoteText(worded.slice(i + width, close));
      // A second reading of fewer than two words is a mark set around a term.
      if (text.length > 0 && (!later || wordCount(text) >= 2)) {
        const quote: Quote = { kind: 'inline', start: i, end, text, ...notesIn(i, end), citation: within ?? null };
        CLOSED_AT.set(quote, close);
        if (later) SECOND_READINGS.add(quote);
        else first.push(quote);
        out.push(quote);
        if (!within) unattributed.push(quote);
      }
    }
    // The quotation's checked text leaves out each citation's own prefix and
    // suffix (quoteText), and nothing else reads the words there. So the
    // quotations inside those are read as they are in a citation out of any
    // quotation, each to its citation's end, and attributed to it.
    if (!within) {
      const held = maybeOpenUntil;
      for (const c of cites) {
        if (c.start >= i + width && c.end <= close) for (let k = c.start; k < c.end; k += 1) k = readAt(k);
      }
      // A mark read there holds nothing open after the quotation.
      maybeOpenUntil = held;
    }
    return end - 1;
  };
  for (let i = 0; i < md.length; i += 1) i = readAt(i);
  if (MAY_HOLD_LATER_MARK.test(md)) {
    later = true;
    // The second readings close by their own rule, so they keep their own memo.
    unclosed.clear();
    firstSpans = mergeRanges(first.map((q): Range => [q.start, q.end]));
    // Only where such a mark, or a reference that may name one, is typed.
    let next = 0;
    for (const { index } of md.matchAll(LATER_MARK_AT)) {
      if (index >= next) next = readAt(index) + 1;
    }
  }
  const all = [...known, ...out];
  // A quotation of a first reading is credited as if there were no second
  // one, so that what a sentence credits there does not change.
  const early = all.filter((q) => !SECOND_READINGS.has(q));
  // A quotation in a note is read with the note's own citations; one in the
  // text with each note standing for its work at its mark. The two are read
  // in turn, as each reads a different text.
  const toCredit = [...out.filter((q) => q.kind === 'block'), ...unattributed];
  const inNote = (q: Quote): boolean => noting !== null && inSorted(noting.notes.spans, q.start);
  const asTyped = { text: md, sources: cites, paragraphs: breaks, notesOfText: null as Noting };
  const outside = noting
    ? { text: noting.notes.view, sources: noting.cited.all, paragraphs: noteBreaks, notesOfText: noting }
    : asTyped;
  for (const quote of toCredit.filter(inNote)) credit(quote, asTyped);
  for (const quote of toCredit.filter((q) => !inNote(q))) credit(quote, outside);
  function credit(quote: Quote, { text, sources, paragraphs, notesOfText }: typeof asTyped): void {
    const second = SECOND_READINGS.has(quote);
    const among = second ? all : early;
    if (quote.kind === 'block') Object.assign(quote, blockAttribution(text, quote.start, quote.end, sources, paragraphs, notesOfText));
    else Object.assign(quote, inlineAttribution(text, quote.start, quote.end, sources, paragraphs, among, second, notesOfText));
    const own = quote.citation ? notesOfText?.cited.note.get(quote.citation) : undefined;
    if (own) quote.noteCitation = own;
    if (quote.citation || inNote(quote)) return;
    if (notesOfText && followedByNote(text, quote, paragraphs, sources, among, notesOfText)) quote.noted = true;
    const beside = creditBeside(text, quote, paragraphs, sources, among, notesOfText);
    if (beside) quote.beside = beside;
  }
  return out.sort((a, b) => a.start - b.start);
}

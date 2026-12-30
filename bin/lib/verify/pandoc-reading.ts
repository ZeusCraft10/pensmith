// bin/lib/verify/pandoc-reading.ts — Pandoc's own reading of a draft, as a
// second source of truth for the citation grammar.
//
// The export is rendered by Pandoc, and every gap the citation grammar has
// had was a place where it read markdown differently from Pandoc: a citation
// or a quotation Pandoc prints that the grammar never saw, so nothing checked
// it. So wherever Pandoc is installed, the text is also read by Pandoc
// (`pandoc --from markdown --to json`, the exporter's reader options, in its
// sandbox: no file is read and nothing is fetched), and the two readings are
// compared:
//   - a key Pandoc cites that the grammar does not find is checked by Pass 1
//     like any other;
//   - a quotation Pandoc reads (a quoted span or a block quote) of as many
//     words as Pass 3 checks, which no quotation the grammar finds holds,
//     blocks as UNPARSEABLE, quoting the span and its line: it was never
//     checked against its source. So do the words Pandoc prints between
//     quotation marks it reads no quotation in, though the export shows them
//     quoted: marks typed as character references (`&ldquo;`, `&quot;`),
//     guillemets, low-high marks, corner brackets and TeX's quotes.
// The text Pandoc prints as prose is kept too, so Pass 1 reads every kind
// of citation typed as text there as the grammar reads the draft: one the
// grammar did not find, as it read that text differently from Pandoc (as
// math or code, say), blocks too (pass1.ts).
// Without Pandoc the comparison does not run, and the verbs say so. A Pandoc
// that is installed but cannot read the text blocks: the check never passes
// without running.
//
// Pandoc's JSON has no source positions, so a quotation is located in the
// draft by its words: where they run on in order, passing over only what
// Pandoc leaves out of a quotation (a citation, a link's address, code, math,
// a note), and with the words Pandoc prints around it in its block. A
// quotation the grammar reads covers it only there, and only when the words
// are in the text the grammar checks; each place Pandoc quotes needs a
// quotation of its own, so the same words quoted elsewhere cover nothing.

import { tmpdir } from 'node:os';
import { lastLines, PANDOC_READER, PandocError, runPandoc } from '../pandoc.js';
import {
  apostropheTerm, citedKeys, findCitations, findQuotes, inSorted, jsonMayHoldStandIns, lineAt, markShape, mergeRanges, nonProseRanges, NOTE_LABEL_PATTERN, OBJECT_MARK, quotationHolds, quotationsInPlainMarks, upperBound, withoutStandIns,
  type Citation, type PlainQuotation, type PrintedProse, type Quote,
} from '../citation-grammar.js';
import { decodeEntities } from '../csl-html.js';
import { ENTITY_NAME } from '../html-entities.js';
import { REFS_CLASS, REFS_ID } from '../refs-container.js';
import { checkedWordCount, MIN_SHORT_WORDS } from './quote-match.js';
import { oneLine } from './verdict-rows.js';
import type { Pass1Result } from './pass1.js';

/**
 * A quotation Pandoc reads: a quoted span (`Quoted`) or a block quote
 * (`BlockQuote`); or one it prints between plain marks, reading none there
 * (`plain`).
 */
export interface PandocQuote {
  block: boolean;
  /** Its words as Pandoc prints them, citations, code, math and notes left out. */
  text: string;
  /**
   * It stands inside another quotation, whose words hold its own: one Pandoc
   * reads, or, for a quoted span, one it prints between plain marks.
   */
  nested: boolean;
  /** Up to CONTEXT_WORDS words Pandoc prints right before it and right after it in its block; none for a block quote. */
  before: string[];
  after: string[];
  /**
   * Its words stand between quotation marks Pandoc prints as they stand
   * (PrintedProse's `plainQuotations`). Pandoc does not know it for a
   * quotation, so a quoted span it reads inside it is nested in it only as
   * the printed text shows (printedProse's `inPlain`).
   */
  plain?: true;
  /**
   * It stands between typographic marks that no reader takes for a pair
   * (betweenOtherMarks).
   */
  unpaired?: true;
}

/** A formula of TeX math as Pandoc reads it: passed to TeX as written in a pdf or .tex export. */
export interface PandocMath {
  display: boolean;
  tex: string;
}

/** How Pandoc read a text, or why it did not. */
export type PandocReading =
  | {
    status: 'read';
    keys: string[];
    /**
     * Each citation it reads inside another citation, in that one's prefix or
     * suffix (the `@b` of `[@a, @b]`): the key cited, and the key of the
     * citation it stands in. A Pandoc export prints such a citation in place
     * of the outer one, or not at all.
     */
    citedWithin: Array<{ key: string; within: string }>;
    /** The quotations it reads, then those it prints between plain marks (PandocQuote's `plain`). */
    quotes: PandocQuote[];
    images: string[];
    links: string[];
    math: PandocMath[];
    /** The text Pandoc prints as prose (printedProse), with what the grammar needs to read typed citations in it. */
    prose: PrintedProse;
    /** How many divs it reads that citeproc fills, or a writer sets, as the reference list (refs-container.ts). */
    refsContainers: number;
    /** The version of Pandoc's document format it wrote, to give a document back to it. */
    apiVersion: unknown;
  }
  | { status: 'missing' }
  | { status: 'failed'; why: string };

/** A Pandoc AST node: `t` its type, `c` its contents. */
interface AstNode { t?: unknown; c?: unknown }

const isNode = (n: unknown): n is AstNode => typeof n === 'object' && n !== null && !Array.isArray(n);

// What Pandoc prints as no prose: math, code and raw markup.
const NOT_PROSE = new Set(['Code', 'CodeBlock', 'Math', 'RawInline', 'RawBlock']);
// Inlines and blocks whose words are no part of a quotation's text: those,
// a citation, and a note's own text.
const NOT_QUOTED_TEXT = new Set([...NOT_PROSE, 'Cite', 'Note']);

/** The words of an AST node as Pandoc prints them, with a space around each node so no two words run together. */
function printedText(n: unknown): string {
  if (Array.isArray(n)) return n.map(printedText).join('');
  if (!isNode(n)) return '';
  if (n.t === 'Str') return String(n.c);
  if (n.t === 'Space' || n.t === 'SoftBreak' || n.t === 'LineBreak' || NOT_QUOTED_TEXT.has(String(n.t))) return ' ';
  // A line block's lines, each a list of inlines Pandoc breaks after.
  if (n.t === 'LineBlock') return ` ${(n.c as unknown[]).map(printedText).join(' ')} `;
  // A link's or an image's text, not its address; a quotation's words, not its kind.
  if (n.t === 'Link' || n.t === 'Image' || n.t === 'Quoted' || n.t === 'Span') return ` ${printedText((n.c as unknown[])[1])} `;
  return ` ${printedText(n.c)} `;
}

// Inline elements whose words Pandoc prints run together with the words
// around them, which the draft keeps apart: `*Origin of Species* (1859)` is
// a title and its year, no author and year, though Pandoc prints `Species
// (1859)`.
const INLINE_ELEMENTS = new Set(['Emph', 'Strong', 'Strikeout', 'Superscript', 'Subscript', 'SmallCaps', 'Underline', 'Span', 'Link', 'Image']);

/**
 * The text Pandoc prints as prose in `doc` (PrintedProse): its words as
 * Pandoc holds them (escapes dropped, `--` a dash), inline markup run
 * together with the words around it as printed, a quotation in curly marks,
 * each block and note on lines of its own, a heading after its `#` marks and
 * a list item's first line after `- `, as a draft writes them. Code blocks
 * and raw blocks are left out, and so are a link's address and a citation as
 * typed, whose key may look like a DOI. Where Pandoc prints something other
 * than the words on its two sides between them, an object mark stands, so
 * they are not read as one typed citation: an inline formula, a code span
 * or raw markup; a citation, with its prefix and its suffix on lines of
 * their own around the mark; a note's number, before and after the note's
 * text; and the edge of a table's cell, before each block in a table. Each
 * citation's prefix and suffix, each quotation, each inline element's span
 * and each table's and figure's span are kept, as the grammar reads a draft
 * with them; a note's text is no part of a quotation its mark stands in.
 * Pandoc reads no quotation between guillemets, low-high marks, corner
 * brackets or TeX's quotes, nor between marks the draft types as character
 * references, and prints the marks as text, so those are paired in the
 * printed text, block by block, by the rules a draft's are: each is given
 * as a quotation of its own (plainQuote), as well. Pandoc does not know a
 * quoted span (`Quoted`) inside one of those for nested, so each such node
 * is given too (`inPlain`).
 */
function printedProse(doc: unknown): { prose: PrintedProse; plain: PandocQuote[]; inPlain: Set<unknown> } {
  const prose: PrintedProse = { text: '', citationTexts: [], quotations: [], plainQuotations: [], elements: [], superscripts: [], tables: [], numberedItems: [], notes: [], emphases: [] };
  // Where each quoted span's node starts and ends, its marks and any note in it included.
  const quotedSpans = new Map<unknown, readonly [number, number]>();
  // The marker of the list item whose first block is still to come, and its
  // number where Pandoc read it as `(n)`.
  let marker = '';
  let numbered = 0;
  let inTable = false;
  // Where each quotation still open began, or went on after a note in it.
  const quoted: number[] = [];
  // Where each block starts and ends, and where each note's text starts,
  // with where it ends: what a quotation between marks Pandoc does not pair
  // cannot run past, and what is no part of it.
  const blockEdges = new Set<number>();
  const notes = new Map<number, number>();
  const objectLine = (): void => {
    prose.text += `\n${OBJECT_MARK}\n`;
  };
  const block = (read: () => void): void => {
    blockEdges.add(prose.text.length);
    if (inTable) objectLine();
    prose.text += '\n';
    if (marker !== '' && numbered > 0) prose.numberedItems.push([prose.text.length, numbered]);
    prose.text += marker;
    marker = '';
    numbered = 0;
    read();
    prose.text += '\n';
    blockEdges.add(prose.text.length);
  };
  const quotation = (read: () => void): void => {
    quoted.push(prose.text.length);
    read();
    prose.quotations.push([quoted.pop()!, prose.text.length]);
  };
  const outOfQuotations = (read: () => void): void => {
    const open = quoted.splice(0);
    for (const start of open) prose.quotations.push([start, prose.text.length]);
    read();
    quoted.push(...open.map(() => prose.text.length));
  };
  // Where each `<sup>` tag still open stands.
  const raisedFrom: number[] = [];
  const put = (n: unknown): void => {
    if (Array.isArray(n)) { for (const x of n) put(x); return; }
    if (!isNode(n)) return;
    if (n.t === undefined) { put(Object.values(n)); return; }
    const t = String(n.t);
    const c = n.c as unknown[];
    if (t === 'Str') prose.text += String(n.c);
    else if (t === 'Space') prose.text += ' ';
    else if (t === 'SoftBreak' || t === 'LineBreak' || t === 'CodeBlock' || t === 'RawBlock') prose.text += '\n';
    else if (NOT_PROSE.has(t)) {
      const sup = t === 'RawInline' && c[0] === 'html' ? /^<(\/?)sup[\s>]/i.exec(String(c[1])) : null;
      if (sup) {
        if (!sup[1]) raisedFrom.push(prose.text.length);
        else if (raisedFrom.length > 0) prose.superscripts.push([raisedFrom.pop()!, prose.text.length]);
      }
      prose.text += ` ${OBJECT_MARK}`;
    } else if (t === 'Cite') {
      for (const cite of c[0] as Array<{ citationPrefix?: unknown; citationSuffix?: unknown }>) {
        for (const own of [cite.citationPrefix, cite.citationSuffix]) {
          objectLine();
          const start = prose.text.length;
          put(own);
          prose.citationTexts.push([start, prose.text.length]);
        }
      }
      objectLine();
    } else if (t === 'Note') {
      const start = prose.text.length;
      prose.text += ` ${OBJECT_MARK}`;
      const body = prose.text.length;
      outOfQuotations(() => block(() => put(n.c)));
      prose.notes.push([body, prose.text.length]);
      prose.text += OBJECT_MARK;
      notes.set(start, prose.text.length);
    } else if (INLINE_ELEMENTS.has(t)) {
      const start = prose.text.length;
      // A link's or an image's text, not its address.
      put(t === 'Link' || t === 'Image' ? c[1] : n.c);
      prose.elements.push([start, prose.text.length]);
      if (t === 'Superscript') prose.superscripts.push([start, prose.text.length]);
      if (t === 'Emph' || t === 'Strong') prose.emphases.push([start, prose.text.length]);
    } else if (t === 'Quoted') {
      const start = prose.text.length;
      quotation(() => { prose.text += '“'; put(c[1]); prose.text += '”'; });
      quotedSpans.set(n, [start, prose.text.length]);
    } else if (t === 'LineBlock') {
      block(() => c.forEach((line, i) => { prose.text += i > 0 ? '\n' : ''; put(line); }));
    } else if (t === 'BlockQuote') {
      quotation(() => block(() => put(n.c)));
    } else if (t === 'Header') {
      block(() => { prose.text += `${'#'.repeat(Number(c[0]))} `; put(c[2]); });
    } else if (t === 'BulletList' || t === 'OrderedList') {
      block(() => {
        const [start, , delimiter] = (t === 'OrderedList' ? c[0] : []) as [number?, unknown?, { t?: string }?];
        ((t === 'OrderedList' ? c[1] : c) as unknown[]).forEach((item, k) => {
          marker = '- ';
          numbered = delimiter?.t === 'TwoParens' ? Math.min(start! + k, 99) : 0;
          put(item);
          marker = '';
          numbered = 0;
        });
      });
    } else if (t === 'Table' || t === 'Figure') {
      const outer = inTable;
      const start = prose.text.length;
      inTable ||= t === 'Table';
      block(() => put(n.c));
      inTable = outer;
      prose.tables.push([start, prose.text.length]);
    } else if (BLOCKS.has(t)) block(() => put(n.c));
    else put(n.c);
  };
  put(doc);
  const plain = quotationsInPlainMarks(prose.text, blockEdges, notes, prose.citationTexts, prose.quotations);
  const other = betweenOtherMarks(prose, plain, blockEdges, notes);
  if (plain.length === 0 && other.length === 0) return { prose, plain: [], inPlain: new Set() };
  prose.plainQuotations = plain.flatMap((q) => q.parts).sort((a, b) => a[0] - b[0]);
  const words = printedWords(prose);
  const context = contextReader(prose, words, [...blockEdges].sort((a, b) => a - b));
  const quotes = plain.map((q) => plainQuote(prose, words, context, q));
  // A plain quotation that is itself nested gives none: the quotation
  // Pandoc reads around it holds both.
  const outer = plain.filter((_, k) => !quotes[k]!.nested);
  const inPlain = new Set<unknown>();
  for (const [node, [start, end]] of quotedSpans) {
    if (outer.some((q) => holdsQuoted(prose, q, start, end))) inPlain.add(node);
  }
  const unpaired = other.map((q): PandocQuote => {
    const quote: PandocQuote = { ...plainQuote(prose, words, context, q), unpaired: true };
    delete quote.plain;
    return quote;
  });
  return { prose, plain: [...quotes, ...unpaired], inPlain };
}

// The typographic marks, double and single, whatever language pairs them.
// Straight ones are not here: Pandoc curls them, and one it leaves straight
// was escaped to be printed as an apostrophe or an inch.
const MARK_FAMILIES = [/[“”„‟«»‹›「」『』｢｣〝〞〟＂″❝❞]/gu, /[‘’‚‛❛❜]/gu] as const;

/** The first of the ascending `list` past `at`, or Infinity. */
const nextPast = (list: readonly number[], at: number): number => list[upperBound(list, at)] ?? Infinity;

/**
 * The spans of the printed prose between two typographic marks, one standing
 * where a quotation opens and the next where one closes, that neither Pandoc
 * nor the grammar's readers take for a quotation: a mismatched pair (`”…“`,
 * `❝…❞`, and a single mark closed by a double one, `“…’`, as when a nested
 * quotation's closing mark is taken for the outer one), which a reader of the
 * page takes for one all the same. Marks of one kind are paired first, so a
 * mixed pair is read only from marks those leave. Each span is compared with
 * the grammar's quotations like any other, so it blocks only where none covers
 * its words. An apostrophe, an inch mark (a `”` right after a digit, in a
 * mixed pair) and a lone mark stand nowhere both ways.
 */
function betweenOtherMarks(
  prose: PrintedProse,
  plain: readonly PlainQuotation[],
  blockEdges: ReadonlySet<number>,
  notes: ReadonlyMap<number, number>,
): PlainQuotation[] {
  const { text } = prose;
  const quoted = mergeRanges(prose.quotations);
  const read = mergeRanges(plain.flatMap((q) => q.parts));
  const taken = (i: number): boolean => inSorted(quoted, i) || inSorted(read, i);
  // A span ends in the block, the note and the citation's own text it starts in.
  const edges = [...blockEdges, ...notes.values(), ...prose.citationTexts.flat()].sort((a, b) => a - b);
  const noteSpans = [...notes].sort(([a], [b]) => a - b);
  const noteStarts = noteSpans.map(([n]) => n);
  // Most spans stand in no citation's own text, and then none is searched for.
  const citationHull = mergeRanges(prose.citationTexts);
  const out: PlainQuotation[] = [];
  const families = MARK_FAMILIES.map((family) => [...text.matchAll(family)].flatMap((m) => {
    const i = m.index;
    return taken(i) ? [] : [{ i, mark: m[0], ...markShape(text, i, m[0] === '’') }];
  }));
  // Each opener with the next of `closers` past it, in the marks `held` leaves.
  const pair = (openers: readonly number[], closers: readonly number[], held: ReturnType<typeof mergeRanges>): void => {
    let from = 0;
    // Where a `’` closed a term, between an opener that is one and `close`.
    const pastTerm = (i: number, close: number): number => {
      const term = apostropheTerm(text, i + 1, false);
      for (let k = upperBound(apostrophes, i); k < apostrophes.length && apostrophes[k]! < close; k += 1) {
        const past = term(apostrophes[k]!);
        if (past >= 0) return past;
      }
      return -1;
    };
    for (const i of openers) {
      if (i < from || inSorted(held, i)) continue;
      const close = nextPast(closers, i);
      if (close >= nextPast(edges, i) || inSorted(held, close)) continue;
      const past = text[i] === '’' ? pastTerm(i, close) : -1;
      if (past >= 0) {
        from = past + 1;
        continue;
      }
      // Its words are read around each note that opens inside it.
      const parts: Array<[number, number]> = [];
      let start = i;
      for (let k = upperBound(noteStarts, i); k < noteStarts.length && noteStarts[k]! < close; k += 1) {
        const [a, b] = noteSpans[k]!;
        parts.push([start, a]);
        start = b;
      }
      parts.push([start, close + 1]);
      out.push({ parts, words: [i + 1, close], within: inSorted(citationHull, i) ? prose.citationTexts.find(([a, b]) => i >= a && i < b) : undefined });
      from = close + 1;
    }
  };
  const apostrophes = families[1]!.filter((m) => m.mark === '’').map((m) => m.i);
  for (const marks of families) {
    pair(marks.filter((m) => m.opens).map((m) => m.i), marks.filter((m) => m.closes).map((m) => m.i), []);
  }
  const held = mergeRanges(out.flatMap((q) => q.parts));
  const [doubles, singles] = families as [typeof families[number], typeof families[number]];
  for (const [opening, closing] of [[doubles, singles], [singles, doubles]] as const) {
    // A `”` after a digit is an inch or a second of arc (`a 12” disc`).
    const closers = closing.filter((m) => m.closes && !((m.mark === '”' || m.mark === '″') && /\p{N}/u.test(text[m.i - 1] ?? ''))).map((m) => m.i);
    pair(opening.filter((m) => m.opens).map((m) => m.i), closers, held);
  }
  return out;
}

/**
 * Whether the quotation Pandoc prints between plain marks `q` holds the
 * quoted span Pandoc reads from `start` to `end`, so that its words are some
 * of `q`'s: inside its marks, not in the text of a note in it, and not in a
 * citation's own text that `q` does not stand in, whose words are not `q`'s.
 */
function holdsQuoted(prose: PrintedProse, q: PlainQuotation, start: number, end: number): boolean {
  return q.parts[0]![0] < start && inSorted(q.parts, start) && inSorted(q.parts, end - 1)
    && prose.citationTexts.find(([a, b]) => start >= a && start < b) === q.within;
}

/** A citation's own text a quotation stands in, if any: where it starts and ends. */
type OwnText = readonly [number, number] | undefined;

/**
 * A reader of the words of `prose` as Pandoc's reading of a quotation holds
 * them (printedText): from `from` to `to`, a citation's prefix and suffix
 * left out but `own`, an object mark a space, and each inline element's edge
 * a space, where Pandoc's reading ends a word. Given `at`, it sets `at[k -
 * from]` to how long the reading is where it comes to `k`, for each `k` up
 * to `to` that it does not leave out.
 */
function printedWords(prose: PrintedProse): (from: number, to: number, own: OwnText, at?: Int32Array) => string {
  // Where each citation's own text that holds any starts, and where it ends.
  const citationText = new Map(prose.citationTexts.filter(([a, b]) => b > a));
  const elementEdges = new Set(prose.elements.flat());
  return (from, to, own, at) => {
    let out = '';
    let k = from;
    for (; k < to; k += 1) {
      if (at) at[k - from] = out.length;
      const citationEnd = k === own?.[0] ? undefined : citationText.get(k);
      if (citationEnd !== undefined) {
        out += ' ';
        k = citationEnd - 1;
        continue;
      }
      if (elementEdges.has(k)) out += ' ';
      const ch = prose.text[k]!;
      out += ch === OBJECT_MARK ? ' ' : ch;
    }
    if (at && k === to) at[to - from] = out.length;
    return out;
  };
}

/**
 * A reader of the CONTEXT_WORDS words Pandoc prints right before `start` and
 * right after `end` in their block (`edges`, sorted, are where each block
 * starts and ends), or in the citation's own text `own` they stand in, which
 * Pandoc reads apart. Each block is read once (`words`) for every quotation
 * in it, with where each place in it comes in the reading.
 */
function contextReader(
  prose: PrintedProse,
  words: ReturnType<typeof printedWords>,
  edges: readonly number[],
): (start: number, end: number, own: OwnText) => { before: string[]; after: string[] } {
  const blocks = new Map<string, { text: string; at: Int32Array }>();
  return (start, end, own) => {
    const from = own?.[0] ?? edges[upperBound(edges, start) - 1] ?? 0;
    const to = own?.[1] ?? edges[upperBound(edges, end - 1)] ?? prose.text.length;
    const key = `${from}:${to}:${own !== undefined}`;
    let block = blocks.get(key);
    if (!block) {
      const at = new Int32Array(to - from + 1).fill(-1);
      block = { text: words(from, to, own, at), at };
      blocks.set(key, block);
    }
    // A place the block's reading leaves out (inside another citation's own
    // text) is read on its own.
    const s = block.at[start - from]!;
    const e = block.at[end - from]!;
    return {
      before: lastWords(s < 0 ? words(from, start, own) : block.text.slice(0, s), CONTEXT_WORDS),
      after: firstWords(e < 0 ? words(end, to, own) : block.text.slice(e), CONTEXT_WORDS),
    };
  };
}

/**
 * The quotation Pandoc prints between plain marks `q`, as a PandocQuote: its
 * words between its marks, the text of a note in it left out, and the words
 * around it (`context`). Inside a quotation Pandoc reads, it is nested in
 * that one.
 */
function plainQuote(
  prose: PrintedProse,
  words: ReturnType<typeof printedWords>,
  context: ReturnType<typeof contextReader>,
  q: PlainQuotation,
): PandocQuote {
  const [from, to] = q.words;
  const text = q.parts.map(([a, b]) => words(Math.max(a, from), Math.min(b, to), q.within)).join(' ');
  return {
    block: false,
    text: oneLine(text).trim(),
    nested: q.parts.every(([a, b]) => quotationHolds(prose.quotations, a, b, q.within)),
    ...context(q.parts[0]![0], q.parts.at(-1)![1], q.within),
    plain: true,
  };
}

/** How many words around an inline quotation locate it in the draft. */
const CONTEXT_WORDS = 3;

// The nodes that start a block of their own: the words around a quotation
// that locate it are those of its own block. A metadata field is one too.
const BLOCKS = new Set([
  'Para', 'Plain', 'Header', 'LineBlock', 'BlockQuote', 'OrderedList', 'BulletList', 'DefinitionList',
  'Div', 'Table', 'Figure', 'MetaInlines', 'MetaBlocks', 'MetaString',
]);

/**
 * Every key Pandoc cites in `doc`, those it cites inside another citation,
 * every quotation it reads, every image's address and every formula, each in
 * order, its prose, and how many of its divs are a reference-list container.
 */
function readAst(doc: unknown): Omit<Extract<PandocReading, { status: 'read' }>, 'status' | 'apiVersion'> {
  const keys: string[] = [];
  const citedWithin: Array<{ key: string; within: string }> = [];
  // The key of the citation whose prefix or suffix is being read.
  let within: string | null = null;
  const quotes: PandocQuote[] = [];
  // Pandoc's prose, the quotations it prints between plain marks, and each
  // quoted span's node that stands inside one of those.
  const { prose, plain, inPlain } = printedProse(doc);
  const images: string[] = [];
  const links: string[] = [];
  const math: PandocMath[] = [];
  let refsContainers = 0;
  // The words printed so far in the block being read, and its inline
  // quotations, each with where its words end, to take the words after it.
  let block: { words: string[]; open: Array<{ q: PandocQuote; end: number }> } = { words: [], open: [] };
  const inBlockOfItsOwn = (read: () => void): void => {
    const outer = block;
    block = { words: [], open: [] };
    read();
    for (const { q, end } of block.open) q.after = block.words.slice(end, end + CONTEXT_WORDS);
    block = outer;
  };
  const walk = (n: unknown, inQuote: boolean): void => {
    if (Array.isArray(n)) { for (const x of n) walk(x, inQuote); return; }
    if (!isNode(n)) return;
    const t = String(n.t);
    if (t === 'Str') { block.words.push(...wordsOf(String(n.c))); return; }
    if (t === 'Cite') {
      // Its keys, and the quotations in each citation's prefix and suffix,
      // which Pandoc prints apart from the text around the citation. Its
      // second part is the citation as typed, which holds no quotation.
      const [citations] = n.c as [Array<{ citationId?: unknown; citationPrefix?: unknown; citationSuffix?: unknown }>];
      for (const c of citations) {
        const key = typeof c.citationId === 'string' ? c.citationId : '';
        if (key) keys.push(key);
        if (key && within !== null) citedWithin.push({ key, within });
        const outer = within;
        within = key;
        inBlockOfItsOwn(() => walk(c.citationPrefix, false));
        inBlockOfItsOwn(() => walk(c.citationSuffix, false));
        within = outer;
      }
      return;
    }
    if (t === 'Note') { inBlockOfItsOwn(() => walk(n.c, false)); return; }
    if (t === 'Image' || t === 'Link') {
      const target = (n.c as unknown[])[2];
      if (Array.isArray(target) && typeof target[0] === 'string') (t === 'Image' ? images : links).push(target[0]);
    }
    if (t === 'Math') {
      const [kind, tex] = n.c as [AstNode, unknown];
      math.push({ display: isNode(kind) && kind.t === 'DisplayMath', tex: String(tex) });
    }
    if (NOT_QUOTED_TEXT.has(t)) return;
    if (t === 'Div') {
      const [id, classes] = (n.c as unknown[])[0] as [unknown, unknown];
      if (id === REFS_ID || (Array.isArray(classes) && classes.includes(REFS_CLASS))) refsContainers += 1;
    }
    if (t === 'Quoted') {
      const inner = (n.c as unknown[])[1];
      const nested = inQuote || inPlain.has(n);
      const q: PandocQuote = { block: false, text: oneLine(printedText(inner)).trim(), nested, before: block.words.slice(-CONTEXT_WORDS), after: [] };
      quotes.push(q);
      walk(inner, true);
      block.open.push({ q, end: block.words.length });
      return;
    }
    if (t === 'BlockQuote') {
      quotes.push({ block: true, text: oneLine(printedText(n.c)).trim(), nested: inQuote, before: [], after: [] });
      inBlockOfItsOwn(() => walk(n.c, true));
      return;
    }
    // A quotation inside a link's text, a list, a table or a note is read too.
    if (BLOCKS.has(t)) inBlockOfItsOwn(() => { for (const v of Object.values(n)) walk(v, inQuote); });
    else for (const v of Object.values(n)) walk(v, inQuote);
  };
  walk(doc, false);
  return { keys, citedWithin, quotes: [...quotes, ...plain], images, links, math, prose, refsContainers };
}

// Pandoc older than 2.15 has no sandbox. Reading markdown into JSON reads no
// file and fetches nothing there either, so such a Pandoc is read without it.
const NO_SANDBOX = /unknown option[^\n]*--sandbox/i;

/** The last lines of Pandoc's stderr, on one line. */
const stderrTail = (s: string): string => oneLine(lastLines(s, 3)).slice(0, 300);

/**
 * Run Pandoc with `args` on `input` in its sandbox, which reads no file and
 * fetches nothing; its stdout, or that it is not installed, or why it failed.
 */
async function runSandboxed(args: readonly string[], input: string): Promise<{ stdout: string } | { status: 'missing' } | { status: 'failed'; why: string }> {
  const run = (sandbox: boolean): Promise<{ stdout: string }> =>
    runPandoc(sandbox ? ['--sandbox', ...args] : args, { cwd: tmpdir(), input, timeoutMs: 60_000 });
  try {
    try {
      return await run(true);
    } catch (err) {
      if (!(err instanceof PandocError && err.kind === 'failed' && NO_SANDBOX.test(err.stderr))) throw err;
      return await run(false);
    }
  } catch (err) {
    if (!(err instanceof PandocError)) throw err;
    if (err.kind === 'missing') return { status: 'missing' };
    const tail = stderrTail(err.stderr);
    return { status: 'failed', why: `${err.message}${tail ? ` ${tail}` : ''}` };
  }
}

/**
 * How Pandoc reads `md`: the keys it cites, the quotations it reads, its
 * images and its math; or that Pandoc is not installed, or why it could not
 * read `md`.
 */
export async function readWithPandoc(md: string): Promise<PandocReading> {
  const ran = await runSandboxed([...PANDOC_READER, '--to', 'json'], md);
  if (!('stdout' in ran)) return ran;
  const { stdout } = ran;
  let doc: unknown;
  try {
    // Any character the grammar uses as a mark of its own is taken out of all
    // Pandoc prints, a character reference's too. The reviver that does it is
    // slow over a whole document, so it runs only when the JSON can hold one.
    doc = JSON.parse(stdout, jsonMayHoldStandIns(stdout) ? (_key, value: unknown) => (typeof value === 'string' ? withoutStandIns(value) : value) : undefined);
  } catch {
    doc = undefined;
  }
  if (!isNode(doc) || !Array.isArray((doc as { blocks?: unknown }).blocks)) {
    return { status: 'failed', why: 'Pandoc wrote no JSON document' };
  }
  return { status: 'read', ...readAst(doc), apiVersion: (doc as Record<string, unknown>)['pandoc-api-version'] };
}

type MathAnswer = { status: 'read'; unread: Set<string> } | { status: 'failed'; why: string };

// The math reader's answer for each reading it was asked about, so the
// verifier's check of a text and the exporter's check of the same reading
// share one Pandoc run. A failure is not kept: the next caller asks again.
const mathAsked = new WeakMap<object, Promise<MathAnswer>>();

/**
 * The formulas of a reading that Pandoc's own TeX math reader (texmath, which
 * renders math in a docx) cannot read, or why Pandoc could not be asked.
 * texmath knows only math commands, so this is what tells math from a TeX
 * command that reads a file or runs a program, on any TeX engine. Each
 * formula is given to Pandoc as a paragraph of its own and written as
 * MathML: a paragraph with no MathML is one texmath could not read (Pandoc
 * then prints the TeX as text). Nothing else is in that document, so no
 * markup in the paper can stand in for a formula's MathML. `unread` holds the
 * TeX of each formula texmath could not read, inline or display. The answer
 * for a reading is asked once (mathAsked).
 */
export function mathPandocCannotRead(reading: Extract<PandocReading, { status: 'read' }>): Promise<MathAnswer> {
  let asked = mathAsked.get(reading);
  if (!asked) {
    asked = askMathReader(reading);
    mathAsked.set(reading, asked);
    const forget = (): void => {
      mathAsked.delete(reading);
    };
    void asked.then((a) => (a.status === 'read' ? undefined : forget()), forget);
  }
  return asked;
}

async function askMathReader(reading: Extract<PandocReading, { status: 'read' }>): Promise<MathAnswer> {
  const formulas = [...new Map(reading.math.map((m) => [`${m.display ? 'D' : 'I'}${m.tex}`, m])).values()];
  if (formulas.length === 0) return { status: 'read', unread: new Set() };
  const doc = {
    'pandoc-api-version': reading.apiVersion,
    meta: {},
    blocks: formulas.map((m) => ({ t: 'Para', c: [{ t: 'Math', c: [{ t: m.display ? 'DisplayMath' : 'InlineMath' }, m.tex] }] })),
  };
  const ran = await runSandboxed(['--from', 'json', '--to', 'html', '--mathml'], JSON.stringify(doc));
  if (!('stdout' in ran)) return { status: 'failed', why: ran.status === 'missing' ? 'Pandoc is no longer installed' : ran.why };
  const paragraphs = ran.stdout.split('</p>');
  return { status: 'read', unread: new Set(formulas.filter((_, i) => !(paragraphs[i] ?? '').includes('<math')).map((m) => m.tex)) };
}

/** The words of `s`, folded: letters and digits only, lower case. */
function wordsOf(s: string): string[] {
  return s.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/**
 * The last `n` words of `s` (wordsOf), read from no more of its end than
 * holds them: `s` is cut at a space or a line break, which no word, NFKC
 * composition or lower-casing (a final sigma) reads across.
 */
function lastWords(s: string, n: number): string[] {
  for (let w = 64; w < s.length; w *= 2) {
    const cut = Math.max(s.lastIndexOf(' ', s.length - w), s.lastIndexOf('\n', s.length - w));
    if (cut < 0) break;
    const words = wordsOf(s.slice(cut));
    if (words.length >= n) return words.slice(-n);
  }
  return wordsOf(s).slice(-n);
}

/** The first `n` words of `s`, read from no more of its start than holds them (lastWords). */
function firstWords(s: string, n: number): string[] {
  for (let w = 64; w < s.length; w *= 2) {
    const space = s.indexOf(' ', w);
    const line = s.indexOf('\n', w);
    const cut = space < 0 ? line : line < 0 ? space : Math.min(space, line);
    if (cut < 0) break;
    const words = wordsOf(s.slice(0, cut));
    if (words.length >= n) return words.slice(0, n);
  }
  return wordsOf(s).slice(0, n);
}

/** A word of the draft, folded as wordsOf folds Pandoc's, and where it stands. */
interface DraftWord {
  word: string;
  start: number;
  end: number;
  /** It stands where Pandoc may print nothing of a quotation (unprintedRanges). */
  unprinted: boolean;
}

// A character reference that a run of a word's characters takes in.
const RAW_REFERENCE = String.raw`&(?:#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|${ENTITY_NAME});`;
// A character that may be part of a word.
const WORD_CHARACTER = /[\p{L}\p{N}\p{M}]/u;
// A run of a word's characters, entities included, in the draft.
const RAW_WORD = new RegExp(`(?:${WORD_CHARACTER.source}|${RAW_REFERENCE})+`, 'gu');
// Each reference in such a run.
const RUN_REFERENCE = new RegExp(RAW_REFERENCE, 'gu');

/**
 * Where a run of RAW_WORD in `md` from `start` to `end` breaks into parts
 * whose words are read apart: around each reference to a character that
 * holds no word's character, folded as wordsOf folds (`&mdash;`, `&ldquo;`,
 * `&nbsp;`), which Pandoc prints between two words.
 */
function runParts(md: string, start: number, end: number): Array<[number, number]> {
  const parts: Array<[number, number]> = [];
  let from = start;
  // Every other character of the run is a word's, so only a reference breaks it.
  for (const r of md.slice(start, end).matchAll(RUN_REFERENCE)) {
    const folded = decodeEntities(r[0]).normalize('NFKC');
    if (folded === '' || WORD_CHARACTER.test(folded)) continue;
    const at = start + r.index;
    if (at > from) parts.push([from, at]);
    from = at + r[0].length;
  }
  if (end > from) parts.push([from, end]);
  return parts;
}

/**
 * The words of `md` in order, entities decoded (which Pandoc prints as the
 * characters), each where its own characters stand: a mark typed as a
 * reference may touch a word through another (`said&mdash;&ldquo;One`,
 * `four&rdquo;&nbsp;[@k]`), and the word stands inside a quotation there,
 * not where the run of letters and references starts or ends. A run whose
 * parts read as other words than it does whole stands whole, as before.
 */
function draftWords(md: string, unprinted: ReadonlyArray<readonly [number, number]>): DraftWord[] {
  const out: DraftWord[] = [];
  const put = (start: number, end: number, words: readonly string[]): void => {
    const flag = inSorted(unprinted, start);
    for (const word of words) out.push({ word, start, end, unprinted: flag });
  };
  for (const m of md.matchAll(RAW_WORD)) {
    const start = m.index;
    const end = start + m[0].length;
    const whole = wordsOf(decodeEntities(m[0]));
    if (!m[0].includes('&')) {
      put(start, end, whole);
      continue;
    }
    const parts = runParts(md, start, end);
    const read = parts.map(([a, b]) => wordsOf(decodeEntities(md.slice(a, b))));
    if (read.flat().join(' ') === whole.join(' ')) parts.forEach(([a, b], k) => put(a, b, read[k]!));
    else put(start, end, whole);
  }
  return out;
}

// What Pandoc leaves out of the words of a quotation it prints, beyond what
// the grammar reads as code, math or markup: a citation key, a note and a
// footnote's mark, attributes, a reference link's label, a link's address, a
// list item's or an example's marker, a fenced div's line, a TeX command, and
// math. A word in one of these may be passed over when a quotation is looked
// for in the draft; each word Pandoc prints is matched where it stands, so
// taking in too much here only lets a quotation's words skip such spans.
const UNPRINTED = [
  /@[\p{L}\p{N}_][\p{L}\p{N}_:.#$%&\-+?<>~/]*/gu,
  new RegExp(NOTE_LABEL_PATTERN, 'gu'),
  /\{[^{}\n]*\}/g,
  /\][ \t]?\[[^\]\n]*\]/g,
  /\]\((?:[^()\n]|\([^()\n]*\))*\)/g,
  /^(?:[ \t]*(?:>|[-*+:~]|\(?(?:\d{1,9}|#|[A-Za-z]|[ivxlcdmIVXLCDM]{1,8}|@[\w-]*)[.)])(?=[ \t]|$))+/gm,
  /^ {0,3}:{3,}[^\n]*/gm,
  /\\[A-Za-z]+\*?(?:\[[^\]\n]*\]|\{[^{}\n]*\})*/g,
  /\$\$[\s\S]*?\$\$|\$(?=\S)[^$\n]*\S\$/g,
] as const;

/** Where Pandoc may print none of the words of a quotation in `md`, sorted and merged. */
function unprintedRanges(md: string, cites: readonly Citation[]): Array<[number, number]> {
  const rs: Array<[number, number]> = [...nonProseRanges(md), ...cites.map((c): [number, number] => [c.start, c.end])];
  for (const re of UNPRINTED) for (const m of md.matchAll(re)) rs.push([m.index, m.index + m[0].length]);
  // An inline note, `^[...]`, to its matching bracket.
  for (let i = md.indexOf('^['); i !== -1; i = md.indexOf('^[', i + 1)) {
    let depth = 0;
    let j = i + 1;
    for (; j < md.length; j += 1) {
      if (md[j] === '[') depth += 1;
      else if (md[j] === ']' && --depth === 0) break;
    }
    rs.push([i, j + 1]);
  }
  return mergeRanges(rs);
}

/** The draft's words, with what a search for a quotation's words in them looks up. */
interface DraftIndex {
  d: readonly DraftWord[];
  /** Where each word stands in the draft, in order. */
  at: ReadonlyMap<string, readonly number[]>;
  /** The first printed word at or after each index (`d.length` for none), and at or before it (-1 for none). */
  printedAfter: Int32Array;
  printedBefore: Int32Array;
}

function indexDraft(d: readonly DraftWord[]): DraftIndex {
  const at = new Map<string, number[]>();
  d.forEach((w, i) => { const list = at.get(w.word); if (list) list.push(i); else at.set(w.word, [i]); });
  const printedAfter = new Int32Array(d.length);
  const printedBefore = new Int32Array(d.length);
  for (let i = d.length - 1, next = d.length; i >= 0; i -= 1) printedAfter[i] = next = d[i]!.unprinted ? next : i;
  for (let i = 0, last = -1; i < d.length; i += 1) printedBefore[i] = last = d[i]!.unprinted ? last : i;
  return { d, at, printedAfter, printedBefore };
}

/** The nearest of the sorted indices `list` to `j` looking in the direction `step`, `j` itself included, or -1. */
function nearestFrom(list: readonly number[], j: number, step: 1 | -1): number {
  // The first index past `j - 1` holds the first at or after `j`; the one
  // before the first past `j`, the last at or before it.
  const i = upperBound(list, step === 1 ? j - 1 : j);
  return (step === 1 ? list[i] : list[i - 1]) ?? -1;
}

/**
 * Where `word` may stand looking from index `j` in the direction `step`: the
 * next printed word, if it is `word`, and the nearest unprinted `word` before
 * it. A farther unprinted one is never needed: every place the rest of the
 * quotation may take after it, it may take after the nearer one too.
 */
function optionsAt(x: DraftIndex, word: string, j: number, step: 1 | -1): number[] {
  const occurs = x.at.get(word);
  if (!occurs || j < 0 || j >= x.d.length) return [];
  const printed = step === 1 ? x.printedAfter[j]! : x.printedBefore[j]!;
  const near = nearestFrom(occurs, j, step);
  if (near < 0) return [];
  if (near === printed) return [printed];
  if (step === 1 ? near > printed : near < printed) return [];
  return x.d[printed]?.word === word ? [printed, near] : [near];
}

/**
 * A search for `words` in the draft, looking in the direction `step`: from
 * an index, the indices of the draft's words they match, in order, each word
 * where it stands, passing over only unprinted ones before it; or null where
 * they do not run on there. An unprinted word that is also the next word
 * Pandoc prints may be either, so both are tried, the printed one first.
 * Looking for word `k` from index `j` fails or not however the words before
 * it got there, so a search that failed is never made again, from any start
 * the same search is asked for: each word is looked for at most once from
 * each index of the draft.
 */
function wordRun(x: DraftIndex, words: readonly string[], step: 1 | -1): (from: number) => number[] | null {
  const failed = new Set<number>();
  const state = (k: number, j: number): number => k * (x.d.length + 2) + j + 1;
  return (from) => {
    if (words.length === 0) return [];
    if (failed.has(state(0, from))) return null;
    const path: number[] = [];
    const options: number[][] = [optionsAt(x, words[0]!, from, step)];
    while (options.length > 0) {
      const k = options.length - 1;
      const next = options[k]!.shift();
      if (next === undefined) {
        failed.add(state(k, k === 0 ? from : path[k - 1]! + step));
        options.pop();
        path.pop();
        continue;
      }
      path.push(next);
      if (path.length === words.length) return path;
      if (failed.has(state(k + 1, next + step))) { path.pop(); continue; }
      options.push(optionsAt(x, words[k + 1]!, next + step, step));
    }
    return null;
  };
}

/**
 * Each place `words` stand in the draft, in order: the indices of the
 * draft's words they match, passing over only unprinted ones between them.
 */
function placesOf(x: DraftIndex, words: readonly string[]): number[][] {
  const out: number[][] = [];
  const rest = wordRun(x, words.slice(1), 1);
  for (const first of x.at.get(words[0]!) ?? []) {
    const after = rest(first + 1);
    if (after) out.push([first, ...after]);
  }
  return out;
}

/** Whether the words around a place are those Pandoc prints around the quotation (`before`, `after`), unprinted ones passed over. */
function contextOf(x: DraftIndex, before: readonly string[], after: readonly string[]): (place: readonly number[]) => boolean {
  const back = wordRun(x, [...before].reverse(), -1);
  const on = wordRun(x, after, 1);
  return (place) => back(place[0]! - 1) !== null && on(place.at(-1)! + 1) !== null;
}

/** How many footnote marks (`[^1]`) `text` holds as typed. */
const marksIn = (text: string): number => text.split('[^').length - 1;

/**
 * The quotations Pandoc reads in `md` that no quotation the grammar reads
 * covers, each with the lines it may stand on.
 *
 * A quotation is covered at a place where its words run on in the draft, in
 * a quotation the grammar reads, and in that quotation's checked text (not in
 * a citation inside it). Each quotation takes a place of its own, so where
 * Pandoc quotes the same words twice, two quotations must cover them. The
 * longest are placed first, so that a short quotation does not take a place
 * inside a longer one. A place where the words around it are the words
 * Pandoc prints around the quotation is taken before any other; where there
 * is none (a word read differently there), any place is. A quotation inside
 * another is covered with it, the plain marks of one Pandoc prints as they
 * stand included (PandocQuote's `plain`).
 *
 * One that is covered is given too, as `printsMark`, where Pandoc prints a
 * footnote's mark in it as typed and the grammar left the mark out of the
 * words it checks (Quote's `notes`): the words printed are others.
 */
function uncoveredQuotes(
  md: string,
  quotes: readonly PandocQuote[],
  grammar: { cites: readonly Citation[]; quotes: readonly Quote[] },
): Array<{ q: PandocQuote; line: number | null; printsMark: boolean }> {
  const d = draftWords(md, unprintedRanges(md, grammar.cites));
  const x = indexDraft(d);
  // The citations inside each quotation the grammar reads, found once.
  const citesIn = new Map<Quote, Citation[]>();
  const citesInside = (g: Quote): Citation[] => {
    let inside = citesIn.get(g);
    if (!inside) {
      inside = grammar.cites.filter((c) => c.start >= g.start && c.end <= g.end);
      citesIn.set(g, inside);
    }
    return inside;
  };
  // The index of the first word of the draft at or after offset `at`: `d` is
  // in document order, so its starts never decrease.
  const firstWordAt = (at: number): number => {
    let lo = 0;
    let hi = d.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (d[mid]!.start < at) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  // The quotation the grammar reads that holds `place` in its checked text,
  // with how many of its own words lie outside the place: the fewer, the
  // closer the two readings are.
  const coverOf = (place: readonly number[]): { g: Quote; spare: number } | null => {
    const s = d[place[0]!]!.start;
    const e = d[place.at(-1)!]!.end;
    let best: { g: Quote; spare: number } | null = null;
    for (const g of grammar.quotes) {
      if (g.start > s || e > g.end) continue;
      const inside = citesInside(g);
      if (place.some((i) => inside.some((c) => d[i]!.start >= c.start && d[i]!.start < c.end))) continue;
      let spare = 0;
      for (let k = firstWordAt(g.start); k < d.length && d[k]!.start < g.end; k += 1) {
        const w = d[k]!;
        if (w.end <= g.end && !w.unprinted && (w.start < s || w.end > e)) spare += 1;
      }
      if (best === null || spare < best.spare) best = { g, spare };
    }
    return best;
  };
  const out: ReturnType<typeof uncoveredQuotes> = [];
  const taken = new Set<number>();
  const checked = quotes
    .map((q) => ({ q, words: wordsOf(q.text) }))
    .filter(({ q, words }) => !q.nested && words.length > 0 && checkedWordCount(q.text) >= MIN_SHORT_WORDS)
    .sort((a, b) => b.words.length - a.words.length);
  for (const { q, words } of checked) {
    const free = placesOf(x, words).filter((p) => !p.some((i) => taken.has(i)));
    const located = free.filter(contextOf(x, q.before, q.after));
    const candidates = located.length > 0 ? located : free;
    let best: { place: number[]; g: Quote; spare: number } | null = null;
    for (const place of candidates) {
      const cover = coverOf(place);
      if (cover !== null && (best === null || cover.spare < best.spare)) best = { place, ...cover };
    }
    // Not covered: it stands where its words and those around it are, or
    // else at the first place its words are.
    const place = best?.place ?? candidates[0] ?? null;
    if (place && (best || located.length > 0)) for (const i of place) taken.add(i);
    const printsMark = best !== null && best.g.notes !== undefined && marksIn(q.text) > marksIn(best.g.text);
    if (!best || printsMark) out.push({ q, line: place ? lineAt(md, d[place[0]!]!.start) : null, printsMark });
  }
  return out;
}

/** What the grammar and Pandoc read differently in a text. */
export interface CrossCheck {
  /** `checked` when Pandoc read the text, `missing` when it is not installed, `failed` when it could not read it. */
  status: 'checked' | 'missing' | 'failed';
  /** The keys Pandoc cites that the grammar does not find, in first-appearance order: Pass 1 checks them. */
  pandocOnlyKeys: string[];
  /** Blocking rows: each quotation only Pandoc reads, or why Pandoc could not read the text. */
  rows: Pass1Result[];
}

/** The longest a quotation's text runs in its row's key. */
const KEY_CHARS = 80;

/** One or more line numbers as people read them: `line 3`, `lines 3, 5 and 9`. */
export function lineList(lines: readonly number[]): string {
  return lines.length === 1 ? `line ${lines[0]}` : `lines ${lines.slice(0, -1).join(', ')} and ${lines.at(-1)}`;
}

/** `lines` as a reason reads them: `on line 3`, `on lines 3 and 7`, or nothing for none. */
function onLines(lines: readonly number[]): string {
  return lines.length === 0 ? '' : ` on ${lineList(lines)}`;
}

/**
 * Compare Pandoc's `reading` of `md` with the grammar's: its citations and
 * quotations (`grammar`, read from `md` when not given).
 */
export function compareReadings(
  md: string,
  reading: PandocReading,
  grammar: { cites: readonly Citation[]; quotes: readonly Quote[] } = (() => {
    const cites = findCitations(md);
    return { cites, quotes: findQuotes(md, cites) };
  })(),
): CrossCheck {
  if (reading.status === 'missing') return { status: 'missing', pandocOnlyKeys: [], rows: [] };
  if (reading.status === 'failed') {
    return {
      status: 'failed',
      pandocOnlyKeys: [],
      rows: [{
        citekey: 'Pandoc could not read the text', verdict: 'UNPARSEABLE', titleJW: 0, authorJW: 0,
        reason: `Pandoc is installed but could not read the text (${reading.why}), so the citations and quotations ` +
          'it would print were not compared with what the verifier read — fix what Pandoc reports, or update Pandoc, and check again',
      }],
    };
  }
  const known = new Set(citedKeys(grammar.cites));
  const pandocOnlyKeys = [...new Set(reading.keys.filter((k) => !known.has(k)))];
  // One row for each text quoted, with every line it is quoted on.
  const byKey = new Map<string, { block: boolean; printsMark: boolean; unpaired: boolean; lines: Set<number> }>();
  for (const { q, line, printsMark } of uncoveredQuotes(md, reading.quotes, grammar)) {
    const shown = q.text.length > KEY_CHARS ? `${q.text.slice(0, KEY_CHARS).trimEnd()}…` : q.text;
    const citekey = oneLine(`“${shown}”`);
    const entry = byKey.get(citekey) ?? { block: q.block, printsMark, unpaired: q.unpaired ?? false, lines: new Set<number>() };
    if (line !== null) entry.lines.add(line);
    byKey.set(citekey, entry);
  }
  const rows: Pass1Result[] = [...byKey].map(([citekey, { block, printsMark, unpaired, lines }]) => ({
    citekey, verdict: 'UNPARSEABLE', titleJW: 0, authorJW: 0,
    reason: unpaired
      ? `Pandoc prints words between quotation marks${onLines([...lines].sort((a, b) => a - b))} that the verifier does not read as a pair, ` +
        'so they were not checked against a source — if they quote one, write them in “…” or "…" with its [@key] citation right after; ' +
        'if they quote none, take the marks out'
      : printsMark
      ? `Pandoc prints a footnote mark in this quotation${onLines([...lines].sort((a, b) => a - b))} as typed, and the verifier read a note there, ` +
        'so its words were not checked as they print — write the note at the start of a line of its own, after a blank line ' +
        '(`[^1]: The note.`), or take the mark out of the quotation'
      : `Pandoc prints a ${block ? 'block quotation' : 'quotation'}${onLines([...lines].sort((a, b) => a - b))} that the verifier did not read as one, ` +
      'so it was not checked against its source — if it quotes a source, write it in double quotes (or as a `>` block quote) ' +
      'with its [@key] citation right after it; if its single marks are apostrophes (’90s, ’em), type each as ’',
  }));
  return { status: 'checked', pandocOnlyKeys, rows };
}

/** The warning a verb gives when the cross-check did not run, for want of Pandoc. */
export const NO_PANDOC_WARNING =
  'Pandoc is not installed, so the verifier could not compare its reading of the text with the one Pandoc prints ' +
  '(the full check needs Pandoc: https://pandoc.org/installing.html)';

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
//     checked against its source.
// Without Pandoc the comparison does not run, and the verbs say so. A Pandoc
// that is installed but cannot read the text blocks: the check never passes
// without running.
//
// Pandoc's JSON has no source positions, so a span is located in the draft
// by its first words.

import { tmpdir } from 'node:os';
import { PANDOC_READER, PandocError, runPandoc } from '../pandoc.js';
import { escapeRe, findCitations, findQuotes, type Citation, type Quote } from '../citation-grammar.js';
import { checkedWordCount, MIN_SHORT_WORDS } from './quote-match.js';
import { oneLine } from './verdict-rows.js';
import type { Pass1Result } from './pass1.js';

/** A quotation Pandoc reads: a quoted span (`Quoted`) or a block quote (`BlockQuote`). */
export interface PandocQuote {
  block: boolean;
  /** Its words as Pandoc prints them, citations, code, math and notes left out. */
  text: string;
}

/** How Pandoc read a text, or why it did not. */
export type PandocReading =
  | { status: 'read'; keys: string[]; quotes: PandocQuote[] }
  | { status: 'missing' }
  | { status: 'failed'; why: string };

/** A Pandoc AST node: `t` its type, `c` its contents. */
interface AstNode { t?: unknown; c?: unknown }

const isNode = (n: unknown): n is AstNode => typeof n === 'object' && n !== null && !Array.isArray(n);

// Inlines and blocks whose words are no part of a quotation's text: a
// citation, code, math, raw markup, and a note's own text.
const NOT_QUOTED_TEXT = new Set(['Cite', 'Note', 'Code', 'CodeBlock', 'Math', 'RawInline', 'RawBlock']);

/** The words of an AST node as Pandoc prints them, with a space around each node so no two words run together. */
function printedText(n: unknown): string {
  if (Array.isArray(n)) return n.map(printedText).join('');
  if (!isNode(n)) return '';
  if (n.t === 'Str') return String(n.c);
  if (n.t === 'Space' || n.t === 'SoftBreak' || n.t === 'LineBreak' || NOT_QUOTED_TEXT.has(String(n.t))) return ' ';
  // A link's or an image's text, not its address; a quotation's words, not its kind.
  if (n.t === 'Link' || n.t === 'Image' || n.t === 'Quoted' || n.t === 'Span') return ` ${printedText((n.c as unknown[])[1])} `;
  return ` ${printedText(n.c)} `;
}

/** Every key Pandoc cites in `doc`, in order, and every quotation it reads. */
function readAst(doc: unknown): { keys: string[]; quotes: PandocQuote[] } {
  const keys: string[] = [];
  const quotes: PandocQuote[] = [];
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) { for (const x of n) walk(x); return; }
    if (!isNode(n)) return;
    if (n.t === 'Cite') {
      const [citations] = n.c as [Array<{ citationId?: unknown }>];
      for (const c of citations) if (typeof c.citationId === 'string') keys.push(c.citationId);
    } else if (n.t === 'Quoted') {
      quotes.push({ block: false, text: printedText((n.c as unknown[])[1]).replace(/\s+/g, ' ').trim() });
    } else if (n.t === 'BlockQuote') {
      quotes.push({ block: true, text: printedText(n.c).replace(/\s+/g, ' ').trim() });
    }
    // A quotation inside a citation's text, a note, a list or a quotation is read too.
    for (const v of Object.values(n)) walk(v);
  };
  walk(doc);
  return { keys, quotes };
}

// Pandoc older than 2.15 has no sandbox. Reading markdown into JSON reads no
// file and fetches nothing there either, so such a Pandoc is read without it.
const NO_SANDBOX = /unknown option[^\n]*--sandbox/i;

/** The last lines of Pandoc's stderr, on one line. */
const stderrTail = (s: string): string => oneLine(s.trim().split(/\r?\n/).slice(-3).join(' ')).slice(0, 300);

/**
 * How Pandoc reads `md`: the keys it cites and the quotations it reads; or
 * that Pandoc is not installed, or why it could not read `md`.
 */
export async function readWithPandoc(md: string): Promise<PandocReading> {
  const args = [...PANDOC_READER, '--to', 'json'];
  const run = (sandbox: boolean): Promise<{ stdout: string }> =>
    runPandoc(sandbox ? ['--sandbox', ...args] : args, { cwd: tmpdir(), input: md, timeoutMs: 60_000 });
  let stdout: string;
  try {
    try {
      ({ stdout } = await run(true));
    } catch (err) {
      if (!(err instanceof PandocError && err.kind === 'failed' && NO_SANDBOX.test(err.stderr))) throw err;
      ({ stdout } = await run(false));
    }
  } catch (err) {
    if (!(err instanceof PandocError)) throw err;
    if (err.kind === 'missing') return { status: 'missing' };
    const tail = stderrTail(err.stderr);
    return { status: 'failed', why: `${err.message}${tail ? ` ${tail}` : ''}` };
  }
  let doc: unknown;
  try {
    doc = JSON.parse(stdout);
  } catch {
    return { status: 'failed', why: 'Pandoc wrote no JSON document' };
  }
  if (!isNode(doc) || !Array.isArray((doc as { blocks?: unknown }).blocks)) {
    return { status: 'failed', why: 'Pandoc wrote no JSON document' };
  }
  return { status: 'read', ...readAst(doc) };
}

// The HTML entities a draft may hold in a quotation, which Pandoc prints as
// the character itself.
const NAMED_ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(s: string): string {
  return s.replace(/&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z]+);/g, (m, e: string) => {
    if (e[0] !== '#') return NAMED_ENTITIES[e.toLowerCase()] ?? m;
    const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
}

/** The words of `s`, folded: letters and digits only, lower case. */
function wordsOf(s: string): string[] {
  return s.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** Whether `sub` is `all` with some words left out, in order. */
function isSubsequence(sub: readonly string[], all: readonly string[]): boolean {
  let i = 0;
  for (const w of all) if (w === sub[i]) i += 1;
  return i === sub.length;
}

/** The line of `md` (1-based) where `text` starts, found by its first words; null when it cannot be found. */
function lineOf(md: string, text: string): number | null {
  const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 0) return null;
  for (const n of [4, 2, 1]) {
    const re = new RegExp(words.slice(0, n).map(escapeRe).join(String.raw`[^\p{L}\p{N}]+`), 'iu');
    const m = re.exec(md);
    if (m) return md.slice(0, m.index).split('\n').length;
  }
  return null;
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
  const known = new Set(grammar.cites.flatMap((c) => c.items.map((i) => i.key)));
  const pandocOnlyKeys = [...new Set(reading.keys.filter((k) => !known.has(k)))];
  const found = grammar.quotes.map((q) => wordsOf(decodeEntities(q.text)));
  const rows: Pass1Result[] = [];
  const seen = new Set<string>();
  for (const q of reading.quotes) {
    const words = wordsOf(q.text);
    if (words.length === 0 || checkedWordCount(q.text) < MIN_SHORT_WORDS) continue;
    if (found.some((f) => isSubsequence(words, f))) continue;
    const shown = q.text.length > KEY_CHARS ? `${q.text.slice(0, KEY_CHARS).trimEnd()}…` : q.text;
    const citekey = oneLine(`“${shown}”`);
    if (seen.has(citekey)) continue;
    seen.add(citekey);
    const line = lineOf(md, q.text);
    const where = line === null ? '' : ` on line ${line}`;
    rows.push({
      citekey, verdict: 'UNPARSEABLE', titleJW: 0, authorJW: 0,
      reason: `Pandoc prints a ${q.block ? 'block quotation' : 'quotation'}${where} that the verifier did not read as one, ` +
        'so it was not checked against its source — if it quotes a source, write it in double quotes (or as a `>` block quote) ' +
        'with its [@key] citation right after it; if its single marks are apostrophes (’90s, ’em), type them as ’ or \\\'',
    });
  }
  return { status: 'checked', pandocOnlyKeys, rows };
}

/** Read `md` with Pandoc and compare that reading with the grammar's. */
export async function crossCheckWithPandoc(md: string): Promise<CrossCheck> {
  return compareReadings(md, await readWithPandoc(md));
}

/** The warning a verb gives when the cross-check did not run, for want of Pandoc. */
export const NO_PANDOC_WARNING =
  'Pandoc is not installed, so the verifier could not compare its reading of the text with the one Pandoc prints ' +
  '(the full check needs Pandoc: https://pandoc.org/installing.html)';

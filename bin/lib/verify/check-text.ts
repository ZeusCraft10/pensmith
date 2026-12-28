// bin/lib/verify/check-text.ts — the blocking passes, run on one text.
//
// verify, compile's re-check of a section edited since verify, and done's
// re-check of the exact text it exports all run the same deterministic
// checks: Pandoc's reading of the text compared with the grammar's
// (pandoc-reading.ts), Pass 1 (each citation against its registries, the
// keys only Pandoc reads included, a DOI typed in a formula Pandoc's math
// reader cannot convert, which Pandoc prints as typed, and a citation typed
// as text, of any kind, that Pandoc prints where the grammar's own reading
// of the draft found none), Pass 3 (each quotation word for word in its
// open-access source), a search for YAML metadata blocks, which Pandoc
// would read as document metadata (metadata-block.ts), one for a div Pandoc
// would fill with the reference list (refs-container.ts), and one for a
// citation Pandoc reads inside another citation. No model is involved.

import { citedKeys, findCitations, findQuotes, findUnparseableCitations, type Citation } from '../citation-grammar.js';
import { runPass1, secondKeyAdvice, type Bib, type Pass1Result } from './pass1.js';
import { runPass3, type Pass3Result } from './pass3.js';
import { compareReadings, lineList, mathPandocCannotRead, readWithPandoc, type CrossCheck, type PandocReading } from './pandoc-reading.js';
import { findMetadataBlocks } from '../metadata-block.js';
import { findRefsContainers } from '../refs-container.js';
import type { Acknowledgement } from './acknowledgements.js';

export interface CheckedText {
  /**
   * Pass 1's rows, then a blocking row for each quotation only Pandoc reads,
   * or for Pandoc's failure to read the text, one for each citation only
   * Pandoc reads inside another, one for any metadata block and one for any
   * reference-list container.
   */
  pass1: Pass1Result[];
  pass3: Pass3Result[];
  /** The keys the text cites: the grammar's, then those only Pandoc reads. */
  citedKeys: string[];
  /** Whether Pandoc's reading was compared: `missing` when Pandoc is not installed. */
  pandoc: CrossCheck['status'];
  /** Pandoc's reading of the text, for a caller that needs it again. */
  reading: PandocReading;
}

export interface CheckTextOptions {
  /** The bibliography, read once by the caller (parseBibForPass1). */
  bib: Bib;
  acknowledgements?: readonly Acknowledgement[];
  section?: number;
  /** The paper's citation style, which decides what reads as a citation typed as text (styleForChecks). */
  style?: string | undefined;
  /** False when the caller has already run Pass 3 on this exact text. */
  pass3?: boolean;
}

/**
 * One blocking row for the YAML metadata blocks in a text, or none. Pandoc
 * reads such a block as document metadata, where `references:` replaces or
 * adds to CITATIONS.bib and any key hides its text; the export reads with
 * the extension off, so the block's text would print as a table instead.
 */
export function metadataBlockRows(text: string): Pass1Result[] {
  const blocks = findMetadataBlocks(text);
  if (blocks.length === 0) return [];
  const keys = [...new Set(blocks.flatMap((b) => b.keys ?? []))];
  const sets = keys.length > 0 ? ` (it sets ${keys.slice(0, 6).join(', ')}${keys.length > 6 ? ', …' : ''})` : '';
  return [{
    citekey: 'YAML metadata block', verdict: 'UNPARSEABLE', titleJW: 0, authorJW: 0,
    reason: `${lineList(blocks.map((b) => b.line))} open${blocks.length === 1 ? 's' : ''} a YAML metadata block (a --- line, key: value lines, then --- or ...)${sets}, ` +
      'which Pandoc reads as document metadata: references there replace or add to CITATIONS.bib, and other keys hide their text ' +
      'from the export — delete the block, or put a blank line after the first --- if it is a rule',
  }];
}

// Why a reference-list container cannot stay in a text.
const REFS_CONTAINER_WHY =
  'Pandoc prints the reference list in every such div, so the list would be printed twice, and sets whatever is typed in the div ' +
  'as a reference';

/**
 * What is wrong with `text` when it holds a reference-list container (a div
 * with the id `refs`, or of the class `csl-bib-body`), or null: where it
 * opens, by the grammar's reading (refs-container.ts), or that Pandoc reads
 * one the grammar did not find (`reading`: Pandoc's reading of the text),
 * and why it cannot stay. `allowed` is how many such divs the text may hold:
 * the export's own, in the text it gives Pandoc.
 */
export function refsContainerProblem(text: string, reading?: PandocReading, allowed = 0): string | null {
  const found = findRefsContainers(text);
  const pandocCount = reading?.status === 'read' ? reading.refsContainers : 0;
  if (found.length <= allowed && pandocCount <= allowed) return null;
  const where = found.length > allowed
    ? `${lineList(found.map((c) => c.line))} open${found.length === 1 ? 's' : ''}`
    : 'Pandoc reads in the text';
  return `${where} a container for the reference list (a div with the id refs, written ::: {#refs} or <div id="refs">, or of the class ` +
    `csl-bib-body): ${REFS_CONTAINER_WHY}`;
}

/** One blocking row for the reference-list containers in a text (refsContainerProblem), or none. */
export function refsContainerRows(text: string, reading?: PandocReading): Pass1Result[] {
  const problem = refsContainerProblem(text, reading);
  if (problem === null) return [];
  return [{
    citekey: 'reference-list container', verdict: 'UNPARSEABLE', titleJW: 0, authorJW: 0,
    reason: `${problem} — delete the div and its text: the export adds the reference list itself, from CITATIONS.bib`,
  }];
}

/**
 * The keys Pandoc cites inside another citation of `text` (`reading`: its
 * reading of the text) that the grammar's own report of such brackets does
 * not name, each once with the key of the citation it stands in. The grammar
 * reads these brackets by rules of its own (findUnparseableCitations); where
 * it reads one differently, Pandoc's reading still finds the citation a
 * Pandoc export would print in place of the outer one, or not at all.
 */
export function citedWithinUnreported(text: string, reading: PandocReading | undefined, cites?: readonly Citation[]): Array<{ key: string; within: string }> {
  if (reading?.status !== 'read' || reading.citedWithin.length === 0) return [];
  const reported = findUnparseableCitations(text, cites).filter((u) => u.inner !== undefined).map((u) => u.raw);
  const seen = new Set<string>();
  return reading.citedWithin.filter(({ key, within }) => {
    if (seen.has(`${key}\n${within}`) || reported.some((raw) => raw.includes(`@${key}`) || raw.includes(`@{${key}}`))) return false;
    seen.add(`${key}\n${within}`);
    return true;
  });
}

/** One blocking row for each citation only Pandoc reads inside another (citedWithinUnreported). */
export function citedWithinRows(text: string, reading?: PandocReading, cites?: readonly Citation[]): Pass1Result[] {
  return citedWithinUnreported(text, reading, cites).map(({ key, within }) => ({
    citekey: `@${key} inside the citation of @${within}`, verdict: 'UNPARSEABLE', titleJW: 0, authorJW: 0,
    reason: `Pandoc reads the citation of @${key} inside the citation of @${within} (in the text before that key or after it, within its ` +
      `brackets), which the export neither renders nor lists — ${secondKeyAdvice(key)}`,
  }));
}

/**
 * The TeX of each formula in `reading` that Pandoc's math reader cannot
 * convert, which Pandoc prints as typed: every formula when the reader could
 * not be asked, and none without a reading (the grammar's own reading of
 * math then stands alone).
 */
async function unconvertedMath(reading: PandocReading): Promise<ReadonlySet<string>> {
  if (reading.status !== 'read') return new Set();
  const math = await mathPandocCannotRead(reading);
  return math.status === 'read' ? math.unread : new Set(reading.math.map((m) => m.tex));
}

export async function checkCitationsAndQuotes(text: string, opts: CheckTextOptions): Promise<CheckedText> {
  // Pandoc reads the text in a process of its own while the grammar reads it here.
  const read = readWithPandoc(text);
  const cites = findCitations(text);
  const reading = await read;
  // A formula's commands may each be on the math reader's list and still not
  // convert where they stand (`\big` with no delimiter): Pandoc's own
  // answer says which formulas it prints as typed. Its math reader runs while
  // the readings are compared here.
  const unconverted = unconvertedMath(reading);
  const cross = compareReadings(text, reading, { cites, quotes: findQuotes(text, cites) });
  const pass1 = await runPass1(text, opts.bib, {
    ...(opts.acknowledgements ? { acknowledgements: opts.acknowledgements } : {}),
    ...(opts.section !== undefined ? { section: opts.section } : {}),
    ...(opts.style !== undefined ? { style: opts.style } : {}),
    extraKeys: cross.pandocOnlyKeys,
    unconvertedMath: await unconverted,
    ...(reading.status === 'read' ? { pandocProse: reading.prose, pandocLinks: [...reading.links, ...reading.images] } : {}),
  });
  pass1.push(...cross.rows, ...citedWithinRows(text, reading, cites), ...metadataBlockRows(text), ...refsContainerRows(text, reading));
  const pass3 = opts.pass3 === false
    ? []
    : await runPass3(text, opts.bib.entries, opts.bib.fields);
  return { pass1, pass3, citedKeys: [...citedKeys(cites), ...cross.pandocOnlyKeys], pandoc: cross.status, reading };
}

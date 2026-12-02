// bin/lib/verify/check-text.ts — the blocking passes, run on one text.
//
// verify, compile's re-check of a section edited since verify, and done's
// re-check of the exact text it exports all run the same deterministic
// checks: Pandoc's reading of the text compared with the grammar's
// (pandoc-reading.ts), Pass 1 (each citation against its registries, the
// keys only Pandoc reads included), Pass 3 (each quotation word for word in
// its open-access source), and a search for YAML metadata blocks, which
// Pandoc would read as document metadata (metadata-block.ts). No model is
// involved.

import { citedKeys, findCitations, findQuotes } from '../citation-grammar.js';
import { runPass1, type Bib, type Pass1Result } from './pass1.js';
import { runPass3, type Pass3Result } from './pass3.js';
import { compareReadings, readWithPandoc, type CrossCheck } from './pandoc-reading.js';
import { findMetadataBlocks, type MetadataBlock } from '../metadata-block.js';
import type { Acknowledgement } from './acknowledgements.js';

export interface CheckedText {
  /**
   * Pass 1's rows, then a blocking row for each quotation only Pandoc reads,
   * or for Pandoc's failure to read the text, and one for any metadata block.
   */
  pass1: Pass1Result[];
  pass3: Pass3Result[];
  /** The keys the text cites: the grammar's, then those only Pandoc reads. */
  citedKeys: string[];
  /** Whether Pandoc's reading was compared: `missing` when Pandoc is not installed. */
  pandoc: CrossCheck['status'];
}

export interface CheckTextOptions {
  /** The bibliography, read once by the caller (parseBibForPass1). */
  bib: Bib;
  acknowledgements?: readonly Acknowledgement[];
  section?: number;
  /** False when the caller has already run Pass 3 on this exact text. */
  pass3?: boolean;
}

/** `blocks` as people read them: `line 3`, `lines 3 and 9`. */
function linesOf(blocks: readonly MetadataBlock[]): string {
  const lines = blocks.map((b) => b.line);
  return lines.length === 1 ? `line ${lines[0]}` : `lines ${lines.slice(0, -1).join(', ')} and ${lines.at(-1)}`;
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
    reason: `${linesOf(blocks)} open${blocks.length === 1 ? 's' : ''} a YAML metadata block (a --- line, key: value lines, then --- or ...)${sets}, ` +
      'which Pandoc reads as document metadata: references there replace or add to CITATIONS.bib, and other keys hide their text ' +
      'from the export — delete the block, or put a blank line after the first --- if it is a rule',
  }];
}

export async function checkCitationsAndQuotes(text: string, opts: CheckTextOptions): Promise<CheckedText> {
  // Pandoc reads the text in a process of its own while the grammar reads it here.
  const reading = readWithPandoc(text);
  const cites = findCitations(text);
  const cross = compareReadings(text, await reading, { cites, quotes: findQuotes(text, cites) });
  const pass1 = await runPass1(text, opts.bib, {
    ...(opts.acknowledgements ? { acknowledgements: opts.acknowledgements } : {}),
    ...(opts.section !== undefined ? { section: opts.section } : {}),
    extraKeys: cross.pandocOnlyKeys,
  });
  pass1.push(...cross.rows, ...metadataBlockRows(text));
  const pass3 = opts.pass3 === false
    ? []
    : await runPass3(text, opts.bib.entries, opts.bib.fields);
  return { pass1, pass3, citedKeys: [...citedKeys(cites), ...cross.pandocOnlyKeys], pandoc: cross.status };
}

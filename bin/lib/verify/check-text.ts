// bin/lib/verify/check-text.ts — the blocking passes, run on one text.
//
// verify, compile's re-check of a section edited since verify, and done's
// re-check of the exact text it exports all run the same deterministic
// checks: Pandoc's reading of the text compared with the grammar's
// (pandoc-reading.ts), Pass 1 (each citation against its registries, the
// keys only Pandoc reads included) and Pass 3 (each quotation word for word
// in its open-access source). No model is involved.

import { citedKeys, findCitations, findQuotes } from '../citation-grammar.js';
import { runPass1, type Bib, type Pass1Result } from './pass1.js';
import { runPass3, type Pass3Result } from './pass3.js';
import { compareReadings, readWithPandoc, type CrossCheck } from './pandoc-reading.js';
import type { Acknowledgement } from './acknowledgements.js';

export interface CheckedText {
  /** Pass 1's rows, then a blocking row for each quotation only Pandoc reads, or for Pandoc's failure to read the text. */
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
  pass1.push(...cross.rows);
  const pass3 = opts.pass3 === false
    ? []
    : await runPass3(text, opts.bib.entries, opts.bib.fields);
  return { pass1, pass3, citedKeys: [...citedKeys(cites), ...cross.pandocOnlyKeys], pandoc: cross.status };
}

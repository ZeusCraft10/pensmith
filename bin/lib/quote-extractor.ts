// bin/lib/quote-extractor.ts — the direct quotations Pass 3 checks.
//
// The quotations and their citations come from the citation grammar
// (findQuotes): straight, curly and single quote marks and block quotes, in
// any Pandoc form (`[@key, p. 12]`, `[@a; @b]`, `@key`). The doc comment of
// findQuotes says which citation a quotation is attributed to, and in what
// order a sentence's citations are tried.
//
// A quotation in a sentence that credits one work before it, cites another
// after it, and has a sign between where the credit may have ended is
// attributed to the credited work and marked with the later one's keys
// (`ambiguousWith`): Pass 3 blocks it without a lookup.
//
// A quotation attributed to a cluster is checked against every work the
// cluster cites, word for word (bin/lib/verify/quote-match.ts), whatever its
// length, except a work the cluster adds with a signal (`see also @key`,
// `cf. @key`) beside others that carry none: that work is a reading beside
// the quoted one, not its source. One or two quoted words are usually a
// term, not a quotation, and are left alone; the words of a spaced bracket
// ("[the authors]") are the author's, not quoted, and an ellipsis is not a
// word. A quotation of MIN_WORDS or more with no citation at all cannot be
// checked against anything: it is reported as unattributed, which leaves the
// section unverifiable, and every verb that reads it warns.

import { findCitations, findQuotes, isSignalPrefix, MIN_WORDS, wordCount, type Beside, type Citation, type Quote } from './citation-grammar.js';
import { checkedWordCount, MIN_SHORT_WORDS } from './verify/quote-match.js';

export interface ExtractedQuote {
  /** The quoted text, with citations removed and whitespace collapsed. */
  text: string;
  /** The citekey the quotation is checked against; '' when it cites nothing. */
  citekey: string;
  /** Whether this was a markdown block quote (`> ...`) or an inline quote. */
  kind: 'block' | 'inline';
  /** True for a long quotation with no citation. */
  unattributed: boolean;
  /**
   * The works the sentence cites after the quotation when it is not clear
   * whether the quotation is theirs or `citekey`'s, the work credited before
   * it (see ambiguousCredit in citation-grammar.ts). Such a quotation is
   * checked against none of them.
   */
  ambiguousWith?: readonly string[];
  /** `ambiguousWith` is the work of a note right after the quotation. */
  fromNote?: true;
  /** `ambiguousWith` is the work of the source line under a block quotation. */
  fromLine?: true;
  /** `citekey` is the work of a note after the quotation, not one typed in the draft's text. */
  viaNote?: true;
}

/**
 * The works a citation names as a quotation's source, once each. A cluster of
 * signalled works only (`[see @a; see also @b]`) names no source apart from
 * them, so every work in it is one.
 */
function sourceKeys(citation: Citation): string[] {
  const sources = citation.items.filter((i) => !isSignalPrefix(i.prefix));
  return [...new Set((sources.length > 0 ? sources : citation.items).map((i) => i.key))];
}

/** A quotation that blocks for a citation beside it that no rule makes its source. */
export interface UncreditedQuote {
  /** The quoted words. */
  text: string;
  /** What is wrong and where to put the citation. */
  reason: string;
}

// Where the citation stands, and what sets a quotation that is from no cited work apart from it.
const APART = 'put a sentence of your own between the two';
const BESIDE_REASON: Readonly<Record<Beside, readonly [string, string]>> = {
  'sentence before it': ['the sentence before it cites a work', APART],
  'source line after it': ['a source line after it cites a work', APART],
  note: [
    'its note is defined where pensmith does not read a note (write the definition at the start of a line, after a blank line)',
    'move the note\'s mark to the sentence that work supports',
  ],
};

/** Whether `q` blocks for the citation beside it: it has a row of its own (uncreditedQuotes) and no other. */
function blocksForBeside(q: Quote): q is Quote & { beside: Beside } {
  return q.beside !== undefined && checkedWordCount(q.text) >= MIN_SHORT_WORDS;
}

/**
 * The quotations of `draftMd` that cite nothing while a citation stands beside
 * them (creditBeside in citation-grammar.ts). Each blocks: it was checked
 * against no work, although a reader would take one as its source.
 */
export function uncreditedQuotes(draftMd: string, cites: readonly Citation[] = findCitations(draftMd)): UncreditedQuote[] {
  return findQuotes(draftMd, cites).flatMap((q) =>
    (blocksForBeside(q)
      ? [{
        text: q.text,
        reason: `a quotation that no rule gives a source: ${BESIDE_REASON[q.beside][0]}, so it was checked against none — ` +
          'cite its source right after the quotation, as "…" [@key, p. N] (a block quotation: at the end of its last line); ' +
          `if it is from no cited work, ${BESIDE_REASON[q.beside][1]}`,
      }]
      : []));
}

/**
 * Extract the quotations Pass 3 checks from a DRAFT.md: one entry per
 * (quotation, cited key) pair, plus one unattributed entry for each long
 * quotation that cites nothing.
 */
export function extractQuotes(draftMd: string, cites: readonly Citation[] = findCitations(draftMd)): ExtractedQuote[] {
  const out: ExtractedQuote[] = [];
  for (const q of findQuotes(draftMd, cites)) {
    if (blocksForBeside(q)) continue;
    if (!q.citation) {
      // A note after it was typed for it, so a shorter one is listed too.
      if (wordCount(q.text) >= MIN_WORDS || (q.noted && checkedWordCount(q.text) >= MIN_SHORT_WORDS)) out.push({ text: q.text, citekey: '', kind: q.kind, unattributed: true });
      continue;
    }
    if (checkedWordCount(q.text) < MIN_SHORT_WORDS) continue;
    const keys = sourceKeys(q.citation);
    const ambiguousWith = q.rival ? sourceKeys(q.rival).filter((k) => !keys.includes(k)) : [];
    for (const citekey of keys) {
      out.push({
        text: q.text, citekey, kind: q.kind, unattributed: false,
        ...(q.noteCitation ? { viaNote: true as const } : {}),
        ...(ambiguousWith.length > 0 ? { ambiguousWith, ...(q.rivalFromNote ? { fromNote: true as const } : {}), ...(q.rivalFromLine ? { fromLine: true as const } : {}) } : {}),
      });
    }
  }
  return out;
}

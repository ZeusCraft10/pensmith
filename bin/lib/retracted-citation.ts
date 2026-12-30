// bin/lib/retracted-citation.ts — the citation of one section that can be kept
// although its work was retracted, and the work an acknowledgement would bind.
//
// `ack` records an acknowledgement for it, and `next --json --ack` asks the
// user about it, so both judge it here: by the section's recorded verdicts,
// against the CITATIONS.bib entry as it is now.

import { join } from 'node:path';
import { readFileOrNullSync } from './atomic-write.js';
import { citedKeys, findCitations } from './citation-grammar.js';
import { paperDir, sectionDraft, sectionVerificationRecord } from './paths.js';
import { parseBibForPass1, retractionNotice } from './verify/pass1.js';
import { workBinding, type WorkBinding } from './verify/acknowledgements.js';
import { bibEntryHashes, readVerificationRecord, type VerificationRecord } from './verify/verification-record.js';

export interface RetractedCitation {
  binding: WorkBinding;
  /** The recorded verdict: RETRACTED, or RETRACTED_ACKNOWLEDGED. */
  verdict: string;
  /** What the verdict's reason holds of the registry's words about the retraction. */
  notice: string;
  /** The entry's title; empty when it has none. */
  title: string;
}

/** Verdicts an acknowledgement of a retraction applies to (a second ack replaces the reason). */
const ACKNOWLEDGEABLE: ReadonlySet<VerificationRecord['citations'][number]['verdict']> = new Set(['RETRACTED', 'RETRACTED_ACKNOWLEDGED']);

/**
 * The citation `citekey` of section `n` (folder `slug`), or why it is not one
 * to keep; `uncited` when that is because the draft no longer cites it. Reads
 * only.
 */
export async function retractedCitation(paperRoot: string, n: number, slug: string, citekey: string): Promise<RetractedCitation | { refused: string; uncited?: true }> {
  // Read as Pass 1 reads it, so the acknowledgement binds the work Pass 1 checks.
  const bib = await parseBibForPass1(readFileOrNullSync(join(paperDir(paperRoot), 'CITATIONS.bib'), 'utf8') ?? '');
  const entry = bib.entries.get(citekey);
  if (!entry) return { refused: `[@${citekey}] is not in .paper/CITATIONS.bib, so there is no work to acknowledge.` };

  // Only a citation verify found RETRACTED in this section can be acknowledged,
  // as its recorded verdicts (VERIFICATION.json) say.
  const record = readVerificationRecord(sectionVerificationRecord(n, slug, paperRoot));
  if (!record.ok) {
    return {
      refused: record.problem === 'missing'
        ? `section ${n} has not been verified, so nothing is RETRACTED yet — run \`pensmith verify ${n}\` first.`
        : `section ${n}'s recorded verdicts could not be read (${record.detail}) — run \`pensmith verify ${n}\` first.`,
    };
  }
  const row = record.record.citations.find((r) => r.citekey === citekey);
  if (!row || !ACKNOWLEDGEABLE.has(row.verdict)) {
    return {
      refused: `section ${n}'s recorded verdicts have no RETRACTED verdict for [@${citekey}]` +
        `${row ? ` (it is ${row.verdict})` : ''}, so there is nothing to acknowledge — ` +
        `run \`pensmith verify ${n}\` if the bibliography changed since.`,
    };
  }

  // The verdict is about the entry verify read. Bound to the entry as it is
  // now, the acknowledgement could name a work no verify reported.
  if (bibEntryHashes([citekey], bib)[citekey] !== record.record.bib_entries[citekey]) {
    return {
      refused: `the CITATIONS.bib entry for [@${citekey}] changed since verify found it RETRACTED, so this would acknowledge a work ` +
        `verify has not judged — run \`pensmith verify ${n}\` first, then acknowledge it if it is still RETRACTED.`,
    };
  }

  // A source the draft has since dropped (a repair applied, the sentence cut) needs no keeping: recording it
  // would put a waiver and an approval on record for nothing the paper says.
  const draft = readFileOrNullSync(sectionDraft(n, slug, paperRoot), 'utf8');
  if (draft === null || !citedKeys(findCitations(draft)).includes(citekey)) {
    return { refused: `section ${n}'s DRAFT.md no longer cites [@${citekey}], so there is no retracted source to keep and nothing was recorded.`, uncited: true };
  }

  const binding = workBinding(entry, bib.fields.get(citekey));
  if (!binding) {
    return { refused: `[@${citekey}] has no DOI, arXiv ID, PMID or ISBN to bind the acknowledgement to — add one to its CITATIONS.bib entry.` };
  }
  const title = (entry as { title?: unknown }).title;
  return { binding, verdict: row.verdict, notice: retractionNotice(row.reason ?? ''), title: typeof title === 'string' ? title : '' };
}

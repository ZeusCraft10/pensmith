// bin/lib/verify/claimed-work.ts — what a bibliography entry says about the
// work it cites, read once for every pass that looks the work up: Pass 1 asks
// a registry for it, Pass 3 looks for it in a PDF. Both read the entry through
// claimedFromEntry, so that a work Pass 1 passed is the work Pass 3 looks for
// (work-match.ts keeps the part that needs no parser).

import { parseBib } from '../citations.js';
import { firstString } from '../sources/work-record.js';
import { claimedWork, texMathTitle, type CitedEntry, type ClaimedWork } from './work-match.js';

/**
 * What the entry says about the work, in the one reading of its title that
 * Pass 1 and Pass 3 share. A title with TeX math in it is read from the field
 * as typed, with each formula as it prints, because citation-js reads a
 * formula as it can (`\Lambda_b^0 \to J/\psi K^- p` becomes "Λ<sub>b</sub>⁰
 * \to J/ψK⁻ p") and what it makes of a title is no title to compare. The rest
 * of the field goes through citation-js as a field of its own, for the accents
 * and braces of text.
 *
 * Two dollars are a formula only as far as the field shows: "The $100 {Laptop}
 * in US$ terms" is money to the author and a formula to the reader, which sets
 * it without its spaces. So citation-js's own reading stays in `alsoTitle`,
 * and an entry is the record's under either one. A title the reader does not
 * change, or a field that cannot be read again, has the one citation-js gave.
 */
export async function claimedFromEntry(claimed: CitedEntry, fields: Readonly<Record<string, string>> | undefined): Promise<ClaimedWork> {
  const work = claimedWork(claimed, fields);
  const read = fields?.['title'] === undefined ? null : texMathTitle(fields['title']);
  if (read === null) return work;
  try {
    const [entry] = await parseBib(`@misc{title,\n  title = {${read}}\n}\n`);
    const title = firstString(entry?.['title']);
    if (!title) return work;
    return title === work.title ? work : { ...work, title, alsoTitle: work.title };
  } catch {
    return work;
  }
}

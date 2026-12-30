// bin/lib/verify/pass3.ts — Pass-3 quote-integrity verifier (VRFY-04).
//
// Deterministic; no LLM.
//
// For each quotation in DRAFT.md (bin/lib/quote-extractor.ts):
//   1. find the DOI and arXiv ID of each work it cites in .paper/CITATIONS.bib,
//      read as Pass 1 reads them (a doi.org link or a `doi:` prefix is the
//      same DOI; an arXiv ID is an `eprint`, an `arxiv` field or an arxiv.org
//      link);
//   2. find the work's open-access PDF links (OpenAlex, then Unpaywall when a
//      contact email is set) and its arXiv PDF, and read the first confirmed
//      as the cited work (its opening prints the entry's title with an author
//      named next to it), else the first that may be it
//      (bin/lib/verify/source-text.ts);
//   3. check the quotation appears in that text word for word, allowing an
//      ellipsis, a bracketed insertion and the spacing and other noise of PDF
//      text, and refusing the changed words it can see
//      (bin/lib/verify/quote-match.ts).
//
// Verdicts:
//   - OK               found in the cited work's PDF; the reason says whether an
//                      ellipsis or a bracket was bridged
//   - NOT_FOUND        not in the source text (blocks compile and export),
//                      also when the PDF could not be confirmed as the work:
//                      a made-up quotation must not pass as unverifiable; also
//                      a quotation whose sentence leaves open which of two
//                      works it is from (it is checked against neither)
//   - PDF_UNAVAILABLE  no DOI or arXiv ID, no open-access PDF of the cited work
//                      (none listed, none fetched, or none that prints its
//                      title), or a quotation found only in a PDF that could
//                      not be confirmed as the work
//   - TEXT_UNAVAILABLE the PDF is scanned images, with no text to check
//   - UNATTRIBUTED     a long quotation that cites nothing, so no source can be
//                      checked (does not block; the section is unverifiable)
//
// `runPass3(draftMd, bibByCitekey, fieldsByCitekey)` checks a draft.

import { matchQuote } from './quote-match.js';
import { workText, type PrintedWork, type ReadPdfs } from './source-text.js';
import { workIdentifiers } from './resolve.js';
import { isOfflineMode, OFFLINE_SKIP_NOTE } from '../network-mode.js';
import { arxivFromDoi } from '../doi.js';
import { extractQuotes } from '../quote-extractor.js';
import { andList, NO_CITATION_KEY } from './verdict-rows.js';
import { quoteId } from './verification-record.js';
import { NOTE_LABEL_PATTERN } from '../citation-grammar.js';
import { claimedFromEntry } from './claimed-work.js';
import type { CitedEntry } from './work-match.js';

export type Pass3Verdict = 'OK' | 'NOT_FOUND' | 'PDF_UNAVAILABLE' | 'TEXT_UNAVAILABLE' | 'UNATTRIBUTED';

export interface Pass3Result {
  citekey: string;
  /** First 40 chars of the claimed quote — for human-readable diagnostics. */
  quoteSnippet: string;
  verdict: Pass3Verdict;
  /** 1 when the quotation was found, else 0 (the `lev=` field of the verdict row). */
  levRatio: number;
  reason: string;
  /** The first 12 hex digits of the SHA-256 of the whole quotation, which the snippet may cut short. */
  quoteId: string;
}

/**
 * The work `entry` names, as its PDF prints it, or null when the entry has no
 * title to look for. It is the title and the authors Pass 1 checks the entry
 * by (claimedFromEntry), so that the PDF of a work Pass 1 passed is not
 * refused for the way its title is typed. `fields` are the entry's raw BibTeX
 * fields.
 */
export async function printedWorkOf(entry: CitedEntry, fields?: Readonly<Record<string, string>>): Promise<PrintedWork | null> {
  const { title, alsoTitle, authors } = await claimedFromEntry(entry, fields);
  if (!title) return null;
  return { title, ...(alsoTitle !== undefined ? { alsoTitle } : {}), names: authors };
}

// The entry as citation-js reads it. Pass 3 hands workIdentifiers only the DOI,
// URL and type, not the CSL ISBN Pass 1 reads too: an entry whose ISBN only
// citation-js saw (a bare number, or one a crossref hands down) keeps the arXiv
// ID its text prints, so its quotations are still checked against that PDF and
// a changed one is NOT_FOUND, not an unchecked quotation to acknowledge.
interface BibLike extends CitedEntry {
  DOI?: string;
  URL?: string;
  type?: string;
}

/**
 * Run Pass 3 on every quotation in `draftMd`, finding each cited work's
 * open-access PDF through its DOI in `bibByCitekey`, or its arXiv PDF through
 * the arXiv ID its raw BibTeX fields (`fieldsByCitekey`) give: citation-js
 * drops `eprint`, and a work kept under its arXiv record prints nothing else.
 * Each run reads its sources itself, so a later run checks against the source
 * as it is then.
 *
 * Deterministic except for the HTTP requests.
 */
export async function runPass3(
  draftMd: string,
  bibByCitekey: Map<string, BibLike>,
  fieldsByCitekey: ReadonlyMap<string, Record<string, string>> = new Map(),
): Promise<Pass3Result[]> {
  const quotes = extractQuotes(draftMd);
  const results: Pass3Result[] = [];
  // The PDFs read in this run, by link. Only a success is kept: a failed
  // lookup or fetch for one quotation must not leave a later quotation of the
  // same work unchecked, so the next one asks again.
  const texts: ReadPdfs = new Map();
  // The work each entry names, as its own PDF prints it (printedWorkOf), or
  // null when it has no title to look for: one object per entry, so what a
  // PDF's opening shows about it is kept.
  const works = new Map<BibLike, PrintedWork | null>();
  const printedWork = async (entry: BibLike, citekey: string): Promise<PrintedWork | null> => {
    let work = works.get(entry);
    if (work === undefined) {
      works.set(entry, (work = await printedWorkOf(entry, fieldsByCitekey.get(citekey))));
    }
    return work;
  };

  for (const q of quotes) {
    const snippet = q.text.slice(0, 40);
    const id = quoteId(q.text);
    const push = (verdict: Pass3Verdict, reason: string, citekey = q.citekey): void => {
      results.push({ citekey, quoteSnippet: snippet, verdict, levRatio: verdict === 'OK' ? 1 : 0, reason, quoteId: id });
    };
    if (q.unattributed) {
      push('UNATTRIBUTED', 'a direct quotation with no citation, so no source can be checked — if it quotes a source, ' +
        'cite it as [@key, p. N]; your own data (an interview, a participant) or an epigraph can stay, but check it yourself',
      NO_CITATION_KEY);
      continue;
    }
    if (q.ambiguousWith && q.fromLine) {
      push('NOT_FOUND', `${q.citekey} is cited where this quotation is introduced and ${andList(q.ambiguousWith)} on the source line under it, ` +
        'so pensmith cannot tell which of them it is from and checked it against neither — cite its source at the end of the ' +
        'quotation\'s own last line, as [@key, p. N]');
      continue;
    }
    if (q.ambiguousWith && q.fromNote) {
      push('NOT_FOUND', `the sentence names ${q.citekey} as the source of this quotation and its note cites ${andList(q.ambiguousWith)}, ` +
        'so pensmith cannot tell which of them it is from and checked it against neither — cite its source right after the closing ' +
        'quote mark, before any note mark, as "…" [@key, p. N]');
      continue;
    }
    if (q.ambiguousWith) {
      push('NOT_FOUND', `the sentence credits ${q.citekey} before this quotation and cites ${andList(q.ambiguousWith)} after it, with a ";", ` +
        'a joining word, a comma, a dash, another quotation or a "?" or "!" of the quoted words between, so pensmith cannot tell which of them it is from and checked it against ' +
        'neither — cite its source right after the closing quote mark, as "…" [@key, p. N]');
      continue;
    }
    const entry = bibByCitekey.get(q.citekey);
    const ids = entry ? workIdentifiers({ DOI: entry.DOI, URL: entry.URL, type: entry.type }, fieldsByCitekey.get(q.citekey) ?? {}) : [];
    const doiId = ids.find((w) => w.kind === 'doi');
    const arxivId = ids.find((w) => w.kind === 'arxiv');
    const doi = doiId?.value ?? null;
    // arXiv's own DOI (10.48550/arXiv.<id>) names the preprint arXiv serves.
    const arxiv = arxivId?.value ?? (doi ? arxivFromDoi(doi) : null);
    if (!doi && !arxiv) {
      if (doiId) push('PDF_UNAVAILABLE', `the entry's DOI field "${doiId.raw}" is not a DOI — cannot fetch OA PDF`);
      else if (arxivId) push('PDF_UNAVAILABLE', `the entry's arXiv ID "${arxivId.raw}" is not an arXiv ID — cannot fetch its PDF`);
      else push('PDF_UNAVAILABLE', 'No DOI or arXiv ID for citekey — cannot fetch OA PDF');
      continue;
    }
    // Offline: no source text can be fetched, so the quote is unchecked.
    if (isOfflineMode()) {
      push('PDF_UNAVAILABLE', `${OFFLINE_SKIP_NOTE}: source text not fetched — re-run verify with network access`);
      continue;
    }
    const work = entry ? await printedWork(entry, q.citekey) : null;
    if (!work) {
      push('PDF_UNAVAILABLE', 'the entry has no title, so no PDF can be confirmed as the cited work — add its title to CITATIONS.bib');
      continue;
    }

    const got = await workText({ doi, arxiv }, work, texts);
    if (got.kind === 'none') {
      push(got.scanned ? 'TEXT_UNAVAILABLE' : 'PDF_UNAVAILABLE', got.reason);
      continue;
    }
    const match = matchQuote(q.text, got.source);
    // A footnote's mark is left out of the words only where its note surely is one (findQuotes).
    const mark = match.found ? null : new RegExp(NOTE_LABEL_PATTERN).exec(q.text);
    // Words a note was not written for (a title, a question asked) are checked
    // against its work like any other, so the reason says how to set them apart.
    const noted = !match.found && q.viaNote
      ? ' — it is credited through a note: if these are not words of that work (a title, a question you asked), ' +
        'move the note\'s mark to the sentence that work supports'
      : '';
    if (got.doubt === undefined) {
      push(match.found ? 'OK' : 'NOT_FOUND', `quote ${match.reason}, checked against the ${got.via} ${got.url}` + (mark
        ? ` — the footnote mark ${mark[0]} was read as words of the quotation: put it after the quotation's citation, ` +
          'or write its note at the margin after a blank line, with no raw HTML, TeX command, or unclosed table, fence or rule line above it'
        : '') + noted);
    } else if (match.found) {
      push('PDF_UNAVAILABLE', `quote ${match.reason}, but in the ${got.via} ${got.url}, which pensmith could not confirm is the ` +
        `cited work (${got.doubt}) — check the quotation against the cited work yourself`);
    } else {
      push('NOT_FOUND', `quote ${match.reason}, checked against the ${got.via} ${got.url}, which pensmith could not confirm is ` +
        `the cited work (${got.doubt}) — if it is the work, correct the quotation; if it is not, check that CITATIONS.bib ` +
        'gives the work\'s exact title, or paraphrase the passage' + noted);
    }
  }
  return results;
}

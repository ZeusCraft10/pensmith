// bin/lib/source-hydrate.ts — the registry record for a source the user adds.
//
// `pensmith add` is given a DOI, an arXiv ID, a URL or a PDF, and must find
// the work's own record. A wrong record would be stored self-consistent (its
// title, authors and DOI all agree), so Pass 1 could never catch it. So:
//   - a DOI is looked up as Pass 1 looks it up (Crossref, then DataCite, then
//     doi.org content negotiation), so a DOI add takes is one verify can
//     check, and accepted only when the registry answers with that same DOI;
//     arXiv's own DOIs (10.48550/arXiv.<id>) are read from arXiv;
//   - a PDF is identified by a DOI or arXiv ID printed in its opening (before
//     any reference list), and only when the work that identifier names has
//     its title printed word for word as whole lines of the PDF's title block
//     (the lines before the abstract), with its authors named in the lines
//     next to it, as a paper prints its own title and byline, and with
//     nothing above it that could be another work's title: a first page can
//     also print cited works' DOIs, titles and authors below its own title
//     and byline, and a notice (an erratum, a comment) or a supplement
//     prints those of the work it is about. Only what is recognisably page
//     furniture, a label or prose may sit above the title, since many real
//     bylines read as no names at all, and an unread byline is no evidence
//     that no other work is there. A title the text runs together ("ADAM: A
//     METHOD FORSTOCHASTICOPTIMIZATION") is read by its letters and digits
//     over whole lines, only when it cannot be read as words;
//     a DOI that no registry holds is asked again without the link or date
//     the text ran into it (gluedDoiCuts);
//   - failing that, by a Crossref title search, whose hit is accepted only
//     when its whole title heads the PDF in the same way, word for word, and
//     one of its authors is named in the opening; of several such hits, the
//     one with most of its authors named, and none when two tie.
// Whenever the identity is in doubt the PDF is refused, and the user adds the
// work by its DOI, or from a .bib entry when the PDF prints no identifier.
// Jaro-Winkler on titles is not used: it scores "Climate change and mental
// health" 0.93 against "Climate change and human health".
// Only a line that can be the title leaves the machine for that search (a
// title that wraps is one line, and only a line that could itself be a title's
// rest is joined to it). The first such line is asked about whatever it reads
// like, so the authors' line printed above a title can be it, but an
// institution's name alone ("Department of Physics, University of Somewhere")
// is not; an address with words of its own can be sent. When no work answers
// to it, a later line that can be a title and is no byline or affiliation is,
// three searches at most, and nothing after the title's byline is. An e-mail
// address, or a sidebar's field ("Keywords: ...") is never sent, alone or
// joined to a title. Once a title has been taken, a telephone number, an ORCID
// iD, an address or a funding line in the form of a field, and a masked e-mail
// address ("jane.roe at example.org") end the list as an e-mail address does,
// and none of them, a name after an honorific ("Dr. Jane Roe") or a name with
// an affiliation's number after it ("Jane Roe 1") is joined to a title. A
// title's own last line that holds the same words is ("Funding: A Review",
// "Type 2 Diabetes", "Dr. Strangelove Revisited"). A field is joined only when
// it holds a short question or a subtitle's phrase that names no one, so a
// sentence in it is not ("Funding: The sponsors had no role in the design of
// the study"), but one name set as a subject is ("Funding: A Study of Roe", as
// "A History of Streets"). A name can be joined as well, where a title has its
// shape: "Jane Roe 2" reads as "World War 2" does, "Mr. Roe" as "Mr. Robot",
// and "Jane Roe" as "Deep Learning". As the first line, any of them is asked
// about, as any first line is.
// The PDF's text stays local.

import { search as crossrefSearch } from './sources/crossref.js';
import { candidateFromRecord } from './sources/record-candidate.js';
import { failureList, LISTED_EDITION_ADVICE, registryList, resolveId } from './verify/resolve.js';
import { escapeRe, upperBound } from './citation-grammar.js';
import { arxivFromDoi, arxivIdsIn, bareArxivId, doisIn, gluedDoiCuts, normalizeDoi, sameDoi } from './doi.js';
import { normalizeForFuzzy } from './fuzzy.js';
import { nfkcNormalize } from './normalize.js';
import { firstString, SearchUnavailableError } from './sources/work-record.js';
import { pageWork } from './page-metadata.js';
import { printableLine } from './printable.js';
import { sameWholeTitle } from './verify/work-match.js';
import type { SourceCandidate } from './schemas/source-candidate.js';

/** A work as its byline names it: its authors' family names. */
interface NamedWork {
  names?: ReadonlyArray<{ family?: string | undefined }> | undefined;
}

/** A work as its own PDF prints it: its whole title, and its authors' family names for the byline. */
export interface PrintedWork extends NamedWork {
  title: string;
  /** Another reading of the same title, which the PDF is the work's when it prints as well (ClaimedWork.alsoTitle). */
  alsoTitle?: string;
}

export type Hydration =
  | { kind: 'found'; candidate: SourceCandidate; via: string }
  /** The registry answered the DOI with a different work's record. */
  | { kind: 'mismatch'; requested: string; returned: string }
  /** `unregistered`: every registry asked says it holds no such DOI (not that it could not say, or has nothing to read). */
  | { kind: 'none'; reason: string; unregistered?: true };

/**
 * The record for `doi` from the registries Pass 1 asks, accepted only when it
 * is that DOI's. A refusal says which it was: no registry holds the DOI, it is
 * registered with nothing to read, or no registry answered.
 */
export async function hydrateDoi(doi: string): Promise<Hydration> {
  const norm = normalizeDoi(doi);
  if (!norm) return { kind: 'none', reason: `${printableLine(doi)} is not a valid DOI` };
  const arxiv = arxivFromDoi(norm);
  if (arxiv) {
    const r = await hydrateArxiv(arxiv);
    // The record is arXiv's; the DOI asked for names the same preprint.
    return r.kind === 'found' ? { ...r, candidate: { ...r.candidate, doi: norm } } : r;
  }
  const r = await resolveId({ kind: 'doi', raw: norm, value: norm, shown: `DOI ${norm}` });
  if (r.kind === 'not_found') {
    return { kind: 'none', reason: `no registry holds DOI ${norm} (${registryList(r.registries)} have no record of it)`, unregistered: true };
  }
  if (r.kind === 'no_metadata') {
    return {
      kind: 'none',
      reason: `DOI ${norm} is registered, but ${printableLine(r.detail)}, so it cannot be added or verified by it; ${LISTED_EDITION_ADVICE}`,
    };
  }
  if (r.kind === 'unavailable') {
    return {
      kind: 'none',
      reason: `DOI ${norm} could not be looked up (${printableLine(failureList(r.failures))}), so nothing says whether it exists; try again when the registries answer`,
    };
  }
  const hit = candidateFromRecord(r.record);
  if (!hit) return { kind: 'none', reason: `${r.record.registry}'s record of DOI ${norm} has no title, or names no authors or editors` };
  if (!sameDoi(hit.doi, norm)) return { kind: 'mismatch', requested: norm, returned: hit.doi ?? '(no DOI)' };
  return { kind: 'found', candidate: hit, via: r.record.registry };
}

/**
 * The arXiv record for `id` (with or without `arXiv:` and a version), asked
 * for as Pass 1 asks (resolveId), so "arXiv has no such paper" and "arXiv did
 * not answer" (a 429, a 5xx, a timeout) are told apart.
 */
export async function hydrateArxiv(id: string): Promise<Hydration> {
  const bare = bareArxivId(id);
  if (!bare) return { kind: 'none', reason: `${printableLine(id)} is not an arXiv ID` };
  const r = await resolveId({ kind: 'arxiv', raw: id, value: bare, shown: `arXiv:${bare}` });
  if (r.kind === 'unavailable') {
    return {
      kind: 'none',
      reason: `arXiv could not be reached for arXiv:${bare} (${printableLine(r.failures.map((f) => f.detail).join('; '))}), so nothing says whether it exists; try again when arXiv answers`,
    };
  }
  if (r.kind !== 'found') return { kind: 'none', reason: `arXiv has no record of ${bare}` };
  const hit = candidateFromRecord(r.record);
  return hit ? { kind: 'found', candidate: hit, via: 'arXiv' } : { kind: 'none', reason: `arXiv's record of ${bare} has no title or names no authors` };
}

/**
 * The work an HTML page is, by the one DOI its own citation metadata names
 * (pageWork: citation <meta> tags and top-level JSON-LD), never a DOI elsewhere
 * on the page, which may be a cited work's. Refused when the metadata names
 * none or more than one, or titles the page otherwise than that DOI's record.
 */
export async function hydrateFromPage(html: string): Promise<Hydration> {
  const page = pageWork(html);
  const [doi, other] = page.dois;
  if (!doi) {
    return { kind: 'none', reason: `the page names no DOI of its own in its citation metadata (citation_doi, dc.identifier or JSON-LD)${ADD_BY_DOI}` };
  }
  if (other) return { kind: 'none', reason: `the page's citation metadata names more than one DOI (${printableLine(page.dois.join(', '))})${ADD_BY_DOI}` };
  const r = await hydrateDoi(doi);
  if (r.kind !== 'found') return r;
  // The candidate's title is the work's whole title (a registry's subtitle is
  // joined in by its adapter). A page may print the main title alone, which a
  // Crossref message or a CSL item keeps in its `title` beside the subtitle.
  // DataCite keeps its titles in a list that is not read here, so a page of a
  // DataCite work is found by its whole title only.
  const title = r.candidate.title;
  const main = firstString((r.candidate.raw as { title?: unknown } | undefined)?.title);
  if (page.titles.length > 0 && !page.titles.some((t) => sameWholeTitle(t, title) || (main !== undefined && sameWholeTitle(t, main)))) {
    return {
      kind: 'none',
      reason: `the page's DOI ${doi} is the record of "${printableLine(title)}", but the page is titled "${printableLine(page.titles[0]!)}"${ADD_BY_DOI}`,
    };
  }
  return { ...r, via: `${r.via}, by the DOI the page's citation metadata names (${doi})` };
}

// What a refused page's reason ends with: the way to add the work anyway.
const ADD_BY_DOI = ' — add the work by its DOI instead: `pensmith add <doi>`';

/** How much of a PDF's text counts as its opening, where its own identifiers are printed. */
const OPENING_CHARS = 6000;
/** Identifiers tried per kind; a first page rarely prints more of its own. */
const MAX_TRIED = 3;
/** The lines at the top of a PDF that can hold its title. */
const TITLE_BLOCK_LINES = 30;
/** The lines a title can wrap onto. */
const TITLE_MAX_LINES = 4;
/** The lines after a title that can hold its byline, the authors' names. */
const BYLINE_LINES = 3;

// The heading of a reference list ("References", "7 References", "VI.
// BIBLIOGRAPHY", "References and Notes", "Références"). What follows it names
// other works, their titles and authors.
const REFERENCES_HEADING = new RegExp(
  '^(?:[\\divxlc]+\\.?\\s+)?(?:' +
    [
      'references(?: and notes)?', 'notes(?: and references)?', 'endnotes', 'bibliography', 'works cited', 'literature cited',
      'reference list', 'cited literature', 'literatur(?:e|verzeichnis)?', 'r[eé]f[eé]rences(?: bibliographiques)?',
      'referencias(?: bibliogr[aá]ficas)?', 'referenzen', 'bibliograf[ií]a', 'bibliographie',
    ].join('|') +
    ')\\s*:?$',
  'i',
);
// The line that opens the abstract; the title and authors come before it.
// Some journals label it "Summary", and some space its letters out.
const ABSTRACT_START = /^(?:abstract|a b s t r a c t|summary)\b/i;

/** Lowercased words of `s`, accents removed, joined by single spaces. */
function words(s: string): string {
  return normalizeForFuzzy(s).replace(/<[^>]+>/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * The non-empty lines of a PDF's opening, up to its reference list: the part
 * where the paper speaks of itself. A first page can print a reference list
 * (a short paper, a letter), and its titles and authors are other works'.
 */
function openingLines(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.slice(0, OPENING_CHARS).split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (!line) continue;
    if (REFERENCES_HEADING.test(line.normalize('NFC'))) break;
    out.push(line);
  }
  return out;
}

/**
 * The opening lines that can hold the title: those before the abstract, at
 * most TITLE_BLOCK_LINES. A first line that starts with "Abstract" is a title
 * ("Abstract Meaning Representation for Sembanking"), not the abstract.
 */
function titleBlock(opening: readonly string[]): string[] {
  const abstractAt = abstractStart(opening);
  return opening.slice(0, Math.min(abstractAt < 0 ? opening.length : abstractAt, TITLE_BLOCK_LINES));
}

/** The index of the line that opens the abstract (ABSTRACT_START), past the first line, which is a title; -1 where there is none. */
function abstractStart(opening: readonly string[]): number {
  return opening.findIndex((l, i) => i > 0 && ABSTRACT_START.test(l));
}

// A line of digits alone inside a title is a sub- or superscript that the PDF
// set on its own baseline, which the text extraction puts on a line of its
// own: CO₂ comes out as "CO", "2". It prints as part of the word before it.
const SCRIPT_LINE = /^\d{1,3}$/;

/**
 * Where `title` is printed as whole lines of the title block, as [first,
 * last] line indexes: one line, or up to TITLE_MAX_LINES consecutive lines it
 * wraps onto, besides any sub- or superscript lines. Whole lines, so a title
 * quoted inside another ("Comment on ...") is not this paper's.
 */
function titleSpans(title: string, block: readonly string[]): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (let i = 0; i < block.length; i++) {
    // The lines as printed, and with each script line joined to its word.
    let spaced = '';
    let joined = '';
    let lines = 0;
    for (let k = i; k < block.length; k++) {
      const line = block[k]!;
      const script = k > i && SCRIPT_LINE.test(line);
      if (!script && ++lines > TITLE_MAX_LINES) break;
      spaced = spaced ? `${spaced} ${line}` : line;
      joined = !joined ? line : script ? `${joined}${line}` : `${joined} ${line}`;
      if (sameWholeTitle(spaced, title) || (joined !== spaced && sameWholeTitle(joined, title))) spans.push([i, k]);
    }
  }
  return spans;
}

/**
 * Where `title` is printed as whole lines of the title block, read by its
 * letters and digits alone: titleSpans, for a PDF whose text runs the title's
 * words together ("ADAM: A METHOD FORSTOCHASTICOPTIMIZATION", "Multiplescl
 * erosispatients...") or sets a formula's numbers on lines of their own. The
 * lines are whole and in order and every character of the title is printed, so
 * a title that prints another number is another title, and one quoted inside
 * another is not this paper's. A title that wraps over any number of lines
 * counts: the block is TITLE_BLOCK_LINES long.
 */
function titleRunSpans(title: string, block: readonly string[]): Array<[number, number]> {
  const want = runKey(title);
  const spans: Array<[number, number]> = [];
  if (!want) return spans;
  for (let i = 0; i < block.length; i++) {
    if (!runKey(block[i]!)) continue;
    let got = '';
    for (let k = i; k < block.length; k++) {
      got += runKey(block[k]!);
      if (got === want) {
        spans.push([i, k]);
        break;
      }
      if (!want.startsWith(got)) break;
    }
  }
  return spans;
}

/**
 * Where `title` is printed in the title block, and whether it is read by its
 * letters and digits (titleRunSpans) rather than as words on lines
 * (titleSpans): only a title that is not printed as lines is read the second
 * way, so a PDF whose words can be read is judged as it always was.
 */
function printedTitle(title: string, block: readonly string[]): PrintedTitle {
  let byTitle = printedTitlesOf.get(block);
  if (byTitle === undefined) {
    byTitle = new Map();
    printedTitlesOf.set(block, byTitle);
  }
  let read = byTitle.get(title);
  if (read === undefined) {
    const spans = titleSpans(title, block);
    read = spans.length > 0 ? { spans, glued: false } : { spans: titleRunSpans(title, block), glued: true };
    byTitle.set(title, read);
  }
  return read;
}

/** Where a title is printed in the title block (`spans`), and whether it is read by its letters (`glued`): printedTitle. */
interface PrintedTitle {
  spans: ReadonlyArray<readonly [number, number]>;
  glued: boolean;
}

// What printedTitle read of each title, for each title block, as familyKeysOf is
// kept: a title found by more than one search is asked about again, and the
// reading depends only on the title and the block.
const printedTitlesOf = new WeakMap<readonly string[], Map<string, PrintedTitle>>();

/**
 * Whether `c` is the work whose title and byline head the PDF: its whole
 * title is printed as whole lines of the title block (printedTitle), and
 * either one of its authors is named in the BYLINE_LINES opening lines after
 * it (wordsAfter), with nothing above it showing that another work heads the
 * PDF, or its byline is printed right above it. A work with no personal
 * author has no byline, so its title must be the block's first title line,
 * with only page furniture above it. A supplement's or a peer review file's
 * label under a printing of the title (printedUnlabelled) shows the PDF is not
 * the work's own, as one above it does: the page reprints the work's title and
 * byline. That printing does not count, and `labelled` says why (underReason).
 */
function titleHeadsPdf(c: NamedWork & { title: string }, block: readonly string[], opening: readonly string[]): { heads: boolean; labelled: string | undefined } {
  const { spans, glued, labelled } = printedUnlabelled(c.title, block, opening);
  const hasAuthors = (c.names ?? []).some((n) => n.family);
  const heads = spans.some(([first, last]) => {
    if (!hasAuthors) return titleLike(block[first]!) && block.slice(0, first).every(furniture);
    if (shareNamed(c, wordsAfter(c, block, opening, last, glued)) > 0) return headsAlone(c, block, first, last);
    return bylineAbove(c, block, first, opening[last + 1]);
  });
  return { heads, labelled };
}

/**
 * Whether `c`'s title, printed on lines `first` to `last` of `block`, heads the
 * PDF alone: no other work's above it (anotherWorkAbove), and no longer title
 * that it is the start of (titleGoesOn).
 */
function headsAlone(c: NamedWork, block: readonly string[], first: number, last: number): boolean {
  return !anotherWorkAbove(c, block, first) && !titleGoesOn(c, block, last);
}

/** What `labelUnderTitle` found: the label's line, or what the title's own line goes on with (`sameLine`). */
interface LabelUnder {
  label: string;
  sameLine: boolean;
}

/**
 * The label of a supplement or a peer review file printed under a title that
 * is printed as whole lines of the title block, the last of them line `last`
 * of `opening`. A whole title leaves nothing after it on its last line, so only
 * the lines under it are read (labelOnLinesUnder).
 */
function labelBelow(opening: readonly string[], last: number): LabelUnder | undefined {
  return labelOnLinesUnder(opening, last, frontMatter(opening));
}

/**
 * A title read as printedTitle reads it, but for the printings that have a
 * label under them (labelBelow). `labelled` is why the PDF is not the work's
 * own, for the first of those (underReason), as Pass 3 says it of the same
 * opening; undefined where none has one.
 */
interface UnlabelledTitle extends PrintedTitle {
  labelled: string | undefined;
}

/** Where `title` is printed in the title block, less the printings that have a supplement's or a peer review file's label under them. */
function printedUnlabelled(title: string, block: readonly string[], opening: readonly string[]): UnlabelledTitle {
  const printed = printedTitle(title, block);
  const spans: Array<readonly [number, number]> = [];
  let labelled: string | undefined;
  for (const span of printed.spans) {
    const under = labelBelow(opening, span[1]);
    if (under === undefined) spans.push(span);
    else labelled ??= underReason(under);
  }
  return { spans, glued: printed.glued, labelled };
}

/**
 * Whether the title printed up to line `last` of `block` goes on in the line
 * under it, so that what is printed is a longer title and not the whole of
 * `c`'s: the next line that is no mark (markLine: an affiliation number or
 * letter set on a line of its own) or word that joins a byline ("by") could
 * itself be title text. A part's, a volume's or an edition's marker ("Part
 * II", "Volume 2", a year) goes on whatever else it reads like. Any other line
 * of any length (a word as short as "Redux" too) is title text unless it is a
 * notice's heading, a sidebar's field, a label (labelAlone, a series' or a
 * report's among them), an affiliation (an institution's name),
 * a contact address, a date, a citation line or an abstract heading, or a
 * byline: names that are surely names (certainNamesNoTitle) or that give one of
 * `c`'s authors without any word of a title (namesItsAuthors). A title that is
 * whole is followed by its byline, a label, a date, an affiliation or the
 * abstract; an extended version, a part or an annual edition prints an earlier
 * work's whole title as its first line ("Graph signals on sensor networks" /
 * "A survey for 2020"). A label that is only article-type words ("Case Study",
 * "Systematic Review") cannot be told from "Original Article", which is not a
 * title's continuation, and is passed over as one is.
 */
function titleGoesOn(c: NamedWork, block: readonly string[], last: number): boolean {
  let at = last + 1;
  while (at < block.length && (markLine(block[at]!) || BYLINE_JOINER.test(block[at]!))) at++;
  const next = block[at];
  if (next === undefined) return false;
  if (PART_MARKER.test(next) || YEAR_LINE.test(next)) return true;
  return (
    titleLike(next, 1) &&
    !headingAlone(next) &&
    !sidebarField(next) &&
    !next.includes('@') &&
    !labelAlone(next) &&
    !affiliationLine(next) &&
    !DATE_LINE.test(next) &&
    !CITE_LABEL.test(next) &&
    !ABSTRACT_START.test(next) &&
    !namesItsAuthors(c, next) &&
    // A subject's or a venue's name set as "Current Trends and Directions" reads as two names: it is a label, not a byline.
    !(certainNamesNoTitle(next) && !label(next))
  );
}

/**
 * Whether `line` is a notice's or a supplement's heading with no text of a
 * title after it ("Erratum", "Supplementary Material", "Online Appendix to"):
 * a label. A heading that goes on ("A reply to Roe", "Comment on Roe et al.",
 * "Correction to: <title>") has words of its own, which are title text under a
 * title as a subtitle is. A line whose words the text extraction ran together
 * ("Supplement2", "Appendixto", "SupportingData") is not read as a heading
 * here: where it is a qualified label it is read as one (labelOnLinesUnder), and
 * any other may be the title's own words, so the title goes on in it.
 */
function headingAlone(line: string): boolean {
  if (SUPPLEMENT_HEADING.test(line) || SUPPLEMENT_TO.test(line)) return true;
  const notice = NOTICE.exec(line);
  return notice !== null && !/\p{L}/u.test(line.slice(notice[0].length));
}

// A year: 1500 to 2099.
const YEAR = String.raw`(?:1[5-9]|20)\d\d`;
// A part's, a volume's, a chapter's or an edition's marker alone on its line
// ("Part II", "Part 2", "Volume 2", "Vol. 2", "Book 3"): what sets the work
// under it apart from the one titled by the line above. So does a year alone
// on its line (YEAR_LINE, "2020").
const PART_MARKER = /^\W*(?:part|volume|vol|book|chapter|section|edition)\.?\s*(?:\d{1,3}|[ivxlc]{1,6})\W*$/i;
const YEAR_LINE = new RegExp(String.raw`^\W*${YEAR}\W*$`);
// The words that join a byline's lines ("by", "and", "et al"), set alone on a line.
const BYLINE_JOINER = /^\W*(?:by|and|et al)\W*$/i;

/** Whether `line` holds no word, only marks ("1,2*", "a,b", "†", "3"): the affiliation marks of a byline, set on a line of their own. A year is not one. */
function markLine(line: string): boolean {
  return !YEAR_LINE.test(line) && !/\p{L}{2}/u.test(line);
}

// The words a line of names holds that are no name: "and", "by", "et al".
const NAME_JOINERS = new Set(['and', 'by', 'et', 'al']);

/**
 * Whether `line` is a byline that names one of `c`'s authors: names that are
 * surely names (surelyNamesOf), one of them an author's; or, where no rule
 * reads the line as names (pdf.js ran them together, "IlsaVelmora"; they are
 * set with no comma between, with "et al." and a collaboration after them), a
 * line that names one of `c`'s authors by a change of case or as a word
 * (namedIn) and holds nothing a title does: no word of a title (TITLE_WORDS),
 * no lower case word but a particle or a joiner of names, and, past four
 * words, the names of two of `c`'s authors; or names followed by what a byline
 * prints after them, or joined by another language's "and" (bylineWithMore). A
 * line that only names an author ("A reply to Roe", "Comment on Roe et al.") is
 * a title's own.
 */
function namesItsAuthors(c: NamedWork, line: string): boolean {
  const byline = bylineOf(line);
  if (byline !== undefined && surelyNamesOf(byline.names) && byline.names.some((n) => shareNamed(c, bylineWords(n)) > 0)) return true;
  const words = (line.match(/\p{L}[\p{L}'’.-]*/gu) ?? []).map((w) => w.replace(/[.'’-]+$/u, ''));
  const isName = (w: string): boolean => {
    const lower = w.toLowerCase();
    return NAME_JOINERS.has(lower) || (/^\p{Ll}/u.test(w) ? PARTICLE.test(w) : !TITLE_WORDS.has(lower));
  };
  if (words.every(isName) && (words.length <= 4 ? namedIn(c, [line]) : namedKeys(c, [line]).length >= 2)) return true;
  return bylineWithMore(c, line);
}

// What a byline sets before its names, besides "by".
const BYLINE_LEAD = /^\W*(?:[Ww]ritten\s+by|[Bb]y|[Pp]ar|[Pp]or)\s+/u;
// The words that join two names as "and" does, in the languages bylines are set in.
const AND_WORDS = 'und|en|och|og|ve|et';
// The words that stand for the names a byline leaves out, after "and".
const OTHERS_WORDS = 'others|colleagues';
// Those words and "with", which joins two names as well.
const JOINED_BY = new RegExp(String.raw`\s(?:${AND_WORDS}|with)(?=\s)`, 'gu');
// The kinds of group that authors write for, or that a paper is signed by.
const GROUP = '(?:[Cc]ollaborations?|[Cc]onsortium|[Tt]eam)';
const WRITTEN_FOR = `(?:${GROUP}|(?:[Ww]orking|[Ss]tudy)\\s+[Gg]roup|[Ii]nvestigators)`;
// The same set in capitals, as a byline in capitals sets it after "on behalf of".
const WRITTEN_FOR_CAPITALS = '(?:COLLABORATIONS?|CONSORTIUM|TEAM|(?:WORKING|STUDY)\\s+GROUP|INVESTIGATORS)';
// "the" and a group's name, which starts with a capital: "the ATLAS", "the Global Burden of Disease".
const THE_NAMED = String.raw`the\s+[^\s\p{Ll}]\S*\s+(?:(?:[^\s\p{Ll}]\S*|of|for|and)\s+){0,7}`;
// What a byline prints after its names, to the line's end: "on behalf of the
// ATLAS Collaboration", "for the XYZ Collaboration", "and the XYZ team",
// "on behalf of all the authors", "(eds.)", "corresponding author", "supervised
// by John Doe", whose supervisor is the one group captured. A group has a name
// in capitals, so "and the history of the XYZ team" and "and the Committee" are
// none of them.
const BYLINE_TAIL = new RegExp(
  String.raw`[\s,;(]+(?:` +
    [
      String.raw`on\s+behalf\s+of\s+(?:${THE_NAMED}(?:${WRITTEN_FOR}|${WRITTEN_FOR_CAPITALS})|all\s+(?:the\s+)?authors)`,
      String.raw`(?:(?:for|and|with)\s+)?${THE_NAMED}${WRITTEN_FOR}`,
      String.raw`(?:[Ee]ds?|[Ee]ditors?)`,
      String.raw`(?:the\s+)?corresponding\s+authors?`,
      String.raw`supervised\s+by\s+(\p{Lu}.*)`,
    ].join('|') +
    String.raw`)\W*$`,
  'u',
);
// The tail that stands for names the byline leaves out: "and others", "and colleagues".
const OTHERS_TAIL = new RegExp(String.raw`[\s,;]+(?:and|&)\s+(?:${OTHERS_WORDS})\W*$`, 'u');
// The lower-case words of those patterns, for a byline set in capitals. The joiners and the words for names left out are the ones JOINED_BY and
// OTHERS_TAIL read; a word that BYLINE_LEAD or BYLINE_TAIL reads is listed here by hand.
const CAPITAL_BYLINE_WORDS = new RegExp(
  String.raw`\b(?:written by|by|par|por|${AND_WORDS}|and|with|on behalf of(?: all(?: the)? authors)?|for|of|the|${OTHERS_WORDS}|corresponding authors?|supervised by)\b`,
  'giu',
);
// A paper signed by a group called after one person: "The Roe Collaboration".
const GROUP_BYLINE = new RegExp(String.raw`^\W*[Tt]he\s+([^\s\p{Ll}]\S*)\s+${GROUP}\W*$`, 'u');

/** The names `line`, read as `byline` (bylineOf), prints as a byline, or the one it is as a signature ("J. Roe"), else undefined. */
function namesOrSignature(line: string, byline: Byline | undefined): string[] | undefined {
  return byline?.names ?? (signature(line) ? [line] : undefined);
}

/** The names `text` prints as a byline or a signature (namesOrSignature) when they are surely names (surelyNamesOf), else undefined. */
function sureNames(text: string): string[] | undefined {
  const names = namesOrSignature(text, bylineOf(text));
  return names !== undefined && surelyNamesOf(names) ? names : undefined;
}

/**
 * Whether `line` starts with names, one of them an author of `c`, and prints
 * nothing else but what a byline does: a lead before them (BYLINE_LEAD),
 * another language's "and" between them (JOINED_BY), and a tail after them
 * (BYLINE_TAIL, whose supervisor must read as a name, and OTHERS_TAIL); or is
 * the name of a group called after an author (GROUP_BYLINE). A title can start
 * with an author's name too ("Roe and Doe revisited", "Roe with Applications",
 * "Roe Theorem for the Plane"), so any other words after the names make the line a title's, each name must be set
 * with a given name or initials, and the author's is a name's last word.
 * "Jane Roe with Deep Graphs" and "Jane Roe en Nueva York" read as two names
 * do, so names joined by such a word must hold two of `c`'s authors, and
 * "Revisiting Roe and others" reads as "Jane Roe and others" does, so before
 * "and others" one name counts only with initials.
 */
function bylineWithMore(c: NamedWork, line: string): boolean {
  const cased = /\p{Ll}/u.test(line) ? line : line.replace(CAPITAL_BYLINE_WORDS, (w) => w.toLowerCase());
  const group = GROUP_BYLINE.exec(cased)?.[1];
  if (group !== undefined) return shareNamed(c, bylineWords(group)) > 0;
  const supervisor = BYLINE_TAIL.exec(cased)?.[1];
  if (supervisor !== undefined && sureNames(supervisor) === undefined) return false;
  const more = cased.replace(BYLINE_LEAD, '').replace(BYLINE_TAIL, '');
  const run = more.replace(OTHERS_TAIL, '');
  const listed = run.replace(/\s+et al\b\.?/iu, '');
  const text = listed.replace(JOINED_BY, ' and');
  const othersTail = run !== more;
  const joinedByWord = text !== listed;
  const names = sureNames(text);
  if (names === undefined) return false;
  const parts = names.map((n) => n.split(/\s+/).filter((t) => !/^\p{Ll}$/u.test(t)));
  if (othersTail && names.length < 2 && !parts[0]!.some((t) => INITIALS.test(t))) return false;
  const family = (tokens: readonly string[]): string => tokens.filter((t) => !INITIALS.test(t)).at(-1) ?? '';
  const authors = parts.filter((tokens) => shareNamed(c, bylineWords(family(tokens))) > 0).length;
  return parts.every((tokens) => tokens.length >= 2) && authors >= (joinedByWord ? 2 : 1);
}

/** The BYLINE_LINES opening lines after line `last`, where the byline of a title printed on lines up to `last` is. */
function bylineLinesAfter(opening: readonly string[], last: number): string[] {
  return opening.slice(last + 1, last + 1 + BYLINE_LINES);
}

/**
 * The words of the BYLINE_LINES opening lines after line `last`, where a
 * title's byline is printed. Those before the abstract are read as a byline
 * (bylineWords); an abstract's words are read as printed. Where the title was
 * read by its letters (`glued`, printedTitle), the PDF may have run the byline
 * together too ("AnnaLindqvist"), so each of `c`'s family names that the lines
 * set off by a change of case (namedKeys) is a word as well.
 */
function wordsAfter(c: NamedWork, block: readonly string[], opening: readonly string[], last: number, glued: boolean): Set<string> {
  const lines = bylineLinesAfter(opening, last);
  const inBlock = Math.max(0, Math.min(lines.length, block.length - last - 1));
  const out = bylineWords(lines.slice(0, inBlock).join('\n'));
  for (const w of nameWords(lines.slice(inBlock).join('\n'))) out.add(w);
  if (glued) for (const k of namedKeys(c, lines)) out.add(k);
  return out;
}

/**
 * Whether the block above line `first` could show that another work heads
 * the PDF: a notice's or a supplement's heading, a line that names someone
 * who is not one of `c`'s authors, or any line that could be a title and is
 * not recognisably page furniture (a permission notice, a template's header,
 * a running head, an article-type label), prose, or `c`'s own byline. The
 * PDF's own title and byline, with a cited work's set below them, look like
 * that, and the PDF's byline may be one no rule reads as names ("J. Roe",
 * "John Roe, University of Somewhere", "王 伟"), so only what is known not to
 * be a title is let through.
 */
function anotherWorkAbove(c: NamedWork, block: readonly string[], first: number): boolean {
  const above = block.slice(0, first);
  return above.some((line, i) => {
    if (notTheWorkHeading(line)) return true;
    if (label(line)) return false;
    // A byline is another work's when it names someone who is not one of `c`'s authors.
    const names = bylineNames(line);
    if (names) return names.some((name) => shareNamed(c, bylineWords(name)) === 0);
    return titleLike(line) && !proseAt(above, i);
  });
}

// Lower-case words that cannot end a sentence ("... hereby grants permission
// to"), and do not make a line a sentence ("Proceedings of the").
const FUNCTION_WORDS = ['a', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'in', 'of', 'on', 'or', 'that', 'the', 'to', 'which', 'with'];
const FUNCTION_WORD = new Set(FUNCTION_WORDS);
// The end of a line a sentence runs on from: a comma, or a function word.
const RUNS_ON = new RegExp(`(?:,|\\b(?:${FUNCTION_WORDS.join('|')}))\\s*$`, 'u');

/**
 * Whether line `i` of `lines` is prose, not a title: it starts with a word in
 * lower case ("reproduce the tables ...", "by John Roe"; not "mRNA" or
 * "e-Science"), ends in a full stop, or carries on a sentence the line
 * before it holds. A venue's citation line ("..., vol. 13,"), "Proceedings
 * of the" or "by Jane Roe," ends as a sentence can, but holds none, and the
 * PDF's own title may be what follows it.
 */
function proseAt(lines: readonly string[], i: number): boolean {
  const line = lines[i]!;
  if (/^[^\p{L}]*\p{Ll}[\p{Ll}'’]*(?![\p{L}-])/u.test(line) || /\.\s*$/.test(line)) return true;
  const before = i > 0 ? lines[i - 1]! : '';
  return RUNS_ON.test(before) && holdsSentence(before);
}

/**
 * Whether `line` holds a sentence: it prints a lower-case word that is not a
 * function word or an abbreviation ("Accepted for publication in", "... is
 * permitted. Permission from"). A venue's citation line ("Computing in
 * Science & Engineering, vol. 13, no. 2,") and "Proceedings of the" hold
 * none, and an editor's line ("edited by Jane Roe and") runs on to another
 * name, not to a title.
 */
function holdsSentence(line: string): boolean {
  if (EDITED_BY.test(line)) return false;
  return line.split(/\s+/).some((t) => /^\p{Ll}+[,;:]?$/u.test(t) && !FUNCTION_WORD.has(t.replace(/[,;:]$/, '')));
}

/** The BYLINE_LINES lines of the block right above line `first`, where a byline printed above a title is. */
function linesAbove(block: readonly string[], first: number): string[] {
  return block.slice(Math.max(0, first - BYLINE_LINES), first);
}

/**
 * Whether `c`'s byline is printed in the BYLINE_LINES lines right above line
 * `first`: each of them is page furniture or names one of its authors, and
 * only page furniture is above them. A reference set authors first has the
 * same shape, so a line that starts with a reference number or carries a
 * reference's venue, volume or year is not a byline, and a title whose next
 * line (`after`) carries one is a reference's.
 */
function bylineAbove(c: NamedWork, block: readonly string[], first: number, after: string | undefined): boolean {
  const byline = linesAbove(block, first);
  const namesC = (line: string): boolean => shareNamed(c, bylineWords(line)) > 0 && !REFERENCE_START.test(line) && !REFERENCE_TAIL.test(line);
  return (
    shareNamed(c, bylineWords(byline.join('\n'))) > 0 &&
    byline.every((line) => furniture(line) || namesC(line)) &&
    block.slice(0, first - byline.length).every(furniture) &&
    !(after !== undefined && REFERENCE_TAIL.test(after))
  );
}

// The start of a numbered reference: "[1] ", "1. ", "12) ".
const REFERENCE_START = /^\s*(?:\[\d+\]|\d+[.)]\s)/;
// The year a reference prints: "1921", "2014b".
const REF_YEAR = `${YEAR}[a-z]?`;
// A reference's year as a word of its own.
const YEAR_TOKEN = new RegExp(`^${REF_YEAR}$`);
// A reference's venue, volume or year: "13(2)", "pp. 22", "vol. 13", ", 2011."
const REFERENCE_TAIL = new RegExp(
  String.raw`\b\d+\s*\(\s*\d+(?:\s*[-–]\s*\d+)?\s*\)|\bpp?\.\s*\d|\bvol(?:ume)?\.?\s*\d|,\s*${REF_YEAR}\s*[.;)]?\s*(?:$|doi\b)`,
  'i',
);

// The opening of a notice about another work: a correction, a comment, a
// reply, a retraction notice, a review or an obituary prints that work's
// title, authors and DOI. A commentary or a discussion may open "A commentary
// on", "Invited commentary on", "Discussion of", "Authors' reply to" or "Re:",
// or put the work's title in its own ("Commentary: <title>", "Response:
// Commentary: <title>", "Re: <title>"). A label alone ("COMMENTARY",
// "OPINION", "Reply") is not one: a commentary's own PDF prints it above its
// title. "Comment to the editor" is a letter's label. A retracted work's own
// stamp ("RETRACTED ARTICLE") is not one either: the retraction check flags
// the work itself.
// "Review of" is a notice only as a label of its own, or before a quoted
// title: "Review of Economic Studies" is a journal's running head.
const NOTICE = new RegExp(
  '^\\W*(?:(?:' +
    [
      'errat(?:um|a)', 'corrigend(?:um|a)', 'correction', "(?:author|publisher)(?:['’]s)? correction", 'addendum',
      '(?:an?\\s+)?(?:invited\\s+)?(?:general\\s+)?(?:comments?|commentary)\\s+(?:on|regarding|to(?!\\s+the\\s+editor\\b))',
      '(?:an?\\s+|in\\s+)?(?:reply|response|rejoinder)\\s+to', "(?:the\\s+)?authors?(?:['’]s?)?\\s+(?:reply|response)\\s+to", 'discussion\\s+of',
      'retraction', 'withdrawal(?: notice)?', 'expression of concern', "editor(?:['’]s|s['’])? note", 'book reviews?',
      'review of(?=\\W*$|\\s*[:"“‘\'«])', 'news (?:&|and) views', 'in memoriam',
    ].join('|') +
    ')\\b|(?:comment|commentary|reply|response|re)\\s*:)',
  'i',
);

// The heading of a supplement or an appendix, which can reprint the work's
// title and byline below it, or cite it: "Online Supplement", "Data
// Supplement", "Supplementary Data", "Supplementary Online Content",
// "Supplementary Figures and Tables", "Supplementary Materials for",
// "Supplement to: <citation>", "Supporting Information", "SI Appendix",
// "ONLINE APPENDIX - Not for publication". The heading is the whole line, or
// goes on with "for", a colon, a full stop or a dash, or with a "to" that
// takes a colon or comes before a quoted title. "to accompany" goes on to the
// work too. Not one:
//   - "Supplementary information is available online" or "Supplementary
//     material for this article can be found online", a first page's
//     footnote, nor the same footnote after a colon or a full stop
//     ("Supplementary Information: The online version contains ...");
//   - "Supplement to Food Policy" or "Supplement to Volume 12", a journal's
//     banner.
// A "to" that ends the line is SUPPLEMENT_TO.
const SUPPLEMENT_QUALIFIERS = 'online|electronic|web|si|data';
const SUPPLEMENT_TAILS = 'online|content|data|materials?|information|appendix|text|figures?|tables?|methods|files?';
// The words of a supplement's label, with `gap` between them: white space as
// printed, or none as a text extraction runs them together (SUPPLEMENT_WORDS_RUN).
const supplementWords = (gap: string, and: string): string =>
  `(?:(?:${SUPPLEMENT_QUALIFIERS})${gap})*` +
  `(?:supplement(?:ary|al)?|appendix|appendices|supporting${gap}(?:information|materials?|data|text))` +
  `(?:${gap}(?:(?:${and})${gap})?(?:${SUPPLEMENT_TAILS}))*`;
const SUPPLEMENT_WORDS = `^\\W*${supplementWords('\\s+', 'and|&')}`;
// What a first page's footnote on its supplement says: "... is available
// online", "The online version contains ...", "... can be found online", with
// `gap` between the words: a space as printed, or none as a text extraction
// runs them together (LABEL_FOOTNOTE_RUN).
const footnoteWords = (gap: string): string =>
  `online${gap}version|(?:is|are)${gap}available|available${gap}(?:at|from|online|to)|(?:can|may)${gap}be${gap}(?:found|accessed|downloaded|viewed)`;
const FOOTNOTE_WORDS = footnoteWords(' ');
const SUPPLEMENT_HEADING = new RegExp(
  SUPPLEMENT_WORDS +
    '(?:\\s+(?:s?\\d+|[a-z]))?' +
    `\\s*(?:$|(?:[:.(–—-]|for\\b|to\\s*[:“"‘'«]|to\\s+accompany\\b)(?!.*\\b(?:${FOOTNOTE_WORDS})\\b))`,
  'i',
);
// A supplement's heading that ends its line in "to": LaTeX sets "Online
// Appendix to" on a line of its own, with the title on the next, or with the
// work's authors, a citation by them or "the article" between. A footnote or
// a banner can break there too ("Supplementary material to" / "this article
// is available online.", "Supplement to" / "Food Policy"), so where the title
// is known, the line is a heading only when it goes on to the title
// (supplementToHeads).
const SUPPLEMENT_TO = new RegExp(`${SUPPLEMENT_WORDS}\\s+to\\s*$`, 'i');
// The same footnote broken after "to".
const SUPPLEMENT_NOTE = new RegExp(`\\b(?:${FOOTNOTE_WORDS})\\b`, 'i');
// A footnote that goes on about the article itself: "this article ...", with
// `gap` between its words as footnoteWords has it (THIS_WORK_RUN).
const thisWorkWords = (gap: string): string => `this${gap}(?:article|paper)`;
const THIS_WORK = `^\\W*${thisWorkWords('\\s+')}\\b`;
// The label of a peer review file, which prints the work's title and byline
// above a reviewers' correspondence: "Peer Review File", "Response to
// Reviewers", "Reviewer comments". The whole line, as "Peer review information:
// <journal> thanks ..." is a sentence in the end matter of a published article.
// The words have `gap` between them, and `possessive` after "reviewer": an
// apostrophe and an "s" as printed, or the "s" alone where the extraction
// dropped the apostrophe (PEER_REVIEW_RUN).
const peerReviewWords = (gap: string, possessive: string): string =>
  `(?:peer${gap}review${gap}(?:files?|information)|response${gap}to${gap}reviewers?(?:${gap}comments)?|reviewers?${possessive}${gap}comments)`;
const PEER_REVIEW = new RegExp(`^\\W*${peerReviewWords('\\s+', "(?:['’]s?)?")}\\W*$`, 'i');
// A supplement's label and nothing else on its line: what a supplement sets
// under the work's title it reprints. The same words start a first page's
// footnote, its contents list and its abstract, so no more than a label ends
// a line here ("Supplementary Material 45" and "Appendix A: Proofs" are not
// one), unlike SUPPLEMENT_HEADING, which is read above a title.
const SUPPLEMENT_LABEL = new RegExp(`${SUPPLEMENT_WORDS}\\s*[.:]?\\s*$`, 'i');
// What sets a label apart under a title: a word that says the page is
// another's ("online", "supplementary", "supporting information"). "Appendix",
// "Supplement" and "Supporting data" alone head a section, a contents entry or
// a journal's banner ("Supplement to" / "Food Policy") as often as a
// supplement, so they are read above a title only. `gap` is what stands between
// a qualifier and the word after it, `one` that word's first character and `end`
// what follows "supporting information": as printed, or run together
// (UNDER_QUALIFIED_RUN).
const underQualified = (gap: string, one: string, end: string): string =>
  `^(?:(?:${SUPPLEMENT_QUALIFIERS})${gap}${one}|supplement(?:ary|al)${gap}${one}|supporting${gap}(?:information|materials?)${end})`;
const UNDER_QUALIFIED = new RegExp(underQualified('\\s+', '\\S', '\\b'), 'i');
// A symbol or a single letter alone on a line: the marker glyph that an
// article's footnote or ACS's "Supporting Information" label sets before its
// words, which a PDF's text can put on a line of its own ("*", "*S").
const LONE_MARKER = /^(?:[^\p{L}\p{N}\s]{1,3}|\p{L}|[^\p{L}\p{N}\s]\s?\p{L})$/u;
// What a footnote broken after its bold label goes on with, beside the words
// it says (SUPPLEMENT_NOTE): that something accompanies the paper, "this
// article", or the address.
const LABEL_FOOTNOTE = new RegExp(String.raw`\baccompan(?:y|ies)\b|${THIS_WORK}|https?:\/\/|\bdoi(?:\.org|:)|\b10\.\d{4,9}\/`, 'i');
// A contents list's page number, set on a line of its own, and its heading.
const PAGE_NUMBER = /^\d{1,4}$/;
const CONTENTS_HEADING = /^(?:table\s+of\s+)?contents$/i;

// The labels above, for a line whose words the text extraction ran together
// ("SupplementaryInformation": a PLOS ONE PDF is all of it so). They are read
// in the line's letters and digits (runKey), where the line is one word with no
// white space and no mark inside it (RUN_WORD) and is the label and nothing
// else: "Supplementary Material 45" and "Appendix A: Proofs" print more than
// the label's words, and the letters of a label inside a sentence are no label.
// A line with white space or a mark between its words is read as it is spaced,
// whose patterns turn away a contents entry's dot leader, a subtitle, a marker
// before a label ("sı Supporting Information") and the like on purpose. Only
// the supplement's and peer review file's labels are read so; a notice's word
// (NOTICE) is one word or a phrase with white space. A heading's number is
// read run together ("Appendix2", "SupplementS1"), but not its letter: the
// letters that follow a word ("Supplements", "Appendixa") are the word's own.
const SUPPLEMENT_WORDS_RUN = supplementWords('', 'and');
const SUPPLEMENT_LABEL_RUN = new RegExp(`^${SUPPLEMENT_WORDS_RUN}$`);
const SUPPLEMENT_HEADING_RUN = new RegExp(`^${SUPPLEMENT_WORDS_RUN}(?:s?\\d+)?$`);
const SUPPLEMENT_TO_RUN = new RegExp(`^${SUPPLEMENT_WORDS_RUN}to$`);
const UNDER_QUALIFIED_RUN = new RegExp(underQualified('', '.', ''));
const PEER_REVIEW_RUN = new RegExp(`^${peerReviewWords('', 's?')}$`);
// What a footnote that breaks after its label says, run together: "accompanies"
// (LABEL_FOOTNOTE) and the words of FOOTNOTE_WORDS (SUPPLEMENT_NOTE).
const LABEL_FOOTNOTE_RUN = new RegExp(`accompan(?:y|ies)|${footnoteWords('')}`);
const THIS_WORK_RUN = new RegExp(`^${thisWorkWords('')}`);
// The longest line that can be a label, run together or not.
const LABEL_LINE_MAX = 100;

// A line that is one word, as a text extraction runs a label's words together: no white space and no mark inside it, an apostrophe and the "&"
// that is one of a label's words aside ("Reviewer'sComments", "SupplementaryFigures&Tables"), and a full stop or a colon after it at most
// ("PeerReviewFile:"), as a spaced label may have. Its letters are Basic Latin, as the labels' are: runKey folds a dotless i into an i, so
// "sıSupportingInformation" (the ACS marker glued on) would be read as the "SI" qualifier and a label, where spaced "sı Supporting Information" is not.
const RUN_WORD = /^[^\p{L}\p{N}]*[A-Za-z0-9'’&]+[.:]?\s*$/u;

/** The letters and digits of `line` run together, for the run-together labels; '' for a line that is not one word (RUN_WORD) or is too long to be one. */
function labelLetters(line: string): string {
  return line.length > LABEL_LINE_MAX || !RUN_WORD.test(line) ? '' : runKey(line);
}

/** How a label's words are set: with white space between them, or run together by the text extraction. */
type Spacing = 'spaced' | 'run';

/**
 * How `line` is a supplement's heading that ends in "to" (SUPPLEMENT_TO): with
 * its words spaced, or run together ("OnlineAppendixto"); undefined where it
 * is not one. `run` is the line's letters (labelLetters).
 */
function supplementToKind(line: string, run = labelLetters(line)): Spacing | undefined {
  if (SUPPLEMENT_TO.test(line)) return 'spaced';
  return SUPPLEMENT_TO_RUN.test(run) ? 'run' : undefined;
}

/**
 * Whether `line` is a supplement's or an appendix's heading: SUPPLEMENT_HEADING
 * or SUPPLEMENT_TO, or the same words run together with nothing after them (`run`:
 * the line's letters, labelLetters).
 */
function supplementLine(line: string, run: string): boolean {
  return SUPPLEMENT_HEADING.test(line) || SUPPLEMENT_HEADING_RUN.test(run) || supplementToKind(line, run) !== undefined;
}

/**
 * Whether `line` is a notice's, a supplement's or a peer review file's
 * heading (headingKind): the work under it is not the PDF's own. One that
 * ends its line in "to" (SUPPLEMENT_TO) is taken for one, as the title may
 * start the next line.
 */
function notTheWorkHeading(line: string): boolean {
  return headingKind(line) !== undefined;
}

/** What `line` is a heading of, for the reason a PDF is passed over; undefined where it is no such heading. */
function headingKind(line: string): string | undefined {
  const run = labelLetters(line);
  if (PEER_REVIEW.test(line) || PEER_REVIEW_RUN.test(run)) return 'a peer review file\'s heading';
  if (NOTICE.test(line)) return 'a notice\'s heading';
  if (supplementLine(line, run)) return 'a supplement\'s or an appendix\'s heading';
  return undefined;
}

/**
 * Whether `line` is page furniture: too short or too long for a title, a line
 * NOT_A_TITLE names (a link, a licence, an identifier, a journal's citation
 * line), or a label. A notice's or a supplement's heading is not.
 */
function furniture(line: string): boolean {
  return !notTheWorkHeading(line) && (!titleLike(line) || label(line));
}

// Words labels and venues' names print that NOT_A_NAME leaves out, since a
// byline can print them as a name ("Short", "Case", "Press").
const LABEL_WORDS = new Set(
  [
    // article types and labels, among them clinical journals' ("Original
    // Investigation", "Randomized Controlled Trial", "Matters Arising")
    'brief short long case trial systematic meta mini full length regular position primer commentary data descriptor',
    'check updates press graphical record reuse guidelines guideline investigation investigations contribution',
    'randomized randomised controlled observational cohort study discussion hypothesis matters arising viewpoint',
    'statement consensus practice registered general images',
    // venues and subjects
    'pattern recognition current directions trends advances annual surveys magazine archives lancet internal',
    'multidisciplinary interdisciplinary brain language human behaviour behavior sequence gene genome bioinformatics',
    'oncology cardiology pediatrics paediatrics surgery radiology infectious diseases',
    // venues' acronyms: any other acronym can be a work's ("GPT Technical Report")
    'ieee acm siam plos one jama bmj bmc nejm pnas acs rsc aip aps iop ams apa embo mnras jmlr',
    'iclr icml neurips nips cvpr iccv eccv acl emnlp naacl aaai ijcai kdd sigir',
    'sage febs aiaa mit cmaj tmlr tpami tkde tnnls chi aistats uai colt icra iros coling eacl icassp interspeech',
    'miccai wacv bmvc corl sigmod vldb icde wsdm cikm recsys uist cscw sigcomm nsdi osdi sosp usenix isca asplos',
    'pldi popl icse focs stoc soda icalp jacs jbc jmir asme asce aiche osa publishing',
  ]
    .join(' ')
    .split(' '),
);
// Lower-case words a label or a venue's name joins its words with ("Journal
// of", "Featured in Physics", "Physical Review A").
const JOINING = new Set(['a', 'an', 'and', 'at', 'for', 'from', 'in', 'of', 'on', 'the', 'to', 'with']);

/**
 * Whether `line` is a label, a venue's name or a subject heading, which names
 * no one and is no work's title: each of its words is one NOT_A_NAME or
 * LABEL_WORDS lists, a joining word or a number ("Research Article", "Open
 * Access", "CC BY 4.0", "IEEE Transactions on Pattern Analysis and Machine
 * Intelligence", "Workshop track - ICLR 2016").
 */
function label(line: string): boolean {
  const tokens = line.normalize('NFC').replace(/['’]s\b/gu, '').match(/[\p{L}\p{N}]+/gu) ?? [];
  let labelled = false;
  for (const t of tokens) {
    const w = normalizeForFuzzy(t);
    if (JOINING.has(w) || /^\p{N}+$/u.test(t)) continue;
    if (!NOT_A_NAME.has(w) && !LABEL_WORDS.has(w)) return false;
    labelled = true;
  }
  return labelled;
}

// A series' or a report's label, with its number, or an article type that no label list holds, set alone on a line: "Working Paper", "Working Paper No. 12",
// "Technical Report No. 12", "Extended Abstract", "Letter to the Editor".
const SERIES_LABEL = new RegExp(
  String.raw`^\W*(?:working paper|discussion paper|research report|technical report|extended abstract|letters? to the editors?)(?:\s*(?:no\.?|number|#)?\s*\d+(?:[/-]\d+)?)?\W*$`,
  'i',
);

/**
 * Whether `line` is a label that nothing under a title reads as the rest of
 * it: its words are all ones that labels print (label), none of them a joining
 * word, or it is a badge ("Check for updates"), or a series' or a report's
 * label (SERIES_LABEL). "Original Article" is one. "A survey for 2020" is made
 * of the same kind of words and the joining "a" and "for": a subtitle, and not
 * a label.
 */
function labelAlone(line: string): boolean {
  if (/^\W*check for updates\W*$/i.test(line) || SERIES_LABEL.test(line)) return true;
  // The line as extracted, with no NFC and no 's strip: a joining word that a combining mark splits does not count here, as before.
  return label(line) && !(line.match(/[\p{L}\p{N}]+/gu) ?? []).some((t) => JOINING.has(normalizeForFuzzy(t)));
}

// Affiliation marks set against a name: digits, superscripts, symbols.
const AFFILIATION_MARKS = /[\p{N}*∗†‡§¶✉#]/gu;
// Initials ("S.", "J.-P.", "C").
const INITIALS = /^\p{Lu}\.(?:-?\p{Lu}\.)*$|^\p{Lu}$/u;
// Lower-case particles of a family name ("van der Walt", "de la Cruz"), and
// an affiliation letter set apart from a name ("Walt a").
const PARTICLE = /^(?:van|von|der|den|de|del|della|di|da|du|dos|das|la|le|ter|ten|bin|ibn|al|el|zu|af|[a-z])$/;
// Capitalised words that labels, venues, subject headings and affiliations
// print and names do not ("Research Article", "Open Access", "Editors'
// Suggestion", "Neural Networks", "Computer Science").
const NOT_A_NAME = new Set(
  [
    // article types and labels
    'the article articles research open access review reviews original paper papers letter letters communication',
    'communications report reports technical note notes editorial editor editors perspective perspectives essay essays',
    'issue special section highlight highlights focus feature features featured invited abstract summary introduction',
    'chapter volume supplement supplementary suggestion suggestions choice selected story news views comment',
    'comments opinion forum debate policy tutorial survey resource resources method methods protocol protocols',
    'software dataset tool tools insight insights spotlight track points advance rapid target cc by nc nd sa',
    // venues and affiliations
    'science sciences scientific journal transactions proceedings conference symposium workshop society association',
    'institute university college school department faculty laboratory centre center annals bulletin quarterly',
    'studies international national academy manuscript preprint draft version submitted accepted published online',
    'correspondence contents retracted',
    // subjects
    'nature physics physical chemistry chemical biology biological medicine medical clinical psychology psychological',
    'engineering computing computer computers computation computational mathematics mathematical economics economic',
    'programming machine neural network networks systems intelligence analysis theory applied frontiers expression',
    'neuroscience genetics genomics ecology evolution immunology microbiology molecular cell cancer health social',
    'cognitive behavioral behavioural developmental environmental earth planetary materials astronomy astrophysics',
    'statistics statistical optics quantum biochemistry biophysics pharmacology neurology psychiatry epidemiology',
    'public political sociology anthropology linguistics philosophy history education business management finance',
  ]
    .join(' ')
    .split(' '),
);

/**
 * The names a byline line prints, or undefined when `line` does not read as
 * one: names separated by commas, semicolons, middle dots or "and", made of
 * capitalised words and initials, with lower-case particles and affiliation
 * marks between them, at least two words in all, none of them a word that
 * labels, venues and affiliations print. Initials set apart by a comma
 * ("Colbert, S. C.") are not a name of their own.
 */
function bylineNames(line: string): string[] | undefined {
  const text = line.normalize('NFC').replace(/\bet al\b\.?/giu, ' ').replace(AFFILIATION_MARKS, ' ');
  if (!/^\s*\p{Lu}/u.test(text)) return undefined;
  const names: string[] = [];
  let named = 0;
  for (const name of text.split(/[,;·•&]|\band\b/iu).map((n) => n.trim()).filter(Boolean)) {
    const tokens = name.split(/\s+/);
    if (tokens.length > 6) return undefined;
    let wordsInName = 0;
    for (const t of tokens) {
      if (INITIALS.test(t) || PARTICLE.test(t)) continue;
      if (!/^\p{Lu}[\p{L}'’-]*\.?$/u.test(t) || NOT_A_NAME.has(t.toLowerCase().replace(/(?:['’]s?|\.)$/u, ''))) return undefined;
      wordsInName++;
    }
    if (wordsInName > 0) names.push(name);
    named += wordsInName;
  }
  return named >= 2 ? names : undefined;
}

// A month's name or abbreviation, and the space after it ("June ", "Jun. ").
const MONTH = String.raw`(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+`;
// A journal's citation line, as a whole line: "Atmos. Chem. Phys., 20, 1–13, 2020".
const JOURNAL_CITATION_LINE = String.raw`^[^\s,\d][^,\d]{1,60},\s*\d{1,4}(?:\s*\(\d+\))?,\s*[a-z]?\d+(?:\s*[-–—]\s*[a-z]?\d+)?,\s*${YEAR}\W*$`;
// The place and dates of a conference, as a whole line: "Minneapolis, Minnesota, June 2 - June 7, 2019."
const CONFERENCE_PLACE_DATES_LINE = String.raw`^[^\s,\d][^,\d]{1,40},\s*[^\s,\d][^,\d]{1,40},\s*${MONTH}\d{1,2}(?:\s*[-–—]\s*(?:${MONTH})?\d{1,2})?,\s*${YEAR}\W*$`;
// The banners "RESEARCH ARTICLE" and "Open access, freely available online", as whole lines.
const BANNER_LINES = String.raw`^\W*research\s*article\W*$|^\W*open access\b[^.]*\bfreely available online\W*$`;
// A date on a line of its own, as a whole line: "January 21, 2022", "21 January 2022", "2022-01-21", "21.01.2022", "(Dated: January 21, 2022)".
const DATE_LINE = new RegExp(
  String.raw`^\W*(?:dated?\s*:\s*)?(?:(?:\d{1,2}\s+)?${MONTH}(?:\d{1,2},?\s*)?${YEAR}|${YEAR}[./-]\d{1,2}[./-]\d{1,2}|\d{1,2}[./-]\d{1,2}[./-]${YEAR})\W*$`,
  'i',
);

// Lines on a first page that are not the title: links, licences, journal
// furniture ("Neural Networks 61 (2015) 85–117", "Contents lists available
// at ScienceDirect", "Published as a conference paper at ICLR 2019",
// "Behavioral and Brain Sciences (2017), Page 1 of 72", "Bioinformatics,
// 36(1), 2020", "Advance Access Publication Date"), templates' headers
// ("Noname manuscript No.", "Typeset using LATEX"), a permission notice, the
// editor who handled the paper (EDITED_BY, "... handled this article"),
// identifiers, a manuscript's running head ("Running head: DEEP LEARNING"), and,
// each as a whole line, a journal's citation line ("Atmos. Chem. Phys., 20,
// 1–13, 2020"), the place and dates of a conference ("Minneapolis, Minnesota,
// June 2 - June 7, 2019."), and the banners "RESEARCH ARTICLE" and "Open
// access, freely available online". A title that holds such words is not one:
// each pattern runs from the start of its line to the end.
const NOT_A_TITLE = new RegExp(
  [
    String.raw`^\W*(?:running (?:head|title)|short title)\s*:|https?:\/\/|www\.|©|\bcopyright\b|\blicen[cs]e|\bdoi\b|\barxiv\b|\bissn\b|\bpreprint\b|\bjournal of\b|\bproceedings\b|\bvol(?:ume)?\.?\s*\d|\bpp\.\s*\d|\d\s*\((?:1[89]|20)\d\d\)|\((?:1[89]|20)\d\d\)[\s,.:;]*\d|\breceived\b|\baccepted\b|\bsciencedirect\b|\bcontents lists available\b|\bpublished (?:as|in|online|by)\b|\bunder review\b|\bto appear in\b|\bpage \d+ of \d+\b|\bnoname manuscript\b|\bwill be inserted by the editor\b|\btypeset using\b|^\W*draft version\b|\bauthor manuscript\b|\bhereby grants?\b|\bgrants? permission\b|\bproper attribution\b|^\W*special (?:issue|section)\b|\bthis (?:article|paper) is part of\b|^\W*retracted article\W*$|^\W*\d+\W*$|\bhandled (?:this|the) (?:article|paper|manuscript)\b|\b\d+\s*\(\s*\d+(?:\s*[-–]\s*\d+)?\s*\)\s*[,:]|\bpublication date\b|\badvance access\b|\b[a-z0-9-]+\.(?:com|org|net|edu|gov)\/`,
    JOURNAL_CITATION_LINE,
    CONFERENCE_PLACE_DATES_LINE,
    BANNER_LINES,
  ].join('|'),
  'i',
);

// The verbs of the editor who handled a paper ("Communicated by ...", "Edited
// by ..."), and the labels of a journal's editors and reviewers ("Editor",
// "Editor-in-Chief", "Reviewers"), as EDITED_BY, EDITORS_FIELD and NAME_FIELD read them.
const HANDLED_BY = 'communicated|edited|handled|recommended';
const EDITOR_WORDS = 'editors?(?:-in-chief)?|reviewers?';
// The editor who handled a paper ("Communicated by ...", "Edited by ...").
const EDITED_BY = new RegExp(String.raw`^\W*(?:${HANDLED_BY}) by\b`, 'i');

/** Whether `line` can be a title: `min` (8) to 300 characters, and not page furniture. */
function titleLike(line: string, min = 8): boolean {
  return line.length >= min && line.length <= 300 && !NOT_A_TITLE.test(line) && !EDITED_BY.test(line);
}

// A line of one short word is a journal's name ("sustainability") or a label, not a title.
const ONE_SHORT_WORD = /^\S{1,20}$/;
// A word of lower case letters of its own: the "of", "for" or "and" that a title's words are set with and a line of names has none of.
const LOWER_CASE_WORD = /(?:^|[\s(])\p{Ll}{2,}(?=[\s,.:;)]|$)/u;
/** How many lines of a PDF are asked about as its title. */
const TITLE_SEARCHES = 3;

/** A line of the title block that is asked about as the PDF's title, with the lines it wraps over (`first` to `last`). */
interface SearchedTitle {
  title: string;
  first: number;
  last: number;
}

// The words of a field that a title can start with as well ("Funding: A Review"): CONTACT_FIELD reads them as a field, WORDED_FIELD reads what they hold.
const FIELD_WORDS = 'address|funding|affiliations?|acknowledg(?:e)?ments?';
// A telephone number, an ORCID iD, an address or a funding line in the form of
// a field ("Tel: +1 555 0100", "Phone +1 555 0100", "ORCID: 0000-0002-1825-0097",
// "Address: 12 Main street", "Funding: none"). A bare "Address" or "Mobile" can
// start a title's last line ("Address Terms in Spanish", "Mobile 5G Networks"),
// so a field has its colon, or a telephone number its plus sign or its area code
// in brackets.
const CONTACT_FIELD = new RegExp(
  String.raw`^\W*(?:(?:tel(?:ephone)?|phone|fax|mobile)\b(?:\s*[:.]\s*\+?\(?\d|\s*\+\d|\s*\(\d{3}\))|(?:orcid(?:\s*id)?|${FIELD_WORDS})\s*:|orcid\b.*\d{4}-\d{4}-\d{4}-\d{3}[\dX])`,
  'iu',
);
// An e-mail address written so that a crawler does not read it, in lower case as addresses are, ending in a word of
// letters: "jane.roe at example.org", "jane.roe [at] example.org", "roe (at) example (dot) org". A number is none
// ("collisions at 5.02 TeV"), nor is a capitalised word ("A Look at Node.js").
const MASKED_EMAIL = /(?<![\p{L}\p{N}._-])[\p{Ll}\p{N}._-]+\s*(?:[(\[{]at[)\]}]|\s+at\s+)\s*(?:[\p{Ll}\p{N}-]+\s*(?:[(\[{]dot[)\]}]|\s+dot\s+|\.)\s*)+\p{Ll}{2,24}(?![\p{L}\p{N}])/u;
// "look at" before a site that a lower-case word follows ("users look at example.org pages"): a sentence's, where MASKED_EMAIL reads an address.
const LOOK_AT = /(?<![\p{L}\p{N}._-])look(?:s|ed|ing)?\s+at\s+(?=[\p{Ll}\p{N}-]+(?:\.[\p{Ll}\p{N}-]+)+\s+\p{Ll})/gu;
// A field whose word also starts a title with a subtitle ("Funding: A Review"), with what it holds.
const WORDED_FIELD = new RegExp(String.raw`^\W*(?:${FIELD_WORDS})\s*:\s*(.*)$`, 'iu');
// What such a field holds that subtitleValue would take for a title's words: a funder or another body, thanks. A number, a comma, a semicolon or an address is no word, and subtitleValue refuses it already.
const FIELD_VALUE =
  /\b(?:grants?|gifts?|awards?|fund(?:s|ed|ing)?|fellowships?|scholarships?|support(?:s|ed)?|foundations?|council|ministry|agency|trust|company|group|office|society|association|network|program(?:me)?|project|commission|board|bank|union|organi[sz]ation|national|inc|ltd|gmbh|none|thanks?|grateful|we|authors?)\b/iu;
// The words titles end a phrase with ("A Review", "Forms and Functions"). "Practice" is one only after another ("Theory and Practice"): alone, it is a doctor's address.
const SUBTITLE_NOUN =
  '(?:reviews?|surveys?|theor(?:y|ies)|stud(?:y|ies)|histor(?:y|ies)|overview|analysis|introduction|perspectives?|framework|models?|guide|primer|approach|comparison|critique|synthesis|taxonomy|typology|forms?|functions?|causes|consequences|patterns|trends)';
// A phrase of such a word and nothing before it but an article and a word like "systematic", with what it is of: "A Review", "A History of Streets".
const SUBTITLE = new RegExp(
  String.raw`^(?:(?:an?|the)\s+)?(?:(?:systematic|critical|comparative|literature|case|brief|short|general|historical|empirical|theoretical)\s+)*${SUBTITLE_NOUN}(?:\s+(?:and|&)\s+(?:${SUBTITLE_NOUN}|practices?))?(?:\s+(?:of|in|for|on)\s+(\S.*))?$`,
  'iu',
);
// A question a title asks: "Does It Matter?", "How Science Pays".
const QUESTION = /^(?:how|why|what)\s|\?\W*$/iu;
// The words a subtitle has at most.
const SUBTITLE_MAX_WORDS = 8;
// An honorific before a name ("Dr. Jane Roe"), one that a byline sets ("Dr.", "Prof.") or another.
const HONORIFIC = /^\W*(?:(Dr|Prof)|Mr|Mrs|Ms|Mx)\.\s+(?=\p{Lu})/u;
// The words of a title after a name in it ("Dr. Strangelove Revisited").
const NAMED_TITLE_END = /\s(?:Revisited|Reconsidered|Reloaded|Redux|Returns|Explained)\b/u;
// The affiliation marks that end a name: a number set against it ("Jane Roe1", "Roe²"), a list of them ("Jane Roe 1,2"), one with a mark or a
// comma after it, or a lone one that a list of affiliations starts with ("Jane Roe 1"). Any other lone number is a title's ("World War 2").
const NAME_MARKS = /\p{L}(?:\p{No}|\s*\d{1,2}(?!\d)(?=\s*[,;*∗†‡§¶&\d]|\s+and\b)|\d{1,2}(?!\d)|\s+1\d?(?!\d))[\s,;*∗†‡§¶&\p{No}\d]*(?:\band\s*)?$/u;

/** Whether `line` is a contact address (an e-mail address, masked or not) or a contact field (CONTACT_FIELD): none of it is part of a title. */
function contactLine(line: string): boolean {
  return line.includes('@') || MASKED_EMAIL.test(line) || CONTACT_FIELD.test(line);
}

/**
 * Whether `text`, what a subtitle asks or is about ("Streets", "How Science
 * Pays"), is set as a title's words are and names no one: words alone, with no
 * mark between them, no lower case word but a title's own (a sentence has
 * others: "How Roe helped"), no "by" or "with", and no two words, side by side
 * or joined by "and", that read as a name ("the Work of Jane Roe", "Roe and
 * Doe"). "Deep Learning" reads as a name does, and is taken for one.
 */
function titleWordsOnly(text: string): boolean {
  const words = text.split(/\s+/);
  const small = (w: string): boolean => TITLE_WORDS.has(w.toLowerCase()) || /^(?:an?|it)$/i.test(w);
  if (words.some((w) => !/^\p{L}[\p{L}'’-]*$/u.test(w) || /^(?:by|with)$/i.test(w) || (/^\p{Ll}/u.test(w) && !small(w)))) return false;
  const run = words.filter((w) => !/^and$/i.test(w));
  return !run.some((w, i) => i > 0 && !small(run[i - 1]!) && !small(w) && surelyNames(`${run[i - 1]!} ${w}`));
}

/**
 * Whether `value`, what a field holds after its colon, is a title's subtitle:
 * a short question (QUESTION) or a phrase that one of a subtitle's words
 * carries (SUBTITLE), and no one's name in either (titleWordsOnly). A sentence
 * that holds such a word is the field's ("The sponsors had no role in the
 * design of the study"), and so is a name before one ("Jane Roe Review"). One
 * name alone reads as a subject does, so "A Study of Roe" is taken for a
 * subtitle, as "A History of Streets" is.
 */
function subtitleValue(value: string): boolean {
  const text = value.replace(/[\s.!?*]+$/u, '');
  if (text.split(/\s+/).length > SUBTITLE_MAX_WORDS) return false;
  if (QUESTION.test(value)) return titleWordsOnly(text);
  const phrase = SUBTITLE.exec(text);
  return phrase !== null && (phrase[1] === undefined || titleWordsOnly(phrase[1]));
}

/**
 * Whether `line` holds no contact address or field (contactLine), or what it
 * holds of one is a title's words: "users look at example.org pages", or a
 * field's word before a subtitle ("Funding: A Review", "Address: Forms and
 * Functions"). A value that cannot be told from a subtitle ("Funding: Science
 * Europe", "Address: The Old Rectory") is read as the field's: the title is
 * then searched for without its last line, which can still find the work, and
 * a field's value that was sent cannot be taken back.
 */
function titleOverContact(line: string): boolean {
  if (!contactLine(line)) return true;
  const rest = line.replace(LOOK_AT, '');
  if (!contactLine(rest)) return true;
  const value = WORDED_FIELD.exec(rest)?.[1];
  return value !== undefined && !FIELD_VALUE.test(value) && !AFFILIATION.test(value) && subtitleValue(value);
}

/**
 * Whether `line` is a person's name after an honorific ("Dr. Jane Roe", "Dr.
 * Roe", "Prof. Jane Roe, head of the group"), not a title that starts with one
 * ("Dr. Strangelove Revisited", "Mr. Robot"). The capitalised words after it
 * are a name unless a title's word is among them. One alone is a name after
 * "Dr." or "Prof.", as a byline sets its authors, and after "Mr." and the like
 * only where a comma, a bracket or a number follows it. "Dr. Strangelove" and
 * "Dr. Strangelove in the Age of Networks" are thus read as names and are not
 * sent, while "Mr. Roe" is read as "Mr. Robot" is, and is.
 */
function honouredName(line: string): boolean {
  const honorific = HONORIFIC.exec(line);
  if (!honorific) return false;
  const tokens = line.slice(honorific[0].length).split(/\s+/);
  const stop = tokens.findIndex((t) => !/^\p{Lu}/u.test(t) && !PARTICLE.test(t));
  const run = tokens.slice(0, stop < 0 ? tokens.length : stop);
  const comma = run.findIndex((t) => /[,;:]$/.test(t));
  const name = comma < 0 ? run : run.slice(0, comma + 1);
  if (NAMED_TITLE_END.test(name.join(' ')) || hasTitleWord(name.filter((t) => !/^and$/i.test(t)))) return false;
  const set = /[,;]$/.test(name.at(-1) ?? '') || (comma < 0 && stop >= 0 && /^[^\p{L}]/u.test(tokens[stop]!));
  return honorific[1] !== undefined || set || name.filter((t) => /^\p{Lu}/u.test(t)).length >= 2;
}

/**
 * Whether `line` is a name with an affiliation's number after it (NAME_MARKS),
 * or names set so with no comma between ("Jane Roe 1 John Doe 2"), or has the
 * affiliation itself after them. "World War 1" reads as "Jane Roe 1" does, and
 * is taken for one, so it is not sent. Any other lone number is a title's
 * ("World War 2"), so a byline that starts at another number ("Jane Roe 2") is
 * joined to the title and sent with it.
 */
function numberedName(line: string): boolean {
  // Every number against a name that is read here is a number in the line.
  if (!/\p{N}/u.test(line)) return false;
  const byline = bylineOf(line);
  if (byline === undefined || !surelyNamesOf(byline.names)) return false;
  if (NAME_MARKS.test(line) || (byline.placed && /\p{L}[\s,]*\p{N}/u.test(byline.text))) return true;
  const parts = line.split(/[\s,]*\p{N}+[\s,]*/u);
  return parts.length > 2 && parts.at(-1) === '' && parts.slice(0, -1).every((p) => surelyNames(p));
}

/**
 * Whether `line`, under a line that runs on, can be the rest of that title: no
 * contact address or field (contactLine, but for a title's own words:
 * titleOverContact), and none of what a title candidate is
 * not (a notice's heading, a sidebar's field, page furniture: titleCandidate,
 * but for its length, since a title's last line can be one short word, and for
 * labels, which are no secret and are the words a title wraps onto: "Neural
 * Networks"), no affiliation (an affiliation word with no lower case word but
 * the ones an institution's name is set with) and no byline that is surely one
 * (certainNamesNoTitle: two names, or a name with initials; or a name set after
 * an honorific, honouredName, or with an affiliation's number after it,
 * numberedName, but for the few set as a title's words are). A lone name of two
 * words is not one, since a last line in title case reads the same ("Deep
 * Learning"), nor is a name with a star or a dagger ("Jane Roe*"), which reads
 * as a title's last line with a footnote mark. What follows a title is not
 * joined to it, so it is not sent in its words.
 */
function wrapsOnto(line: string): boolean {
  return (
    titleOverContact(line) &&
    titleLike(line, 0) &&
    !notTheWorkHeading(line) &&
    !sidebarField(line) &&
    !affiliationLine(line) &&
    !honouredName(line) &&
    !numberedName(line) &&
    !certainNamesNoTitle(line)
  );
}

/**
 * The lines of `block` that are asked about as the PDF's title, the first
 * TITLE_SEARCHES in all, each one with the lines it wraps onto: a line that
 * ends in a comma or a function word ("... Neural Networks from") goes on to
 * the next, when that line could be the rest of a title (wrapsOnto: no contact
 * address or field, no name that is surely one). What leaves the machine is
 * a would-be title: never a contact address, a line that
 * is only a label, a notice's heading, a sidebar's field ("Keywords: ...",
 * "Corresponding author: ..."), a link, a line of one short word or, as the
 * first line, an institution's name (institutionLine: "Department of Physics,
 * University of Somewhere"); an address with words of its own can be sent. The first other
 * line is asked about whatever it reads like, since a short title in title
 * case reads as a name, and a title may hold the words an affiliation does
 * ("Why University Rankings Fail to Measure Teaching"); one after it must have
 * a lower case word of its own and be no byline, and no affiliation (an
 * affiliation word, with no lower case word but the ones an institution's name
 * is set with). Once a line that is no byline has been taken, the byline, the
 * affiliations, the contact addresses and fields (contactLine) and the sidebar's
 * fields that follow a title end the list, so what is sent is the title and not
 * the lines under it. Where the
 * only line before them is one short word, which may be the title, or an
 * institution's name, a byline or a contact address ends the list as well, and
 * is not asked about in the title's place.
 */
function searchTitles(block: readonly string[]): SearchedTitle[] {
  const out: SearchedTitle[] = [];
  let titled = false;
  let skipped = false;
  for (let i = 0; i < block.length && out.length < TITLE_SEARCHES; i++) {
    const line = block[i]!;
    const byline = bylineOf(line) !== undefined;
    const contact = line.includes('@');
    const field = sidebarField(line);
    const affiliation = AFFILIATION.test(line);
    if (titled && (byline || field || affiliation || contactLine(line))) break;
    if (skipped && out.length === 0 && (byline || contact)) break;
    if (contact || !titleCandidate(line)) continue;
    if (ONE_SHORT_WORD.test(line) || (out.length === 0 && institutionLine(line))) {
      skipped = true;
      continue;
    }
    if (out.length > 0 && (byline || !LOWER_CASE_WORD.test(line) || affiliationLine(line))) continue;
    let title = line;
    let last = i;
    while (RUNS_ON.test(block[last]!) && last + 1 < block.length && last - i + 1 < TITLE_MAX_LINES && title.length + block[last + 1]!.length < 300 && wrapsOnto(block[last + 1]!)) {
      title = `${title} ${block[++last]!}`;
    }
    out.push({ title, first: i, last });
    titled ||= !byline;
    i = last;
  }
  return out;
}

/**
 * The words of `text` a family name is matched against: runs of letters, so
 * an affiliation mark after a name ("Walt1", "Walt¹", "Walt*") is not part of
 * it.
 */
function nameWords(text: string): Set<string> {
  return new Set(normalizeForFuzzy(text).match(/\p{L}+/gu) ?? []);
}

/**
 * The words of a byline: those of nameWords, and a word of three letters or
 * more with an affiliation letter set against it ("Walta,∗", "Liua,∗",
 * "Lia,∗", "Varoquauxc") also without that letter. Only a to d, the letters
 * of a first few affiliations, and only before a comma, a mark or the line's
 * end, so "Cheng," is not read as "Chen", nor "Clarke," as "Clark". "Hanna,"
 * is also read as "Hann", so a work whose family names are printed whole is
 * ranked above one matched without a letter (rankHits).
 */
function bylineWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const line of text.split('\n').map(normalizeForFuzzy)) {
    for (const m of line.matchAll(/\p{L}+/gu)) {
      const w = m[0];
      out.add(w);
      const next = line[m.index + w.length];
      if (w.length >= 3 && /[a-d]$/.test(w) && (next === undefined || /[,;*∗†‡§¶✉]/u.test(next))) out.add(w.slice(0, -1));
    }
  }
  return out;
}

// Each candidate's family keys (familyKeys), computed once: shareNamed is
// asked about the same candidate for every line near each title span.
const familyKeysOf = new WeakMap<NamedWork, readonly string[]>();

/** The word a family name is matched by: its last word. */
function familyKey(family: string): string {
  return words(family).split(' ').pop() ?? '';
}

/** The candidate's family keys (familyKey), one per named author. */
function familyKeys(c: NamedWork): readonly string[] {
  let keys = familyKeysOf.get(c);
  if (keys === undefined) {
    keys = (c.names ?? [])
      .map((n) => n.family ?? '')
      .filter(Boolean)
      .map(familyKey);
    familyKeysOf.set(c, keys);
  }
  return keys;
}

/** Share of the candidate's authors whose family name is one of `inText`, 0..1. */
function shareNamed(c: NamedWork, inText: ReadonlySet<string>): number {
  const keys = familyKeys(c);
  if (keys.length === 0) return 0;
  return keys.filter((k) => k.length >= 2 && inText.has(k)).length / keys.length;
}

/**
 * Why the work an identifier printed in the PDF names is not taken for it.
 * `titlePrinted`: the found work's title is printed in the opening (its
 * letters run together occur there), though not as the PDF's own; when its
 * letters occur nowhere in the opening, the identifier names another work.
 * `labelled`: the PDF prints a supplement's or a peer review file's label under
 * that title (printedUnlabelled), whatever else it shows.
 */
function whyNot(shown: string, r: Hydration, titlePrinted: boolean, labelled?: string): string {
  if (r.kind === 'none') return r.reason;
  if (r.kind === 'mismatch') return `the registry answered ${shown} with the record of ${printableLine(r.returned)}`;
  if (labelled !== undefined) return notThatWork(`${shown} names`, r.candidate.title, labelled);
  return titlePrinted
    ? `${shown} names "${printableLine(r.candidate.title)}", whose title the PDF prints but not as its own, with its byline`
    : `${shown} names another work, "${printableLine(r.candidate.title)}"`;
}

/** What a refusal says of a work that `subject` found, under `title`, and that the PDF is not: `why` it is not (a supplement's label under its title). */
function notThatWork(subject: string, title: string, why: string): string {
  return `${subject} "${printableLine(title)}", but the PDF is not that work: ${printableLine(why)}`;
}

/**
 * What a PDF's opening shows about whether it is a given work, for Pass 3,
 * which reads an open-access PDF a registry lists for the work: it may be
 * another work's PDF, a supplement, or a page a letter shares with its
 * neighbours.
 *   - `confirmed`: the opening prints the work's title as a title of its own,
 *     in its title block, with one of its authors named next to it and no
 *     other work above it: no other work's byline (one name under a title
 *     counts) or running text, and no line that prints the title within
 *     longer text, but for a running head and the work's own citation line:
 *     its authors before the title as a reference names them, after a
 *     citation label or at the head of the page, under no other title.
 *   - `refuted`: it does not print the title at all, which fails to show
 *     that it is the work, or prints it under or within a notice's or a
 *     supplement's heading ("A commentary on", "Commentary: <title>"), which
 *     shows that it is not (`why` says which).
 *   - `uncertain`: it prints the title, but not so (`why`).
 * `add <pdf>` has a stricter rule of its own (titleHeadsPdf): a wrong answer
 * there stores a wrong record, where here an uncertain PDF is still read, and
 * a quotation found in it is only unverifiable.
 */
export type PdfIdentity =
  | { kind: 'confirmed' }
  | { kind: 'uncertain'; why: string }
  | { kind: 'refuted'; why: string };

/**
 * `s` as the letters of its words run together: lower case, accents and
 * markup gone, "&" read as "and". pdf.js runs a title's words together
 * ("ADAM: A METHOD FORSTOCHASTICOPTIMIZATION"), spaces them out and breaks
 * them over lines, and a title can carry an affiliation mark or a footnote
 * number, so a title is found in a PDF by its letters alone.
 */
function letters(s: string): string {
  return runKey(s).replace(/\p{N}+/gu, '');
}

/**
 * `s` as its letters and digits run together, as letters() reads it but with
 * its numbers: two titles that differ in a number ("Part 1" and "Part 2", a
 * survey for 2019 and one for 2020) are two works.
 */
function runKey(s: string): string {
  return normalizeForFuzzy(s.replace(/<[^>]+>/g, ' ').replace(/&/g, ' and ')).replace(/[^\p{L}\p{N}]+/gu, '');
}

// A signature that bylineNames does not read, as letters to a journal end:
// initials and a family name ("N. ANNANDALE.").
const SIGNATURE = /^\s*(?:\p{Lu}\.\s*(?:-\s*)?){1,3}\p{Lu}[\p{L}'’-]+\.?\s*$/u;

/** Whether `s` is a signature (SIGNATURE), read in NFC, as pdf.js can give an accent as a letter and a combining mark. */
function signature(s: string): boolean {
  return SIGNATURE.test(s.normalize('NFC'));
}

/**
 * The names `line` prints when they are surely names wherever the line
 * stands, else undefined: two or more, or one with initials, or a signature
 * ending in a full stop. `byline` is `line` read as bylineOf reads it, set
 * "By" its authors or with an email or an affiliation after them. A label, a
 * subject heading ("Infectious Disease") or a short title in title case or
 * capitals ("Rhythmic Attention Revisited") reads as one name.
 */
function certainNames(line: string, byline: Byline | undefined): string[] | undefined {
  const names = namesOrSignature(line, byline);
  if (!names) return undefined;
  // The full stop is the names' own, not the end of an affiliation after them.
  const surely = names.length >= 2 || /\.\s*$/.test(byline?.text ?? line) || names.some((n) => n.split(/\s+/).some((t) => INITIALS.test(t)));
  return surely ? names : undefined;
}

/**
 * Whether `line` holds names that are certainly names (certainNames), no
 * word that a title prints and a name does not (TITLE_WORDS), and, when it
 * is one name with no initials and no signature, four words at most
 * (surelyNames). A title in title case or capitals that names the authors it
 * answers reads as two names ("Why Doe and Roe Are Wrong": "Why Doe", "Roe
 * Are Wrong"), or as one that ends in a full stop ("Doe's Hippocampal Clock
 * Model Reconsidered.").
 */
function certainNamesNoTitle(line: string): boolean {
  const byline = bylineOf(line);
  const names = certainNames(line, byline);
  if (names === undefined) return false;
  // A signature is one name with initials; a byline's names must be surely names.
  return byline === undefined ? !hasTitleWord(names) : surelyNamesOf(names);
}

/**
 * Whether line `i` of `lines` reads as the byline of another work than `c`:
 * names that are certainly names (certainNames), none of them one of `c`'s
 * authors, that do not list a journal's editors or reviewers (editorsListed).
 */
function othersByline(c: NamedWork, lines: readonly string[], i: number): boolean {
  const line = lines[i]!;
  if (label(line)) return false;
  const names = certainNames(line, bylineOf(line));
  return names !== undefined && names.every((n) => shareNamed(c, bylineWords(n)) === 0) && !editorsListed(lines, i, names);
}

// The label of a journal's sidebar field that lists its editors or reviewers
// ("Edited by:", "Reviewed by:", "Academic Editor:", "Reviewers:"). Not one
// that names the PDF's own authors ("Correspondence:", "Written by:"), as a
// commentary sets its own byline under those.
const EDITORS_FIELD = new RegExp(
  String.raw`^\W*(?:(?:${HANDLED_BY}|reviewed)\s+by|(?:(?:academic|associate|handling|section|guest|managing|senior|consulting|review|area|subject)\s+)?(?:${EDITOR_WORDS}))\s*(?::|$)`,
  'iu',
);

/** The text after `line`'s label when it is an editors' or reviewers' field's label (EDITORS_FIELD), else undefined. */
function editorsField(line: string): string | undefined {
  const m = EDITORS_FIELD.exec(line);
  return m ? line.slice(m[0].length).trim() : undefined;
}

/**
 * Whether line `i` of `lines`, which prints `names` (certainNames), lists a
 * journal's editors or reviewers rather than another work's authors: right
 * under their field's label alone on its line, one name in any byline's form
 * ("Edited by:" / "By Anna M. Verdi", "Reviewed by:" / "J. Reviewer"); or
 * lower in the list, one name with an affiliation or an email after it on its
 * line ("Paolo G. Bianchi, University of Pisa, Italy"), under the list's
 * other names (listEntry) when each of them, and the name the label gives on
 * its own line, has its affiliation or email too. A list sets each of its
 * names the same way, so one set otherwise is a byline set under a sidebar,
 * as a commentary can set its own ("Reviewed by:" / "Maria R. Rossi" / "John
 * R. Smith, University of Somewhere"), as are two names on a line, also right
 * under a label whose value stands elsewhere.
 */
function editorsListed(lines: readonly string[], i: number, names: readonly string[]): boolean {
  if (names.length !== 1) return false;
  if (i > 0 && editorsField(lines[i - 1]!) === '') return true;
  if (!bylineOf(lines[i]!)?.placed) return false;
  let k = i - 1;
  for (; k >= 0; k--) {
    const byline = bylineOf(lines[k]!);
    const listed = listNames(lines[k]!, byline);
    if (!listEntry(lines, k, listed)) break;
    // An affiliation on a line of its own is the name's above it.
    if (listed !== undefined && !byline?.placed) return false;
  }
  const field = k >= 0 ? editorsField(lines[k]!) : undefined;
  return field !== undefined && (field === '' || bylineOf(field)?.placed === true);
}

/** The names `line`, read as `byline` (bylineOf), prints as a byline or a signature (certainNames), else undefined. */
function listNames(line: string, byline: Byline | undefined): string[] | undefined {
  return byline?.names ?? certainNames(line, byline);
}

/**
 * Whether line `k` of `lines`, which prints `names` (listNames), can be an
 * entry in a sidebar's list of names: one name, with initials or of two
 * words at most, with its affiliation or email on the line or not ("Maria R.
 * Rossi, University of Elsewhere", "Jane Editor,", "J. Reviewer"), or an
 * affiliation on a line of its own under a name that ends in a comma ("Jane
 * Editor," / "University of Elsewhere, UK").
 */
function listEntry(lines: readonly string[], k: number, names: readonly string[] | undefined): boolean {
  if (names?.length === 1) return surelyNames(names[0]!, 2) || signature(names[0]!);
  return names === undefined && AFFILIATION.test(lines[k]!) && k > 0 && /,\s*$/.test(lines[k - 1]!);
}

// Words an affiliation prints.
const AFFILIATION = /\b(?:universit(?:y|ies|é|ät|à|ad)|department|institute|college|school|laborator(?:y|ies)|centre|center|hospital|faculty|academy)\b/i;

// The lower-case words that follow an institution's head word ("University of ...", "Institut für ...", "Université de ...").
const INSTITUTION_OF = new Set(['of', 'for', 'de', 'del', 'della', 'di', 'da', 'du', 'des', 'der', 'für', 'zu', 'zur']);
// The lower-case words an institution's name is set with ("Department of Physics at the University of Somewhere").
const INSTITUTION_JOINERS = new Set([...INSTITUTION_OF, 'and', 'the', 'in', 'at', 'la', 'le', 'el', 'und', 'et']);

/** Whether every word of `line` that starts in lower case is one an institution's name is set with: no verb, and no "to" or "why" of a title. */
function joinersOnly(line: string): boolean {
  return line.split(/\s+/).every((token) => {
    const word = token.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
    return !/^\p{Ll}/u.test(word) || INSTITUTION_JOINERS.has(word);
  });
}

/** Whether `line` is an affiliation: a word that an affiliation prints (AFFILIATION), and no lower case word but the ones an institution's name is set with (joinersOnly). */
function affiliationLine(line: string): boolean {
  return AFFILIATION.test(line) && joinersOnly(line);
}

/**
 * Whether `line` is an institution's name or its address and no title: it
 * holds an affiliation word, sets lower-case words only as an institution's
 * name does (joinersOnly), and has no mark of a title (a colon, a question
 * mark), and one of its comma-separated parts is either an institution's
 * head word with up to three capitalised words before it and "of", "for" or
 * the like after ("University of Somewhere Working Paper Series", "Johns
 * Hopkins School of Medicine"), or capitalised words that end in one
 * ("Example Research Laboratory"). A title that holds those words, set among
 * words that are not an institution's ("Race, School Choice, and the
 * University", "A History of the University of Chicago"), is none of them.
 */
function institutionLine(line: string): boolean {
  if (!AFFILIATION.test(line) || /[:?!]/.test(line) || !joinersOnly(line)) return false;
  return line.split(/[,;·•]/).some((part) => {
    const words = part.trim().split(/\s+/);
    const from = words[0]?.toLowerCase() === 'the' ? 1 : 0;
    return words.some((w, j) => {
      if (j < from || j - from > 3 || !AFFILIATION.test(w)) return false;
      if (!words.slice(from, j).every((before) => /^\p{Lu}/u.test(before))) return false;
      return INSTITUTION_OF.has(words[j + 1]?.toLowerCase() ?? '') || (j === words.length - 1 && j > from);
    });
  });
}

// An email address at the end of a byline, bare or in brackets ("John Smith (john@example.edu)").
const BYLINE_EMAIL = /[\s,;]*[(<[]?\s*[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+\s*[)>\]]?\s*$/u;

/** A line read as a byline (bylineOf). */
interface Byline {
  /** The names it prints. */
  names: string[];
  /** The text that holds them. */
  text: string;
  /** Whether an affiliation or an email follows the names on the line. */
  placed: boolean;
}

/**
 * `line` read as a byline, else undefined. Some journals set the byline "By
 * John Smith", with the author's email after the names, or with the
 * affiliation after them on the same line ("John Smith, University of
 * Somewhere"); none of that is a name.
 */
function bylineOf(line: string): Byline | undefined {
  const bare = line.replace(/^\s*by\s+/i, '');
  const text = bare.replace(BYLINE_EMAIL, '');
  const names = bylineNames(text);
  if (names) return { names, text, placed: text !== bare };
  const at = text.search(/[,(]/);
  if (at <= 0 || !AFFILIATION.test(text.slice(at))) return undefined;
  const before = bylineNames(text.slice(0, at));
  return before && { names: before, text: text.slice(0, at), placed: true };
}

/**
 * Whether line `i` of `lines` is another work's byline of one name, set
 * under that work's title ("Why rhythm is not attention" / "John Smith"), as
 * a commentary or a reply sets its own above the title it is about.
 * othersByline does not take one name on its own, since a subject heading
 * reads as one ("Infectious Disease"); under a line that could be a title, it
 * is a byline. The line above is no title when it names a field ("Reviewed
 * by:"), runs on to the name ("Translated by"), or is an affiliation. Over
 * one name, a line of three or four capitalised words is taken for a title
 * ("Rhythmic Attention Revisited" / "John Smith"), though it reads as a
 * name: a work's own opening rarely stacks lone names but under a field's
 * label. One of two words ("Timing Matters") is still read as a name.
 */
function bylineUnderTitle(c: NamedWork, lines: readonly string[], i: number): boolean {
  if (i === 0 || label(lines[i]!)) return false;
  const names = bylineOf(lines[i]!)?.names;
  if (!names || names.some((n) => shareNamed(c, bylineWords(n)) > 0)) return false;
  return mayBeTitle(lines, i - 1, (l) => surelyNames(l, names.length === 1 ? 2 : 4));
}

/**
 * Whether `line` can be a title (titleLike) and is no label, no notice's or
 * supplement's heading, and no sidebar field that gives names (NAME_FIELD) or
 * a date or keywords (SIDEBAR_FIELD): a byline, an affiliation or a line that
 * runs on is left to the caller.
 */
function titleCandidate(line: string): boolean {
  return titleLike(line) && !label(line) && !notTheWorkHeading(line) && !sidebarField(line);
}

/**
 * Whether line `i` of `lines` may be a work's title: it is a titleCandidate,
 * and it is no affiliation or byline that `byline` says is surely one, no
 * field's label ("Reviewed by:"), no name set under a field's label
 * (underNameField), and does not run on to the next line ("Translated by").
 */
function mayBeTitle(lines: readonly string[], i: number, byline: (line: string) => boolean): boolean {
  const line = lines[i]!;
  return titleCandidate(line) && !byline(line) && !AFFILIATION.test(line) && !/:\s*$/.test(line) && !RUNS_ON.test(line) && !underNameField(lines, i);
}

/**
 * Whether line `i` of `lines` is set under a field's label that gives names:
 * right under it ("Edited by:" / "Jane Editor"), or in a list of names one to
 * a line under it ("Reviewed by:" / "Maria Rossi" / "Paolo Bianchi"). A name
 * in such a list is surely one only when short (surelyNames of two words): a
 * short title in title case reads as a name of three or four.
 */
function underNameField(lines: readonly string[], i: number): boolean {
  const field = (k: number): boolean => k >= 0 && NAME_FIELD.test(lines[k]!) && /:\s*$/.test(lines[k]!);
  if (field(i - 1)) return true;
  let k = i;
  while (k >= 0 && surelyNames(lines[k]!, 2)) k--;
  return k < i && field(k);
}

// The field of a journal's sidebar that gives names: "Reviewed by:", "Edited
// by: ...", "Academic Editor: ...", "Editor-in-Chief:", "Reviewers:",
// "*Correspondence: ...", "Correspondence to: ...", "Address correspondence
// to: ...", "Corresponding author:", "Reprint requests to: ...", "E-mail:
// ...". The text before the colon is the field's label, so a title with a
// subtitle ("Time Cells Revisited: Rhythm Not Attention") is not one.
const NAME_FIELD = new RegExp(
  String.raw`^\W*(?:(?:[\p{L}-]+\s+){0,2}(?:by|${EDITOR_WORDS}|correspondence|(?:corresponding\s+)?authors?|contact|reprints?|reprint\s+requests?)(?:\s+(?:to|for))?|e-?mail)\s*:`,
  'iu',
);
// The labels of a sidebar's dates, as SIDEBAR_FIELD and OWN_FIELD_LABEL read them.
const SIDEBAR_DATE_LABELS = ['received', 'revised', 'accepted', 'published', String.raw`available\s+online`];
// A sidebar's date or keywords: "Published: 12 May 2014", "Published 12 May
// 2014", "Published: May 12, 2014", "Keywords: ...".
const SIDEBAR_FIELD = new RegExp(String.raw`^\W*(?:(?:${SIDEBAR_DATE_LABELS.join('|')})\s*:?\s*(?:\d|\p{L}+\.?\s+\d)|key\s*words?\s*:)`, 'iu');

/** Whether `line` is a sidebar's field that gives names (NAME_FIELD) or a date or keywords (SIDEBAR_FIELD). */
function sidebarField(line: string): boolean {
  return NAME_FIELD.test(line) || SIDEBAR_FIELD.test(line);
}

// Capitalised words a title prints and a name does not: "Why Rhythm Is Not
// Attention", "TIME CELLS OF THE HIPPOCAMPUS", "Timing Without Time Cells".
// The function words, but for "a" and "an", which a byline prints as an
// initial or a family name ("John A Smith", "Kim An").
const TITLE_WORDS = new Set([
  ...FUNCTION_WORDS.filter((w) => w !== 'a' && w !== 'an'),
  ...[
    'is are was were be been not why how what when where whether who versus vs without within beyond toward towards',
    'against between among into onto upon through across about after before under over does its their our',
  ]
    .join(' ')
    .split(' '),
]);

/**
 * Whether `line` is surely a byline, not a title set in title case or in
 * capitals, which bylineNames reads as a name ("Why Rhythm Is Not
 * Attention"): it names no word that a title prints and a name does not
 * (TITLE_WORDS), and gives two or more names, a name with initials, or one
 * name of at most `words` words, not counting initials and particles.
 */
function surelyNames(line: string, words = 4): boolean {
  const names = bylineNames(line);
  return names !== undefined && surelyNamesOf(names, words);
}

/** Whether `names`, as bylineNames reads them off a line, are surely names (surelyNames). */
function surelyNamesOf(names: readonly string[], words = 4): boolean {
  if (hasTitleWord(names)) return false;
  const tokens = names.flatMap((n) => n.split(/\s+/));
  if (names.length >= 2 || tokens.some((t) => /^\p{Lu}\./u.test(t))) return true;
  return tokens.filter((t) => !INITIALS.test(t) && !PARTICLE.test(t)).length <= words;
}

/** Whether one of `names` holds a word that a title prints and a name does not (TITLE_WORDS). */
function hasTitleWord(names: readonly string[]): boolean {
  return names.some((n) => n.split(/\s+/).some((t) => TITLE_WORDS.has(t.toLowerCase())));
}

// The label of a work's own citation line, which ends in a colon or "as":
// "Citation:", "To cite this article:", "How to cite:", "Cite as:", "Please
// cite this article in press as". "Citation impact of ..." is no label.
const CITE_LABEL =
  /^\W*(?:(?:please\s+)?cite\s+(?:this\s+(?:article|paper)\s+)?(?:in\s+press\s+)?as\b\s*:?|(?:citation|(?:how\s+)?to\s+cite(?:\s+this\s+(?:article|paper))?|cite\s+this\s+(?:article|paper))\s*:)/i;
// Initials ("J", "JA") once a name's full stops are gone.
const BARE_INITIALS = /^\p{Lu}{1,3}$/u;

/**
 * Whether `text` is the list of authors a reference starts with, and nothing
 * else, naming one of `c`'s: names, initials, "and", "&", "et al." and a
 * year, with punctuation between. A citation line's label before it
 * (`labelled`) shows it is a citation, so it may spell out given names ("Jane
 * Doe & Kim Roe (2014)"). With no label, it must start with one of `c`'s
 * authors and set each name with its initials ("Doe J", "Doe, J.", "J.
 * Doe"), as a reference does: "Revisiting Doe J, Roe K." is a title that
 * names them.
 */
function referenceAuthors(c: NamedWork, text: string, labelled: boolean): boolean {
  const tokens = text
    .normalize('NFC')
    .split(/[\s,;:.()[\]&·•]+/u)
    .map((t) => t.replace(/^[-‐]+|[-‐]+$/gu, ''))
    .filter(Boolean);
  const keys = familyKeys(c);
  const isInitials = (t: string | undefined): boolean => t !== undefined && BARE_INITIALS.test(t);
  if (!labelled) {
    // The first name: initials and particles, then a family name.
    const family = tokens.find((t) => !isInitials(t) && !PARTICLE.test(t));
    if (family === undefined || !keys.includes(familyKey(family))) return false;
  }
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (isInitials(t) || PARTICLE.test(t) || /^(?:and|et|al)$/i.test(t) || YEAR_TOKEN.test(t)) continue;
    if (!/^\p{Lu}[\p{L}'’-]*$/u.test(t) || NOT_A_NAME.has(t.toLowerCase())) return false;
    if (!labelled && !isInitials(tokens[i - 1]) && !isInitials(tokens[i + 1])) return false;
  }
  return shareNamed(c, bylineWords(text)) > 0;
}

/**
 * The reference to `c` that prints its title after `before`, the text that
 * comes first on line `at` ("Citation: Doe J, Roe K. <title>. Brain Sci.
 * 2014"), or undefined when `before` is not a reference's start: a citation
 * label, then the authors (referenceAuthors). The label may stand on the line
 * above. `top` is the reference's first line. `own`: it is the work's own
 * citation line. A work about the cited one can print a reference to it under
 * its own title ("Why rhythm is not attention" / "Doe J, Roe K (2014)
 * <title>. ..."), or under a heading that introduces it (aboutAWork), so a
 * labelled line is the work's own only with neither right above it, and an
 * unlabelled one only with nothing above it but page furniture no rule takes
 * for a title or for such a heading, labels included ("Journal Club",
 * "Research Highlight", "Source:"). Right above a labelled line, a line read
 * as names is taken for a title unless it certainly holds names and no title's
 * word (certainNamesNoTitle) or is set under a field's label: a short title in
 * title case or capitals reads as one name ("Rhythmic Attention Revisited"),
 * and one that names the authors it answers as two ("Why Doe and Roe Are
 * Wrong").
 */
function referenceAt(c: NamedWork, lines: readonly string[], at: number, before: string): { top: number; own: boolean } | undefined {
  const label = CITE_LABEL.exec(before);
  const labelAbove = !label && at > 0 && CITE_LABEL.test(lines[at - 1]!) && lines[at - 1]!.replace(CITE_LABEL, '').trim() === '';
  const labelled = label !== null || labelAbove;
  if (!referenceAuthors(c, label ? before.slice(label[0].length) : before, labelled)) return undefined;
  const top = labelAbove ? at - 1 : at;
  const own = labelled
    ? top === 0 || !(mayBeTitle(lines, top - 1, certainNamesNoTitle) || aboutAWork(lines[top - 1]!))
    : lines.slice(0, top).every((l) => !titleLike(l) && !aboutAWork(l));
  return { top, own };
}

// A heading that introduces a reference to another work, which a piece about
// that work sets above it: a field's label of its own ("Evaluation of:",
// "Source:", "Target article:"), or a highlight's, a journal club's, an
// evaluation's or a précis's label.
const ABOUT_A_WORK = /^[^:]{1,40}:\s*$|\b(?:highlights?|spotlight|journal\s+club|evaluation|pr[ée]cis)\b/iu;
// A field's label of a work's own first page or sidebar, set with its value
// on the next line ("DOI:", "Specialty section:", "Funding:", "Received:"),
// which introduces no other work.
const OWN_FIELD_LABEL = new RegExp(
  '^\\W*(?:' +
    [
      'doi', 'e?-?issn', 'orcid', 'specialty section', 'section', 'funding(?: information)?', 'financial support', ...SIDEBAR_DATE_LABELS,
      'published online', 'key ?words?', 'article (?:history|info(?:rmation)?|type)', 'copyright',
      'licen[cs]e', 'open access', 'abbreviations?', 'data availability(?: statement)?', 'competing interests?', 'conflicts? of interests?',
      'author contributions?', 'acknowledge?ments?', "publisher['’]?s note", 'subjects?', 'subject areas?',
    ].join('|') +
    ')\\s*:\\s*$',
  'i',
);

/**
 * Whether `line` introduces a reference to another work (ABOUT_A_WORK), and
 * is no sidebar field that gives names ("Reviewed by:") or other field of
 * the work's own (OWN_FIELD_LABEL). Read in NFC, as pdf.js can give an
 * accent as a letter and a combining mark ("Précis").
 */
function aboutAWork(line: string): boolean {
  return ABOUT_A_WORK.test(line.normalize('NFC')) && !NAME_FIELD.test(line) && !OWN_FIELD_LABEL.test(line);
}

/** The text of `line` before its first `n` letters, as letters() counts them. */
function beforeLetters(line: string, n: number): string {
  let count = 0;
  let at = 0;
  for (const ch of line) {
    if (count >= n) break;
    count += letters(ch).length;
    at += ch.length;
  }
  return line.slice(0, at);
}

/**
 * Whether `line` is running text, as another work's above a title is: seven
 * words or more of a sentence, which is no licence or other furniture
 * NOT_A_TITLE names. A column of a two-column page is about this wide.
 */
function runningText(line: string): boolean {
  return line.length >= 40 && line.split(/\s+/).length >= 7 && !NOT_A_TITLE.test(line) && holdsSentence(line);
}

/**
 * Whether one of `c`'s authors is named in `lines`: a family name as a word
 * of its own (bylineWords, so with an affiliation letter set against it
 * too), or set off by a change of case where pdf.js ran a byline's words
 * together ("MeetaYadav", "KyungHyun ChoYoshua Bengio").
 */
function namedIn(c: NamedWork, lines: readonly string[]): boolean {
  const keys = familyKeys(c).filter((k) => k.length >= 2);
  return keys.length > 0 && keys.some(namedBy(lines));
}

/** The family keys of `c`'s authors that `lines` name, each as namedIn reads one. */
function namedKeys(c: NamedWork, lines: readonly string[]): string[] {
  const keys = familyKeys(c).filter((k) => k.length >= 2);
  return keys.length > 0 ? keys.filter(namedBy(lines)) : [];
}

/** Whether a family key is named in `lines` (namedIn): the test, ready to ask of each key. */
function namedBy(lines: readonly string[]): (key: string) => boolean {
  const text = lines.join('\n');
  const words = bylineWords(text);
  const cased = nfkcNormalize(text);
  return (key) => {
    if (words.has(key)) return true;
    for (const m of cased.matchAll(new RegExp(escapeRe(key), 'giu'))) {
      const before = cased[m.index - 1];
      const after = cased[m.index + m[0].length];
      const starts = before === undefined || !/\p{L}/u.test(before) || (/\p{Ll}/u.test(before) && /^\p{Lu}/u.test(m[0]));
      const ends = after === undefined || !/\p{L}/u.test(after) || (/\p{Ll}$/u.test(m[0]) && /\p{Lu}/u.test(after));
      if (starts && ends) return true;
    }
    return false;
  };
}

// What a supplement's heading can set between "to" and the work's title:
// "the article", "the paper", "the article entitled", with `gap` between the
// words as footnoteWords has it (THE_WORK_RUN).
const theWorkWords = (gap: string): string => `the${gap}(?:article|paper)(?:${gap}(?:entitled|titled))?`;
const THE_WORK = new RegExp(`^\\W*${theWorkWords('\\s+')}\\W*$`, 'i');
const THE_WORK_RUN = new RegExp(`^${theWorkWords('')}$`);
// How a footnote broken after "to" goes on: about the article ("this article
// appears in the online edition."), or where its supplement is (FOOTNOTE_WORDS,
// as SUPPLEMENT_NOTE reads them).
const FOOTNOTE_REST = new RegExp(String.raw`${THIS_WORK}|\b(?:${FOOTNOTE_WORDS})\b`, 'i');

/**
 * Whether line `i` of `lines` is the rest of a footnote broken after "to"
 * (FOOTNOTE_REST under SUPPLEMENT_TO: "Supplementary data to" / "this
 * article appears in the online edition."). It reads as running text, but
 * where no line that ends in "to" heads the title (supplementToHeads), it is
 * the page's own.
 */
function footnoteRest(lines: readonly string[], i: number): boolean {
  const kind = i > 0 ? supplementToKind(lines[i - 1]!) : undefined;
  if (kind === undefined) return false;
  if (kind === 'spaced') return FOOTNOTE_REST.test(lines[i]!);
  const run = runKey(lines[i]!);
  return THIS_WORK_RUN.test(run) || LABEL_FOOTNOTE_RUN.test(run);
}

/**
 * Whether line `i` of `opening`, if a supplement's heading that ends in "to"
 * (SUPPLEMENT_TO), goes on to the title that starts line `first`: the title
 * starts the next line, or the one after it, with the work's authors, a
 * citation that names them, or "the article" or "the paper" (THE_WORK)
 * between. A footnote or a banner broken after "to" goes on with anything
 * else ("this article may be found online.", "Food Policy 106 (2022)
 * 102168", "Volume 106"): the article's own first page is read rather than
 * passed over, so a made-up quotation of it is still refused.
 */
function supplementToHeads(work: NamedWork, opening: readonly string[], i: number, first: number): boolean {
  const kind = i === first - 1 || i === first - 2 ? supplementToKind(opening[i]!) : undefined;
  if (kind === undefined) return false;
  if (i === first - 1) return true;
  const mid = opening[i + 1]!;
  const spaced = kind === 'spaced';
  const note = spaced ? SUPPLEMENT_NOTE.test(mid) : LABEL_FOOTNOTE_RUN.test(runKey(mid));
  return !note && (namedIn(work, [mid]) || (spaced ? THE_WORK.test(mid) : THE_WORK_RUN.test(runKey(mid))));
}

/**
 * How `text` is a label of a supplement or a peer review file that can stand
 * under a title, spaced or run together; undefined where it is none: it starts
 * with a letter (a symbol before it is a footnote's marker, "* Supporting
 * Information"), and says the page is another's (UNDER_QUALIFIED) or is a peer
 * review file's (PEER_REVIEW). One that ends in "to" (SUPPLEMENT_TO) counts
 * where `endsInTo`.
 */
function underLabel(text: string, endsInTo: boolean): Spacing | undefined {
  if (!/^\p{L}/u.test(text)) return undefined;
  if (PEER_REVIEW.test(text)) return 'spaced';
  if (UNDER_QUALIFIED.test(text) && (SUPPLEMENT_LABEL.test(text) || (endsInTo && SUPPLEMENT_TO.test(text)))) return 'spaced';
  // The same words with none between them, the line being nothing else.
  const run = labelLetters(text);
  if (PEER_REVIEW_RUN.test(run)) return 'run';
  return UNDER_QUALIFIED_RUN.test(run) && (SUPPLEMENT_LABEL_RUN.test(run) || (endsInTo && SUPPLEMENT_TO_RUN.test(run))) ? 'run' : undefined;
}

/**
 * Whether the label on line `i` of `opening`, under the title that ends in
 * line `last`, is no label: a footnote's bold label, or a contents entry's.
 * The marker glyph can stand on a line of its own above it ("*" or "*S").
 * The footnote goes on, with the next line or the two after it joined (its
 * words can straddle the break), with what a footnote says (SUPPLEMENT_NOTE,
 * LABEL_FOOTNOTE). A contents list sets the page number on a line of its own,
 * under a contents heading. Lines from `limit` on (the abstract's label, where
 * there is one) are not read: its sentences are no footnote. A label whose
 * words are run together (`run`) is a page whose footnote's words are too.
 */
function notALabel(opening: readonly string[], i: number, last: number, limit: number, run: boolean): boolean {
  if (i - 1 > last && LONE_MARKER.test(opening[i - 1]!)) return true;
  if (i + 1 >= limit) return false;
  const next = opening[i + 1]!;
  const after = i + 2 < limit ? opening[i + 2]! : '';
  return (
    (PAGE_NUMBER.test(next) && opening.slice(last + 1, i).some((l) => CONTENTS_HEADING.test(l))) ||
    LABEL_FOOTNOTE.test(next) ||
    SUPPLEMENT_NOTE.test(`${next} ${after}`) ||
    // A label whose words are run together is a page whose footnote's are too.
    (run && (THIS_WORK_RUN.test(runKey(next)) || LABEL_FOOTNOTE_RUN.test(runKey(`${next} ${after}`))))
  );
}

/**
 * The label of a supplement or a peer review file printed under the title
 * that ends in line `last` of `opening`: on a line of its own under it
 * (labelOnLinesUnder), or after a colon or a dash on the title's own line
 * (labelAfterTitle), any one of them in it: a part number or a subtitle can
 * stand between. `titleEnd` is the count of that line's letters the title ends
 * at. A supplement or a peer review file reprints the work's title and byline,
 * and its label can come after them, where a notice's word ("Correction",
 * "Comment") is no label: article titles carry those in other senses.
 */
function labelUnderTitle(opening: readonly string[], last: number, front: FrontMatter, titleEnd: number): LabelUnder | undefined {
  return labelOnLinesUnder(opening, last, front) ?? labelAfterTitle(opening, last, titleEnd);
}

/**
 * The first line under the title that ends in line `last` of `opening`, in the
 * front matter (frontMatter), that is nothing but a label (underLabel) and is no
 * footnote's or contents entry's (notALabel). Where the block ends at the
 * abstract's label (`atAbstract`) its lines are front matter; where it does not,
 * it runs into the article's text, where a line like a label is a section's
 * heading, so the scan stops at the first line of running text.
 */
function labelOnLinesUnder(opening: readonly string[], last: number, front: FrontMatter): LabelUnder | undefined {
  for (let i = last + 1; i < front.end; i++) {
    const line = opening[i]!;
    if (!front.atAbstract && runningText(line)) break;
    const kind = underLabel(line, true);
    if (kind !== undefined && !notALabel(opening, i, last, front.limit, kind === 'run')) return { label: line, sameLine: false };
  }
  return undefined;
}

/**
 * What the title's own line (line `last` of `opening`) goes on with after a
 * colon or a dash, when that is a label. `titleEnd` is the count of that line's
 * letters the title ends at. What follows it is read even where the title ends
 * the line's letters: a `<...>` span has none (`letters` drops it), and one that
 * holds the label ("Title <- Peer Review File>") is a label under the title.
 */
function labelAfterTitle(opening: readonly string[], last: number, titleEnd: number): LabelUnder | undefined {
  const lastLine = opening[last]!;
  const rest = lastLine.slice(beforeLetters(lastLine, titleEnd).length);
  for (const m of rest.matchAll(/[:–—-]\s*/gu)) {
    const after = rest.slice(m.index + m[0].length);
    if (underLabel(after, false) !== undefined) return { label: after.trim(), sameLine: true };
  }
  return undefined;
}

/**
 * The lines of `opening` that a label under the title is read in: the title
 * block, and, where the abstract's label is printed past its end (a byline of
 * more than TITLE_BLOCK_LINES lines), up to that label, since what stands
 * between the title and the abstract is front matter whatever its length.
 * `end` is the first line not read, `limit` the first line a footnote that
 * breaks after a label is not read in, and `atAbstract` whether the title
 * block itself ends at the abstract's label (running text is read as the
 * article's own only where it does not).
 */
interface FrontMatter {
  end: number;
  limit: number;
  atAbstract: boolean;
}

function frontMatter(opening: readonly string[]): FrontMatter {
  const abstractAt = abstractStart(opening);
  const blockEnd = titleBlock(opening).length;
  return {
    end: abstractAt >= 0 ? abstractAt : blockEnd,
    limit: abstractAt >= 0 ? abstractAt : opening.length,
    atAbstract: abstractAt === blockEnd,
  };
}

/** The reason a PDF is not the work it prints the title of, for the label `labelUnderTitle` found: Pass 3 says it, and so does `add`. */
function underReason(under: LabelUnder): string {
  const what = headingKind(under.label)!;
  return under.sameLine ? `it prints its title followed by "${under.label}", ${what}` : `"${under.label}" under its title is ${what}`;
}

const IDENTITY_RANK: Readonly<Record<PdfIdentity['kind'], number>> = { refuted: 0, uncertain: 1, confirmed: 2 };

/**
 * What the opening of a PDF's `text` shows about whether it is `work`
 * (PdfIdentity): the best of what it shows for each reading of the work's
 * title, the second looked at only when the first does not confirm it.
 */
export function pdfIdentity(text: string, work: PrintedWork): PdfIdentity {
  const first = identityByTitle(text, work, work.title);
  if (first.kind === 'confirmed' || work.alsoTitle === undefined) return first;
  const also = identityByTitle(text, work, work.alsoTitle);
  return IDENTITY_RANK[also.kind] > IDENTITY_RANK[first.kind] ? also : first;
}

/** What the opening of a PDF's `text` shows about whether it is `work`, looking for the title `printed`. */
function identityByTitle(text: string, work: NamedWork, printed: string): PdfIdentity {
  const opening = openingLines(text);
  const block = titleBlock(opening);
  const blockEnd = block.length;
  const front = frontMatter(opening);
  const title = letters(printed);
  // The opening's letters run together, and where each line's start in them.
  const folded = opening.map(letters);
  const starts: number[] = [];
  let all = '';
  for (const f of folded) {
    starts.push(all.length);
    all += f;
  }
  // The line holding letter `x` of `all`: the last one starting at or before it.
  const lineAt = (x: number): number => upperBound(starts, x) - 1;
  // The BYLINE_LINES lines with letters from line `i` on, in direction `dir`.
  const near = (i: number, dir: 1 | -1): string[] => {
    const out: string[] = [];
    for (let k = i; k >= 0 && k < opening.length && out.length < BYLINE_LINES; k += dir) if (folded[k]) out.push(opening[k]!);
    return out;
  };
  const hasAuthors = familyKeys(work).some((k) => k.length >= 2);
  let doubt: string | undefined;
  // Why the PDF is not the work: the first notice's or supplement's heading the title is printed under or within.
  let refutedBy: string | undefined;
  // The first title-block line that prints the title within longer text. A
  // work about the cited one can do that above the title and byline it
  // reprints ("Revisiting “<title>”"), so no title below it is confirmed.
  let within: number | undefined;
  // The lines of the work's own citation line, which prints its title within
  // longer text after its authors ("Citation: Doe J, Roe K. <title>. Brain
  // Sci. 2014"), and is no other work's.
  const citation = new Set<number>();
  for (let p = title ? all.indexOf(title) : -1; p >= 0; p = all.indexOf(title, p + 1)) {
    const first = lineAt(p);
    const last = lineAt(p + title.length - 1);
    const above = opening.slice(0, first);
    const startsLine = p === starts[first];
    const whole = startsLine && p + title.length === starts[last]! + folded[last]!.length;
    // A notice's or a supplement's heading above the title, or one that the
    // title is printed within ("Commentary: <title>", "Supplement to: <citation>").
    // One that ends its line in "to" heads the title only when it goes on to the title, which starts its line.
    const marked = above
      .slice(0, blockEnd)
      .find((l, i) => notTheWorkHeading(l) && (supplementToKind(l) === undefined || (startsLine && supplementToHeads(work, opening, i, first))));
    const holds = !startsLine && first < blockEnd && notTheWorkHeading(opening[first]!);
    if (marked !== undefined || holds) {
      const line = marked ?? opening[first]!;
      // "Response to Reviewers" is both a notice's opening (NOTICE) and a peer
      // review file's label (PEER_REVIEW): above or around a title it is
      // called a notice's heading, under one (below) a peer review file's.
      const what = NOTICE.test(line) ? 'a notice\'s heading' : headingKind(line)!;
      refutedBy ??= marked !== undefined ? `"${line}" above its title is ${what}` : `it prints its title within "${line}", ${what}`;
      continue;
    }
    // A supplement's or a peer review file's label printed under the title.
    const under = first < blockEnd ? labelUnderTitle(opening, last, front, p + title.length - starts[last]!) : undefined;
    if (under !== undefined) {
      refutedBy ??= underReason(under);
      // A line that prints the title and then a label is a line that prints it within longer text: no title below it is confirmed.
      if (under.sameLine) within ??= first;
      continue;
    }
    // A title within a longer line is the work's own citation line, or a line
    // that may be another work's, for the titles after it. Only a title in the
    // title block is confirmed, and every title after one below it is below it.
    if (!whole && first < blockEnd) {
      // The reference that prints the title after what comes before it: on its line, or the line before when the title starts its line.
      const reference = !startsLine
        ? referenceAt(work, opening, first, beforeLetters(opening[first]!, p - starts[first]!))
        : first > 0
          ? referenceAt(work, opening, first - 1, opening[first - 1]!)
          : undefined;
      if (reference?.own) {
        for (let i = reference.top; i <= last; i++) citation.add(i);
      } else if (reference !== undefined || titleLike(opening[first]!)) {
        // A line that can be a title, or another work's reference to this one, which no title rule reads ("... 5:123 (2014).").
        within ??= first;
      }
    }
    let why: string | undefined;
    if (!whole) why = 'it prints the title only within a longer line';
    else if (first >= blockEnd) why = 'it prints the title only below its opening lines';
    else {
      // Running text above the title may be another work's, but for the rest
      // of a footnote broken after "to" (footnoteRest): no line that ends in
      // "to" heads this title, so it is the page's own.
      const other =
        (within !== undefined && within < first ? opening[within] : undefined) ??
        above.find(
          (l, i) => !citation.has(i) && (othersByline(work, above, i) || (runningText(l) && !footnoteRest(above, i)) || bylineUnderTitle(work, above, i)),
        );
      if (other !== undefined) why = `"${other}" above the title may be another work's`;
      else if (hasAuthors) {
        // Named under the title, a title that goes on in the line there is a longer one (titleGoesOn); a byline printed above it is not read that way.
        const after = namedIn(work, near(last + 1, 1));
        if (!after && !namedIn(work, near(first - 1, -1))) why = 'none of its authors is named next to the title';
        else if (after && titleGoesOn(work, block, last)) why = 'its title goes on in the next line, so what it prints is a longer title';
      } else if (!above.every(furniture)) {
        why = 'it has no author to look for next to the title, and lines above the title may be another work\'s';
      }
    }
    if (why === undefined) return { kind: 'confirmed' };
    doubt ??= why;
  }
  if (doubt !== undefined) return { kind: 'uncertain', why: doubt };
  if (refutedBy !== undefined) return { kind: 'refuted', why: `not the cited work: ${refutedBy}` };
  return { kind: 'refuted', why: `could not be confirmed as the cited work: its opening does not print its title, "${printed}"` };
}

/** The lines of a PDF's `text` that `hydrateFromText` may ask Crossref about as its title, in the order it asks them: all that leaves the machine for the search. */
export function titleSearches(text: string): string[] {
  return searchTitles(titleBlock(openingLines(text))).map((t) => t.title);
}

/**
 * The work a PDF's `text` is: the work an identifier printed in its opening
 * names, when that work's title and byline head the PDF; else the Crossref hit
 * for one of its title lines (searchTitles) whose whole title is the PDF's and
 * whose authors the opening names, the one with most of them named.
 *
 * A DOI that no registry holds is asked again as the shorter DOIs it may be
 * (gluedDoiCuts) where a text extraction ran a link or a date into it; a DOI
 * that is whole is never cut, since a cut is tried only after the whole one is
 * known to be unregistered.
 */
export async function hydrateFromText(text: string): Promise<Hydration> {
  const opening = openingLines(text);
  const block = titleBlock(opening);
  const openingText = opening.join('\n');
  const printedDois = doisIn(openingText).slice(0, MAX_TRIED);
  const printedIds = arxivIdsIn(openingText).slice(0, MAX_TRIED);
  // A DOI no registry holds may be a longer reading of one they do (gluedDoiCuts); a cut the PDF prints on its own gets its turn as a DOI of its own.
  const printed = [
    ...printedDois.map((doi) => ({
      look: () => hydrateDoi(doi),
      shown: `DOI ${doi}`,
      via: `the DOI printed in the PDF (${doi})`,
      cuts: gluedDoiCuts(doi).filter((c) => !printedDois.includes(c)),
    })),
    ...printedIds.map((id) => ({ look: () => hydrateArxiv(id), shown: `arXiv:${id}`, via: `the arXiv ID printed in the PDF (${id})`, cuts: [] as string[] })),
  ];
  // What the opening prints, as letters run together: a work whose title is in it somewhere is printed there, if not as the PDF's own.
  const printedText = opening.map(letters).join('');
  const prints = (title: string): boolean => letters(title) !== '' && printedText.includes(letters(title));
  const notes: string[] = [];
  // The reasons a supplement's or a peer review file's label has given, so that no route says it twice.
  const said = new Set<string>();
  const takes = (r: Hydration, shown: string): r is Hydration & { kind: 'found' } => {
    let labelled: string | undefined;
    if (r.kind === 'found') {
      const read = titleHeadsPdf(r.candidate, block, opening);
      if (read.heads) return true;
      labelled = read.labelled;
    }
    if (labelled !== undefined) said.add(labelled);
    notes.push(whyNot(shown, r, r.kind === 'found' && prints(r.candidate.title), labelled));
    return false;
  };
  for (const p of printed) {
    const r = await p.look();
    if (takes(r, p.shown)) return { ...r, via: p.via };
    if (r.kind !== 'none' || !r.unregistered) continue;
    for (const cut of p.cuts) {
      const again = await hydrateDoi(cut);
      // A cut that no registry holds either is not worth a note (the whole DOI's says so), and the next is asked.
      if (again.kind === 'none' && again.unregistered) continue;
      if (takes(again, `DOI ${cut}`)) return { ...again, via: `the DOI printed in the PDF (${cut})` };
      // A registered record that is not this PDF's, or a registry that could not say, ends the cuts.
      break;
    }
  }
  // A PDF that prints no identifier has none to add the work by. A search that finds no work, or could not be made, is no reason to think the work
  // does not exist: its .bib entry carries an identifier of its own. Works that were found alike are named by their DOIs, and are added by one.
  // Where `why` is empty the notes are the whole reason.
  const refused = (why: string, tail: string): Hydration => ({
    kind: 'none',
    reason: `${why === '' ? notes.join('; ') : `${why}${notes.length ? `, and ${notes.join('; ')}` : ''}`}${printed.length > 0 ? ADD_BY_ID : tail}`,
  });
  const titles = searchTitles(block);
  if (titles.length === 0) return refused('no title line could be read from the PDF', ADD_BY_BIB);
  const openingNames = nameWords(openingText);
  for (const [n, searched] of titles.entries()) {
    // The title line is the PDF's own text: the search is asked for it as it
    // is, and every message names it as one plain line.
    const shownTitle = printableLine(searched.title);
    let hits: SourceCandidate[];
    try {
      hits = await crossrefSearch(searched.title, { limit: 5 });
    } catch (err) {
      if (!(err instanceof SearchUnavailableError)) throw err;
      return refused(`${printableLine(err.message)} for the title "${shownTitle}", so nothing says which work the PDF is`, TRY_AGAIN_OR_BY_BIB);
    }
    const { ranked: [best, next], labelled } = rankedHits(hits, block, opening, openingNames, titles.slice(0, n));
    // A hit whose title the PDF prints under a supplement's label is no work the PDF is, and the reason says so where nothing else is found.
    for (const l of labelled) {
      if (said.has(l.why)) continue;
      said.add(l.why);
      notes.push(notThatWork('a Crossref title search found', l.title, l.why));
    }
    if (best && next && rankHits(best, next) === 0) {
      return refused(
        `Crossref has several works titled "${shownTitle}" whose authors the PDF names alike ` +
          `(${[best, next].map((r) => printableLine(r.hit.doi ?? r.hit.title)).join(', ')})`,
        ADD_BY_ID,
      );
    }
    if (best) return { kind: 'found', candidate: best.hit, via: `a Crossref title search for "${shownTitle}"` };
  }
  const [first, ...rest] = titles.map((t) => `"${printableLine(t.title)}"`);
  // A work found and set aside for a supplement's or a peer review file's label (`said`) is a work Crossref has, so the refusal says only what rules it out.
  return refused(said.size > 0 ? '' : `Crossref has no work titled ${first} by an author the PDF names${rest.map((t) => `, nor ${t}`).join('')}`, ADD_BY_BIB);
}

/**
 * The hits among `hits` whose whole title heads the PDF, with one of their
 * authors named in it, best first (`ranked`): the title is printed as lines,
 * or, where the text runs it together, as the letters and digits of lines.
 * The hits whose title the PDF prints under a supplement's or a peer review
 * file's label are no work the PDF is (`labelled`), whatever they are ranked for.
 */
function rankedHits(
  hits: readonly SourceCandidate[],
  block: readonly string[],
  opening: readonly string[],
  openingNames: ReadonlySet<string>,
  earlier: readonly SearchedTitle[],
): { ranked: RankedHit[]; labelled: LabelledHit[] } {
  const ranked: RankedHit[] = [];
  const labelled: LabelledHit[] = [];
  for (const hit of hits) {
    const { spans, glued, labelled: why } = printedUnlabelled(hit.title, block, opening);
    // A notice's heading above the title is no byline, whatever authors it names ("Comment on Roe et al."): the work under it is the notice's subject.
    // The hit of a later search has lines above its title that were asked about as the PDF's title and found no work (`earlier`). A line that names
    // its authors there ("Remarks on Roe and Doe") is not a byline unless names are all it holds, and a line of prose is no furniture: none of them
    // may be there but a byline of the hit's authors alone (searchedAbove), and only a line that anotherWorkAbove reads as no other work's lets it head the PDF.
    // A title that goes on in the line under it is a longer title, not the hit's (titleGoesOn), but for a byline printed right above it.
    const heads = spans.filter(
      ([first, last]) =>
        !block.slice(0, first).some(notTheWorkHeading) &&
        !searchedAbove(hit, block, earlier, first) &&
        (headsAlone(hit, block, first, last) || (earlier.length === 0 && bylineAbove(hit, block, first, opening[last + 1]))),
    );
    if (heads.length === 0) {
      // A title printed under a supplement's label is a hit the PDF is not, which the refusal says.
      if (why !== undefined) labelled.push({ title: hit.title, why });
      continue;
    }
    // The whole opening may name an author, but only a byline next to the
    // title is read with an affiliation letter set against a name.
    const inText = new Set(openingNames);
    for (const [first, last] of heads) {
      for (const w of bylineWords(linesAbove(block, first).join('\n'))) inText.add(w);
      for (const w of wordsAfter(hit, block, opening, last, glued)) inText.add(w);
      // Where the text ran the byline together, it can run over many lines (one affiliation mark to a line), so every hit's authors
      // are read as far as the abstract: a work with fewer authors is not the better named for the names the window did not reach.
      if (glued) for (const k of namedKeys(hit, block.slice(last + 1))) inText.add(k);
    }
    const named = shareNamed(hit, inText);
    if (named > 0) ranked.push({ hit, named, whole: shareNamed(hit, openingNames) });
  }
  return { ranked: ranked.sort(rankHits), labelled };
}

/**
 * Whether a line asked about as the PDF's title before the one that found `c`
 * (`earlier`) is printed above `c`'s title, at line `first`, and is not the byline
 * of `c`'s authors alone: it may be another work's title, a note's, a summary's
 * or a cover sheet's, whatever it reads like.
 */
function searchedAbove(c: NamedWork, block: readonly string[], earlier: readonly SearchedTitle[], first: number): boolean {
  const ofAuthors = (line: string): boolean => {
    const names = bylineNames(line);
    return names !== undefined && names.every((name) => shareNamed(c, bylineWords(name)) > 0);
  };
  return earlier.some((e) => e.first < first && !block.slice(e.first, e.last + 1).every(ofAuthors));
}

// What a refused PDF's reason ends with: the way to add the work anyway.
const ADD_BY_ID = ' — add it by its DOI instead: `pensmith add <doi>` (or `pensmith add <arXiv ID>`)';
// A PDF that prints no DOI or arXiv ID has none to add it by: a .bib entry for the work carries its own.
const ADD_BY_BIB = ' — add the work from a `.bib` entry instead: `pensmith add refs.bib`';
// The same, when the search could not be made, which says nothing of whether the work exists.
const TRY_AGAIN_OR_BY_BIB = ' — try again when Crossref answers, or add the work from a `.bib` entry instead: `pensmith add refs.bib`';

/** A Crossref hit whose title the PDF prints under a supplement's or a peer review file's label, and why that makes the PDF not its work (underReason). */
interface LabelledHit {
  title: string;
  why: string;
}

/** A Crossref hit whose title heads the PDF: the share of its authors named (`named`), and of those printed whole, not read without an affiliation letter (`whole`). */
interface RankedHit {
  hit: SourceCandidate;
  named: number;
  whole: number;
}

/** Most authors named first; of those, most named with their family name printed whole ("Hanna," is Hanna's before it is Hann's). */
function rankHits(a: RankedHit, b: RankedHit): number {
  return b.named - a.named || b.whole - a.whole;
}

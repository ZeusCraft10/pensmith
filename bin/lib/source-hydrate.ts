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
//     that no other work is there;
//   - failing that, by a Crossref title search, whose hit is accepted only
//     when its whole title heads the PDF in the same way, word for word, and
//     one of its authors is named in the opening; of several such hits, the
//     one with most of its authors named, and none when two tie.
// Whenever the identity is in doubt the PDF is refused, and the user adds the
// work by its DOI.
// Jaro-Winkler on titles is not used: it scores "Climate change and mental
// health" 0.93 against "Climate change and human health".
// Only the title line leaves the machine for that search; the PDF's text stays
// local.

import { search as crossrefSearch } from './sources/crossref.js';
import { candidateFromRecord } from './sources/record-candidate.js';
import { failureList, LISTED_EDITION_ADVICE, registryList, resolveId } from './verify/resolve.js';
import { escapeRe, upperBound } from './citation-grammar.js';
import { arxivFromDoi, arxivIdsIn, bareArxivId, doisIn, normalizeDoi, sameDoi } from './doi.js';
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
  | { kind: 'none'; reason: string };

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
    return { kind: 'none', reason: `no registry holds DOI ${norm} (${registryList(r.registries)} have no record of it)` };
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
  const abstractAt = opening.findIndex((l, i) => i > 0 && ABSTRACT_START.test(l));
  return opening.slice(0, Math.min(abstractAt < 0 ? opening.length : abstractAt, TITLE_BLOCK_LINES));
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
 * Whether `c` is the work whose title and byline head the PDF: its whole
 * title is printed as whole lines of the title block (`spans`, titleSpans of
 * its title), and either one of its authors is named in the BYLINE_LINES
 * opening lines after it, with nothing above it showing that another work
 * heads the PDF, or its byline is printed right above it. A work with no
 * personal author has no byline, so its title must be the block's first
 * title line, with only page furniture above it.
 */
function titleHeadsPdf(
  c: NamedWork,
  spans: ReadonlyArray<readonly [number, number]>,
  block: readonly string[],
  opening: readonly string[],
): boolean {
  const hasAuthors = (c.names ?? []).some((n) => n.family);
  return spans.some(([first, last]) => {
    if (!hasAuthors) return titleLike(block[first]!) && block.slice(0, first).every(furniture);
    if (shareNamed(c, wordsAfter(block, opening, last)) > 0) return !anotherWorkAbove(c, block, first);
    return bylineAbove(c, block, first, opening[last + 1]);
  });
}

/**
 * The words of the BYLINE_LINES opening lines after line `last`, where a
 * title's byline is printed. Those before the abstract are read as a byline
 * (bylineWords); an abstract's words are read as printed.
 */
function wordsAfter(block: readonly string[], opening: readonly string[], last: number): Set<string> {
  const lines = opening.slice(last + 1, last + 1 + BYLINE_LINES);
  const inBlock = Math.max(0, Math.min(lines.length, block.length - last - 1));
  const out = bylineWords(lines.slice(0, inBlock).join('\n'));
  for (const w of nameWords(lines.slice(inBlock).join('\n'))) out.add(w);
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
const REF_YEAR = String.raw`(?:1[5-9]|20)\d\d[a-z]?`;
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
const SUPPLEMENT_WORDS =
  `^\\W*(?:(?:${SUPPLEMENT_QUALIFIERS})\\s+)*` +
  '(?:supplement(?:ary|al)?|appendix|appendices|supporting\\s+(?:information|materials?|data|text))' +
  '(?:\\s+(?:(?:and|&)\\s+)?(?:online|content|data|materials?|information|appendix|text|figures?|tables?|methods|files?))*';
// What a first page's footnote on its supplement says: "... is available
// online", "The online version contains ...", "... can be found online".
const FOOTNOTE_WORDS =
  'online version|(?:is|are) available|available (?:at|from|online|to)|(?:can|may) be (?:found|accessed|downloaded|viewed)';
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
// A footnote that goes on about the article itself: "this article ...".
const THIS_WORK = String.raw`^\W*this\s+(?:article|paper)\b`;
// The label of a peer review file, which prints the work's title and byline
// above a reviewers' correspondence: "Peer Review File", "Response to
// Reviewers", "Reviewer comments". The whole line, as "Peer review information:
// <journal> thanks ..." is a sentence in the end matter of a published article.
const PEER_REVIEW =
  /^\W*(?:peer\s+review\s+(?:files?|information)|response\s+to\s+reviewers?(?:\s+comments)?|reviewers?(?:['’]s?)?\s+comments)\W*$/i;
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
// supplement, so they are read above a title only.
const UNDER_QUALIFIED = new RegExp(
  String.raw`^(?:(?:${SUPPLEMENT_QUALIFIERS})\s+\S|supplement(?:ary|al)\s+\S|supporting\s+(?:information|materials?)\b)`,
  'i',
);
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
  if (PEER_REVIEW.test(line)) return 'a peer review file\'s heading';
  if (NOTICE.test(line)) return 'a notice\'s heading';
  if (SUPPLEMENT_HEADING.test(line) || SUPPLEMENT_TO.test(line)) return 'a supplement\'s or an appendix\'s heading';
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

// Lines on a first page that are not the title: links, licences, journal
// furniture ("Neural Networks 61 (2015) 85–117", "Contents lists available
// at ScienceDirect", "Published as a conference paper at ICLR 2019",
// "Behavioral and Brain Sciences (2017), Page 1 of 72", "Bioinformatics,
// 36(1), 2020", "Advance Access Publication Date"), templates' headers
// ("Noname manuscript No.", "Typeset using LATEX"), a permission notice, the
// editor who handled the paper (EDITED_BY, "... handled this article"),
// identifiers, a manuscript's running head ("Running head: DEEP LEARNING").
const NOT_A_TITLE =
  /^\W*(?:running (?:head|title)|short title)\s*:|https?:\/\/|www\.|©|\bcopyright\b|\blicen[cs]e|\bdoi\b|\barxiv\b|\bissn\b|\bpreprint\b|\bjournal of\b|\bproceedings\b|\bvol(?:ume)?\.?\s*\d|\bpp\.\s*\d|\d\s*\((?:1[89]|20)\d\d\)|\((?:1[89]|20)\d\d\)[\s,.:;]*\d|\breceived\b|\baccepted\b|\bsciencedirect\b|\bcontents lists available\b|\bpublished (?:as|in|online|by)\b|\bunder review\b|\bto appear in\b|\bpage \d+ of \d+\b|\bnoname manuscript\b|\bwill be inserted by the editor\b|\btypeset using\b|^\W*draft version\b|\bauthor manuscript\b|\bhereby grants?\b|\bgrants? permission\b|\bproper attribution\b|^\W*special (?:issue|section)\b|\bthis (?:article|paper) is part of\b|^\W*retracted article\W*$|^\W*\d+\W*$|\bhandled (?:this|the) (?:article|paper|manuscript)\b|\b\d+\s*\(\s*\d+(?:\s*[-–]\s*\d+)?\s*\)\s*[,:]|\bpublication date\b|\badvance access\b|\b[a-z0-9-]+\.(?:com|org|net|edu|gov)\//i;

// The verbs of the editor who handled a paper ("Communicated by ...", "Edited
// by ..."), and the labels of a journal's editors and reviewers ("Editor",
// "Editor-in-Chief", "Reviewers"), as EDITED_BY, EDITORS_FIELD and NAME_FIELD read them.
const HANDLED_BY = 'communicated|edited|handled|recommended';
const EDITOR_WORDS = 'editors?(?:-in-chief)?|reviewers?';
// The editor who handled a paper ("Communicated by ...", "Edited by ...").
const EDITED_BY = new RegExp(String.raw`^\W*(?:${HANDLED_BY}) by\b`, 'i');

/** Whether `line` can be a title: 8 to 300 characters, and not page furniture. */
function titleLike(line: string): boolean {
  return line.length >= 8 && line.length <= 300 && !NOT_A_TITLE.test(line) && !EDITED_BY.test(line);
}

/** The PDF's likely title line, if any: the first line in `lines` that can be a title. */
function titleLine(lines: readonly string[]): string | undefined {
  return lines.find(titleLike);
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
 * `titlePrinted`: the found work's title is printed as whole lines of the
 * title block.
 */
function whyNot(shown: string, r: Hydration, titlePrinted: boolean): string {
  if (r.kind === 'none') return r.reason;
  if (r.kind === 'mismatch') return `the registry answered ${shown} with the record of ${printableLine(r.returned)}`;
  return titlePrinted
    ? `${shown} names "${printableLine(r.candidate.title)}", whose title the PDF prints but not as its own, with its byline`
    : `${shown} names another work, "${printableLine(r.candidate.title)}"`;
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
  return normalizeForFuzzy(s.replace(/<[^>]+>/g, ' ').replace(/&/g, ' and ')).replace(/[^\p{L}]+/gu, '');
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
  const names = byline?.names ?? (signature(line) ? [line] : undefined);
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
 * Whether line `i` of `lines` may be a work's title: it can be a title
 * (titleLike), and it is no label, heading, affiliation or byline that
 * `byline` says is surely one, no field's label ("Reviewed by:"), no sidebar
 * field that gives names (NAME_FIELD) or a date or keywords (SIDEBAR_FIELD),
 * no name set under a field's label (underNameField), and does not run on to
 * the next line ("Translated by").
 */
function mayBeTitle(lines: readonly string[], i: number, byline: (line: string) => boolean): boolean {
  const line = lines[i]!;
  return (
    titleLike(line) && !label(line) && !notTheWorkHeading(line) && !byline(line) && !AFFILIATION.test(line) &&
    !/:\s*$/.test(line) && !NAME_FIELD.test(line) && !SIDEBAR_FIELD.test(line) && !RUNS_ON.test(line) && !underNameField(lines, i)
  );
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
  if (keys.length === 0) return false;
  const text = lines.join('\n');
  if (shareNamed(c, bylineWords(text)) > 0) return true;
  const cased = nfkcNormalize(text);
  return keys.some((k) => {
    for (const m of cased.matchAll(new RegExp(escapeRe(k), 'giu'))) {
      const before = cased[m.index - 1];
      const after = cased[m.index + m[0].length];
      const starts = before === undefined || !/\p{L}/u.test(before) || (/\p{Ll}/u.test(before) && /^\p{Lu}/u.test(m[0]));
      const ends = after === undefined || !/\p{L}/u.test(after) || (/\p{Ll}$/u.test(m[0]) && /\p{Lu}/u.test(after));
      if (starts && ends) return true;
    }
    return false;
  });
}

// What a supplement's heading can set between "to" and the work's title:
// "the article", "the paper", "the article entitled".
const THE_WORK = /^\W*the\s+(?:article|paper)(?:\s+(?:entitled|titled))?\W*$/i;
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
  return i > 0 && SUPPLEMENT_TO.test(lines[i - 1]!) && FOOTNOTE_REST.test(lines[i]!);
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
  if ((i !== first - 1 && i !== first - 2) || !SUPPLEMENT_TO.test(opening[i]!)) return false;
  if (i === first - 1) return true;
  const mid = opening[i + 1]!;
  return !SUPPLEMENT_NOTE.test(mid) && (namedIn(work, [mid]) || THE_WORK.test(mid));
}

/**
 * Whether `text` is a label of a supplement or a peer review file that can
 * stand under a title: it starts with a letter (a symbol before it is a
 * footnote's marker, "* Supporting Information"), and says the page is
 * another's (UNDER_QUALIFIED) or is a peer review file's (PEER_REVIEW). One
 * that ends in "to" (SUPPLEMENT_TO) counts where `endsInTo`.
 */
function underLabel(text: string, endsInTo: boolean): boolean {
  if (!/^\p{L}/u.test(text)) return false;
  if (PEER_REVIEW.test(text)) return true;
  return UNDER_QUALIFIED.test(text) && (SUPPLEMENT_LABEL.test(text) || (endsInTo && SUPPLEMENT_TO.test(text)));
}

/**
 * Whether the label on line `i` of `opening`, under the title that ends in
 * line `last`, is no label: a footnote's bold label, or a contents entry's.
 * The marker glyph can stand on a line of its own above it ("*" or "*S").
 * The footnote goes on, with the next line or the two after it joined (its
 * words can straddle the break), with what a footnote says (SUPPLEMENT_NOTE,
 * LABEL_FOOTNOTE). A contents list sets the page number on a line of its own,
 * under a contents heading. Lines from `limit` on (the abstract's label,
 * where it ends the title block) are not read: its sentences are no footnote.
 */
function notALabel(opening: readonly string[], i: number, last: number, limit: number): boolean {
  if (i - 1 > last && LONE_MARKER.test(opening[i - 1]!)) return true;
  if (i + 1 >= limit) return false;
  const next = opening[i + 1]!;
  const after = i + 2 < limit ? opening[i + 2]! : '';
  return (
    (PAGE_NUMBER.test(next) && opening.slice(last + 1, i).some((l) => CONTENTS_HEADING.test(l))) ||
    LABEL_FOOTNOTE.test(next) ||
    SUPPLEMENT_NOTE.test(`${next} ${after}`)
  );
}

/**
 * The label of a supplement or a peer review file printed under the title
 * that ends in line `last` of `opening`: a line of its own before line
 * `blockEnd` that is nothing but the label (underLabel) and is no footnote's
 * or contents entry's (notALabel), or what the title's own line goes on with
 * after a colon or a dash, any one of them in it: a part number or a subtitle
 * can stand between. `titleEnd` is the count of that line's letters the title
 * ends at. What follows it is read even where the title ends the line's
 * letters: a `<...>` span has none (`letters` drops it), and one that holds
 * the label ("Title <- Peer Review File>") is a label under the title. A
 * supplement or a peer review file reprints the work's title and byline, and
 * its label can come after them, where a notice's word ("Correction",
 * "Comment") is no label: article titles carry those in other senses. Where
 * the block ends at the abstract's label (`atAbstract`) its lines are front
 * matter; where it does not, it runs into the article's text, where a line
 * like a label is a section's heading, so the scan stops at the first line of
 * running text.
 */
function labelUnderTitle(
  opening: readonly string[],
  last: number,
  blockEnd: number,
  atAbstract: boolean,
  titleEnd: number,
): { label: string; sameLine: boolean } | undefined {
  for (let i = last + 1; i < blockEnd; i++) {
    const line = opening[i]!;
    if (!atAbstract && runningText(line)) break;
    if (underLabel(line, true) && !notALabel(opening, i, last, atAbstract ? blockEnd : opening.length)) return { label: line, sameLine: false };
  }
  const lastLine = opening[last]!;
  const rest = lastLine.slice(beforeLetters(lastLine, titleEnd).length);
  for (const m of rest.matchAll(/[:–—-]\s*/gu)) {
    const after = rest.slice(m.index + m[0].length);
    if (underLabel(after, false)) return { label: after.trim(), sameLine: true };
  }
  return undefined;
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
  const blockEnd = titleBlock(opening).length;
  // Whether the title block ends at the abstract's label, not at the block's cap or the end of the opening.
  const atAbstract = ABSTRACT_START.test(opening[blockEnd] ?? '');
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
      .find((l, i) => notTheWorkHeading(l) && (!SUPPLEMENT_TO.test(l) || (startsLine && supplementToHeads(work, opening, i, first))));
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
    const under = first < blockEnd
      ? labelUnderTitle(opening, last, blockEnd, atAbstract, p + title.length - starts[last]!)
      : undefined;
    if (under !== undefined) {
      const what = headingKind(under.label)!;
      refutedBy ??= under.sameLine ? `it prints its title followed by "${under.label}", ${what}` : `"${under.label}" under its title is ${what}`;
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
        if (!namedIn(work, near(last + 1, 1)) && !namedIn(work, near(first - 1, -1))) why = 'none of its authors is named next to the title';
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

/**
 * The work a PDF's `text` is: the work an identifier printed in its opening
 * names, when that work's title and byline head the PDF; else the Crossref hit for
 * its title line whose whole title is the PDF's and whose authors the opening
 * names, the one with most of them named.
 */
export async function hydrateFromText(text: string): Promise<Hydration> {
  const opening = openingLines(text);
  const block = titleBlock(opening);
  const openingText = opening.join('\n');
  const printed = [
    ...doisIn(openingText).slice(0, MAX_TRIED).map((doi) => ({ look: () => hydrateDoi(doi), shown: `DOI ${doi}`, via: `the DOI printed in the PDF (${doi})` })),
    ...arxivIdsIn(openingText).slice(0, MAX_TRIED).map((id) => ({ look: () => hydrateArxiv(id), shown: `arXiv:${id}`, via: `the arXiv ID printed in the PDF (${id})` })),
  ];
  const notes: string[] = [];
  for (const p of printed) {
    const r = await p.look();
    const spans = r.kind === 'found' ? titleSpans(r.candidate.title, block) : [];
    if (r.kind === 'found' && titleHeadsPdf(r.candidate, spans, block, opening)) return { ...r, via: p.via };
    notes.push(whyNot(p.shown, r, spans.length > 0));
  }
  const others = notes.length ? `, and ${notes.join('; ')}` : '';
  const refused = (why: string): Hydration => ({ kind: 'none', reason: `${why}${others}${ADD_BY_ID}` });
  const title = titleLine(block);
  if (!title) return refused('no title line could be read from the PDF');
  // The title line is the PDF's own text: the search is asked for it as it is,
  // and every message names it as one plain line.
  const shownTitle = printableLine(title);
  let hits: SourceCandidate[];
  try {
    hits = await crossrefSearch(title, { limit: 5 });
  } catch (err) {
    if (!(err instanceof SearchUnavailableError)) throw err;
    return refused(`${printableLine(err.message)} for the title "${shownTitle}", so nothing says which work the PDF is`);
  }
  const openingNames = nameWords(openingText);
  const ranked: RankedHit[] = [];
  for (const hit of hits) {
    const heads = titleSpans(hit.title, block).filter(
      ([first, last]) => !anotherWorkAbove(hit, block, first) || bylineAbove(hit, block, first, opening[last + 1]),
    );
    if (heads.length === 0) continue;
    // The whole opening may name an author, but only a byline next to the
    // title is read with an affiliation letter set against a name.
    const inText = new Set(openingNames);
    for (const [first, last] of heads) {
      for (const w of bylineWords(linesAbove(block, first).join('\n'))) inText.add(w);
      for (const w of wordsAfter(block, opening, last)) inText.add(w);
    }
    const named = shareNamed(hit, inText);
    if (named > 0) ranked.push({ hit, named, whole: shareNamed(hit, openingNames) });
  }
  const [best, next] = ranked.sort(rankHits);
  if (best && next && rankHits(best, next) === 0) {
    return refused(
      `Crossref has several works titled "${shownTitle}" whose authors the PDF names alike ` +
        `(${[best, next].map((r) => printableLine(r.hit.doi ?? r.hit.title)).join(', ')})`,
    );
  }
  if (best) return { kind: 'found', candidate: best.hit, via: `a Crossref title search for "${shownTitle}"` };
  return refused(`Crossref has no work titled "${shownTitle}" by an author the PDF names`);
}

// What a refused PDF's reason ends with: the way to add the work anyway.
const ADD_BY_ID = ' — add it by its DOI instead: `pensmith add <doi>` (or `pensmith add <arXiv ID>`)';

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

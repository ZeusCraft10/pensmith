// bin/lib/library-item.ts — library items (CSL-JSON) from research candidates
// and from bibliography entries, and the identifiers a work is known by.
//
// A work is identified by its DOI, arXiv ID, PubMed ID, PMC ID or ISBN, each
// in one normalized spelling ("doi:10.1038/x", "arxiv:1706.03762",
// "pmid:9500320", "pmcid:PMC123", "isbn:9780262033848"). arXiv's own DOI
// (10.48550/arXiv.<id>) also names the arXiv ID, and an ISBN-10 is written as
// its ISBN-13, so two records of one work share a key however each registry
// spells it. The ISBN of a chapter or a conference paper is its book's, which
// every other part of that book shares, so it does not identify the part.
//
// A record's keys are its own, which its own identifiers give, and those it
// only declares: another record's identifiers that research or a library
// recorded for it, and the DOI an arXiv submitter typed. A key both records
// own joins them; a key only one declares joins them only when the two agree
// on what they are (bin/lib/library.ts).

import { parseDisplayName, parsePubmedName, presentNames } from './author-normalize.js';
import {
  arxivFromDoi,
  arxivFromLink,
  bareArxivId,
  doiFromLink,
  isbn13,
  isbnsIn,
  normalizeDoi,
  normalizeIsbn,
  normalizePmcid,
  normalizePmid,
} from './doi.js';
import type { CslName, SourceCandidate } from './schemas/source-candidate.js';
import type { LibraryItem, Provenance } from './schemas/library.js';

interface IdFields {
  doi?: string | null | undefined;
  arxiv?: string | null | undefined;
  pmid?: string | null | undefined;
  pmcid?: string | null | undefined;
  isbn?: string | null | undefined;
  /** The work's CSL type, which says whether an ISBN is its own. */
  type?: string | null | undefined;
  /** The title of the container the work is in, which says the same for a work of no specific type. */
  container?: string | null | undefined;
}

// CSL types of a part of a book: a chapter, a conference paper, an entry of a
// reference work.
const PART_TYPES: ReadonlySet<string> = new Set([
  'chapter', 'paper-conference', 'entry', 'entry-dictionary', 'entry-encyclopedia',
]);

/** Whether a work of CSL type `type` is a part of a book. */
export function isPartOfBook(type: unknown): boolean {
  return typeof type === 'string' && PART_TYPES.has(type);
}

/**
 * Whether an ISBN a work of CSL type `type` gives is its container's, not its
 * own. Crossref gives every chapter of an edited volume or proceedings the
 * volume's ISBN, and a reference list prints it on an @incollection, @inbook
 * or @inproceedings entry. A review's ISBN is the reviewed book's.
 */
export function isbnNamesContainer(type: unknown): boolean {
  return isPartOfBook(type) || type === 'review' || type === 'review-book';
}

/**
 * Whether a work a registry typed `type` is a chapter although it does not say
 * so: Wiley, among others, files the chapters of a book as type `other`, and
 * with a container and an ISBN such a work is one of the book's chapters,
 * whose ISBN is the book's, not a document of its own. Only `other` is read
 * so: a work typed `proceedings`, `book-set` or `document`, or not typed at
 * all, may as well be a whole volume or report in a series, whose container
 * is the series and whose ISBN is its own.
 */
export function isOtherTypedChapter(type: string | undefined, hasContainer: boolean, hasIsbn: boolean): boolean {
  return type === 'other' && hasContainer && hasIsbn;
}

/**
 * Whether the ISBN of a work with these identifiers is its container's, not its
 * own. A part of a book says so by its type (isbnNamesContainer). So does a
 * work of no specific type (a CSL `document`, what an unknown registry type
 * becomes) that sits in a container and has a DOI of its own: it is one of the
 * container's parts, and every other part has the same ISBN. A work of a
 * specific type keeps its ISBN: Crossref files a whole book in a series under
 * the series as its container.
 */
function isbnIsContainers(w: IdFields): boolean {
  return isbnNamesContainer(w.type) || (w.type === 'document' && !!w.container && !!w.doi);
}

/** A record's keys: the ones its own identifiers give, then the ones recorded for it that they do not. */
export interface Keys {
  readonly own: readonly string[];
  readonly declared: readonly string[];
  /** `own`, then `declared`. */
  readonly all: string[];
}

/**
 * `own`, then the `recorded` keys of other records of the work, each once. A
 * part of a book is not known by a recorded ISBN, which is the book's.
 */
function withRecorded(own: readonly string[], recorded: readonly string[], w: IdFields): Keys {
  const skipIsbn = isbnIsContainers(w);
  const declared = [...new Set(recorded.filter((k) => !own.includes(k) && !(skipIsbn && k.startsWith('isbn:'))))];
  return { own, declared, all: [...own, ...declared] };
}

/** The identity keys of a work with these identifiers, most reliable first. */
export function identityKeys(ids: IdFields): string[] {
  const out: string[] = [];
  const add = (k: string | null): void => {
    if (k && !out.includes(k)) out.push(k);
  };
  const doi = ids.doi ? normalizeDoi(ids.doi) : null;
  add(doi && `doi:${doi}`);
  const arxiv = (ids.arxiv ? bareArxivId(ids.arxiv) : null) ?? (doi ? arxivFromDoi(doi) : null);
  add(arxiv && `arxiv:${arxiv}`);
  const pmid = ids.pmid ? normalizePmid(ids.pmid) : null;
  add(pmid && `pmid:${pmid}`);
  const pmcid = ids.pmcid ? normalizePmcid(ids.pmcid) : null;
  add(pmcid && `pmcid:${pmcid}`);
  if (!isbnIsContainers(ids)) {
    for (const raw of isbnsIn(ids.isbn ?? '')) {
      const isbn = normalizeIsbn(raw);
      add(isbn && `isbn:${isbn13(isbn)}`);
    }
  }
  return out;
}

/** The keys of a research candidate: its own, and those of records merged into it or typed for it. */
export function candidateKeys(c: SourceCandidate): Keys {
  const ids = { doi: c.doi, arxiv: c.arxiv, pmid: c.pmid, pmcid: c.pmcid, isbn: c.isbn, type: c.csl_type, container: c.container_title };
  return withRecorded(identityKeys(ids), c.also_known_as ?? [], ids);
}

/**
 * The keys of a library item: its own identifiers and those recorded for it. A
 * part of a book is not known by an ISBN an older pensmith recorded for it.
 */
export function itemKeys(item: LibraryItem): Keys {
  const ids = { doi: item.DOI, arxiv: item.custom.arxiv, pmid: item.PMID, pmcid: item.PMCID, isbn: item.ISBN, type: item.type, container: item['container-title'] };
  return withRecorded(identityKeys(ids), item.custom.identities, ids);
}

/** The identity keys of a research candidate: its own, then those of records merged into it. */
export function candidateIdentities(c: SourceCandidate): string[] {
  return candidateKeys(c).all;
}

/** The identity keys of a library item: its own, then those recorded for it. */
export function itemIdentities(item: LibraryItem): string[] {
  return itemKeys(item).all;
}

/**
 * Whether `item` prints a DOI that is none: its DOI field, or else the one a
 * doi.org link in its URL names, where normalizeDoi refuses it. Pass 1 reads
 * that as an identifier that is wrong (MIS-CITED), not one that is missing.
 * The URL is read as written, untrimmed: the bibliography keeps a leading
 * space or tab in `url`, citation-js percent-encodes it, and Pass 1 then sees
 * no doi.org link, so a padded link is an entry with no identifier (UNRESOLVED).
 */
export function printsInvalidDoi(item: LibraryItem): boolean {
  const typed = (item.DOI ?? '').trim() || doiFromLink(item.URL ?? '');
  return typed !== '' && normalizeDoi(typed) === null;
}

/** A family name reduced to what two spellings of it share: no case, marks, spaces or punctuation. */
const foldFamily = (t: string): string => t.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * What a name's family (or a corporate name) is known by. A particle beside
 * the family ("van der" with "Berg") gives two forms, with and without it:
 * another record writes the particle in the family ("van der Berg") or leaves it
 * out ("Berg"), and the name is the same author as either.
 */
function familiesOf(n: CslName): string[] {
  if (n.family === undefined) return [foldFamily(n.literal ?? '')];
  const particle = n['non-dropping-particle'];
  return [foldFamily(n.family), ...(particle ? [foldFamily(`${particle}${n.family}`)] : [])];
}

/** The families of `names`, each once. */
const familiesOfNames = (names: readonly CslName[]): string[] => [...new Set(names.flatMap(familiesOf).filter((f) => f !== ''))];

/** The people a candidate is credited to: its authors, or with none its editors. */
function creditedNames(c: SourceCandidate): CslName[] {
  const names = candidateNames(c);
  return names.length > 0 ? names : c.editors ?? [];
}

/** The families of a candidate's authors (or, with none, its editors), each once. */
export function candidateFamilies(c: SourceCandidate): string[] {
  return familiesOfNames(creditedNames(c));
}

/** Who a work's first author is, as far as two records of the work can agree on: what the family is known by, and the first letter of the given name when there is one. */
export interface FirstAuthor {
  families: string[];
  initial?: string;
}

/** The first author (or, with none, the first editor) of a candidate, or null when it lists no one. */
export function candidateFirstAuthor(c: SourceCandidate): FirstAuthor | null {
  const first = creditedNames(c)[0];
  if (!first) return null;
  const families = familiesOfNames([first]);
  if (families.length === 0) return null;
  const initial = foldFamily(first.given ?? '').charAt(0);
  return initial === '' ? { families } : { families, initial };
}

/** The families of a library item's authors (or, with none, its editors), each once. */
export function itemFamilies(item: LibraryItem): string[] {
  return familiesOfNames(item.author && item.author.length > 0 ? item.author : item.editor ?? []);
}

/**
 * A candidate's authors as CSL names: the adapter's structured names, or its
 * display strings read back. An edited volume has none: its display strings
 * are its editors'.
 */
function candidateNames(c: SourceCandidate): CslName[] {
  if (c.names && c.names.length > 0) return c.names;
  if (c.editors && c.editors.length > 0) return [];
  const parse = c.source === 'pubmed' ? parsePubmedName : parseDisplayName;
  return presentNames(c.authors.map(parse));
}

/** The CSL type of a candidate whose adapter did not give one. */
function defaultType(c: SourceCandidate): string {
  if (c.source === 'arxiv') return 'article';
  return c.isbn && !c.doi ? 'book' : 'article-journal';
}

/**
 * The library item for a research candidate, under `citekey`. Only the
 * candidate's own identifiers are printed; those of other records of the same
 * work (`also_known_as`) are kept only to find it again.
 */
export function itemFromCandidate(
  c: SourceCandidate,
  citekey: string,
  at: string,
  opts: { provenance?: readonly Provenance[] } = {},
): LibraryItem {
  const item: LibraryItem = {
    id: citekey,
    type: c.csl_type ?? defaultType(c),
    title: c.title,
    custom: {
      identities: candidateIdentities(c),
      retracted: c.retracted === true,
      provenance: [...(opts.provenance ?? [{ source: c.source, id: c.id, at }, ...(c.merged_from ?? []).map((m) => ({ ...m, at }))])],
      added_at: at,
    },
  };
  const names = candidateNames(c);
  if (names.length > 0) item.author = names;
  if (c.editors && c.editors.length > 0) item.editor = c.editors;
  if (typeof c.year === 'number') item.issued = { 'date-parts': [[c.year]] };
  const set = (k: 'container-title' | 'collection-title' | 'volume' | 'issue' | 'page' | 'publisher' | 'URL' | 'abstract', v: string | undefined): void => {
    if (v) item[k] = v;
  };
  set('container-title', c.container_title);
  set('collection-title', c.collection_title);
  set('volume', c.volume);
  set('issue', c.issue);
  set('page', c.page);
  set('publisher', c.publisher);
  set('URL', c.url);
  set('abstract', c.abstract);
  // The bibliography holds one spelling of each identifier.
  const doi = c.doi ? normalizeDoi(c.doi) : null;
  if (doi) item.DOI = doi;
  const isbn = c.isbn ? normalizeIsbn(c.isbn) : null;
  if (isbn) item.ISBN = isbn;
  const pmid = c.pmid ? normalizePmid(c.pmid) : null;
  if (pmid) item.PMID = pmid;
  const pmcid = c.pmcid ? normalizePmcid(c.pmcid) : null;
  if (pmcid) item.PMCID = pmcid;
  const arxiv = c.arxiv ? bareArxivId(c.arxiv) : null;
  if (arxiv) item.custom.arxiv = arxiv;
  if (c.retraction_details) item.custom.retraction_details = c.retraction_details;
  if (c.oa_pdf_url) item.custom.oa_pdf_url = c.oa_pdf_url;
  return item;
}

/**
 * The container title a parsed entry gives (citation-js gives the first of a
 * list), or undefined. It is not trimmed: a title of white space is a container
 * here, as it is for a library item's own `container-title` (itemKeys), so an
 * entry and the item made from it are known by the same keys. (firstString
 * reads it as none.)
 */
function containerOf(v: unknown): string | undefined {
  const first = Array.isArray(v) ? v[0] : v;
  return typeof first === 'string' && first !== '' ? first : undefined;
}

// CSL keys citation-js adds to a parsed entry that are not bibliographic.
const PARSE_ONLY_KEYS: ReadonlySet<string> = new Set(['_graph', 'id', 'citation-key', 'custom']);

// CSL variables that citation-js fills from BibTeX's list fields (publisher,
// institution, school and organization; address), and so reads as lists split
// at " and ". Each names one body or one place in CSL.
const LITERAL_LIST_VARIABLES: readonly string[] = ['publisher', 'publisher-place'];

/**
 * `csl` with each of its list-read literals made one text again. BibTeX's
 * `publisher = {Springer Science and Business Media LLC}` is read as two
 * publishers, "Springer Science" and "Business Media LLC", which the library
 * (and CSL) cannot hold as the name of a publisher. The parts citation-js read
 * are joined as they were split, which keeps the text it decoded ("\&" is "&",
 * "{\'E}cole" is "École"); the entry's own text, TeX and all, is kept as it was.
 */
export function joinLiteralLists(csl: Record<string, unknown>): Record<string, unknown> {
  const out = { ...csl };
  for (const k of LITERAL_LIST_VARIABLES) {
    const v = out[k];
    if (!Array.isArray(v) || !v.every((part) => typeof part === 'string')) continue;
    const joined = (v as string[]).map((part) => part.trim()).filter((part) => part !== '').join(' and ');
    if (joined === '') delete out[k];
    else out[k] = joined;
  }
  return out;
}

/**
 * The library item for a bibliography entry, under its own key: the CSL
 * variables citation-js read, the identifiers it drops (eprint, PMID) from the
 * raw fields, and the entry's text, which is written back exactly as it was.
 * A `note = {RETRACTED}` is the retraction flag, not a note.
 */
export function itemFromBibEntry(
  key: string,
  text: string,
  csl: Record<string, unknown> | undefined,
  fields: Record<string, string> | undefined,
  at: string,
  provenance: Provenance,
): LibraryItem {
  const item: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(joinLiteralLists(csl ?? {}))) {
    if (!PARSE_ONLY_KEYS.has(k) && v !== undefined && v !== null && v !== '') item[k] = v;
  }
  const f = fields ?? {};
  const retracted = item['note'] === 'RETRACTED';
  if (retracted) delete item['note'];
  const eprintType = (f['archiveprefix'] ?? f['eprinttype'] ?? '').trim().toLowerCase();
  const eprint = (f['eprint'] ?? '').trim();
  const url = typeof item['URL'] === 'string' ? (item['URL'] as string) : (f['url'] ?? '');
  const arxiv = bareArxivId(eprintType === 'arxiv' || eprintType === '' ? eprint : '')
    ?? bareArxivId(f['arxiv'] ?? f['arxivid'] ?? '')
    ?? bareArxivId(arxivFromLink(url));
  const pmid = normalizePmid(f['pmid'] ?? (eprintType === 'pubmed' ? eprint : ''));
  if (pmid && !item['PMID']) item['PMID'] = pmid;
  const doi = typeof item['DOI'] === 'string' ? (item['DOI'] as string) : (f['doi'] || doiFromLink(url));
  // The title as citation-js reads it, untrimmed.
  const titleRaw = item['title'];
  const title = typeof titleRaw === 'string' ? titleRaw : Array.isArray(titleRaw) ? String(titleRaw[0] ?? '') : '';
  const type = typeof item['type'] === 'string' && item['type'] ? (item['type'] as string) : 'document';
  return {
    ...item,
    id: key,
    type,
    title,
    custom: {
      ...(arxiv ? { arxiv } : {}),
      identities: identityKeys({
        doi,
        arxiv,
        pmid,
        pmcid: typeof item['PMCID'] === 'string' ? (item['PMCID'] as string) : undefined,
        isbn: typeof item['ISBN'] === 'string' ? (item['ISBN'] as string) : f['isbn'],
        type,
        container: containerOf(item['container-title']),
      }),
      retracted,
      bibtex: text,
      provenance: [provenance],
      added_at: at,
    },
  } as LibraryItem;
}

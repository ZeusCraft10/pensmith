// bin/lib/sources/crossref.ts — Crossref adapter.
//
// Endpoints:
//   search:    GET https://api.crossref.org/works?query=<encoded>&rows=<limit>
//   lookupDoi: GET https://api.crossref.org/works/<doi>
//
// Crossref's polite pool asks for a contact address. bin/lib/http.ts puts
// PENSMITH_CONTACT_EMAIL in the User-Agent; when it is set, requests here also
// carry it as `mailto`, the form Crossref documents. With no address configured
// nothing identifying is sent.
//
// Crossref registers most DOIs, but not all: arXiv, Zenodo and other DataCite
// DOIs, and mEDRA or JaLC ones, are a 404 here. So a 404 only says "not a
// Crossref DOI"; Pass 1 asks DataCite and doi.org before calling a DOI
// unregistered (bin/lib/verify/resolve.ts).
//
// Offline mode and test cassettes are handled inside http.ts, so this file only
// knows the live API.

import { withCitekey } from '../citekey.js';
import { displayName, nameFromParts, presentNames } from '../author-normalize.js';
import { arxivFromDoi, normalizeIsbn, otherDois } from '../doi.js';
import { isOtherTypedChapter, isPartOfBook } from '../library-item.js';
import type { SourceCandidate } from '../schemas/source-candidate.js';
import { lookupIsRetracted } from '../verify/retraction.js';
import { allStrings, askRegistry, askSearch, contactParam, cslDateYear, definedFields, firstString, isGone, recordFromCsl, registryText, RETRACTION_STATUS_FETCH, titleWithSubtitle, type Lookup } from './work-record.js';

const BASE = 'https://api.crossref.org';

interface CrossrefName {
  family?: string;
  given?: string;
  /** An organization author ("The ENCODE Project Consortium"). */
  name?: string;
}

export interface CrossrefItem {
  DOI?: string;
  type?: string;
  title?: string[] | string;
  subtitle?: string[];
  author?: CrossrefName[];
  /** An edited volume's editors; its record may name no authors. */
  editor?: CrossrefName[];
  issued?: { 'date-parts'?: number[][] };
  abstract?: string;
  'container-title'?: string[] | string;
  volume?: string;
  issue?: string;
  page?: string;
  publisher?: string;
  ISBN?: string[];
}

/** Crossref's work types as CSL types; an unlisted type is a generic document (but see isOtherTypedChapter). */
const CSL_TYPE: Readonly<Record<string, string>> = {
  'journal-article': 'article-journal',
  'book-chapter': 'chapter',
  'book-section': 'chapter',
  'book-part': 'chapter',
  book: 'book',
  monograph: 'book',
  'edited-book': 'book',
  'reference-book': 'book',
  'proceedings-article': 'paper-conference',
  'posted-content': 'article',
  report: 'report',
  dissertation: 'thesis',
  dataset: 'dataset',
  'reference-entry': 'entry',
  standard: 'standard',
};

/**
 * The texts of a field Crossref sends as a string or a list, as the entry holds
 * them (`registryText`), without the ones that are blank once decoded: a
 * container title of "&nbsp;" is no container title.
 */
const texts = (field: unknown): string[] => allStrings(field).map(registryText).filter((t) => t !== '');

/**
 * The work's container and the book series it is in. A part of a book (by its
 * CSL type `cslType`) with several container titles is in its volume, the
 * last, and the series is the first: for one in a book series, Crossref lists
 * the series, then the volume (["Lecture Notes in Computer Science",
 * "Medical Image Computing and Computer-Assisted Intervention – MICCAI 2015"]).
 * Any other work's container is its first title.
 */
function containers(titles: readonly string[], cslType: string): { container_title?: string; collection_title?: string } {
  if (isPartOfBook(cslType) && titles.length > 1) {
    return { container_title: titles[titles.length - 1]!, collection_title: titles[0]! };
  }
  return titles[0] ? { container_title: titles[0] } : {};
}

function parseYear(item: CrossrefItem): number | undefined {
  const y = cslDateYear(item.issued);
  return y !== undefined && y >= 1800 ? y : undefined;
}

/**
 * A Crossref work as a candidate, or null when it has no DOI, no title, or
 * neither authors nor editors. An edited volume's record names only its
 * editors; it is filed under them, as a bibliography lists it.
 */
export function candidateFromCrossref(item: CrossrefItem): SourceCandidate | null {
  const doi = typeof item.DOI === 'string' ? item.DOI : undefined;
  if (!doi) return null;
  const main = registryText(Array.isArray(item.title)
    ? (item.title[0] ?? '').toString()
    : String(item.title ?? ''));
  if (!main) return null;
  // Crossref keeps a subtitle in a field of its own; a work is cited by its
  // whole title, which is what Pass 1 compares the entry with.
  const title = titleWithSubtitle(main, texts(item.subtitle)[0]);

  // Crossref gives family and given names; an organization author has only a
  // name, kept whole so a consortium paper is not dropped.
  const people = (list: CrossrefName[] | undefined) => presentNames((list ?? []).map((a) => nameFromParts(a.family, a.given, a.name)));
  const names = people(item.author);
  const editors = names.length === 0 ? people(item.editor) : [];
  if (names.length === 0 && editors.length === 0) return null;
  const authors = (names.length > 0 ? names : editors).map(displayName);

  const year = parseYear(item);
  const publisher = texts(item.publisher)[0];
  const containerTitles = texts(item['container-title']);
  const isbn = (item.ISBN ?? []).map((i) => normalizeIsbn(i)).find((i): i is string => i !== null);
  const arxiv = arxivFromDoi(doi);
  const cslType = isOtherTypedChapter(item.type, containerTitles.length > 0, isbn !== undefined)
    ? 'chapter'
    : CSL_TYPE[item.type ?? ''] ?? 'document';

  return withCitekey({
    source: 'crossref',
    id: doi,
    doi,
    title,
    authors,
    names,
    ...(editors.length > 0 ? { editors } : {}),
    year,
    abstract: item.abstract,
    ...(arxiv ? { arxiv } : {}),
    ...(isbn ? { isbn } : {}),
    csl_type: cslType,
    ...containers(containerTitles, cslType),
    ...definedFields({
      volume: firstString(item.volume),
      issue: firstString(item.issue),
      page: firstString(item.page),
      publisher,
    }),
    retracted: false,
    last_verified: new Date().toISOString(),
    raw: item,
  });
}


export async function search(
  query: string,
  opts: { limit?: number } = {},
): Promise<SourceCandidate[]> {
  const limit = opts.limit ?? 20;
  const url = `${BASE}/works?query=${encodeURIComponent(query)}&rows=${limit}${contactParam('mailto', '&')}`;
  return askSearch('Crossref', url, { source: 'crossref' }, (res) => {
    const items = (JSON.parse(res.body) as { message?: { items?: CrossrefItem[] } } | null)?.message?.items;
    return Array.isArray(items) ? items.map(candidateFromCrossref).filter((c): c is SourceCandidate => c !== null) : null;
  });
}

/**
 * The DOIs of the published version of a preprint, from its record's
 * `relation.is-preprint-of`, normalized, each once. A preprint server's
 * record (bioRxiv, medRxiv, SSRN) names the article there, and a retraction is
 * filed against the article, so Pass 1 asks about it too. No other relation
 * is read: a work's own preprint, a review or a translation is not the work
 * as published.
 */
function publishedDois(msg: Record<string, unknown>): string[] {
  const relation = msg['relation'];
  const named: unknown = relation !== null && typeof relation === 'object' ? (relation as Record<string, unknown>)['is-preprint-of'] : null;
  const ids = (Array.isArray(named) ? named : []).map((r: unknown) => {
    const link = r !== null && typeof r === 'object' ? (r as Record<string, unknown>) : {};
    return link['id-type'] === 'doi' ? link['id'] : null;
  });
  return otherDois(ids, typeof msg['DOI'] === 'string' ? msg['DOI'] : null);
}

/**
 * Ask Crossref for `doi`. A 404 is `not_found` (Crossref does not hold it);
 * any other status, a thrown transport error, or a body that does not parse is
 * `unavailable`, because none of them says anything about the DOI.
 *
 * The record's `updated-by` lists the work's retraction notices, so Pass 1
 * reads its retraction status from this answer, and it is cached for a day. In
 * the check before an export (withFreshRetractionStatus) an earlier run's
 * answer that listed a retraction is kept when Crossref gives none now:
 * DataCite or doi.org may answer for the DOI without the notice.
 */
export async function lookupDoi(doi: string): Promise<Lookup> {
  const url = `${BASE}/works/${encodeURIComponent(doi)}${contactParam('mailto', '?')}`;
  return askRegistry('Crossref', url, { source: 'crossref', ...RETRACTION_STATUS_FETCH }, (res) => {
    if (isGone(res.status)) return { kind: 'not_found', registry: 'Crossref', authoritative: true };
    if (res.status !== 200) return null;
    const msg = (JSON.parse(res.body) as { message?: Record<string, unknown> } | null)?.message;
    const record = msg ? recordFromCsl('Crossref', msg) : null;
    const published = record && msg ? publishedDois(msg) : [];
    if (record && published.length > 0) record.relatedDois = published;
    return record ? { kind: 'found', registry: 'Crossref', record } : null;
  }, lookupIsRetracted);
}

/**
 * The Crossref work for `doi` as a research candidate, or null when Crossref
 * has none or could not be asked. `pensmith add` asks Crossref, DataCite and
 * doi.org through Pass 1's resolver instead (bin/lib/source-hydrate.ts).
 */
export async function fetchById(doi: string): Promise<SourceCandidate | null> {
  const r = await lookupDoi(doi);
  return r.kind === 'found' ? candidateFromCrossref(r.record.raw as CrossrefItem) : null;
}

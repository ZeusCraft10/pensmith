// bin/lib/sources/record-candidate.ts — the source to add for a work a DOI
// registry returned.
//
// `pensmith add <doi>` looks a DOI up as Pass 1 does (Crossref, then DataCite,
// then doi.org content negotiation: bin/lib/verify/resolve.ts), and an arXiv
// ID from arXiv the same way, so a work add takes is one verify can check.
// This turns the record the registry answered with into the library's
// candidate shape, from the registry's own fields: a Crossref message as
// research reads it, a DataCite record, the CSL-JSON an agency serves through
// doi.org, or arXiv's feed entry. A work with no authors is filed under its
// editors (an edited volume); one with neither, or with no title, gives null.

import { withCitekey } from '../citekey.js';
import { displayName, nameFromParts, presentNames } from '../author-normalize.js';
import { arxivFromDoi, normalizeIsbn } from '../doi.js';
import type { CslName, SourceCandidate } from '../schemas/source-candidate.js';
import { candidateFromArxiv, type ArxivEntry } from './arxiv.js';
import { candidateFromCrossref, type CrossrefItem } from './crossref.js';
import type { DataciteAttributes } from './datacite.js';
import { allStrings, definedFields, firstString, str, wholeTitle, type WorkName, type WorkRecord } from './work-record.js';

/** A CSL-JSON name as an agency gives it, with the CSL fields that are text. */
function cslNameOf(n: unknown): CslName | null {
  if (!n || typeof n !== 'object') return null;
  const c = n as Record<string, unknown>;
  const name = nameFromParts(c['family'], c['given'], str(c['literal']) || str(c['name']));
  if (!name || name.literal) return name;
  for (const k of ['suffix', 'non-dropping-particle', 'dropping-particle'] as const) {
    const v = str(c[k]);
    if (v) name[k] = v;
  }
  return name;
}

/** A text field's trimmed value, or undefined when it has none. */
const text = (v: unknown): string | undefined => str(v) || undefined;

/** A registry's name as a CSL name (DataCite gives no particles). */
function cslNameFromWork(n: WorkName): CslName | null {
  if (n.literal) return { literal: n.literal };
  if (n.family) return nameFromParts(n.family, n.given ?? '');
  return n.text ? nameFromParts(undefined, n.text) : null;
}

/**
 * The CSL type of a work an agency typed `type`. One typed `other` that sits in
 * a container and carries an ISBN is a chapter of that book, whose ISBN is the
 * book's, as for a Crossref record. A work typed `document` or not typed at all
 * stays as the agency left it: it may as well be a whole report in a series,
 * whose container is the series and whose ISBN is its own.
 */
function cslTypeOf(type: string | undefined, inBook: boolean): string {
  return type === 'other' && inBook ? 'chapter' : type || 'document';
}

/**
 * The candidate for a work `record` describes, as `source`: authors (or, for
 * an edited volume, its editors), title, year, type and container.
 */
function candidateOf(
  source: 'datacite' | 'doi.org',
  record: WorkRecord,
  authors: CslName[],
  editors: CslName[],
  extra: { type?: string | undefined; publisher?: string | undefined; isbn?: string | undefined; abstract?: string | undefined },
): SourceCandidate | null {
  const doi = record.doi;
  const title = wholeTitle(record).trim();
  const filedUnder = authors.length > 0 ? authors : editors;
  if (!doi || !title || filedUnder.length === 0) return null;
  const year = record.years.find((y) => y >= 1800);
  const shown = filedUnder.map(displayName);
  const arxiv = arxivFromDoi(doi);
  const isbn = extra.isbn ? normalizeIsbn(extra.isbn) : null;
  return withCitekey({
    source,
    id: doi,
    doi,
    title,
    authors: shown,
    names: authors,
    ...(authors.length === 0 ? { editors } : {}),
    ...(year !== undefined ? { year } : {}),
    ...definedFields({ arxiv, isbn, abstract: extra.abstract }),
    csl_type: cslTypeOf(extra.type, record.venues[0] !== undefined && isbn !== null),
    ...definedFields({ container_title: record.venues[0], publisher: extra.publisher }),
    retracted: false,
    last_verified: new Date().toISOString(),
    raw: record.raw,
  });
}

/**
 * The source to add for the work a DOI registry's `record` describes, or null
 * when the record has no title, or neither authors nor editors.
 */
export function candidateFromRecord(record: WorkRecord): SourceCandidate | null {
  if (record.registry === 'Crossref') return candidateFromCrossref(record.raw as CrossrefItem);
  if (record.registry === 'arXiv') return candidateFromArxiv(record.raw as ArxivEntry);
  if (record.registry === 'DataCite') {
    const a: DataciteAttributes = (record.raw as { attributes?: DataciteAttributes } | null)?.attributes ?? {};
    const publisher = typeof a.publisher === 'string' ? a.publisher : a.publisher?.name;
    // DataCite records carry no editors (datacite.ts reads creators only).
    return candidateOf('datacite', record, presentNames(record.authors.map(cslNameFromWork)), [], {
      type: text(a.types?.citeproc),
      publisher: text(publisher),
    });
  }
  if (record.registry === 'doi.org') {
    const item = (record.raw ?? {}) as Record<string, unknown>;
    const names = (k: string): CslName[] => presentNames(Array.isArray(item[k]) ? (item[k] as unknown[]).map(cslNameOf) : []);
    return candidateOf('doi.org', record, names('author'), names('editor'), {
      type: text(item['type']),
      publisher: text(item['publisher']),
      isbn: allStrings(item['ISBN'])[0],
      abstract: firstString(item['abstract']),
    });
  }
  return null;
}

// bin/lib/sources/record-candidate.ts — the source to add for a work a DOI
// registry returned.
//
// `pensmith add <doi>` looks a DOI up as Pass 1 does (Crossref, then DataCite,
// then doi.org content negotiation: bin/lib/verify/resolve.ts), so a DOI add
// takes is one verify can check. This turns the record the registry answered
// with into the library's candidate shape, from the registry's own fields:
// a Crossref message as research reads it, a DataCite record, or the CSL-JSON
// an agency serves through doi.org. A work with no authors is filed under its
// editors (an edited volume); one with neither, or with no title, gives null.

import { generateCitekey } from '../citekey.js';
import { displayName, nameFromParts, presentNames } from '../author-normalize.js';
import { arxivFromDoi, normalizeIsbn } from '../doi.js';
import type { CslName, SourceCandidate } from '../schemas/source-candidate.js';
import { candidateFromCrossref, type CrossrefItem } from './crossref.js';
import { allStrings, firstString, str, wholeTitle, type WorkName, type WorkRecord } from './work-record.js';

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

/** A registry's name as a CSL name (DataCite gives no particles). */
function cslNameFromWork(n: WorkName): CslName | null {
  if (n.literal) return { literal: n.literal };
  if (n.family) return nameFromParts(n.family, n.given ?? '');
  return n.text ? nameFromParts(undefined, n.text) : null;
}

/** The fields of a DataCite record a candidate keeps that WorkRecord leaves out. */
interface DataciteExtras {
  publisher?: string | { name?: string };
  types?: { citeproc?: string };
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
  extra: { type?: string; publisher?: string; isbn?: string; abstract?: string },
): SourceCandidate | null {
  const doi = record.doi;
  const title = wholeTitle(record).trim();
  const filedUnder = authors.length > 0 ? authors : editors;
  if (!doi || !title || filedUnder.length === 0) return null;
  const year = record.years.find((y) => y >= 1800);
  const shown = filedUnder.map(displayName);
  const arxiv = arxivFromDoi(doi);
  const isbn = extra.isbn ? normalizeIsbn(extra.isbn) : null;
  return {
    source,
    id: doi,
    doi,
    title,
    authors: shown,
    names: authors,
    ...(authors.length === 0 ? { editors } : {}),
    ...(year !== undefined ? { year } : {}),
    ...(arxiv ? { arxiv } : {}),
    ...(isbn ? { isbn } : {}),
    ...(extra.abstract ? { abstract: extra.abstract } : {}),
    csl_type: extra.type || 'document',
    ...(record.venues[0] ? { container_title: record.venues[0] } : {}),
    ...(extra.publisher ? { publisher: extra.publisher } : {}),
    retracted: false,
    last_verified: new Date().toISOString(),
    citekey: generateCitekey({ authors: shown, year }),
    raw: record.raw,
  };
}

/**
 * The source to add for the work a DOI registry's `record` describes, or null
 * when the record has no title, or neither authors nor editors.
 */
export function candidateFromRecord(record: WorkRecord): SourceCandidate | null {
  if (record.registry === 'Crossref') return candidateFromCrossref(record.raw as CrossrefItem);
  if (record.registry === 'DataCite') {
    const a = ((record.raw as { attributes?: DataciteExtras } | null)?.attributes ?? {}) as DataciteExtras;
    const publisher = typeof a.publisher === 'string' ? a.publisher : a.publisher?.name;
    return candidateOf('datacite', record,
      presentNames(record.authors.map(cslNameFromWork)), presentNames((record.editors ?? []).map(cslNameFromWork)),
      { type: str(a.types?.citeproc), publisher: str(publisher) });
  }
  if (record.registry === 'doi.org') {
    const item = (record.raw ?? {}) as Record<string, unknown>;
    const names = (k: string): CslName[] => presentNames(Array.isArray(item[k]) ? (item[k] as unknown[]).map(cslNameOf) : []);
    return candidateOf('doi.org', record, names('author'), names('editor'), {
      type: str(item['type']),
      publisher: str(item['publisher']),
      isbn: allStrings(item['ISBN'])[0] ?? '',
      abstract: firstString(item['abstract']) ?? '',
    });
  }
  return null;
}

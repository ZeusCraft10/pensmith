// bin/lib/sources/registry-fields.ts — a work with the DOI registry's own record
// of it.
//
// Pass 1 checks an entry that prints a DOI against the record the DOI's
// registry (Crossref, DataCite or doi.org) holds. A record of the same work
// from PubMed or OpenAlex can differ from it in ways that are no mistake of the
// entry's, and are one of Pass 1's: a journal OpenAlex spells in full where
// Crossref has "ILR Review", a title PubMed ends with "[Formula: see text].",
// an English translation in brackets. The library stores the registry's text
// for the fields Pass 1 compares, and keeps what only the other record has: its
// identifiers, its abstract, its open-access link, its retraction flag and where
// it was found.
//
// PURE module: no I/O, so the library can use it without reaching a registry.

import { sameDoi } from '../doi.js';
import type { SourceCandidate } from '../schemas/source-candidate.js';

/** The sources whose record of a work is the one its DOI's registry holds. */
const REGISTRY_SOURCES: ReadonlySet<string> = new Set(['crossref', 'datacite', 'doi.org']);

/** Whether `source` names a DOI registry. */
export const isRegistrySource = (source: string): boolean => REGISTRY_SOURCES.has(source);

/** Whether `c` is the record a DOI registry holds of its work. */
export const isRegistryRecord = (c: SourceCandidate): boolean => isRegistrySource(c.source);

/** Whether `a` and `b` print the same DOI. */
export const printSameDoi = (a: SourceCandidate, b: SourceCandidate): boolean => sameDoi(a.doi, b.doi);

/**
 * Whether `m`, a record a work was merged from, is the record a DOI registry
 * holds of the work whose DOI is `doi`. A registry's record is known by its
 * DOI, which is its `id`: the group a work was merged from names its members
 * by source and id alone. (A candidate still in hand is matched by the DOI it
 * prints instead, with printSameDoi.)
 */
export const holdsRegistryRecord = (doi: string | null | undefined, m: { source: string; id: string }): boolean =>
  isRegistrySource(m.source) && sameDoi(m.id, doi);

/**
 * `work` with the bibliographic fields of `record`, the registry's record of
 * the same work, and every other field as it was. The people (authors, their
 * CSL names and editors), the type and the container are the registry's as a
 * set, since each describes the others: a type with another's container is a
 * work that is neither. The year, volume, issue, pages and publisher are the
 * registry's where it has them, and the work's own where it has none, since
 * Pass 1 reads no more than the year and a reference list prints the rest.
 */
export function withRegistryFields(work: SourceCandidate, record: SourceCandidate): SourceCandidate {
  const out: SourceCandidate = { ...work, title: record.title, authors: record.authors };
  // As a set: a field the registry does not give is removed, not kept from the work.
  const take = <K extends 'names' | 'editors' | 'csl_type' | 'container_title' | 'collection_title'>(k: K): void => {
    if (record[k] === undefined) delete out[k];
    else out[k] = record[k];
  };
  take('names');
  take('editors');
  take('csl_type');
  take('collection_title');
  take('container_title');
  if (record.year !== undefined) out.year = record.year;
  for (const k of ['volume', 'issue', 'page', 'publisher'] as const) {
    if (record[k] !== undefined) out[k] = record[k];
  }
  return out;
}

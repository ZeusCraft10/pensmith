// bin/lib/verify/resolve.ts — find the work a bibliography entry names, by its identifiers.
//
// Pass 1 used to ask Crossref alone and read every non-200 as "fabricated",
// so arXiv and Zenodo DOIs, books, PubMed-only articles and every citation
// checked during a Crossref rate limit were accused of being invented. Now each
// identifier goes to the registries that can answer for it:
//
//   DOI    Crossref, then DataCite, then doi.org content negotiation (which
//          covers mEDRA, JaLC and the other agencies);
//   arXiv  the arXiv API;
//   PMID   PubMed E-utilities (esummary);
//   ISBN   Open Library.
//
// and the answers combine as:
//   - any registry returns the work      → found (the metadata is then compared);
//   - the identifier is registered, but its registration agency offers no
//     metadata pensmith can read → no_metadata (UNRESOLVED: blocking, and
//     asking again gives the same answer; doi.org names the agency, so a
//     registry that did not answer could not have held it either);
//   - every registry says "no such work" → not_found (FABRICATED);
//   - otherwise, some registry gave no answer (timeout, 429, 5xx) → unavailable
//     (UNRESOLVED: blocking, and worth retrying).

import { arxivFromLink, arxivIdsIn, doiFromLink, isbnsIn, looksLikeIsbn, normalizeArxiv, normalizeDoi, normalizeIsbn, normalizePmid } from '../doi.js';
import { lookupDoi as crossrefLookup } from '../sources/crossref.js';
import { lookupDoi as dataciteLookup } from '../sources/datacite.js';
import { lookupDoi as doiOrgLookup } from '../sources/doi-content.js';
import { lookupArxiv } from '../sources/arxiv.js';
import { lookupPmid } from '../sources/pubmed.js';
import { lookupIsbn } from '../sources/openlibrary.js';
import { str, type Lookup, type RegistryName, type WorkRecord } from '../sources/work-record.js';
import { isbnNamesContainer } from '../library-item.js';
import { andList } from './verdict-rows.js';

export type WorkIdKind = 'doi' | 'arxiv' | 'pmid' | 'isbn';

export interface WorkId {
  kind: WorkIdKind;
  /** As the bibliography wrote it. */
  raw: string;
  /** The form registries are asked for; null when `raw` is not a valid identifier of its kind. */
  value: string | null;
  /** How a verdict names it: "DOI 10.1038/x", "arXiv:1706.03762". */
  shown: string;
  /**
   * The fields of the entry that print the ID as text, set only for an arXiv
   * ID read from `journal`, `note` or `howpublished` and not from a field
   * made for it, so a verdict can say which field to correct.
   */
  printedIn?: string[];
}

export type IdResolution =
  | { kind: 'found'; record: WorkRecord }
  | {
      kind: 'not_found';
      /** The registries that answered "no such work". */
      registries: RegistryName[];
      /** False when a registry's silence does not show the work is not real (Open Library). */
      authoritative: boolean;
      /** Set when the identifier itself is malformed, so no registry was asked. */
      invalid?: string;
    }
  | {
      kind: 'no_metadata';
      /** The registry that says the identifier is registered. */
      registry: RegistryName;
      /** Why it gives nothing to compare, as what follows "the DOI is registered, but". */
      detail: string;
      /** Registries that did answer, with "no such work". */
      registries: RegistryName[];
    }
  | {
      kind: 'unavailable';
      failures: Array<{ registry: RegistryName; detail: string }>;
      /** Registries that did answer, with "no such work". */
      registries: RegistryName[];
    };

/**
 * The arXiv ID registries are asked for: normalizeArxiv's form without its
 * `arxiv:` prefix. A bibliography may write "arXiv: 2103.00020"; the space is
 * dropped here, so normalizeArxiv itself stays strict.
 */
function arxivQueryId(raw: string): string | null {
  const n = normalizeArxiv(raw.replace(/^arxiv:\s*/i, 'arXiv:'));
  return n === null ? null : n.replace(/^arxiv:/, '');
}

/** The arXiv `WorkId` for `raw`, as the entry typed it; `printedIn` names the text fields it was read from, when it was. */
function arxivWorkId(raw: string, printedIn?: string[]): WorkId {
  const value = arxivQueryId(raw);
  return { kind: 'arxiv', raw, value, shown: `arXiv:${value ?? raw}`, ...(printedIn ? { printedIn } : {}) };
}

/**
 * The ISBN an entry for a part of a book gives (an @incollection, @inbook or
 * @inproceedings chapter or paper): its book's, which names the volume and not
 * this work. Null for any other entry, or one with no ISBN.
 */
export function containerIsbn(csl: Record<string, unknown>, fields: Record<string, string> = {}): string | null {
  if (!isbnNamesContainer(csl['type'])) return null;
  return isbnsIn(isbnField(csl, fields))[0] ?? null;
}

/** An entry's ISBN field: citation-js's reading, else the raw BibTeX field. */
function isbnField(csl: Record<string, unknown>, fields: Record<string, string>): string {
  return str(csl['ISBN']) || str(fields['isbn']);
}

// The fields in which an entry may print its arXiv ID as text. Google
// Scholar's BibTeX puts it in `journal` ("arXiv preprint arXiv:1412.6980") and
// has no `eprint`; other tools use `note` or `howpublished`.
const ARXIV_TEXT_FIELDS = ['journal', 'note', 'howpublished'] as const;

/**
 * The arXiv ID an entry's `journal`, `note` and `howpublished` fields print,
 * and the fields that print it, or null unless they name exactly one ID. A
 * field that prints two ("arXiv:A and arXiv:B"), or fields that print
 * different IDs, do not say which work is the entry's: nothing is looked up
 * then, rather than the wrong work.
 */
function arxivPrintedInText(fields: Record<string, string>): { id: string; fields: string[] } | null {
  const printedBy = new Map<string, string[]>();
  for (const name of ARXIV_TEXT_FIELDS) {
    for (const id of arxivIdsIn(str(fields[name]))) printedBy.set(id, [...(printedBy.get(id) ?? []), name]);
  }
  const [only] = [...printedBy];
  return printedBy.size === 1 && only ? { id: only[0], fields: only[1] } : null;
}

/**
 * The identifiers of a bibliography entry, most reliable first: DOI, arXiv ID,
 * PMID, ISBN. `csl` is the entry as citation-js reads it; `fields` holds its
 * raw BibTeX fields, because citation-js drops `eprint` and `pmid`. A
 * chapter's ISBN is not among them (containerIsbn): Open Library's record of
 * the book is not one to compare the chapter with. An entry that has none of
 * these but prints one arXiv ID in its `journal`, `note` or `howpublished`
 * (Google Scholar's arXiv entries) is looked up by that ID.
 */
export function workIdentifiers(csl: Record<string, unknown>, fields: Record<string, string> = {}): WorkId[] {
  const ids: WorkId[] = [];

  const url = str(csl['URL']) || str(fields['url']);
  // An entry may give its DOI only as a doi.org link, which the reference list prints.
  const doi = str(csl['DOI']) || str(fields['doi']) || doiFromLink(url);
  if (doi) ids.push({ kind: 'doi', raw: doi, value: normalizeDoi(doi), shown: `DOI ${doi}` });

  const eprintType = (fields['archiveprefix'] ?? fields['eprinttype'] ?? '').trim().toLowerCase();
  const eprint = str(fields['eprint']);
  const arxivRaw = [
    eprintType === 'arxiv' ? eprint : '',
    str(fields['arxiv']),
    str(fields['arxivid']),
    eprintType === '' && arxivQueryId(eprint) !== null ? eprint : '',
    arxivFromLink(url),
  ].find((s) => s !== '');
  if (arxivRaw) ids.push(arxivWorkId(arxivRaw));

  const pmidRaw = str(fields['pmid']) || (eprintType === 'pubmed' ? eprint : '');
  if (pmidRaw) {
    const value = normalizePmid(pmidRaw);
    ids.push({ kind: 'pmid', raw: pmidRaw, value, shown: `PMID ${value ?? pmidRaw}` });
  }

  // The first valid ISBN of those the field lists, else the first that has
  // an ISBN's shape (a check-digit typo is then reported as one).
  const isbnRaw = isbnNamesContainer(csl['type']) ? [] : isbnsIn(isbnField(csl, fields));
  const isbn = isbnRaw.find((s) => normalizeIsbn(s) !== null) ?? isbnRaw.find(looksLikeIsbn) ?? isbnRaw[0];
  if (isbn) ids.push({ kind: 'isbn', raw: isbn, value: normalizeIsbn(isbn), shown: `ISBN ${isbn}` });

  // The last resort: an entry with no identifier of its own that a registry can
  // be asked about, whose text says which preprint it is. One that has any
  // other keeps it first and is looked up by it alone, so what its note says in
  // passing neither replaces the registry it is checked with nor moves the
  // work an acknowledgement binds.
  if (ids.length === 0) {
    const printed = arxivPrintedInText(fields);
    if (printed) ids.push(arxivWorkId(printed.id, printed.fields));
  }

  return ids;
}

const LOOKUPS: Readonly<Record<WorkIdKind, ReadonlyArray<(v: string) => Promise<Lookup>>>> = {
  doi: [crossrefLookup, dataciteLookup, doiOrgLookup],
  arxiv: [lookupArxiv],
  pmid: [lookupPmid],
  isbn: [lookupIsbn],
};

const INVALID: Readonly<Record<WorkIdKind, string>> = {
  doi: 'is not a valid DOI',
  arxiv: 'is not a valid arXiv ID',
  pmid: 'is not a valid PubMed ID',
  isbn: 'is not a valid ISBN',
};

/** Ask each registry that can answer for `id`, in turn, until one finds the work. */
export async function resolveId(id: WorkId): Promise<IdResolution> {
  if (id.value === null) {
    // An ISBN of the right length whose check digit fails is a typo; say so.
    const why = id.kind === 'isbn' && looksLikeIsbn(id.raw) ? `${INVALID.isbn} (its check digit is wrong)` : INVALID[id.kind];
    return { kind: 'not_found', registries: [], authoritative: true, invalid: `${id.raw} ${why}` };
  }
  const failures: Array<{ registry: RegistryName; detail: string }> = [];
  const said: RegistryName[] = [];
  let authoritative = true;
  let registered: { registry: RegistryName; detail: string } | null = null;
  for (const lookup of LOOKUPS[id.kind]) {
    const r = await lookup(id.value);
    if (r.kind === 'found') return { kind: 'found', record: r.record };
    if (r.kind === 'unavailable') failures.push({ registry: r.registry, detail: r.detail });
    else if (r.kind === 'no_metadata') registered ??= { registry: r.registry, detail: r.detail };
    else {
      said.push(r.registry);
      authoritative &&= r.authoritative;
    }
  }
  if (registered) return { kind: 'no_metadata', ...registered, registries: said };
  return failures.length > 0
    ? { kind: 'unavailable', failures, registries: said }
    : { kind: 'not_found', registries: said, authoritative };
}

/** "Crossref, DataCite and doi.org". */
export function registryList(names: readonly string[]): string {
  return andList(names);
}

/** The registries that gave no answer, each with why: "Crossref: HTTP 503; DataCite: timeout". */
export function failureList(failures: ReadonlyArray<{ registry: string; detail: string }>): string {
  return failures.map((f) => `${f.registry}: ${f.detail}`).join('; ');
}

/** What to cite instead of a DOI registered with an agency that gives no metadata to compare. */
export const LISTED_EDITION_ADVICE = 'cite an edition or version of the work that Crossref or DataCite lists';

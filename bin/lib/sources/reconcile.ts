// bin/lib/sources/reconcile.ts — research stores the record a work's DOI names.
//
// A PubMed or OpenAlex record of a work can differ from the one its DOI's
// registry (Crossref, DataCite, doi.org) holds, and Pass 1 compares an entry
// with the registry's. The library therefore stores the registry's own fields
// for a work that has a DOI (registry-fields.ts), which costs one request for
// each such work no registry record came with. The request is the one add and
// verify make (resolveId), so a registry answers it from the same cache.
//
//   found                  the registry's title, people, year and container
//                          replace the source's, when they name the same work;
//   not registered, or     the DOI is not printed (verify would block the entry),
//   registered with no     and is kept only to find the work again, when the
//   metadata to read       work has a PubMed ID, arXiv ID or ISBN of its own to
//                          be checked by; a work with none is left out;
//   no answer              the work is kept as its source gave it, and verify
//                          checks it later.

import { arxivFromDoi, normalizeDoi, sameDoi } from '../doi.js';
import { namesOneWork } from '../library.js';
import type { SourceCandidate } from '../schemas/source-candidate.js';
import { resolveId, registryList, failureList } from '../verify/resolve.js';
import { candidateFromRecord } from './record-candidate.js';
import { crossCheckRetractions } from './retraction-cross-check.js';
import { isRegistryRecord, isRegistrySource, withRegistryFields } from './registry-fields.js';

/** One work after the registry was asked: the work to keep, or none, and what to tell the user. */
export interface Reconciled {
  /** The work as it is kept, or null when it is left out. */
  work: SourceCandidate | null;
  /** A sentence for a WARN, when there is something to say. */
  warning?: string;
}

/** How many registry requests are open at once; the transport rate-limits each registry itself. */
const IN_FLIGHT = 4;

/** `doi` as a warning prints it: normalized, with no control character. */
const shown = (doi: string): string => (normalizeDoi(doi) ?? 'a malformed DOI').replace(/[\u0000-\u001f\u007f-\u009f]/g, '');

/**
 * Whether the registry's record for a work's DOI came with the group the work
 * was merged from, so nothing needs asking.
 */
function hasRegistryRecord(work: SourceCandidate): boolean {
  return isRegistryRecord(work) || (work.merged_from ?? []).some((m) => isRegistrySource(m.source) && sameDoi(m.id, work.doi));
}

/** Whether the work has an identifier besides its DOI that verify can look up. */
function hasOtherIdentifier(work: SourceCandidate): boolean {
  const arxiv = work.arxiv && work.arxiv !== (work.doi ? arxivFromDoi(work.doi) : null);
  return Boolean(work.pmid || arxiv || work.isbn);
}

/** `work` with its DOI kept only to find it again. */
function withDoiOnlyKnown(work: SourceCandidate): SourceCandidate {
  const { doi, ...rest } = work;
  const known = normalizeDoi(doi ?? '');
  return { ...rest, also_known_as: [...new Set([...(work.also_known_as ?? []), ...(known ? [`doi:${known}`] : [])])] } as SourceCandidate;
}

async function reconcileOne(work: SourceCandidate): Promise<Reconciled> {
  if (!work.doi || hasRegistryRecord(work)) return { work };
  const doi = work.doi;
  const value = normalizeDoi(doi);
  const answer = await resolveId({ kind: 'doi', raw: doi, value, shown: `DOI ${shown(doi)}` });
  switch (answer.kind) {
    case 'found': {
      const record = candidateFromRecord(answer.record);
      if (record === null) return { work };
      if (!namesOneWork(work, record)) {
        return {
          work,
          warning: `DOI ${shown(doi)} (${work.source}'s record) is registered for another work than the one ${work.source} describes ` +
            `(its title and authors differ), so the registry's record was not used; the work is kept as ${work.source} gave it, and verify will check it.`,
        };
      }
      // The registry's record is read for a retraction too, as every record research
      // holds is: OpenAlex and PubMed lag, and a notice only Crossref lists is a retraction.
      crossCheckRetractions([record]);
      const reconciled = withRegistryFields(work, record);
      if (record.retracted) {
        reconciled.retracted = true;
        reconciled.retraction_details ??= record.retraction_details;
      }
      return { work: reconciled };
    }
    case 'unavailable':
      return {
        work,
        warning: `DOI ${shown(doi)} was not checked against its registry (${failureList(answer.failures)}); ` +
          `the work is kept as ${work.source} gave it, and verify will check it.`,
      };
    case 'not_found':
    case 'no_metadata': {
      const why = answer.kind === 'not_found'
        ? `${answer.registries.length > 0 ? `${registryList(answer.registries)} ${answer.registries.length > 1 ? 'have' : 'has'} no record of it` : 'no registry holds it'}`
        : `it is registered, but its agency offers no metadata pensmith can read`;
      if (hasOtherIdentifier(work)) {
        return {
          work: withDoiOnlyKnown(work),
          warning: `DOI ${shown(doi)} is not printed for a work ${work.source} found: ${why}. ` +
            `The work is kept under its ${work.pmid ? 'PubMed ID' : work.arxiv ? 'arXiv ID' : 'ISBN'}, and adding that DOI later finds it.`,
        };
      }
      return {
        work: null,
        warning: `a work ${work.source} found was left out: its only identifier is DOI ${shown(doi)}, and ${why}, so nothing could verify it.`,
      };
    }
  }
}

/**
 * `works` as the library should store them (see the top of this file), in
 * order. A work with no DOI, and one that came with its registry's record, is
 * not asked about.
 */
export async function reconcileWithRegistry(works: readonly SourceCandidate[]): Promise<Reconciled[]> {
  const out: Reconciled[] = new Array<Reconciled>(works.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let i = next++; i < works.length; i = next++) out[i] = await reconcileOne(works[i]!);
  };
  await Promise.all(Array.from({ length: Math.min(IN_FLIGHT, works.length) }, worker));
  return out;
}

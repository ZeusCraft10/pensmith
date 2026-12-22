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
//                          replace the source's, when they name the same work:
//                          the same whole title, or (with another title) the
//                          same first author with years within one, and then
//                          the source's abstract and open-access link are dropped;
//   not registered, or     the DOI is not printed (verify would block the entry),
//   registered with no     and is kept only to find the work again, when the
//   metadata to read       work has a PubMed ID, arXiv ID or ISBN of its own to
//                          be checked by (a .bib entry that prints it for the
//                          same work is matched to the work; `add` of the DOI
//                          alone asks the registries first and is refused); a
//                          work with none is left out;
//   no answer              the work is kept as its source gave it, and verify
//                          checks it later.

import { arxivFromDoi, normalizeDoi } from '../doi.js';
import { candidateFirstAuthor, identityKeys } from '../library-item.js';
import type { SourceCandidate } from '../schemas/source-candidate.js';
import { resolveId, registryList, failureList } from '../verify/resolve.js';
import { sameWholeTitle } from '../verify/work-match.js';
import { candidateFromRecord } from './record-candidate.js';
import { crossCheckRetractions } from './retraction-cross-check.js';
import { holdsRegistryRecord, isRegistryRecord, withRegistryFields } from './registry-fields.js';

/** One work after the registry was asked: the work to keep, or none, and what to tell the user. */
export interface Reconciled {
  /** The work as it is kept, or null when it is left out. */
  work: SourceCandidate | null;
  /** A sentence for a WARN, when there is something to say. */
  warning?: string;
}

/** How many registry requests are open at once; the transport rate-limits each registry itself. */
const IN_FLIGHT = 4;

/** How many characters of a DOI a warning names, as many as one of verify's lines names of a citation key. */
const MAX_DOI_SHOWN = 80;

/**
 * A DOI as a warning names it, from `normal`, normalizeDoi's answer for what a
 * source typed: "DOI 10.1000/x" with no control, format (bidirectional) or
 * line-separating character in it, or "a malformed DOI". Never the text the
 * source typed. A registry may hand over a DOI of any length, and a warning is
 * read by the session that runs the step, so only the first MAX_DOI_SHOWN
 * characters are named, with an ellipsis after them.
 */
function doiText(normal: string | null): string {
  if (normal === null) return 'a malformed DOI';
  // Cut by character, not by UTF-16 unit: normalizeDoi keeps non-ASCII text, and half of a character is not text.
  const chars = [...normal.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')];
  return `DOI ${chars.slice(0, MAX_DOI_SHOWN).join('')}${chars.length > MAX_DOI_SHOWN ? '…' : ''}`;
}

/**
 * Whether the registry's record and the work agree on who wrote it and when:
 * the first author is the same person (the family, and the first letter of the
 * given name where both give one) and the years are within one, as Pass 1 reads
 * them. An author is not enough: a surname is shared by many people.
 */
function sameFirstAuthorAndYear(work: SourceCandidate, record: SourceCandidate): boolean {
  const a = candidateFirstAuthor(work);
  const b = candidateFirstAuthor(record);
  if (!a || !b || work.year === undefined || record.year === undefined) return false;
  return a.families.some((f) => b.families.includes(f)) && (a.initial === undefined || b.initial === undefined || a.initial === b.initial) && Math.abs(work.year - record.year) <= 1;
}

/** `work` without the abstract and open-access link that a record which only shares its first author and year cannot vouch for. */
function withoutText(work: SourceCandidate): SourceCandidate {
  const out = { ...work };
  delete out.abstract;
  delete out.oa_pdf_url;
  return out;
}

/**
 * Whether the registry's record for a work's DOI came with the group the work
 * was merged from, so nothing needs asking.
 */
function hasRegistryRecord(work: SourceCandidate): boolean {
  return isRegistryRecord(work) || (work.merged_from ?? []).some((m) => holdsRegistryRecord(work.doi, m));
}

/**
 * What names the identifier, besides its DOI, that verify can look up for the
 * work, or null when it has none. An arXiv ID that is only the one its DOI
 * spells is the DOI again, not another identifier.
 */
function otherIdentifier(work: SourceCandidate): 'PubMed ID' | 'arXiv ID' | 'ISBN' | null {
  if (work.pmid) return 'PubMed ID';
  if (work.arxiv && work.arxiv !== (work.doi ? arxivFromDoi(work.doi) : null)) return 'arXiv ID';
  return work.isbn ? 'ISBN' : null;
}

/**
 * `work` with its DOI kept only to find it again, and whether a key to find it
 * by was recorded: a DOI that is none has no key, and finds nothing.
 */
function withDoiOnlyKnown(work: SourceCandidate): { work: SourceCandidate; keyed: boolean } {
  const { doi, ...rest } = work;
  // Only the DOI's own key (identityKeys lists it first), not the arXiv ID an arXiv DOI spells.
  const known = identityKeys({ doi }).slice(0, 1);
  return { work: { ...rest, also_known_as: [...new Set([...(work.also_known_as ?? []), ...known])] } as SourceCandidate, keyed: known.length > 0 };
}

async function reconcileOne(work: SourceCandidate): Promise<Reconciled> {
  if (!work.doi || hasRegistryRecord(work)) return { work };
  const doi = work.doi;
  const value = normalizeDoi(doi);
  const shown = doiText(value);
  const answer = await resolveId({ kind: 'doi', raw: doi, value, shown });
  switch (answer.kind) {
    case 'found': {
      const record = candidateFromRecord(answer.record);
      if (record === null) return { work };
      // A DOI a source printed is a claim, and one typo can name another work. The
      // registry's record takes the work's place when the two have the same whole
      // title; with another title it takes it only for the same first author in the
      // same year, and then the abstract and link that came with the other record
      // are not kept, since the title no longer says they are the work's.
      const sameTitle = sameWholeTitle(work.title, record.title);
      if (!sameTitle && !sameFirstAuthorAndYear(work, record)) {
        return {
          work,
          warning: `${shown} (${work.source}'s record) is registered for another work than the one ${work.source} describes ` +
            `(its title differs, and its first author or its year does not agree), so the registry's record was not used; the work is kept as ${work.source} gave it, and verify will check it.`,
        };
      }
      // The registry's record is read for a retraction too, as every record research
      // holds is: OpenAlex and PubMed lag, and a notice only Crossref lists is a retraction.
      crossCheckRetractions([record]);
      const drops = !sameTitle && Boolean(work.abstract || work.oa_pdf_url);
      const reconciled = withRegistryFields(drops ? withoutText(work) : work, record);
      if (record.retracted) {
        reconciled.retracted = true;
        reconciled.retraction_details ??= record.retraction_details;
      }
      return {
        work: reconciled,
        ...(drops ? { warning: `${shown} names a work whose title differs from the one ${work.source} describes (the first author and the year agree), so the registry's record was stored, and the abstract and open-access link ${work.source} gave were not kept: they may be another work's.` } : {}),
      };
    }
    case 'unavailable':
      return {
        work,
        warning: `${shown} was not checked against its registry (${failureList(answer.failures)}); ` +
          `the work is kept as ${work.source} gave it, and verify will check it.`,
      };
    case 'not_found':
    case 'no_metadata': {
      // A DOI that does not normalize (resolveId's `invalid`) was asked of no registry, so none can hold or lack it.
      const malformed = answer.kind === 'not_found' && answer.invalid !== undefined;
      const why = malformed
        ? 'it is not well formed, so no registry was asked'
        : answer.kind === 'not_found'
          ? (answer.registries.length > 0 ? `${registryList(answer.registries)} ${answer.registries.length > 1 ? 'have' : 'has'} no record of it` : 'no registry holds it')
          : `it is registered, but its agency offers no metadata pensmith can read`;
      const kept = otherIdentifier(work);
      if (kept) {
        const stored = withDoiOnlyKnown(work);
        // Only a DOI that was given a key finds the work, so nothing is said to find it when none was.
        const findsIt = stored.keyed
          ? ', and a .bib entry that prints that DOI for this work is matched to it; ' +
            '`pensmith add` with the DOI alone is refused, since it asks the registries first'
          : '';
        return {
          work: stored.work,
          warning: `${shown} is not printed for a work ${work.source} found: ${why}. The work is kept under its ${kept}${findsIt}.`,
        };
      }
      return {
        work: null,
        warning: malformed
          ? `a work ${work.source} found was left out: its only identifier is ${shown}, so no registry was asked and nothing could verify it.`
          : `a work ${work.source} found was left out: its only identifier is ${shown}, and ${why}, so nothing could verify it.`,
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
  // A worker whose lookup throws leaves its loop, and when every worker has gone nothing more is asked about.
  const worker = async (): Promise<void> => {
    for (let i = next++; i < works.length; i = next++) out[i] = await reconcileOne(works[i]!);
  };
  await Promise.all(Array.from({ length: Math.min(IN_FLIGHT, works.length) }, worker));
  return out;
}

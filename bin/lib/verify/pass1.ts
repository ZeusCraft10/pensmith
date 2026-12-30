// bin/lib/verify/pass1.ts — Pass-1 citation-integrity verifier.
//
// Deterministic: no LLM. Each cited key gets one verdict from:
//   - whether the key is in .paper/CITATIONS.bib, with a title and authors;
//   - whether a registry holds the work its identifiers name: a DOI through
//     Crossref, DataCite and doi.org, an arXiv ID through arXiv, a PMID through
//     PubMed, an ISBN through Open Library (bin/lib/verify/resolve.ts);
//   - whether the entry's title, authors, year and journal match the record
//     the registry returned (bin/lib/verify/work-match.ts);
//   - whether the work is retracted: recorded so in CITATIONS.bib, said so by
//     the record itself, or listed so by OpenAlex (bin/lib/verify/retraction.ts),
//     and whether the author acknowledged citing it in this section
//     (bin/lib/verify/acknowledgements.ts).
//
// The verdicts:
//   OK          the registry's record matches the entry;
//   MIS-CITED   the work exists, but the entry's metadata or one of its
//               identifiers is wrong;
//   FABRICATED  the key is not in the bibliography, or every registry that can
//               answer for the entry's identifiers says no such work exists;
//   UNRESOLVED  nothing could be confirmed: a registry gave no answer (offline,
//               timeout, 429 or 5xx), the entry has no identifier to look up,
//               the only registry for it does not hold every work, or the
//               DOI's registration agency offers no metadata to compare;
//   RETRACTED   the entry matches a work that was retracted, withdrawn or
//               removed;
//   RETRACTED_ACKNOWLEDGED  the same, and the author acknowledged citing it
//               here (`pensmith ack`): it does not block, and every verb warns;
//   EXPRESSION_OF_CONCERN   the entry matches a work its publisher has
//               published an expression of concern about: it does not block,
//               and every verb warns.
// UNRESOLVED blocks like the others; it never passes an unchecked citation and
// never accuses a real one.
//
// The row fields `titleJW` / `authorJW` carry the title and author match
// scores (0..1) for the record that was compared. `authorJW` is null (`n/a` in
// a row) when no author was compared with anyone.

import { uncreditedQuotes } from '../quote-extractor.js';
import { parseBibByCitekey, parseBibFieldsByCitekey } from '../citations.js';
import { existsSync } from 'node:fs';
import { readFileGuardedSync } from '../atomic-write.js';
import { decodeEntities } from '../csl-html.js';
import { join } from 'node:path';
import { paperDir } from '../paths.js';
import { probeFreshnessAll, type FreshnessResult } from './freshness.js';
import { lookupAuthors, lookupRetraction, openAlexSaysRetracted } from '../sources/openalex.js';
import { describeSignal, recordRetraction, type RetractionSignal } from './retraction.js';
import { findRetractionAck, workBinding, type Acknowledgement, type WorkBinding } from './acknowledgements.js';
import {
  citedKeys,
  codeRanges,
  ESCAPED_PUNCT,
  escapedAt,
  findCitations,
  findRawCitations,
  upperBound,
  findUnparseableCitations,
  identifiersInAddress,
  inSorted,
  isIdentifierKind,
  LINE_MARKER,
  mdLines,
  NOT_A_NOTE_REFERENCE,
  bracketEscape,
  NOT_A_REFERENCE_LIST,
  OBJECT_MARK,
  QUOTE_MARKERS,
  rawCitationsInProse,
  rawCitationsInTypedMath,
  bareEscape,
  escapeAdvice,
  volumesInFormulas,
  writtenAsExample,
  type PrintedProse,
  type RawCitation,
  type RawCitationKind,
  type RawCitationOptions,
} from '../citation-grammar.js';
import { isOfflineMode } from '../network-mode.js';
import { andList, oneLine } from './verdict-rows.js';
import { arxivDoi, arxivFromDoi, normalizeDoi, sameDoi } from '../doi.js';
import type { WorkRecord } from '../sources/work-record.js';
import { listsNoAuthors, matchWork, withoutRetractionLabel, type ClaimedWork } from './work-match.js';
import { claimedFromEntry } from './claimed-work.js';
import { containerIsbn, failureList, LISTED_EDITION_ADVICE, registryList, resolveId, workIdentifiers, type IdResolution, type WorkId } from './resolve.js';
import { lookupArxiv } from '../sources/arxiv.js';

export type { FreshnessResult } from './freshness.js';
export { renderFreshnessTable } from './freshness.js';

// RAW_CITATION: a DOI, arXiv ID, PMID or author-year citation typed as text.
// UNPARSEABLE: a bracketed citation whose key does not parse. Neither is a
// citation Pandoc renders from the bibliography, so neither can be checked;
// both block until rewritten as a `[@key]` citation.
export type Pass1Verdict =
  | 'OK' | 'MIS-CITED' | 'FABRICATED' | 'UNRESOLVED' | 'RAW_CITATION' | 'UNPARSEABLE'
  | 'RETRACTED' | 'RETRACTED_ACKNOWLEDGED' | 'EXPRESSION_OF_CONCERN';

/** Pass 1's options, and the grammar's (RawCitationOptions) for the text typed as a citation. */
export interface Pass1Options extends RawCitationOptions {
  /** The acknowledgements recorded in the section being verified. */
  acknowledgements?: readonly Acknowledgement[];
  /** The section's number, for the `pensmith ack` command a RETRACTED reason gives. */
  section?: number;
  /**
   * Keys Pandoc cites in the draft that the grammar did not find
   * (pandoc-reading.ts): each is checked like any other cited key.
   */
  extraKeys?: readonly string[];
  /**
   * The text Pandoc prints as prose in the draft (PandocReading's `prose`):
   * a citation typed as text there that no row names is RAW_CITATION too.
   */
  pandocProse?: PrintedProse;
  /**
   * The address of every link and image Pandoc reads in the draft
   * (PandocReading's `links` and `images`), as Pandoc holds them: an
   * identifier in one is a typed citation, which the export prints as a live
   * hyperlink, wherever the verifier's own reading of the draft found none.
   */
  pandocLinks?: readonly string[];
}

export interface Pass1Result {
  citekey: string;
  verdict: Pass1Verdict;
  titleJW: number;
  /** Null when no author was compared with anyone: the record lists none, or the entry names none. */
  authorJW: number | null;
  reason: string;
  /**
   * Set when the work's retraction status was read from its registry record
   * alone, because OpenAlex could not be asked, or arXiv for a preprint's
   * published version; the reason says so too.
   */
  retractionRecordOnly?: true;
  /**
   * Set on an UNRESOLVED verdict that running verify again may change: a
   * registry did not answer, or none was asked (offline). Not set when the
   * entry has no identifier of its own, the only registry for it does not
   * hold the work, or its DOI's agency gives no metadata to read, which stay
   * as they are until the entry changes.
   */
  retryable?: true;
  /**
   * With `retryable`, the reason without its advice to run verify again, for
   * a caller whose way on is another command (done, which asks every registry
   * again itself).
   */
  retryReason?: string;
}

/** A bibliography entry as citation-js reads it (CSL-JSON). */
export interface BibEntry extends Record<string, unknown> {
  id?: string;
  title?: string | string[];
  DOI?: string;
  retracted?: boolean;
  // The library writes a retracted work's entry with `note = {RETRACTED}`;
  // citation-js keeps the note but has no `retracted` flag to restore.
  note?: string;
}

export interface Bib {
  entries: Map<string, BibEntry>;
  /** Raw BibTeX fields, for the identifiers CSL has no slot for. */
  fields: Map<string, Record<string, string>>;
}

function result(citekey: string, verdict: Pass1Verdict, reason: string, titleJW = 0, authorJW: number | null = 0): Pass1Result {
  return { citekey, verdict, titleJW, authorJW, reason };
}

/** Why an identifier gave no work, in one clause. */
function missDetail(id: WorkId, r: Exclude<IdResolution, { kind: 'found' }>): string {
  if (r.kind === 'not_found') {
    if (r.invalid) return r.invalid;
    return r.authoritative
      ? `${id.shown} is not registered (${registryList(r.registries)} ${r.registries.length > 1 ? 'have' : 'has'} no record of it)`
      : `${registryList(r.registries)} has no record of ${id.shown}`;
  }
  const said = r.registries.length > 0 ? `; ${registryList(r.registries)} had no record of it` : '';
  if (r.kind === 'no_metadata') return `${id.shown} could not be checked (${r.registry}: the DOI is registered, but ${r.detail})${said}`;
  return `${id.shown} could not be checked (${failureList(r.failures)})${said}`;
}

/** What to do about an identifier that is registered with an agency giving no metadata to compare. */
const NO_METADATA_ADVICE =
  `nothing can confirm the entry's title and authors, and verify again would say the same — ${LISTED_EDITION_ADVICE}, or another source`;

/** What one citation is checked under: its key, the work it binds to, and any acknowledgement. */
interface CiteContext {
  ck: string;
  /** The work an acknowledgement binds to; null when the entry has no identifier. */
  binding: WorkBinding | null;
  ack: Acknowledgement | undefined;
  section: number | undefined;
}

/** How the advice after the registry's words starts, in a RETRACTED reason. */
const RETRACTED_ADVICE = [' — remove the citation, or add', ' — cite another source;'] as const;

/** A RETRACTED reason without its advice: what the registry said, for the user to read where the commands do not run. */
export function retractionNotice(reason: string): string {
  return RETRACTED_ADVICE.reduce((text, advice) => text.split(advice)[0]!, reason);
}

/**
 * The verdict for a citation of a retracted work: RETRACTED, or, when the
 * author acknowledged citing it here, RETRACTED_ACKNOWLEDGED with their reason.
 */
function retractedResult(ctx: CiteContext, what: string, titleJW = 0, authorJW: number | null = 0): Pass1Result {
  if (ctx.ack) {
    return result(ctx.ck, 'RETRACTED_ACKNOWLEDGED',
      `${what}; acknowledged ${ctx.ack.acknowledged_at.slice(0, 10)}: "${ctx.ack.reason}"`, titleJW, authorJW);
  }
  // `pensmith ack` binds an acknowledgement to an identifier, so it refuses
  // an entry with none: say what will work instead.
  if (!ctx.binding) {
    return result(ctx.ck, 'RETRACTED',
      `${what}${RETRACTED_ADVICE[0]} the work's DOI, PMID or arXiv ID to its CITATIONS.bib entry: ` +
      'with none, it can be neither looked up nor acknowledged', titleJW, authorJW);
  }
  return result(ctx.ck, 'RETRACTED',
    `${what}${RETRACTED_ADVICE[1]} if the paper discusses the retraction, acknowledge this citation with ` +
    `\`pensmith ack ${ctx.section ?? '<N>'} ${ctx.ck} --reason "<why>"\` in a terminal, or inside Claude Code in the question pensmith asks there`, titleJW, authorJW);
}

/** A DOI OpenAlex is asked about for a work, with what a retraction listed under it says. */
interface RetractionDoi { doi: string; what: string }

const publishedVersion = (doi: string): RetractionDoi => ({ doi, what: `its published version, DOI ${doi}, is listed as retracted` });

/** The DOI of the work `record` describes: the record's, or else the DOI `id` looked it up by. */
const ownDoi = (record: WorkRecord, id: WorkId): string | null => normalizeDoi(record.doi ?? '') ?? (id.kind === 'doi' ? id.value : null);

/**
 * The DOIs OpenAlex is asked about for the work `record` describes: the
 * work's own DOI; the DOI of every other version the record names (a
 * preprint's journal version, from arXiv's record or DataCite's); and, for a
 * preprint cited by its arXiv ID, which has no DOI of its own in arXiv's
 * record, arXiv's DOI for it, which OpenAlex files under the published work
 * when it knows it.
 */
function retractionDois(record: WorkRecord, id: WorkId): RetractionDoi[] {
  const own = ownDoi(record, id);
  const out: RetractionDoi[] = [];
  if (own) out.push({ doi: own, what: 'listed as retracted' });
  const isPreprint = id.kind === 'arxiv' || (own !== null && arxivFromDoi(own) !== null);
  for (const doi of record.relatedDois ?? []) {
    if (sameDoi(doi, own)) continue;
    out.push(isPreprint ? publishedVersion(doi) : { doi, what: `another version of the work, DOI ${doi}, is listed as retracted` });
  }
  const preprint = !own && id.kind === 'arxiv' && id.value ? arxivDoi(id.value) : null;
  if (preprint) out.push({ doi: preprint, what: `listed as retracted under its arXiv DOI ${preprint}` });
  return out;
}

/**
 * The published version of a preprint cited by its arXiv DOI, from arXiv's
 * own record, when the record Pass 1 holds names none: DataCite's may not
 * have it yet, and doi.org's, read when DataCite's API does not answer, never
 * does. `note` says when arXiv could not be asked, so that the published
 * version was never asked about. None for any other DOI, or for a record that
 * names another version already.
 */
async function arxivPublishedVersion(record: WorkRecord, id: WorkId): Promise<{ dois: RetractionDoi[]; note: string | null }> {
  const own = ownDoi(record, id);
  const arxivId = own ? arxivFromDoi(own) : null;
  if (!arxivId || (record.relatedDois ?? []).length > 0) return { dois: [], note: null };
  const r = await lookupArxiv(arxivId);
  if (r.kind === 'found') return { dois: (r.record.relatedDois ?? []).filter((doi) => !sameDoi(doi, own)).map(publishedVersion), note: null };
  if (r.kind !== 'unavailable') return { dois: [], note: null };
  return { dois: [], note: `arXiv could not be asked for its published version (${r.detail}), so that version's retraction status was not checked` };
}

/**
 * Whether the work `record` describes is retracted, by what the record says,
 * or else by OpenAlex, asked about each of its DOIs (retractionDois, and
 * arxivPublishedVersion) until one is listed as retracted. OpenAlex may hold
 * a preprint as a work of its own that is not retracted while the published
 * version is, so a DOI it holds does not end the asking. `note` says when
 * OpenAlex could not be asked about one of them, or arXiv about a preprint's
 * published version; that never blocks, since the registry's own record was
 * read.
 */
async function retractionOf(record: WorkRecord, id: WorkId): Promise<{ retracted: RetractionSignal[]; concerns: RetractionSignal[]; note: string | null }> {
  const signals = recordRetraction(record);
  const retracted = signals.filter((x) => x.kind === 'retracted');
  const concerns = signals.filter((x) => x.kind === 'concern');
  if (retracted.length > 0) return { retracted, concerns, note: null };
  let note: string | null = null;
  const ask = async (dois: readonly RetractionDoi[]): Promise<boolean> => {
    for (const { doi, what } of dois) {
      const oa = await lookupRetraction(doi);
      if (openAlexSaysRetracted(oa)) {
        retracted.push({ kind: 'retracted', what, by: 'OpenAlex' });
        return true;
      }
      if (oa.kind === 'unavailable') note ??= `OpenAlex could not be asked whether it is retracted (${oa.detail})`;
    }
    return false;
  };
  // arXiv is asked only when OpenAlex lists none of the record's own DOIs as retracted.
  if (!(await ask(retractionDois(record, id)))) {
    const fromArxiv = await arxivPublishedVersion(record, id);
    note ??= fromArxiv.note;
    await ask(fromArxiv.dois);
  }
  return { retracted, concerns, note: retracted.length > 0 ? null : note };
}

/**
 * `record`, with the people OpenAlex lists for its DOI when the registry that
 * holds the DOI lists no one: an entry's authors are then compared with someone's,
 * and the reasons name OpenAlex. A record that lists people is returned as it
 * is, and so is one not found by its DOI (an arXiv or PubMed record), so
 * the extra request is made only for a DOI whose own registry names no one.
 * OpenAlex's answer is recorded on the record either way (WorkRecord's
 * `authorsFrom`), for the note that says why nothing was compared.
 */
async function withPeople(record: WorkRecord, id: WorkId): Promise<WorkRecord> {
  if (id.kind !== 'doi' || !listsNoAuthors(record)) return record;
  const doi = ownDoi(record, id);
  if (!doi) return record;
  const asked = await lookupAuthors(doi);
  const names = asked.kind === 'found' ? asked.names : [];
  const answer = asked.kind === 'unavailable' ? 'unavailable' : listsNoAuthors({ authors: names }) ? 'none' : 'listed';
  return { ...record, ...(answer === 'listed' ? { authors: names } : {}), authorsFrom: { registry: 'OpenAlex', answer } };
}

/** The verdict for an entry claiming `work`, whose identifier `id` led to `record`. */
async function verdictForRecord(ctx: CiteContext, work: ClaimedWork, id: WorkId, record: WorkRecord): Promise<Pass1Result> {
  const ck = ctx.ck;
  const compared = await withPeople(record, id);
  // A "RETRACTED:" label a publisher put on the title is not part of it, on
  // either side.
  const claimed: ClaimedWork = { ...work, title: withoutRetractionLabel(work.title) };
  if (work.alsoTitle !== undefined) claimed.alsoTitle = withoutRetractionLabel(work.alsoTitle);
  const m = matchWork(claimed, { ...compared, title: withoutRetractionLabel(record.title) });
  const source = `the ${record.registry} record for ${id.shown}`;
  const notes = m.notes.length > 0 ? ` (${m.notes.join('; ')})` : '';
  // A registry may answer an alias DOI with the work's canonical DOI.
  const alias = id.kind === 'doi' && record.doi && !sameDoi(record.doi, id.raw) ? record.doi : null;
  if (!m.ok) {
    const what = alias
      ? `the DOI resolves to a different work (canonical: ${alias}): ${m.problems.join('; ')}`
      : m.problems.join('; ');
    const retracted = recordRetraction(record).find((x) => x.kind === 'retracted');
    const also = retracted ? `; that work is also retracted: ${describeSignal(retracted)}` : '';
    return result(ck, 'MIS-CITED', `${what} — compared with ${source}${also}`, m.titleScore, m.authorScore);
  }
  const matched = `${alias ? `matches ${source}, whose canonical DOI is ${alias}` : `matches ${source}`}${notes}`;
  const r = await retractionOf(record, id);
  if (r.retracted.length > 0) {
    return retractedResult(ctx, `${matched}, but the work is retracted: ${r.retracted.map(describeSignal).join('; ')}`,
      m.titleScore, m.authorScore);
  }
  const note = r.note ? `; ${r.note}` : '';
  const out = r.concerns.length > 0
    ? result(ck, 'EXPRESSION_OF_CONCERN',
      `${matched}; an expression of concern was published about it: ${r.concerns.map(describeSignal).join('; ')} — ` +
      `say so where it is cited, or cite another source${note}`, m.titleScore, m.authorScore)
    : result(ck, 'OK', `${matched}${note}`, m.titleScore, m.authorScore);
  if (r.note) out.retractionRecordOnly = true;
  return out;
}

/** Pass-1 deterministic verdict for a single cited key. */
async function verdictForCitekey(
  ck: string,
  claimed: BibEntry | undefined,
  fields: Record<string, string> | undefined,
  opts: Pass1Options,
): Promise<Pass1Result> {
  if (!claimed) {
    return result(ck, 'FABRICATED', 'citekey not in .paper/CITATIONS.bib (drafter invented)');
  }
  const work = await claimedFromEntry(claimed, fields);
  if (!work.title || work.authors.length === 0) {
    return result(ck, 'MIS-CITED', 'claimed citation metadata incomplete (empty title or no authors)');
  }
  const binding = workBinding(claimed, fields);
  const ctx: CiteContext = {
    ck,
    binding,
    ack: opts.acknowledgements?.length ? findRetractionAck(opts.acknowledgements, ck, binding) : undefined,
    section: opts.section,
  };
  // A retraction recorded when the source was added (the boolean on an
  // in-memory candidate, or the `note = {RETRACTED}` a bib round trip keeps)
  // blocks without a lookup, offline too. Once acknowledged, the entry is
  // still checked like any other.
  const stored = claimed.retracted === true || claimed.note === 'RETRACTED';
  if (stored && !ctx.ack) {
    return retractedResult(ctx, 'the work was recorded as retracted in CITATIONS.bib (note = {RETRACTED}) when it was added');
  }
  const r = await checkIdentifiers(ctx, claimed, fields, work);
  // The record no longer says so, but the bibliography does: the
  // acknowledgement is what lets it pass.
  if (stored && (r.verdict === 'OK' || r.verdict === 'EXPRESSION_OF_CONCERN')) {
    return retractedResult(ctx, `the work was recorded as retracted in CITATIONS.bib when it was added; ${r.reason}`, r.titleJW, r.authorJW);
  }
  return r;
}

/**
 * Look the entry up by its identifiers and compare it with the record found.
 * An entry whose only identifier is an arXiv ID that its `journal`, `note` or
 * `howpublished` text prints is compared with that preprint, and the verdict
 * says so, so the user knows which field to correct.
 */
async function checkIdentifiers(
  ctx: CiteContext,
  claimed: BibEntry,
  fields: Record<string, string> | undefined,
  work: ClaimedWork,
): Promise<Pass1Result> {
  const ids = workIdentifiers(claimed, fields);
  const r = await lookUpIds(ctx, claimed, fields, ids, work);
  const printedIn = ids[0]?.printedIn;
  if (!printedIn) return r;
  const readFrom = `; the entry has no identifier field of its own, so ${ids[0]!.shown} was read from its ${andList(printedIn)} ${printedIn.length > 1 ? 'fields' : 'field'}`;
  return { ...r, reason: `${r.reason}${readFrom}`, ...(r.retryReason === undefined ? {} : { retryReason: `${r.retryReason}${readFrom}` }) };
}

/** Ask the registries about `ids` in order and compare the first record found with the entry. */
async function lookUpIds(
  ctx: CiteContext,
  claimed: BibEntry,
  fields: Record<string, string> | undefined,
  ids: WorkId[],
  work: ClaimedWork,
): Promise<Pass1Result> {
  const ck = ctx.ck;
  // Offline (--offline / --dry-run): nothing can be looked up. Saying OK would
  // pass an unchecked citation and FABRICATED would accuse a real one.
  if (isOfflineMode()) {
    const what = ids[0]?.shown ?? 'this entry';
    return {
      ...result(ck, 'UNRESOLVED', `registry not queried (offline) — re-run verify with network access to check ${what}`),
      retryable: true,
      retryReason: `registry not queried (offline), so ${what} is unchecked`,
    };
  }
  if (ids.length === 0) {
    const book = containerIsbn(claimed, fields);
    if (book) {
      return result(ck, 'UNRESOLVED',
        `the entry's ISBN ${book} is the book's: it names the volume, not this chapter or paper, so nothing can confirm ` +
        'the work itself — add its own DOI to its CITATIONS.bib entry (or add it with `pensmith add <doi>`), or cite the whole book');
    }
    return result(ck, 'UNRESOLVED',
      'the entry has no DOI, arXiv ID, PMID or ISBN to look the work up by, so nothing can confirm it — ' +
      'add one to its CITATIONS.bib entry (or re-add the source with `pensmith add`)');
  }

  // Identifiers are tried most reliable first. The first one a registry
  // holds is compared; one before it that does not exist is itself an error
  // in the entry, since the reference list prints it.
  const misses: Array<{ id: WorkId; r: Exclude<IdResolution, { kind: 'found' }> }> = [];
  for (const id of ids) {
    const r = await resolveId(id);
    if (r.kind !== 'found') {
      misses.push({ id, r });
      continue;
    }
    const bad = misses.find((x) => x.r.kind === 'not_found' && x.r.authoritative);
    if (bad) {
      return result(ck, 'MIS-CITED',
        `${missDetail(bad.id, bad.r)}, although ${id.shown} is (${r.record.registry}) — correct or remove it`);
    }
    const unchecked = misses[0];
    if (unchecked) {
      const later = misses.every((x) => x.r.kind === 'unavailable');
      const found = `${missDetail(unchecked.id, unchecked.r)}; ${id.shown} was found, but every identifier the entry prints must be confirmed`;
      const r = result(ck, 'UNRESOLVED', `${found} — ${later ? 're-run verify later' : 'correct or remove the one that cannot be'}`);
      // A registry that does not hold every work, or an agency with no
      // metadata, says the same next time.
      return later ? { ...r, retryable: true, retryReason: found } : r;
    }
    return verdictForRecord(ctx, work, id, r.record);
  }

  const detail = misses.map((x) => missDetail(x.id, x.r)).join('; ');
  if (misses.every((x) => x.r.kind === 'not_found' && x.r.authoritative)) {
    // An identifier that is not even well formed was never looked up: the
    // entry is wrong, but nothing says the work is invented.
    if (misses.every((x) => x.r.kind === 'not_found' && x.r.invalid)) {
      return result(ck, 'MIS-CITED', `${detail} — correct the identifier`);
    }
    return result(ck, 'FABRICATED', `no registry holds a work with this entry's identifiers: ${detail}`);
  }
  // A registered DOI with no metadata to read is not a registry that did not
  // answer: running verify again changes nothing, so it is not retried.
  if (misses.some((x) => x.r.kind === 'no_metadata')) {
    return result(ck, 'UNRESOLVED', `${detail} — ${NO_METADATA_ADVICE}`);
  }
  if (misses.some((x) => x.r.kind === 'unavailable')) {
    return { ...result(ck, 'UNRESOLVED', `${detail} — re-run verify when the registry answers`), retryable: true, retryReason: detail };
  }
  return result(ck, 'UNRESOLVED', `${detail} — check the identifier, or cite an edition a registry lists`);
}

/**
 * BibTeX `text` by citekey, as Pass 1 reads it: the CSL entries and the raw
 * fields. `pensmith ack` reads the bib the same way, so the work an
 * acknowledgement binds is the one Pass 1 matches it against.
 */
export async function parseBibForPass1(text: string): Promise<Bib> {
  return { entries: await parseBibByCitekey<BibEntry>(text), fields: await parseBibFieldsByCitekey(text) };
}

/**
 * The bibliography at `citationsBibPath` by citekey. A file with no entries
 * (research found nothing yet) is an empty library, not an error: every key a
 * draft cites is then FABRICATED.
 */
function readBib(citationsBibPath: string): Promise<Bib> {
  return parseBibForPass1(readFileGuardedSync(citationsBibPath, 'utf8'));
}

/** The text of .paper/CITATIONS.bib, or null when there is none. Throws when it cannot be read. */
export function readBibText(paperRoot: string): string | null {
  const bibPath = join(paperDir(paperRoot), 'CITATIONS.bib');
  return existsSync(bibPath) ? readFileGuardedSync(bibPath, 'utf8') : null;
}

const FROM_BIB = 'from CITATIONS.bib (add it with `pensmith add` if it is missing)';

/**
 * The reason for `what`, a citation typed as text; `escape` says how to write
 * text that only looks like one, so the verifier reads it as text.
 */
const typedReason = (what: string, escape: string): string =>
  `${what}, which nothing checks — cite the work as [@key] ${FROM_BIB}; if it is not a citation, ${escape}`;

/** What a row of each kind that is no reference list is, as its reason names it. */
const TYPED_WHAT: Readonly<Record<Exclude<RawCitationKind, 'reference'>, string>> = {
  'doi': 'a DOI typed as text',
  'arxiv': 'an arXiv ID typed as text',
  'pmid': 'a PubMed ID typed as text',
  'author-year': 'an author-year citation typed as text',
  'author-page': 'an author-page citation typed as text',
  'latex': 'a LaTeX citation command, which the export prints as typed',
  'numeric': 'a numeric citation marker typed as text',
};

const REFERENCE_REASON = `a reference list typed into the draft, which nothing checks — cite each work it lists as [@key] ${FROM_BIB} ` +
  `and leave it out: pensmith writes the reference list from CITATIONS.bib; ${NOT_A_REFERENCE_LIST}`;

const NOTE_REASON = `a reference typed in a note or under a heading of notes, which nothing checks — cite the work as [@key] ${FROM_BIB} ` +
  `(a note may hold [@key, p. 45]); ${NOT_A_NOTE_REFERENCE}`;

/**
 * Why `row`, a citation typed as text, blocks, and how to fix it. The way to
 * write text that only looks like one fits the row: backticks for an
 * identifier, the bracket the row has, and, for a name and year with no
 * bracket, a word between them; an escaped comma is advised only where it
 * clears the row (a name nothing marks as a work).
 */
function rawReason(row: Pick<RawCitation, 'kind' | 'raw' | 'bare' | 'namesWork' | 'inFormula' | 'note'>): string {
  if (row.kind === 'reference') return row.note ? NOTE_REASON : REFERENCE_REASON;
  const what = TYPED_WHAT[row.kind];
  if (row.inFormula) return typedReason(what, 'take it out of the formula');
  return typedReason(what, escapeAdvice(row) ?? bareEscape(row));
}

/**
 * Text as Pandoc prints it, to compare a spelling in the draft with the
 * text Pandoc prints for it: a backslash escape dropped, an entity decoded,
 * `---`, `--` and `...` as a dash and an ellipsis, the marks of emphasis,
 * strong emphasis, superscript and subscript (`*`, `_`, `^`, `~`) dropped and
 * every quote, straight or curled, read as one. Two spellings of one text
 * compare equal; it is not the printed text itself.
 */
const printedText = (s: string): string =>
  decodeEntities(s.replace(ESCAPED_PUNCT, '$1'))
    .replace(/---/g, '—').replace(/--/g, '–').replace(/\.\.\./g, '…')
    .replace(/[*_^~]/g, '').replace(/[‘’'“”"]/g, "'");

/**
 * A token as Pandoc prints it (printedText), to tell when a typed citation
 * read from Pandoc's prose or TeX is one a row already names: without a
 * heading's `#` marks or a list item's marker before it.
 */
const asPrinted = (s: string): string => printedText(s.replace(LINE_MARKER, '')).replace(/\s+/g, ' ');

/** `s` with no space in it: Pandoc prints a line break, an escaped space or `&nbsp;` where a draft has a space, or the other way round. */
const unspaced = (s: string): string => s.replace(/\s+/g, '');

/**
 * Whether a printed token is one of the copies `left` holds, by its text
 * without spaces: each copy passes one printed token, so a second only
 * Pandoc prints is not passed.
 */
const passesOnce = (left: Map<string, number>) => (printed: string): boolean => {
  const key = unspaced(printed);
  const n = left.get(key) ?? 0;
  if (n > 0) left.set(key, n - 1);
  return n > 0;
};

/**
 * The marks `md` escapes that `escapes` matches, to tell which tokens in
 * Pandoc's prose the draft says are none. Pandoc prints an escaped mark bare
 * and gives no positions, so a printed token is looked for in the draft as
 * Pandoc prints its words, spaces apart: it is escaped where it holds a mark
 * the draft escapes. Each escaped mark passes one token, so a second copy
 * that only Pandoc prints still blocks. A backslash in code escapes nothing
 * (Pandoc prints the code as typed), and the `>` that opens a later line of a
 * block quote is no part of a token that wraps there.
 */
function escapedMarks(md: string, escapes: RegExp): (printed: string) => boolean {
  let text = '';
  let from = 0;
  // Where in `text` each escaped mark stands, in order, and which of them have passed a token.
  const marks: number[] = [];
  const passed = new Set<number>();
  // Where the next search for a token starts: no earlier copy of it holds a mark left to pass it.
  const searched = new Map<string, number>();
  const code = codeRanges(md);
  // An escaped space or line break is a space Pandoc prints.
  const printedPart = (part: string): string =>
    unspaced(printedText(part.replace(QUOTE_MARKERS, '\n').replace(/\\([\s\S])/g, (pair, c: string) => (/\s/.test(c) ? c : pair))));
  for (const m of md.matchAll(escapes)) {
    if (escapedAt(md, m.index) || inSorted(code, m.index)) continue;
    text += printedPart(md.slice(from, m.index));
    marks.push(text.length);
    text += m[0][1];
    from = m.index + 2;
  }
  text += printedPart(md.slice(from));
  return (printed) => {
    const token = unspaced(printed);
    if (token === '') return false;
    for (let at = text.indexOf(token, searched.get(token) ?? 0); at >= 0; at = text.indexOf(token, at + 1)) {
      let found = false;
      for (let i = upperBound(marks, at - 1); i < marks.length && marks[i]! < at + token.length; i += 1) {
        if (passed.has(i)) continue;
        passed.add(i);
        found = true;
      }
      if (!found) continue;
      searched.set(token, at + 1);
      return true;
    }
    searched.set(token, text.length);
    return false;
  };
}

/**
 * Which numeric markers that Pandoc prints between quotation marks it reads
 * no quotation in (guillemets, low-high marks, corner brackets, TeX's
 * quotes, marks typed as character references) are a quotation's own.
 * Nothing checks such a quotation but the grammar's reading of the draft, so
 * a marker there passes only where the grammar read it in a quotation, which
 * is then checked against its source: `inDraft` are the markers the grammar
 * passed over in a quotation, and `inPandocQuotations` those Pandoc prints
 * in a quotation it reads itself, which are passed over where they stand.
 * Pandoc gives no positions, so the rest are matched by their text: each
 * marker of the draft that none of Pandoc's quotations holds passes one
 * printed marker. A copy only Pandoc prints (typed between such marks where
 * the grammar read math, say) still blocks.
 */
function quotedMarkers(inDraft: readonly string[], inPandocQuotations: readonly string[]): (printed: string) => boolean {
  const left = new Map<string, number>();
  const count = (raw: string, n: number): void => {
    const marker = unspaced(asPrinted(oneLine(raw)));
    left.set(marker, (left.get(marker) ?? 0) + n);
  };
  for (const raw of inDraft) count(raw, 1);
  for (const raw of inPandocQuotations) count(raw, -1);
  return passesOnce(left);
}

/**
 * The full stops `md` escapes (`\.`), to tell which entries Pandoc's prose
 * reads whole that the draft says are none: `- Group A\. Participants ...`
 * is no entry for the draft's reading, which needs the full stop after the
 * item's first words, and Pandoc prints it with the backslash dropped. A
 * printed entry is escaped where it opens with the words of a line of the
 * draft up to its escaped full stop. Each escaped full stop passes one
 * entry, so a second copy that only Pandoc prints still blocks. A backslash
 * in code escapes nothing. A block quote's marks are no part of the printed text.
 */
function escapedStops(md: string): (printed: string) => boolean {
  const code = codeRanges(md);
  const openings: string[] = [];
  for (const line of mdLines(md)) {
    const stop = [...line.text.matchAll(/\\\./g)].find((m) => !escapedAt(md, line.start + m.index) && !inSorted(code, line.start + m.index));
    if (stop === undefined) continue;
    const opening = unspaced(asPrinted(line.text.slice(0, stop.index + 2).replace(/^[ \t>]+/, '')));
    if (opening !== '') openings.push(opening);
  }
  return (printed) => {
    const row = unspaced(printed);
    const at = openings.findIndex((opening) => row.startsWith(opening));
    if (at < 0) return false;
    openings.splice(at, 1);
    return true;
  };
}

/** The draft's escapes, each passing the token it is asked about once. */
interface DraftEscapes {
  stopped: (printed: string) => boolean;
  /** Brackets (`\(`, `\[`, `\)`, `\]`), which say a typed citation is none. */
  bracketed: (printed: string) => boolean;
  /** Commas (`\,`), which say a name and year in a citation's own text is none. */
  commaed: (printed: string) => boolean;
  /** Brackets, commas and full stops, any of which says a reference's shape in a note is none. */
  noted: (printed: string) => boolean;
}

/** The escapes of `md`, each kind read when first asked about. */
function draftEscapes(md: string): DraftEscapes {
  const lazy = (read: (md: string) => (printed: string) => boolean): ((printed: string) => boolean) => {
    let passes: ((printed: string) => boolean) | undefined;
    return (printed) => (passes ??= read(md))(printed);
  };
  return {
    stopped: lazy(escapedStops),
    bracketed: lazy((d) => escapedMarks(d, /\\[()[\]]/g)),
    commaed: lazy((d) => escapedMarks(d, /\\,/g)),
    noted: lazy((d) => escapedMarks(d, /\\[()[\].,]/g)),
  };
}

/**
 * Whether the draft's escapes clear `row`, a row of Pandoc's prose, whose
 * token prints as `printed` (asPrinted): a row read whole is cleared by an
 * escaped full stop, a name and year with no bracket that nothing marks as a
 * work by an escaped comma, and any other that is no identifier by an escaped
 * bracket.
 */
function clearedByEscape(row: RawCitation, printed: string, escapes: DraftEscapes): boolean {
  if (row.note) return escapes.noted(printed);
  if (row.whole === true) return row.kind === 'reference' && escapes.stopped(printed);
  if (isIdentifierKind(row.kind)) return false;
  if (row.bare && !row.namesWork && escapes.commaed(printed)) return true;
  // An entry with no bracket is escaped at its comma or full stop.
  if (row.kind === 'reference' && bracketEscape(row.raw) === null) return escapes.noted(printed);
  return escapes.bracketed(printed);
}

/**
 * The rows of Pandoc's prose that head a list of sources that may name
 * something else (`Sources`) and have no entry to head once the escapes `md`
 * holds are read: Pandoc prints an entry the draft escapes (`Group A\.`, `\(2021)`)
 * with the backslash dropped and reads the heading for it, where the draft's
 * own reading finds neither. The heading passes when every row of the lines it
 * is read for passes by an escape of its own: an entry read whole by a full
 * stop (escapedStops), any other by a bracket (DraftEscapes' `bracketed`).
 */
function headingsOfEscapedEntries(rows: readonly RawCitation[], md: string): ReadonlySet<RawCitation> {
  const out = new Set<RawCitation>();
  // Only a row that heads a scope is read, and few drafts have one.
  if (!rows.some((row) => row.scopeEnd !== undefined)) return out;
  const escapes = draftEscapes(md);
  for (const row of rows) {
    if (row.scopeEnd === undefined) continue;
    const entries = rows.filter((r) => r.start >= row.end && r.start < row.scopeEnd!);
    const escapedEntry = (entry: RawCitation): boolean =>
      clearedByEscape(entry, asPrinted(oneLine(entry.raw)), escapes);
    if (entries.length > 0 && entries.every(escapedEntry)) out.add(row);
  }
  return out;
}

/**
 * Whether `row`, a row's token as printed (asPrinted), holds a token read
 * from Pandoc's prose: its text, or, where an object mark stands in it for
 * a formula or a code span the row holds as typed, its parts around each
 * mark, in order. `parts` are those parts, each trimmed.
 */
function holdsPrinted(row: string, parts: readonly string[]): boolean {
  let from = 0;
  for (const part of parts) {
    const at = row.indexOf(part, from);
    if (at < 0) return false;
    from = at + part.length;
  }
  return true;
}

/** The line of `text` around `length` characters at `start`, on one line, cut to about 30 characters each side. */
function excerpt(text: string, start: number, length: number): string {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const nl = text.indexOf('\n', start + length);
  const lineEnd = nl === -1 ? text.length : nl;
  const from = Math.max(lineStart, start - 30);
  const to = Math.min(lineEnd, start + length + 30);
  return `${from > lineStart ? '…' : ''}${oneLine(text.slice(from, to)).trim()}${to < lineEnd ? '…' : ''}`;
}

/**
 * Every key `draftMd` cites, in first-appearance order, in any Pandoc form:
 * clusters with prefixes and locators, `-@key`, and narrative `@key`.
 */
export function pass1CitedKeys(draftMd: string): string[] {
  return citedKeys(findCitations(draftMd));
}

/** How to write a citation that holds a second key, `inner`, so that each work is cited on its own. */
export const secondKeyAdvice = (inner: string): string =>
  'put a semicolon between the works of one bracket, as in [@a; @b], or cite the second outside the brackets; ' +
  `if @${inner} is not a citation, write it as \\@${inner}`;

/**
 * Pass-1 verdicts for a draft: one per cited key, then one per citation that
 * is not a Pandoc citation (typed as text, or a key that does not parse).
 * `bibOrPath` is the bibliography already read (parseBibForPass1), so the
 * verdicts are about the bytes the caller hashed, or the path of a
 * CITATIONS.bib to read. `opts.acknowledgements` are the section's, so an
 * acknowledged retraction reads the same to verify, compile's re-check and
 * anything else that asks.
 *
 * 100% deterministic — no LLM, no narration, no side effects beyond the
 * registry reads.
 */
export async function runPass1(
  draftMd: string,
  bibOrPath: Bib | string,
  opts: Pass1Options = {},
): Promise<Pass1Result[]> {
  const bib = typeof bibOrPath === 'string' ? await readBib(bibOrPath) : bibOrPath;
  const cites = findCitations(draftMd);
  const bracketed = new Set(citedKeys(cites.filter((c) => !c.narrative)));

  const results: Pass1Result[] = [];
  const keys = citedKeys(cites);
  const pandocOnly = (opts.extraKeys ?? []).filter((k) => !keys.includes(k));
  for (const [i, ck] of [...keys, ...pandocOnly].entries()) {
    const r = await verdictForCitekey(ck, bib.entries.get(ck), bib.fields.get(ck), opts);
    // `@word` in running text is a citation to Pandoc; when it was meant as
    // text (a handle), the fix is an escape, not a new source.
    if (r.verdict === 'FABRICATED' && !bib.entries.has(ck) && !bracketed.has(ck)) {
      r.reason += ` — if @${ck} is not a citation, write it as \\@${ck}`;
    }
    // An example list's label is no citation only where a list surely starts
    // and the label stands outside brackets: say so where the key is written
    // as one, since that is what the author can change.
    if (r.verdict === 'FABRICATED' && !bib.entries.has(ck) && writtenAsExample(draftMd, ck)) {
      r.reason += ` — if (@${ck}) labels an example list, start the list at the margin after a blank line, ` +
        'give it a label of letters and digits, refer to it outside square brackets (a reference in a table, or with a [ right after it, ' +
        'is read as a citation, and so is one in a paragraph with a | or a line that ends in dashes), and keep out of the section ' +
        'what Pandoc may read on past a blank line (raw HTML, a TeX command, an unclosed table, fence or rule line, ' +
        'a fence with more than a language after it or with a line in it that starts with [^ or with backticks, ' +
        'a footnote definition with no text on its line) and any key in indented code' +
        (/\r(?!\n|$)/.test(draftMd) ? '; the section also holds a carriage return that ends no line, and no example list is read until it is taken out' : '');
    }
    if (i >= keys.length) r.reason += ' (Pandoc reads this citation where the verifier did not, so it was checked from Pandoc\'s reading)';
    results.push(r);
  }
  // The row key for text that is not a citation is the text itself, on one
  // line: a draft wrapped mid-citation must still give a row compile reads.
  const quotedInDraft: string[] = [];
  const rawRows = findRawCitations(draftMd, cites, opts, quotedInDraft);
  for (const raw of rawRows) {
    results.push({
      citekey: oneLine(raw.raw), verdict: 'RAW_CITATION', titleJW: 0, authorJW: 0,
      reason: rawReason(raw),
    });
  }
  // Pandoc prints a formula its math reader cannot convert as typed, so a
  // DOI-like number or a volume and its pages there is a typed citation, as
  // every other kind but a numeric marker is in any math. The grammar finds
  // those in the draft's own span of math; Pandoc's TeX of the formula is
  // read too, so a formula the grammar reads differently from Pandoc still
  // blocks rather than passing.
  // A token is reported once: not again when a row already names it, as
  // the draft holds it or as Pandoc prints it. `passes` says whether one
  // that no row names is no citation all the same.
  const named = rawRows.map((r) => asPrinted(oneLine(r.raw)));
  const report = (row: Pick<RawCitation, 'kind' | 'raw' | 'bare' | 'namesWork' | 'inFormula' | 'note'>, where: string, passes?: (printed: string) => boolean): void => {
    const { raw } = row;
    const printed = asPrinted(oneLine(raw));
    const parts = printed.split(OBJECT_MARK).map((part) => part.trim());
    if (named.some((n) => holdsPrinted(n, parts)) || passes?.(printed)) return;
    named.push(printed);
    // A whole entry may hold a formula or a code span, which stands in its row as `…`.
    const citekey = oneLine(raw.replaceAll(OBJECT_MARK, '…'));
    results.push({ citekey, verdict: 'RAW_CITATION', titleJW: 0, authorJW: 0, reason: `${rawReason(row)} (${where})` });
  };
  for (const tex of opts.unconvertedMath ?? []) {
    const formula = oneLine(tex).trim();
    const where = `it stands in the formula \`${formula.length > 80 ? `${formula.slice(0, 79)}…` : formula}\`, ` +
      "which Pandoc's math reader cannot convert, so Pandoc prints it as typed";
    for (const raw of rawCitationsInTypedMath(tex)) report(raw, where);
  }
  // Pandoc's prose is read for every kind of typed citation as well, as the
  // grammar reads the draft: one no row names stands where the grammar read
  // the text differently from Pandoc (as math or code, say, or in a spelling
  // it does not know), so it blocks rather than passing. Pandoc prints a
  // typed citation the draft escapes (`\[1]`) with the escape dropped, so one
  // that holds a bracket the draft escapes is none (DraftEscapes' `bracketed`). That
  // holds for the kinds an escaped bracket makes text in a draft: an author
  // and year, a numeric marker, a volume and its pages. An identifier is one
  // whatever brackets it holds (only code says a DOI is text), and so is an
  // entry read as its whole line. A numeric marker between quotation marks
  // Pandoc reads no quotation in is the source's own where the grammar read
  // it in a quotation (quotedMarkers).
  if (opts.pandocProse) {
    const prose = opts.pandocProse;
    const shown = prose.text.replaceAll(OBJECT_MARK, '…');
    const escapes = draftEscapes(draftMd);
    const quotedInProse: string[] = [];
    // The volumes the draft types in a formula it read as math: its reading
    // passes them over, and Pandoc's prose, which holds no math there, reads
    // them as typed, so each passes one printed copy of the same text and a
    // second copy only Pandoc prints is read by what stands before it.
    let inFormulas: ((printed: string) => boolean) | undefined;
    const isInFormula = (printed: string): boolean => (inFormulas ??= passesOnce(volumesInFormulas(draftMd)))(printed);
    const printedRows = rawCitationsInProse(prose, quotedInProse, isInFormula, opts);
    const isQuoted = quotedMarkers(quotedInDraft, quotedInProse);
    const unheaded = headingsOfEscapedEntries(printedRows, draftMd);
    for (const raw of printedRows) {
      const where = `Pandoc prints it as text: "${excerpt(shown, raw.start, raw.raw.length)}", where the verifier's own reading of the draft found none`;
      const quoted = raw.kind === 'numeric' && inSorted(prose.plainQuotations, raw.start);
      const passes = (printed: string): boolean =>
        unheaded.has(raw) || (quoted && isQuoted(printed)) || clearedByEscape(raw, printed, escapes);
      report(raw, where, passes);
    }
  }
  // A link's address stands in no text Pandoc prints, so the targets of the
  // links Pandoc reads are read for an identifier too. A row for one folds
  // into a row that already holds it, or is held by it (the grammar names
  // the address as typed, Pandoc's holds it decoded).
  for (const url of opts.pandocLinks ?? []) {
    const where = "Pandoc reads it as a link's address, where the verifier's own reading of the draft found none";
    for (const [kind, raw] of identifiersInAddress(url)) {
      // A character reference in the address made Pandoc's text: it may hold a control character, which a row never prints.
      report({ kind, raw: raw.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ') }, where, (printed) => named.some((n) => printed.includes(n)));
    }
  }
  for (const q of new Map(uncreditedQuotes(draftMd, cites).map((u) => [u.text, u])).values()) {
    const shown = q.text.length > 80 ? `${q.text.slice(0, 80).trimEnd()}…` : q.text;
    results.push({ citekey: oneLine(`“${shown}”`), verdict: 'UNPARSEABLE', titleJW: 0, authorJW: 0, reason: q.reason });
  }
  for (const u of findUnparseableCitations(draftMd, cites)) {
    results.push({
      citekey: oneLine(u.raw), verdict: 'UNPARSEABLE', titleJW: 0, authorJW: 0,
      reason: u.inner === undefined
        ? 'a bracketed citation with no key that parses (a citekey starts right after @) — fix the key'
        : `a second key, @${u.inner}, stands inside one citation of these brackets: Pandoc reads it as a citation within the citation, ` +
          `which the export neither renders nor lists — ${secondKeyAdvice(u.inner)}`,
    });
  }
  return results;
}

/**
 * RSCH-10 source-freshness probe for a draft (D-10, WARN-only).
 *
 * SEPARATE from `runPass1` by design: this never feeds the blocking verdict
 * path. It reads the same cited keys out of the draft, resolves each
 * to its DOI in `entries` (the bibliography as the caller read it), and probes freshness (a DOI HEAD) advisory-only. A
 * stale DOI produces a WARN row; it can NEVER produce a blocking verdict
 * (PRD §14 / D-10). Retraction is checked by runPass1, and blocks.
 *
 * Returns one FreshnessResult per unique citekey, in draft-appearance order.
 */
export async function runFreshnessForDraft(
  draftMd: string,
  entries: ReadonlyMap<string, BibEntry>,
): Promise<FreshnessResult[]> {
  // The same keys runPass1 checks, so the advisory probe covers what the gate sees.
  return probeFreshnessAll(
    pass1CitedKeys(draftMd).map((ck) => ({ citekey: ck, doi: entries.get(ck)?.DOI ?? null })),
  );
}

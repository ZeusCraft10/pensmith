// bin/lib/research-orchestrator.ts — GEN-03 live-adapter discovery orchestrator.
//
// Fans out the searchable adapters (crossref, openalex, arxiv, pubmed,
// semanticscholar, zotero-mcp — NOT unpaywall.search), aggregates
// SourceCandidate[], merges the records of one work by identifier (the
// discipline's sourcePreference picks whose metadata is kept), then calls the
// candidates it finds. Judging them is the source evaluator's step (an agent
// action, bin/lib/actions/roles.ts), taken from what is kept in CANDIDATES.json.
//
// Load-bearing constraints enforced here:
//   - 'search' in adapter guard: an adapter with no search() is skipped.
//   - unpaywall excluded by name: its search() always returns [] by design.
//   - per-query cap 10 (Pitfall 6 budget; T-12-03).
//   - A search that gets no answer (a transport error, an error status, an
//     unreadable answer) is not "found none": each registry that did not
//     answer is named in a WARN, and when none answered at all
//     RegistriesUnreachableError stops research before anything is kept.
//   - Merge by identifier (DOI, arXiv ID, PMID, PMC ID, ISBN) through
//     groupCandidates in bin/lib/library.ts, the same rule the library stores
//     by. A title alone never merges two records: it cannot tell "Attention
//     is all you need" from "Attention is not all you need". A candidate with
//     no identifier is dropped with a WARN, since nothing could verify it.
//   - A work with a DOI is then stored as its DOI's registry records it
//     (bin/lib/sources/reconcile.ts), the record Pass 1 checks the entry
//     against; a DOI no registry holds is not printed.
//   - SourceCandidateSchema.safeParse per adapter result element (T-11-10).
//   - Injectable adapter-registry seam for offline tests.
//   - Marks each record its own data shows as retracted before merging (no
//     request is made); does NOT write the library — bin/cli/research.ts does.
//   - Asks no model: the registries are all it reaches, so it runs the same
//     inside Claude Code as in a terminal.
//
// Threat mitigations:
//   T-12-03: per-query limit cap = 10; dedup BEFORE anything is kept for the evaluator.
//   T-12-04: 'search' in adapter guard.
//   T-12-05: no new fetch surface — all network via existing adapter modules.

import { sources } from './sources/index.js';
import { SourceCandidateSchema, type SourceCandidate } from './schemas/source-candidate.js';
import { assignUniqueCitekeys } from './bibtex-write.js';
import { groupCandidates } from './library.js';
import { crossCheckRetractions } from './sources/retraction-cross-check.js';
import { reconcileWithRegistry } from './sources/reconcile.js';
import { disciplinePreset } from './citations.js';
import { isOfflineMode, OFFLINE_SKIP_NOTE } from './network-mode.js';
import { SearchUnavailableError } from './sources/work-record.js';
import { failureList } from './verify/resolve.js';

// ---------------------------------------------------------------------------
// Injectable adapter registry seam (mirrors zotero-mcp.ts setZoteroClientForTest).
// Tests inject a fake registry via the optional parameter — production uses the
// real `sources` registry from sources/index.ts.
// ---------------------------------------------------------------------------

/**
 * Minimal adapter shape required by the orchestrator fan-out. Adapters that
 * expose `search` are included in the fan-out; others are excluded.
 */
export interface SearchableAdapter {
  search(query: string, opts?: { limit?: number }): Promise<SourceCandidate[]>;
  /** False when the adapter cannot be asked now (Zotero with no client wired); absent means it can. */
  searchable?(): boolean;
}

/** Registry type accepted by runResearchOrchestrator for DI. */
export type AdapterRegistry = Record<string, SearchableAdapter | { fetchById?: unknown }>;

/**
 * No registry answered any search: each failed, answered with an error status
 * or could not be read. That says nothing about what they hold, so research
 * keeps nothing and is not done. `failures` names each registry and why.
 */
export class RegistriesUnreachableError extends Error {
  readonly failures: ReadonlyArray<{ registry: string; detail: string }>;
  constructor(failures: ReadonlyArray<{ registry: string; detail: string }>) {
    super(`none of the registries could be searched (${failureList(failures)})`);
    this.name = 'RegistriesUnreachableError';
    this.failures = failures;
  }
}

/** The registry a search failure names, and why it gave no answer. */
function searchFailure(adapterName: string, err: unknown): { registry: string; detail: string } {
  if (err instanceof SearchUnavailableError) return { registry: err.registry, detail: err.detail };
  return { registry: adapterName, detail: err instanceof Error ? err.message : String(err) };
}

// ---------------------------------------------------------------------------
// Source preference
// ---------------------------------------------------------------------------

/**
 * The discipline's `sourcePreference` from templates/presets/disciplines.json
 * (an unknown discipline uses `other`): which source's record of a work is
 * kept when several return it. Empty when the presets cannot be read.
 */
export function sourcePreferenceFor(discipline: string): string[] {
  const pref = disciplinePreset(discipline)?.['sourcePreference'];
  return Array.isArray(pref) ? pref.filter((s): s is string => typeof s === 'string') : [];
}

// ---------------------------------------------------------------------------
// Options shape
// ---------------------------------------------------------------------------

export interface ResearchOrchestratorOptions {
  /** Assignment text (full INTAKE.md content or raw assignment). */
  assignment: string;
  /** Topic phrase for query context. */
  topic: string;
  /** INTK-03 discipline slug (e.g. 'computer-science', 'other'). */
  discipline: string;
  /**
   * Test-only: injectable adapter registry seam.
   * Defaults to the production `sources` registry from sources/index.ts.
   * Pass an object with adapters exposing `search()` to override for offline tests.
   */
  __adapterRegistry?: AdapterRegistry;
  /**
   * Test-only: force the candidate array returned by the fan-out (bypasses
   * adapter network entirely). Used by the zero-candidate degenerate test.
   */
  __forceCandidates?: SourceCandidate[];
}

// ---------------------------------------------------------------------------
// Main export: runResearchOrchestrator
// ---------------------------------------------------------------------------

/**
 * Fan out the searchable adapters, aggregate, and dedup the candidates found.
 *
 * This function:
 *   1. Selects the searchable adapter set (adapters with a search(),
 *      excludes unpaywall by name — its search() always returns []).
 *   2. Each adapter calls search(query, {limit:10}) for the chosen scope's queries,
 *      one after another; the adapters run at the same time.
 *   3. Notes each search that gets no answer: a WARN names the registry, and
 *      when no registry answered any search, RegistriesUnreachableError.
 *   4. Validates each result through SourceCandidateSchema.safeParse (T-11-10).
 *   5. Merges the records of one work by identifier (groupCandidates), keeping
 *      the discipline's preferred source's metadata; drops candidates with none.
 *   6. Returns the SourceCandidate[] found, each under a citekey of its own.
 *
 * Does NOT judge them and does NOT write the library: the source evaluator
 * keeps what it names, and bin/cli/research.ts writes the library after the
 * user approves the candidates.
 *
 * @param queries  Array of query strings from the chosen topic-disambiguator scope.
 * @param opts     Orchestrator options including topic/discipline context.
 */
export async function runResearchOrchestrator(
  opts: ResearchOrchestratorOptions,
): Promise<SourceCandidate[]>;

/**
 * Overload: called from research.ts with explicit queries + opts.
 */
export async function runResearchOrchestrator(
  queries: string[],
  opts: Pick<ResearchOrchestratorOptions, 'discipline' | '__adapterRegistry'>,
): Promise<SourceCandidate[]>;

export async function runResearchOrchestrator(
  queriesOrOpts: string[] | ResearchOrchestratorOptions,
  optsArg?: Pick<ResearchOrchestratorOptions, 'discipline' | '__adapterRegistry'>,
): Promise<SourceCandidate[]> {
  // Normalize overloads.
  let queries: string[];
  let discipline: string;
  let adapterRegistry: AdapterRegistry;
  let forceCandidates: SourceCandidate[] | undefined;

  if (Array.isArray(queriesOrOpts)) {
    // Called from research.ts with (queries[], opts).
    queries = queriesOrOpts;
    discipline = optsArg!.discipline;
    adapterRegistry = optsArg?.__adapterRegistry ?? (sources as AdapterRegistry);
    forceCandidates = undefined;
  } else {
    // Called from tests with a single opts object.
    const singleOpts = queriesOrOpts;
    discipline = singleOpts.discipline;
    adapterRegistry = singleOpts.__adapterRegistry ?? (sources as AdapterRegistry);
    forceCandidates = singleOpts.__forceCandidates;
    // When called from tests without explicit queries, derive a default query
    // from the topic string (the topic-disambiguator step belongs to research.ts).
    queries = [singleOpts.topic];
  }

  // Offline: no adapter may be queried. Say so instead of reporting "0 found".
  if (isOfflineMode()) {
    process.stderr.write(`pensmith research: source discovery ${OFFLINE_SKIP_NOTE} — no registry was queried.\n`);
    return [];
  }

  // Short-circuit: test-only forced candidates (zero-candidate path simulation).
  if (forceCandidates !== undefined) {
    if (forceCandidates.length === 0) {
      process.stderr.write(
        `pensmith research: WARN — 0 candidates found across all adapters (forced empty).\n`,
      );
    }
    return forceCandidates;
  }

  // Build the searchable adapter set.
  // Guard 1: 'search' in adapter (T-12-04).
  // Guard 2: name !== 'unpaywall' — its search() always returns [] by design.
  // Guard 3: an adapter that cannot be asked now (Zotero with no client).
  const searchableEntries = Object.entries(adapterRegistry).filter(
    (e): e is [string, SearchableAdapter] =>
      e[0] !== 'unpaywall' && 'search' in e[1] && (e[1] as SearchableAdapter).searchable?.() !== false,
  );

  // Fan-out: every registry works through the queries on its own, all at once,
  // so that one registry's pauses hold no other. Its own searches go one after
  // another (bin/lib/pacing.ts paces them). A search with no answer is noted,
  // never read as "found none".
  const asked = await Promise.all(
    searchableEntries.map(async ([adapterName, adapter]) => {
      // Async, so that a search that throws instead of rejecting is noted too.
      const search = async (query: string): Promise<SourceCandidate[]> => adapter.search(query, { limit: 10 });
      const answers: PromiseSettledResult<SourceCandidate[]>[] = [];
      for (const query of queries) answers.push(...await Promise.allSettled([search(query)]));
      return { adapterName, answers };
    }),
  );

  // Read back query by query, and within a query in the registry order,
  // whatever answered first: what is merged, which record leads and the order
  // of the warnings depend on it.
  const allRaw: SourceCandidate[] = [];
  let anyAnswered = false;
  const failed = new Map<string, { registry: string; details: string[]; searches: number }>();

  for (let q = 0; q < queries.length; q++) {
    for (const { adapterName, answers } of asked) {
      const answer = answers[q]!;
      if (answer.status === 'rejected') {
        const f = searchFailure(adapterName, answer.reason);
        const seen = failed.get(adapterName) ?? { registry: f.registry, details: [], searches: 0 };
        seen.searches += 1;
        if (!seen.details.includes(f.detail)) seen.details.push(f.detail);
        failed.set(adapterName, seen);
        continue;
      }
      anyAnswered = true;
      // Validate each result through SourceCandidateSchema.safeParse (T-11-10).
      for (const item of answer.value) {
        const parsed = SourceCandidateSchema.safeParse(item);
        if (parsed.success) {
          allRaw.push(parsed.data);
        } else {
          process.stderr.write(
            `pensmith research: WARN — adapter "${adapterName}" returned a candidate ` +
            `that failed SourceCandidateSchema validation (dropped): ` +
            `${parsed.error.message.slice(0, 120)}\n`,
          );
        }
      }
    }
  }

  if (!anyAnswered && failed.size > 0) {
    throw new RegistriesUnreachableError([...failed.values()].map((f) => ({ registry: f.registry, detail: f.details.join(', ') })));
  }
  for (const f of failed.values()) {
    process.stderr.write(
      `pensmith research: WARN — ${f.registry} could not be searched (${f.details.join(', ')}) for ` +
      `${f.searches} of ${queries.length} quer${queries.length === 1 ? 'y' : 'ies'}; its works are missing from these results.\n`,
    );
  }

  if (allRaw.length === 0) {
    process.stderr.write(
      `pensmith research: WARN — 0 candidates found across all adapters for queries: ` +
      `${queries.slice(0, 3).join(', ')}${queries.length > 3 ? ' ...' : ''}.\n`,
    );
    return [];
  }

  // Each record says for itself whether the work is retracted; that is read
  // before the records of one work are merged, so a retraction only a
  // non-preferred source's record shows is kept.
  crossCheckRetractions(allRaw);
  // One candidate per work: records sharing an identifier are merged.
  const { works: grouped, skipped } = groupCandidates(allRaw, sourcePreferenceFor(discipline));
  if (skipped.length > 0) {
    process.stderr.write(
      `pensmith research: WARN — ${skipped.length} candidate(s) had no DOI, arXiv ID, PubMed ID or ISBN of their own ` +
      `(a chapter's ISBN is its book's) and were left out: nothing could verify them.\n`,
    );
  }
  // What is stored is what Pass 1 will compare the entry with: the record the
  // work's DOI names, not a PubMed or OpenAlex record of it. Asked here, so
  // the approval gate shows the works as they will be stored.
  const works: SourceCandidate[] = [];
  for (const r of await reconcileWithRegistry(grouped)) {
    if (r.warning) process.stderr.write(`pensmith research: WARN — ${r.warning}\n`);
    if (r.work) works.push(r.work);
  }

  // Citekeys unique across the run: the approval gate filters by them. They
  // are provisional; the library gives each work the key it keeps (an earlier
  // run's key for a work it already holds).
  return assignUniqueCitekeys(works);
}

/**
 * Alias exported as `runResearchDiscovery` for research.ts import compatibility.
 * Both names point to the same implementation.
 */
export const runResearchDiscovery = runResearchOrchestrator;

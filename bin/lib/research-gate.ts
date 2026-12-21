// bin/lib/research-gate.ts — research's two decisions: which scope to search, and which sources to keep.
//
// Neither is the user's yet when it is proposed. The disambiguator's accepted
// answer opens the scope decision, and the evaluator's opens the sources
// decision (actions/roles.ts), each unanswered and bound to the intake it was
// made for; `pensmith research` applies each once the user has answered it
// (bin/cli/research.ts). What a step writes of the paper when it opens one is
// its own file under `.paper/research/`, and nothing else: no approval line,
// no library entry.

import { researchBinding } from './gate-binding.js';
import { closeGate, gateStillApplies, openGate, readGate, writeGateArgs, type GateName, type GateRecord } from './gates.js';
import { readIntake } from './intake-record.js';
import { dropFound, fallbackScopes, modelRoleOf, researchStep, ScopeSchema, writeEvaluation, writeScopes, type CandidatesFile, type EvaluationFile, type ResearchStep, type Scope } from './research-store.js';
import { SourceCandidateSchema } from './schemas/source-candidate.js';
import { z } from 'zod';

/** The name each decision's pending line is printed under. */
export const SCOPE_PENDING = 'research-scope';
export const SOURCES_PENDING = 'research-candidates';

/** What the scope decision keeps while it waits for the user. */
export const ScopesKeptSchema = z.object({ scopes: z.array(ScopeSchema).min(1) });

/** The candidates the sources decision keeps while it waits for the user. */
export const KeptCandidatesSchema = z.object({
  candidates: z.array(SourceCandidateSchema).min(1),
  evaluated: z.boolean(),
  /** When not evaluated: true when the evaluator kept none, false when it gave no usable answer. */
  kept_none: z.boolean().optional(),
  scope: z.string(),
});
export type KeptCandidates = z.infer<typeof KeptCandidatesSchema>;

/**
 * Why none of the candidates is chosen for the user, or null when the
 * evaluator chose some. A choice kept by an earlier build does not say which.
 */
export function noneChosenBecause(kept: { evaluated: boolean; kept_none?: boolean | undefined }): string | null {
  if (kept.evaluated) return null;
  if (kept.kept_none === undefined) return 'The source evaluator chose none of them';
  return kept.kept_none ? 'The source evaluator kept none of them' : 'The source evaluator gave no usable answer';
}

/** What the candidate decision shows: each candidate in brief. */
export function candidatesShown(kept: KeptCandidates): Record<string, unknown> {
  const candidates = kept.candidates.map((c) => ({
    key: c.citekey, source: c.source, title: c.title, authors: c.authors.slice(0, 3), year: c.year ?? null,
    ...(c.doi ? { doi: c.doi } : {}), ...(c.retracted ? { retracted: true } : {}),
  }));
  return { scope: kept.scope, evaluated: kept.evaluated, candidates };
}

/**
 * The decision kept for `gate` while it is about the intake as it is and holds
 * what its schema says: the one the user is to answer. Reads only. A decision
 * that is not (it was made for an intake that has changed, or cannot be read)
 * is not the user's to answer.
 */
export function waitingDecision<S extends z.ZodTypeAny>(root: string, gate: GateName, schema: S): { record: GateRecord; kept: z.infer<S> } | null {
  const record = readGate(root, gate);
  if (record === null) return null;
  const kept = schema.safeParse(record.payload);
  return kept.success && gateStillApplies(record, researchBinding(root)) ? { record, kept: kept.data as z.infer<S> } : null;
}

/**
 * The step research is at: a decision kept for the user that still applies
 * comes first (the command takes it before the files), else the step the
 * files say is next. The command, its dry run and the question of whether it
 * would ask a model all take it from here.
 */
export function researchStage(root: string): ResearchStep['step'] {
  if (waitingDecision(root, 'research-candidates', KeptCandidatesSchema) !== null) return 'choose-sources';
  if (waitingDecision(root, 'research-scope', ScopesKeptSchema) !== null) return 'choose-scope';
  return researchStep(root).step;
}

/** Whether `stage` asks a model: it proposes the search scopes, or judges what was found. */
export const asksAModel = (stage: ResearchStep['step']): boolean => modelRoleOf(stage) !== null;

/** Keep the choice among `scopes` for the user. `queries` is the `--queries` it is asked under, if one was given. */
export function openScopeGate(root: string, scopes: Scope[], queries?: string): Promise<GateRecord> {
  return openGate(root, {
    gate: 'research-scope',
    args: queries === undefined ? {} : { queries },
    summary: 'Which search scope should research use?',
    options: scopes.map((sc) => sc.label),
    default: [scopes[0]!.label],
    binding: researchBinding(root),
    payload: { scopes },
    shown: { pending: SCOPE_PENDING, extra: { scopes } },
  });
}

/**
 * Keep the scopes research is to search under. One scope is the choice, made;
 * several are kept for the user, with the decision that asks them. What an
 * earlier proposal found, and what was made of it, is dropped with it. The
 * topic as the one query is a `fallback`: no model gave a scope that could be
 * used.
 */
export async function keepScopes(root: string, scopes: Scope[], opts: { fallback?: boolean } = {}): Promise<void> {
  await dropFound(root);
  await closeGate(root, 'research-candidates');
  await writeScopes(root, { scopes, chosen: scopes.length === 1 ? 1 : null, ...(opts.fallback === true ? { fallback: true } : {}) });
  if (scopes.length === 1) await closeGate(root, 'research-scope');
  else await openScopeGate(root, scopes);
}

/** Keep the topic of the intake as the one scope, for when the disambiguator gave none that could be used. */
export function keepFallbackScope(root: string): Promise<void> {
  return keepScopes(root, fallbackScopes(readIntake(root)?.topic ?? ''), { fallback: true });
}

/**
 * The candidates the sources decision offers, and what it says of them: the
 * ones the evaluator kept, all chosen; or, when it kept none or gave no usable
 * answer, every one, none chosen. A run with no evaluator (PENSMITH_NO_LLM)
 * offers all of them as kept.
 */
export function keptCandidates(found: CandidatesFile, evaluation: EvaluationFile): KeptCandidates {
  const kept = new Set(evaluation.kept);
  const judged = evaluation.outcome === 'kept' || evaluation.outcome === 'unjudged';
  const offered = (judged ? found.candidates.filter((c) => kept.has(c.id)) : found.candidates).map((c) => c.candidate);
  return {
    candidates: offered,
    evaluated: judged,
    ...(judged ? {} : { kept_none: evaluation.outcome === 'kept_none' }),
    scope: found.scope,
  };
}

/** Keep the choice of sources for the user, for the candidates `kept` offers. */
export function openSourcesGate(root: string, kept: KeptCandidates, queries?: string): Promise<GateRecord> {
  const because = noneChosenBecause(kept);
  const keys = kept.candidates.map((c) => c.citekey);
  return openGate(root, {
    gate: 'research-candidates',
    args: queries === undefined ? {} : { queries },
    summary: `Which of the ${kept.candidates.length} candidate sources should the library keep?` + (because ? ` ${because}, so none is chosen for you.` : ''),
    options: keys,
    multiple: true,
    default: kept.evaluated ? keys : [],
    binding: researchBinding(root),
    payload: kept,
    shown: { pending: SOURCES_PENDING, extra: candidatesShown(kept) },
  });
}

/**
 * Keep what the evaluator made of the candidates in `found` (whose file
 * hashes to `sha256`): the evaluation, and the sources decision it opens. The
 * ids it kept, or none.
 */
export async function keepEvaluation(
  root: string,
  found: CandidatesFile,
  sha256: string,
  outcome: EvaluationFile['outcome'],
  kept: readonly string[],
): Promise<GateRecord> {
  const evaluation: EvaluationFile = { $schemaVersion: 1, candidates_sha256: sha256, outcome, kept: [...kept] };
  await writeEvaluation(root, evaluation);
  return openSourcesGate(root, keptCandidates(found, evaluation));
}

/** Stamp `queries` on the decision `record`, which keeps its ref: the step that answers it searches under it. */
export function askedUnder(root: string, record: GateRecord, queries: unknown): Promise<GateRecord> {
  return typeof queries === 'string' && record.args['queries'] !== queries ? writeGateArgs(root, record, { ...record.args, queries }) : Promise.resolve(record);
}

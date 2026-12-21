// bin/lib/research-store.ts — what research keeps between its steps.
//
// Research is three steps that can each stop and be taken up again, in either
// tier: the topic disambiguator proposes the search scopes, the registries are
// searched under the one that is chosen, and the source evaluator judges what
// was found. What each step leaves is a file under `.paper/research/`:
//
//   SCOPES.json      the scopes proposed, and the number of the one chosen
//   CANDIDATES.json  what the chosen scope's searches found, each under an id (c1, c2, ...)
//   EVALUATION.json  which of those the evaluator kept. Only the engine writes it, from an
//                    answer that passed its checks (actions/roles.ts) or from a step that
//                    found none to be had.
//
// Each file says what it is about, the intake and then the file before it, so
// that one made for something that has since changed is not taken for the
// next step's input: the step that follows is told by the files as they are
// (`researchStep`), and nothing else.

import { z } from 'zod';
import { readFileOrNullSync, removePath } from './atomic-write.js';
import { researchBinding } from './gate-binding.js';
import { readJsonRecord, writeJsonRecord } from './json-record.js';
import { researchCandidatesFile, researchEvaluationFile, researchScopesFile } from './paths.js';
import { SourceCandidateSchema } from './schemas/source-candidate.js';
import { sha256 } from './verify/verification-record.js';

// ---- the scopes ----

export const ScopeSchema = z.object({
  label: z.string().min(1),
  queries: z.array(z.string().min(1)).min(1),
});
export type Scope = z.infer<typeof ScopeSchema>;

const ScopesFileSchema = z.object({
  $schemaVersion: z.literal(1),
  /** The intake the scopes were proposed for. */
  intake_sha256: z.string().nullable(),
  scopes: z.array(ScopeSchema).min(1),
  /** The number (from 1) of the scope chosen; null while the choice waits. */
  chosen: z.number().int().min(1).nullable(),
  /** True when no usable proposal was had, and the topic stands as the one scope. */
  fallback: z.boolean().optional(),
  /** The `--queries` the choice was made under, which the search is made under. */
  queries: z.string().optional(),
}).strict().refine((f) => f.chosen === null || f.chosen <= f.scopes.length, 'the scope chosen is not in the list');
export type ScopesFile = z.infer<typeof ScopesFileSchema>;

/** The scopes research keeps, when they are for the intake as it is now. */
export function readScopes(root: string): ScopesFile | null {
  const file = readJsonRecord(researchScopesFile(root), ScopesFileSchema);
  return file !== null && file.intake_sha256 === researchBinding(root).intake_sha256 ? file : null;
}

export async function writeScopes(root: string, file: Omit<ScopesFile, '$schemaVersion' | 'intake_sha256'>): Promise<void> {
  await writeJsonRecord(researchScopesFile(root), ScopesFileSchema, { $schemaVersion: 1, intake_sha256: researchBinding(root).intake_sha256, ...file });
}

/** The scope the file chose, or null while the choice waits. */
export function chosenScope(file: ScopesFile): Scope | null {
  return file.chosen === null ? null : file.scopes[file.chosen - 1]!;
}

/** The topic as the one query, for when no scope could be had of the model. */
export function fallbackScopes(topic: string): Scope[] {
  return [{ label: 'auto', queries: [topic || 'research'] }];
}

// ---- the candidates ----

const CandidatesFileSchema = z.object({
  $schemaVersion: z.literal(1),
  intake_sha256: z.string().nullable(),
  /** The label of the scope searched, and the queries of it that were. */
  scope: z.string().min(1),
  searched: z.array(z.string().min(1)),
  candidates: z.array(z.object({ id: z.string().regex(/^c[1-9]\d*$/), candidate: SourceCandidateSchema }).strict()),
}).strict();
export type CandidatesFile = z.infer<typeof CandidatesFileSchema>;

/** What was found, and the hash of the file it is in, when it is for the intake as it is now and holds some. */
export function readCandidates(root: string): { file: CandidatesFile; sha256: string } | null {
  // One read: the hash is of the bytes the record was parsed from.
  const bytes = readFileOrNullSync(researchCandidatesFile(root));
  if (bytes === null) return null;
  let file: CandidatesFile;
  try {
    file = CandidatesFileSchema.parse(JSON.parse(bytes.toString('utf8')));
  } catch {
    return null;
  }
  return file.intake_sha256 === researchBinding(root).intake_sha256 && file.candidates.length > 0 ? { file, sha256: sha256(bytes) } : null;
}

/**
 * Keep what the searches found. A candidate's `raw`, the registry's own
 * record, is left out: nothing reads it once the search is over (a retraction
 * it shows is already in `retracted`), and it is many times the rest.
 */
export async function writeCandidates(root: string, found: Omit<CandidatesFile, '$schemaVersion' | 'intake_sha256'>): Promise<void> {
  const candidates = found.candidates.map(({ id, candidate }) => ({ id, candidate: { ...candidate, raw: undefined } }));
  await writeJsonRecord(researchCandidatesFile(root), CandidatesFileSchema, { $schemaVersion: 1, intake_sha256: researchBinding(root).intake_sha256, ...found, candidates });
}

// ---- the evaluation ----

/**
 * How the evaluation ended: it kept some, it kept none, its answer could not
 * be used, or no evaluator ran (PENSMITH_NO_LLM) and every candidate goes on
 * unjudged.
 */
export const EVALUATION_OUTCOMES = ['kept', 'kept_none', 'unusable', 'unjudged'] as const;

const EvaluationFileSchema = z.object({
  $schemaVersion: z.literal(1),
  /** The hash of the CANDIDATES.json it judged. */
  candidates_sha256: z.string(),
  outcome: z.enum(EVALUATION_OUTCOMES),
  /** The ids kept. */
  kept: z.array(z.string()),
}).strict();
export type EvaluationFile = z.infer<typeof EvaluationFileSchema>;

/**
 * Whether `evaluation` says what the candidates in `found` can bear out: it
 * names each id it keeps once, and every one is among the candidates. A
 * judgement that kept some (or, unjudged, passed them all on) keeps at least
 * one; one that kept none, or could not be had, keeps none and offers every
 * candidate. The decision opened from it takes its options from the ids, and
 * has none to offer from an empty list.
 */
function bearsOut(evaluation: EvaluationFile, found: CandidatesFile): boolean {
  const ids = new Set(found.candidates.map((c) => c.id));
  const kept = new Set(evaluation.kept);
  if (kept.size !== evaluation.kept.length || evaluation.kept.some((id) => !ids.has(id))) return false;
  return (evaluation.outcome === 'kept' || evaluation.outcome === 'unjudged') === (evaluation.kept.length > 0);
}

/**
 * The evaluation of the candidates `found` holds (the file read, and the hash
 * of it), or null: none is kept, it judged other candidates, or it says what
 * these do not bear out. A file only the engine writes can still be changed
 * or damaged by hand; one that fails is as good as none, and the candidates
 * are judged again.
 */
export function readEvaluation(root: string, found: { file: CandidatesFile; sha256: string }): EvaluationFile | null {
  const file = readJsonRecord(researchEvaluationFile(root), EvaluationFileSchema);
  return file !== null && file.candidates_sha256 === found.sha256 && bearsOut(file, found.file) ? file : null;
}

export async function writeEvaluation(root: string, file: Omit<EvaluationFile, '$schemaVersion'>): Promise<void> {
  await writeJsonRecord(researchEvaluationFile(root), EvaluationFileSchema, { $schemaVersion: 1, ...file });
}

/** Take away what was found, and what was made of it: the scopes stay. */
export async function dropFound(root: string): Promise<void> {
  for (const file of [researchEvaluationFile(root), researchCandidatesFile(root)]) await removePath(file);
}

/** Take away what research kept for its steps: the next research starts from the topic. */
export async function dropResearchFiles(root: string): Promise<void> {
  await dropFound(root);
  await removePath(researchScopesFile(root));
}

// ---- the step research is at ----

/** Which step research is at, from the files as they are. */
export type ResearchStep =
  /** No scopes are kept for this intake: the disambiguator proposes them. */
  | { step: 'scopes' }
  /** Several scopes are kept, and none is chosen. */
  | { step: 'choose-scope'; scopes: ScopesFile }
  /** A scope is chosen, and the registries are not searched for it. */
  | { step: 'search'; scopes: ScopesFile; scope: Scope }
  /** What was found is kept, and not judged. */
  | { step: 'evaluate'; found: CandidatesFile; sha256: string }
  /** What was found is judged, and the choice of what to keep is the user's. */
  | { step: 'choose-sources'; found: CandidatesFile; evaluation: EvaluationFile };

/** The steps research goes through, in order. */
export const RESEARCH_STAGES = ['scopes', 'choose-scope', 'search', 'evaluate', 'choose-sources'] as const satisfies ReadonlyArray<ResearchStep['step']>;

/** The role whose work (an agent action) each step that asks a model is; the other steps ask none. */
export const MODEL_ROLES = { scopes: 'topic-disambiguator', evaluate: 'source-evaluator' } as const;

/** The role a model does `step` in, or null when `step` asks none. */
export function modelRoleOf(step: ResearchStep['step']): (typeof MODEL_ROLES)[keyof typeof MODEL_ROLES] | null {
  return Object.hasOwn(MODEL_ROLES, step) ? MODEL_ROLES[step as keyof typeof MODEL_ROLES] : null;
}

/**
 * The step research is at. It reads files only, and does not look at the
 * decisions kept for the user: a decision the files still hold is the user's
 * to answer first (the resolver and the verb look at them before this).
 */
export function researchStep(root: string): ResearchStep {
  const scopes = readScopes(root);
  if (scopes === null) return { step: 'scopes' };
  const scope = chosenScope(scopes);
  if (scope === null) return { step: 'choose-scope', scopes };
  const found = readCandidates(root);
  if (found === null || found.file.scope !== scope.label) return { step: 'search', scopes, scope };
  const evaluation = readEvaluation(root, found);
  return evaluation === null ? { step: 'evaluate', found: found.file, sha256: found.sha256 } : { step: 'choose-sources', found: found.file, evaluation };
}

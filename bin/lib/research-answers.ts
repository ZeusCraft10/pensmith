// bin/lib/research-answers.ts — what research's two model steps answer, and what is wrong with an answer.
//
// The schemas are written with zod's v4 API: a model is asked to follow the
// JSON Schema made of them (bin/lib/schemas/model-json.ts), and the same
// schema checks what comes back. That is why a scope's shape is written here
// again and not taken from ScopeSchema (research-store.ts, zod 3): the two
// describe the same {label, queries}.

import { z } from 'zod/v4';
import { quotedText } from './printable.js';

/** What the topic disambiguator answers: the scopes it proposes, each a label and the queries to search under it. */
export const ScopesAnswerSchema = z.object({
  scopes: z.array(z.object({
    label: z.string().min(1),
    queries: z.array(z.string().min(1)).min(1),
  })).min(1),
});
export type ScopesAnswer = z.infer<typeof ScopesAnswerSchema>;

/**
 * Every reason `answer` cannot be used. A scope is chosen by its label in the
 * question and by its place in the list in the log, so two scopes that read
 * alike could not be told apart, and a label is typed as a word of the
 * command that records the choice, so it starts with a letter or a digit: one
 * that starts with a dash (of any kind) is read there as an option, and one
 * that starts with a space, a bracket or a quotation mark is not safe to type.
 */
export function scopeProblems(answer: ScopesAnswer): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  const untypable = new Set<string>();
  for (const { label } of answer.scopes) {
    (seen.has(label) ? repeated : seen).add(label);
    if (label !== '' && !/^[\p{L}\p{N}]/u.test(label)) untypable.add(label);
  }
  return [
    ...[...untypable].map((label) => `the scope label ${quotedText(label)} must start with a letter or a digit`),
    ...[...repeated].map((label) => `more than one scope is labelled ${quotedText(label)}; give each scope a label of its own`),
  ];
}

/** What the source evaluator returns: one verdict per candidate, by the id it was shown. */
export const EvaluationSchema = z.object({
  verdicts: z.array(z.object({ id: z.string(), keep: z.boolean(), reason: z.string() }).strict()),
}).strict();
export type Evaluation = z.infer<typeof EvaluationSchema>;

/** Every reason `e` is not one verdict for each of `ids`; empty when it is. */
export function evaluationProblems(e: Evaluation, ids: readonly string[]): string[] {
  const known = new Set(ids);
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const v of e.verdicts) {
    if (!known.has(v.id)) problems.push(`${v.id} is not the id of any candidate`);
    else if (seen.has(v.id)) problems.push(`${v.id} has more than one verdict`);
    seen.add(v.id);
  }
  const missing = ids.filter((id) => !seen.has(id));
  if (missing.length > 0) problems.push(`no verdict for ${missing.join(', ')}; give one for every candidate`);
  return problems;
}

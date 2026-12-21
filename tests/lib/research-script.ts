// tests/lib/research-script.ts — what the scripted topic disambiguator and
// source evaluator answer.
//
// One function gives each answer, so a terminal's scripted model
// (tests/lib/research-steps-generator.ts, loaded into the CLI process) and a
// test that plays the worker inside Claude Code (tests/lib/tier1-sim.ts)
// answer the same request the same way.
//
// Not a test file (the runner collects only *.test.ts).

import { fencedBlocks } from './fence.js';
import type { RequestText } from './scripted-model.js';

/** The query of the recorded answer (tests/fixtures/cassettes/crossref/synthetic-research-rerun.json). */
export const RECORDED_QUERY = 'citekey stability first run';

/** An intake whose topic is the recorded query: the paper research runs on. */
export const RESEARCH_INTAKE = `# Intake\n\nTopic: ${RECORDED_QUERY}\nDiscipline: other\n`;

/** Two scopes: the first with the query that has a recorded answer, the second with one no registry has. */
export const DEFAULT_SCOPES = [
  { label: 'recorded works', queries: [RECORDED_QUERY] },
  { label: 'another reading', queries: ['another reading nobody recorded'] },
];

/** The scopes for the disambiguator's request. */
export const scopesAnswer = (scopes: unknown = DEFAULT_SCOPES): unknown => ({ scopes });

/**
 * The verdicts for the evaluator's request `req`: one for each candidate it
 * shows, keeping them all. `keep` picks which others to keep by position.
 */
export function evaluationAnswer(req: RequestText, keep: (position: number) => boolean = () => true): unknown {
  const block = fencedBlocks(req.system).find((b) => b.includes('"id"'));
  const shown = block ? (JSON.parse(block) as Array<{ id: string }>) : [];
  return { verdicts: shown.map((c, i) => ({ id: c.id, keep: keep(i), reason: 'scripted' })) };
}

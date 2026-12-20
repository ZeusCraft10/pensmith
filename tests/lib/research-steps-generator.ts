// tests/lib/research-steps-generator.ts — the scripted model for
// tests/research-steps.test.ts, loaded into the CLI process with
// `node --import`.
//
// The topic disambiguator proposes the scopes RESEARCH_STEPS_SCOPES holds (a
// JSON array of `{label, queries}`); without it two scopes, the first with a
// query Crossref and OpenAlex have a recorded answer for
// (tests/fixtures/cassettes/crossref/synthetic-research-rerun.json) and the
// second with one no registry has. The source evaluator answers by
// RESEARCH_STEPS_KEEP: `all` (the default), `none`, `first` (c1 only), `prose`
// (text that is no JSON) or `unknown` (a verdict for an id it was not shown).
//
// Every request is logged by the scripted model to the file
// PENSMITH_JOURNEY_LOG names, so a test can count the calls a run made.
//
// Not a test file (the runner collects only *.test.ts).

import { fencedBlocks } from './fence.js';
import { installScriptedModel } from './scripted-model.js';

/** The query of the recorded answer. */
export const RECORDED_QUERY = 'citekey stability first run';

export const DEFAULT_SCOPES = [
  { label: 'recorded works', queries: [RECORDED_QUERY] },
  { label: 'another reading', queries: ['another reading nobody recorded'] },
];

installScriptedModel((req, step) => {
  if (step === 'research') {
    return { scopes: JSON.parse(process.env['RESEARCH_STEPS_SCOPES'] ?? 'null') ?? DEFAULT_SCOPES };
  }
  if (step === 'evaluate') {
    const mode = process.env['RESEARCH_STEPS_KEEP'] ?? 'all';
    if (mode === 'prose') return 'Sure! I would keep all of them.';
    const block = fencedBlocks(req.system).find((b) => b.includes('"id"'));
    const shown = block ? (JSON.parse(block) as Array<{ id: string }>) : [];
    if (mode === 'unknown') return { verdicts: [...shown.map((c) => ({ id: c.id, keep: true, reason: 'in scope' })), { id: 'c99', keep: true, reason: 'not shown' }] };
    return { verdicts: shown.map((c, i) => ({ id: c.id, keep: mode === 'all' || (mode === 'first' && i === 0), reason: 'scripted' })) };
  }
  return undefined;
});

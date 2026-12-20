// tests/lib/research-steps-generator.ts — the scripted model for
// tests/research-steps.test.ts and tests/tier-trace.test.ts, loaded into the
// CLI process with `node --import`.
//
// The topic disambiguator proposes the scopes RESEARCH_STEPS_SCOPES holds (a
// JSON array of `{label, queries}`); without it the two scopes of
// tests/lib/research-script.ts; and with the word `prose`, text that is no
// JSON. The source evaluator answers by
// RESEARCH_STEPS_KEEP: `all` (the default), `none`, `first` (c1 only), `prose`
// (text that is no JSON) or `unknown` (a verdict for an id it was not shown).
//
// Every request is logged by the scripted model to the file
// PENSMITH_JOURNEY_LOG names, so a test can count the calls a run made.
//
// Not a test file (the runner collects only *.test.ts).

import { evaluationAnswer, scopesAnswer } from './research-script.js';
import { installScriptedModel } from './scripted-model.js';

installScriptedModel((req, step) => {
  if (step === 'research') {
    if (process.env['RESEARCH_STEPS_SCOPES'] === 'prose') return 'Here are three readings of the topic, each with a query to search.';
    return scopesAnswer(JSON.parse(process.env['RESEARCH_STEPS_SCOPES'] ?? 'null') ?? undefined);
  }
  if (step === 'evaluate') {
    const mode = process.env['RESEARCH_STEPS_KEEP'] ?? 'all';
    if (mode === 'prose') return 'Sure! I would keep all of them.';
    const verdicts = (evaluationAnswer(req, (i) => mode === 'all' || (mode === 'first' && i === 0)) as { verdicts: unknown[] }).verdicts;
    return { verdicts: mode === 'unknown' ? [...verdicts, { id: 'c99', keep: true, reason: 'not shown' }] : verdicts };
  }
  return undefined;
});

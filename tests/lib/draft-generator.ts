// tests/lib/draft-generator.ts — the scripted model for the planner and the
// drafter on the action stream (tests/write-action.test.ts,
// tests/plan-action.test.ts), loaded into the CLI process with
// `node --import`.
//
// It answers the section planner, the section drafter, and the advisory
// checks of verify as every scripted model does. Each draft answer is taken
// in turn from PENSMITH_TEST_DRAFTS (a JSON array; the last one is given
// again once the list runs out), with `{key}` replaced by the citekey of the
// first work the request shows. Without it, every draft cites that work in
// one sentence. Each plan answer is taken in turn the same way from
// PENSMITH_TEST_PLANS, and without it is the plan tests/lib/plan-script.ts
// gives. Each outline answer is taken in turn the same way from
// PENSMITH_TEST_OUTLINES, and without it is the outline
// tests/lib/outline-script.ts gives. Each drafter request's system text and turns are appended, one JSON
// line each, to the file PENSMITH_TEST_CALLS names, and each planner
// request's to the file PENSMITH_TEST_PLAN_CALLS names, each outline request's
// to the file PENSMITH_TEST_OUTLINE_CALLS names, so a test can compare
// what the model was sent with what the engine recorded.
//
// It is a preload and exports nothing: importing it would put the scripted
// model in place in the importing process too.
//
// Not a test file (the runner collects only *.test.ts).

import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { draftAnswer } from './draft-script.js';
import { outlineAnswer } from './outline-script.js';
import { planAnswer } from './plan-script.js';
import { installScriptedModel } from './scripted-model.js';

/** One request as the generator received it. */
interface LoggedCall { system: string; messages: Array<{ role: string; content: string }> }

/** The requests logged to `log`, oldest first. */
function loggedCalls(log: string): LoggedCall[] {
  return existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as LoggedCall) : [];
}

installScriptedModel((req, step) => {
  if (step === 'outline') {
    const log = process.env['PENSMITH_TEST_OUTLINE_CALLS'];
    const before = log === undefined ? 0 : loggedCalls(log).length;
    if (log !== undefined) appendFileSync(log, `${JSON.stringify({ system: req.system, messages: req.messages })}\n`);
    const outlines = JSON.parse(process.env['PENSMITH_TEST_OUTLINES'] ?? 'null') as unknown[] | null;
    return outlines === null ? outlineAnswer(req) : outlines[Math.min(before, outlines.length - 1)];
  }
  if (step === 'plan') {
    const log = process.env['PENSMITH_TEST_PLAN_CALLS'];
    const before = log === undefined ? 0 : loggedCalls(log).length;
    if (log !== undefined) appendFileSync(log, `${JSON.stringify({ system: req.system, messages: req.messages })}\n`);
    const plans = JSON.parse(process.env['PENSMITH_TEST_PLANS'] ?? 'null') as unknown[] | null;
    return plans === null ? planAnswer(req) : plans[Math.min(before, plans.length - 1)];
  }
  if (step !== 'write') return undefined;
  const log = process.env['PENSMITH_TEST_CALLS'];
  const before = log === undefined ? 0 : loggedCalls(log).length;
  if (log !== undefined) appendFileSync(log, `${JSON.stringify({ system: req.system, messages: req.messages })}\n`);
  return draftAnswer(req, before, JSON.parse(process.env['PENSMITH_TEST_DRAFTS'] ?? 'null') as unknown[] | null);
});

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
// what the model was sent with what the engine recorded. Each intake clarifier
// answer is taken in turn the same way from PENSMITH_TEST_INTAKES, and without
// it is the one tests/lib/intake-script.ts gives; its requests are appended
// to the file PENSMITH_TEST_INTAKE_CALLS names.
//
// It is a preload and exports nothing: importing it would put the scripted
// model in place in the importing process too.
//
// Not a test file (the runner collects only *.test.ts).

import { appendFileSync } from 'node:fs';
import { draftAnswer } from './draft-script.js';
import { clarifierAnswer } from './intake-script.js';
import { outlineAnswer } from './outline-script.js';
import { planAnswer } from './plan-script.js';
import { installScriptedModel, loggedCalls, type RequestText } from './scripted-model.js';

/**
 * The answer to one step's request. The request is appended to the file the
 * environment variable `calls` names; `answers` names a JSON array of answers,
 * and `answer` is given how many requests came before this one and that array
 * (null when the variable is not set).
 */
function scripted(req: RequestText, { calls, answers }: { calls: string; answers: string }, answer: (before: number, list: unknown[] | null) => unknown): unknown {
  const log = process.env[calls];
  const before = log === undefined ? 0 : loggedCalls(log).length;
  if (log !== undefined) appendFileSync(log, `${JSON.stringify({ system: req.system, messages: req.messages })}\n`);
  return answer(before, JSON.parse(process.env[answers] ?? 'null') as unknown[] | null);
}

/** The `before`th answer of `list` (the last one again once it runs out), or `none()` when there is no list. */
const nth = (list: unknown[] | null, before: number, none: () => unknown): unknown => (list === null ? none() : list[Math.min(before, list.length - 1)]);

installScriptedModel((req, step) => {
  if (step === 'intake') {
    return scripted(req, { calls: 'PENSMITH_TEST_INTAKE_CALLS', answers: 'PENSMITH_TEST_INTAKES' }, (before, list) => nth(list, before, () => clarifierAnswer()));
  }
  if (step === 'outline') {
    return scripted(req, { calls: 'PENSMITH_TEST_OUTLINE_CALLS', answers: 'PENSMITH_TEST_OUTLINES' }, (before, list) => nth(list, before, () => outlineAnswer(req)));
  }
  if (step === 'plan') {
    return scripted(req, { calls: 'PENSMITH_TEST_PLAN_CALLS', answers: 'PENSMITH_TEST_PLANS' }, (before, list) => nth(list, before, () => planAnswer(req)));
  }
  if (step !== 'write') return undefined;
  return scripted(req, { calls: 'PENSMITH_TEST_CALLS', answers: 'PENSMITH_TEST_DRAFTS' }, (before, list) => draftAnswer(req, before, list));
});

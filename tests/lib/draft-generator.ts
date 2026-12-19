// tests/lib/draft-generator.ts — the scripted model for the drafter on the
// action stream (tests/write-action.test.ts), loaded into the CLI process
// with `node --import`.
//
// It answers the section drafter, and the advisory checks of verify as every
// scripted model does. Each draft answer is taken in turn from
// PENSMITH_TEST_DRAFTS (a JSON array; the last one is given again once the
// list runs out), with `{key}` replaced by the citekey of the first work the
// request shows. Without it, every draft cites that work in one sentence.
// Each drafter request's system text and turns are appended, one JSON line
// each, to the file PENSMITH_TEST_CALLS names, so a test can compare what the
// model was sent with what the engine recorded.
//
// It is a preload and exports nothing: importing it would put the scripted
// model in place in the importing process too.
//
// Not a test file (the runner collects only *.test.ts).

import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { installScriptedModel, worksShown } from './scripted-model.js';

/** What the drafter is answered with when the test names nothing else. */
const DEFAULT_DRAFT = { draft: 'This section rests on one work [@{key}].', gaps: [] };

/** One drafter request as the generator received it. */
interface DrafterCall { system: string; messages: Array<{ role: string; content: string }> }

/** The drafter requests logged to `log`, oldest first. */
function drafterCalls(log: string): DrafterCall[] {
  return existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as DrafterCall) : [];
}

installScriptedModel((req, step) => {
  if (step !== 'write') return undefined;
  const log = process.env['PENSMITH_TEST_CALLS'];
  const before = log === undefined ? 0 : drafterCalls(log).length;
  if (log !== undefined) appendFileSync(log, `${JSON.stringify({ system: req.system, messages: req.messages })}\n`);
  const answers = JSON.parse(process.env['PENSMITH_TEST_DRAFTS'] ?? 'null') as unknown[] | null ?? [DEFAULT_DRAFT];
  const answer = answers[Math.min(before, answers.length - 1)];
  const [key] = worksShown(req).keys();
  return JSON.parse(JSON.stringify(answer).replaceAll('{key}', key ?? 'no-work-shown')) as unknown;
});

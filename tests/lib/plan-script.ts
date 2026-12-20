// tests/lib/plan-script.ts — what the scripted planner answers.
//
// One function gives the plan for a planner request, so a terminal's scripted
// model (tests/lib/draft-generator.ts, loaded into the CLI process) and a test
// that plays the worker inside Claude Code (tests/lib/tier1-sim.ts) answer the
// same request with the same plan. The plan assigns the first work the request
// shows, and no claim of it is made without that work.
//
// Not a test file (the runner collects only *.test.ts).

import { worksShown, type RequestText } from './scripted-model.js';

/** The brief every scripted plan carries: the plan schema's checks ask for at least twenty words. */
export const PLAN_BRIEF =
  'The section sets out what the assigned source reports about its subject, in the order the source gives it, ' +
  'and says plainly what the source leaves open, citing only that source.';

/** The plan that assigns `keys`: one claim about them (none when there are none), and a brief. */
export function planFor(keys: readonly string[]): { assigned_sources: string[]; claims: Array<{ claim: string; sources: string[] }>; brief: string; voice: string } {
  return {
    assigned_sources: [...keys],
    claims: keys.length === 0 ? [] : [{ claim: 'What the cited work reports.', sources: [...keys] }],
    brief: PLAN_BRIEF,
    voice: 'plain and exact',
  };
}

/** The plan for the planner request `req`: the first work it shows, one claim about it, and a brief. */
export function planAnswer(req: RequestText): unknown {
  const [key] = worksShown(req).keys();
  return planFor(key === undefined ? [] : [key]);
}

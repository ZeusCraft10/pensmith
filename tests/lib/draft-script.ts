// tests/lib/draft-script.ts — what the scripted drafter answers.
//
// One function gives the answer to the nth drafter request of a run, so a
// terminal's scripted model (tests/lib/draft-generator.ts, loaded into the CLI
// process) and a test that plays the worker inside Claude Code
// (tests/lib/tier1-sim.ts) answer the same request with the same text.
//
// Not a test file (the runner collects only *.test.ts).

import type { PromptParts } from '../../bin/lib/actions/brief.js';
import { worksShown, type RequestText } from './scripted-model.js';

/** What the drafter is answered with when the test names nothing else. */
const DEFAULT_DRAFT = { draft: 'This section rests on one work [@{key}].', gaps: [] };

/** The answers (`drafts` of draftAnswer) of a drafter that gives one draft, in both tiers: it cites the first work its brief shows. */
export const ONE_DRAFT = [{ draft: 'Array programming is the common ground of scientific Python [@{key}].\n', gaps: [] }];

/** An answer the engine refuses (`gaps` is not a list), so that the action is handed out again for a repair. */
export const NOT_A_DRAFT = { draft: 'Array programming underlies scientific Python [@numpy-braced].', gaps: 'none' };

/** The two texts of a brief (`prompt`) as the request a scripted model is asked, which a terminal sends its provider. */
export const requestOf = (prompt: PromptParts): RequestText => ({ system: prompt.system ?? '', messages: [{ role: 'user', content: prompt.user }] });

/**
 * The answer to the drafter request `req`, the `nth` of the run (from 0).
 * `drafts` are the answers in turn, the last one given again once the list
 * runs out; null gives DEFAULT_DRAFT every time. `{key}` in an answer is
 * replaced by the citekey of the first work the request shows.
 */
export function draftAnswer(req: RequestText, nth: number, drafts: readonly unknown[] | null = null): unknown {
  const answers = drafts ?? [DEFAULT_DRAFT];
  const answer = answers[Math.min(nth, answers.length - 1)];
  const [key] = worksShown(req).keys();
  return JSON.parse(JSON.stringify(answer).replaceAll('{key}', key ?? 'no-work-shown')) as unknown;
}

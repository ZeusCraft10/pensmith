// scripts/model-call-sites.mjs — where pensmith's code asks a model, and where
// it still may.
//
// A model's text reaches a paper by one path: an agent action, which a
// terminal runs with runAgentAction (bin/lib/actions/run-agent.ts) and
// hands in through submitAction, as the worker's answer is inside Claude Code.
// A call that sends a prompt to a provider anywhere else is a second path with
// checks of its own. The lint rule in eslint.config.js refuses such a call in
// any file this list does not name, and tests/one-path.test.ts holds the list
// to the code: a call that is not listed fails, and so does a listing whose
// call is gone, so each step that moves a call onto the path takes its entry
// out here in the same change.
//
// A place is each time the code reaches for one of the names below: a call of
// `complete(…)`, `completeChecked(…)` or `generate(…)`; a member of one of those
// names read off an object, `g.generate(…)`, `g['generate']` or `const run =
// g.generate`; a name taken out of an object, `const { generate } = g`; and an
// import or an export of `complete` or `completeChecked` under another name (an
// alias then cannot hide it). A function that reaches for one twice is two
// places, so a site names a call once for each time it is made.
//
// Who may import a provider is a rule of its own in eslint.config.js: the
// Anthropic SDK by its generator alone, a generator by the provider door alone.
//
// This is a plain module because eslint.config.js loads it as it is.

/** The names a call or an import is looked for by. */
export const MODEL_CALL_NAMES = ['complete', 'completeChecked', 'generate'];

/** Those of them a module exports, and so an import or an export can rename: `generate` is a method of a generator. */
export const MODEL_CALL_IMPORT_NAMES = ['complete', 'completeChecked'];

/**
 * Each place a call is allowed. `file` is the path from the repository root, `calls` the
 * names it calls (a name once for each call), and `in` the function the call is in.
 *
 *   door       the provider door itself: it hands a request to the generator.
 *   runner     the one path.
 *   wrapper    completeChecked, whose repair round attempt 2 of an action replaces;
 *              it goes with the last call site that uses it.
 *   exception  a call site that has not moved onto the path yet. `until` is what moves it.
 */
export const MODEL_CALL_SITES = [
  { kind: 'door', file: 'bin/lib/anthropic.ts', calls: ['generate'], in: 'complete', why: 'complete() sends the request to the provider\'s generator' },
  { kind: 'runner', file: 'bin/lib/actions/run-agent.ts', calls: ['complete'], in: 'runAgentAction', why: 'a terminal runs an agent action' },
  { kind: 'wrapper', file: 'bin/lib/structured-call.ts', calls: ['complete'], in: 'completeChecked', why: 'the repair round of the planner, the outline and the source evaluator', until: 'T18' },
  { kind: 'exception', file: 'bin/cli/plan.ts', calls: ['completeChecked'], in: 'run', what: 'the section planner', until: 'T08' },
  { kind: 'exception', file: 'bin/cli/outline.ts', calls: ['completeChecked'], in: 'run', what: 'the outline author', until: 'T09' },
  { kind: 'exception', file: 'bin/lib/research-orchestrator.ts', calls: ['completeChecked'], in: 'evaluateCandidates', what: 'the source evaluator', until: 'T14' },
  { kind: 'exception', file: 'bin/cli/research.ts', calls: ['complete'], in: 'proposeScopes', what: 'the topic disambiguator', until: 'T14' },
  { kind: 'exception', file: 'bin/cli/intake.ts', calls: ['complete'], in: 'askClarifier', what: 'the intake clarifier', until: 'T15' },
  { kind: 'exception', file: 'bin/lib/revise-swap.ts', calls: ['complete'], in: 'proposeSwap', what: 'the swap for a flagged citation', until: 'T16' },
  { kind: 'exception', file: 'bin/lib/verify/pass2.ts', calls: ['complete'], in: 'runPass2', what: 'the claim-support judge', until: 'Phase 3' },
  { kind: 'exception', file: 'bin/lib/verify/pass4.ts', calls: ['complete'], in: 'runPass4', what: 'the orphan-label judge', until: 'Phase 3' },
];

/** The files the lint rule lets call a model: every file the list names. */
export const MODEL_CALL_FILES = [...new Set(MODEL_CALL_SITES.map((s) => s.file))];

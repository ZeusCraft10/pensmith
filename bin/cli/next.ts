// bin/cli/next.ts — `pensmith next` verb entrypoint (UX-01, UX-02).
//
// THIN ORCHESTRATOR: resolves the next WORK action via resolveNextAction()
// (which IGNORES HANDOFF per H4 and NEVER throws per C4/C5-HIGH) and dispatches
// to that verb through the SHARED dispatchVerb helper exported by bin/pensmith.ts
// — so the resolved verb receives the forwarded global flags (≥ yolo) exactly as
// if invoked explicitly (C3-HIGH-2). No business logic lives here.
//
// stdout-only rule: the resolved-verb diagnostic goes to STDERR (not stdout) so
// `next`'s stdout stays byte-equivalent to the underlying verb's stdout
// (tier/scripting parity).

import { defineCommand } from 'citty';
import { decisionArgs } from '../lib/router.js';
import { dispatchVerb, nextStepLine } from '../pensmith.js';
import { renderLearningEndState, routeNext } from './goal.js';
import { projectRoot } from '../lib/paths.js';
import { YOLO_HELP } from '../lib/gates.js';
import { insideClaudeCode, refuseInsideClaudeCode, TAKES_NEXT_STEP } from '../lib/host.js';

export const nextCommand = defineCommand({
  meta: {
    name: 'next',
    description: 'Resolve and execute the next pending action for the paper in the current folder.',
  },
  // Declare the four global flags so `pensmith next --yolo` parses; they are
  // forwarded into the dispatched verb's args via dispatchVerb (C3-HIGH-2).
  args: {
    'dry-run': { type: 'boolean', description: 'Show what would run; run nothing, write nothing.', default: false },
    estimate: { type: 'boolean', description: 'Project cost; do not execute.', default: false },
    yolo: { type: 'boolean', description: YOLO_HELP, default: false },
    'show-prompts': { type: 'boolean', description: 'Echo every LLM prompt to stderr.', default: false },
  },
  async run({ args }) {
    // `next` runs whatever step comes next, as a terminal's loop does. Inside
    // Claude Code the session runs the loop, so it is refused whatever that
    // step would be.
    if (insideClaudeCode()) return refuseInsideClaudeCode('pensmith next', TAKES_NEXT_STEP);
    const paperRoot = projectRoot();
    // Goal-aware tier: the goal's stop after research is applied in goal.ts,
    // not the router (H1).
    const { stop, decision } = await routeNext(paperRoot);

    // Learning hard-stop: when the stop fired (status/done reached via the stop),
    // render the per-claim learning end-state to TUTORIAL.md INSTEAD OF dispatching
    // the status verb's generic "ready to export" message.
    if (stop && decision.verb === 'status' && decision.reason === 'done') {
      await renderLearningEndState(paperRoot);
      return { ok: true, mode: 'learning-end-state' };
    }

    process.stderr.write(`${nextStepLine('pensmith next', decision)}\n`);

    return dispatchVerb(decision.verb, {
      args: decisionArgs(decision),
      globalFlags: {
        yolo: args.yolo === true,
        estimate: args.estimate === true,
        showPrompts: args['show-prompts'] === true,
      },
    });
  },
});

export default nextCommand;

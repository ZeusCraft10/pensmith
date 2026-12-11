// bin/cli/resume.ts — `pensmith resume` verb entrypoint (UX-02, HOOK-02 Tier-2).
//
// THIN ORCHESTRATOR + H4 LIFECYCLE: `resume` reads HANDOFF.json for the resume
// SUMMARY only, then computes the NEXT WORK VERB via resolveNextAction() — which
// IGNORES HANDOFF and NEVER returns 'resume' — dispatches to that work verb
// through the SHARED dispatchVerb helper (forwarding global flags ≥ yolo so a
// resolved compile/done skips its OWN approval gate, C3-HIGH-2), and then CLEARS
// HANDOFF.json (best-effort rmSync) so a stale pointer cannot re-trigger resume.
// resume MUST NEVER dispatch to itself — no resume→resume loop (H4).
//
// stdout-only for the underlying verb; the resume summary goes to STDERR (parity).

import { defineCommand } from 'citty';
import { rmSync } from 'node:fs';
import { readJsonRecord } from '../lib/json-record.js';
import { join } from 'node:path';
import { paperDir, projectRoot } from '../lib/paths.js';
import { YOLO_HELP } from '../lib/gates.js';
import { insideClaudeCode, refuseInsideClaudeCode, TAKES_NEXT_STEP } from '../lib/host.js';
import { decisionArgs } from '../lib/router.js';
import { HandoffSchema, type Handoff } from '../lib/schemas/handoff.js';
import { dispatchVerb, nextStepLine } from '../pensmith.js';
import { renderLearningEndState, routeNext } from './goal.js';

function safeReadHandoff(paperRoot: string): Handoff | null {
  return readJsonRecord(join(paperDir(paperRoot), 'HANDOFF.json'), HandoffSchema);
}

export const resumeCommand = defineCommand({
  meta: {
    name: 'resume',
    description: 'Run the next step for the paper in the current folder, as pensmith next does.',
  },
  args: {
    'dry-run': { type: 'boolean', description: 'Show what would run; run nothing, write nothing.', default: false },
    estimate: { type: 'boolean', description: 'Project cost; do not execute.', default: false },
    yolo: { type: 'boolean', description: YOLO_HELP, default: false },
    'show-prompts': { type: 'boolean', description: 'Echo every LLM prompt to stderr.', default: false },
  },
  async run({ args }) {
    // `resume` runs the next step as `next` does, and is refused inside
    // Claude Code as `next` is, before it reads or removes the handoff.
    if (insideClaudeCode()) return refuseInsideClaudeCode('pensmith resume', TAKES_NEXT_STEP);
    const paperRoot = projectRoot();

    // SUMMARY only — reading HANDOFF does NOT route (H4). safeParse never throws.
    const handoff = safeReadHandoff(paperRoot);
    if (handoff && handoff.phase !== 'done') {
      process.stderr.write(
        `pensmith resume: last at phase='${handoff.phase}', section='${handoff.current_section ?? 'none'}'. ` +
          `Next: ${handoff.next_action}\n`,
      );
    }

    // Compute the next WORK verb via the HANDOFF-BLIND resolver — returns
    // plan/write/verify/compile/done (or a status terminus), NEVER 'resume'.
    // Goal-aware tier: the goal's stop after research applied (routeNext).
    const { stop, decision } = await routeNext(paperRoot);

    // Learning hard-stop: render the per-claim learning end-state to TUTORIAL.md
    // INSTEAD OF dispatching the status verb's generic "ready to export" message.
    // Still CONSUME the HANDOFF afterward so a stale pointer cannot re-trigger.
    if (stop && decision.verb === 'status' && decision.reason === 'done') {
      await renderLearningEndState(paperRoot);
      try {
        rmSync(join(paperDir(paperRoot), 'HANDOFF.json'), { force: true });
      } catch {
        /* best-effort consume */
      }
      return { ok: true, mode: 'learning-end-state' };
    }

    process.stderr.write(`${nextStepLine('pensmith resume', decision)}\n`);

    const result = await dispatchVerb(decision.verb, {
      args: decisionArgs(decision),
      globalFlags: {
        yolo: args.yolo === true,
        estimate: args.estimate === true,
        showPrompts: args['show-prompts'] === true,
      },
    });

    // CONSUME the HANDOFF: best-effort delete so a stale pointer can never
    // re-trigger resume on the next bare invocation (H4 lifecycle).
    try {
      rmSync(join(paperDir(paperRoot), 'HANDOFF.json'), { force: true });
    } catch {
      /* best-effort consume */
    }

    return result;
  },
});

export default resumeCommand;

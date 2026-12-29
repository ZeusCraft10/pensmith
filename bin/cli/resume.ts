// bin/cli/resume.ts — `pensmith resume` verb entrypoint (UX-02, HOOK-02 Tier-2).
//
// THIN ORCHESTRATOR + H4 LIFECYCLE: `resume` reads HANDOFF.json for the resume
// SUMMARY only, then takes the one step the action stream gives (loop.ts
// takeNext), which reads no HANDOFF and never returns 'resume', and then
// CLEARS HANDOFF.json (best-effort rmSync) so a stale pointer cannot
// re-trigger resume. resume MUST NEVER dispatch to itself (H4).
//
// stdout-only for the underlying verb; the resume summary goes to STDERR (parity).

import { defineCommand } from 'citty';
import { rmSync } from 'node:fs';
import { readJsonRecord } from '../lib/json-record.js';
import { join } from 'node:path';
import { paperDir, projectRoot } from '../lib/paths.js';
import { YOLO_HELP } from '../lib/gates.js';
import { insideClaudeCode, refuseInsideClaudeCode, TAKES_NEXT_STEP } from '../lib/host.js';
import { HandoffSchema, type Handoff } from '../lib/schemas/handoff.js';
import { takeNext } from './loop.js';

function safeReadHandoff(paperRoot: string): Handoff | null {
  return readJsonRecord(join(paperDir(paperRoot), 'HANDOFF.json'), HandoffSchema);
}

export const resumeCommand = defineCommand({
  meta: {
    name: 'resume',
    description: 'Take the one next step of the nearest paper at or above the current folder, after an interrupted session.',
  },
  args: {
    'dry-run': { type: 'boolean', description: 'Show what would run; run nothing, write nothing.', default: false },
    estimate: { type: 'boolean', description: 'Project cost; do not execute.', default: false },
    yolo: { type: 'boolean', description: YOLO_HELP, default: false },
    'show-prompts': { type: 'boolean', description: 'Echo every LLM prompt to stderr.', default: false },
  },
  async run({ args }) {
    // `resume` takes the next step of the paper, as `next` takes its steps,
    // and is refused inside Claude Code as `next` is, before it reads or removes the handoff.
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

    // The step the action stream gives, which reads no HANDOFF and is never `resume` (H4).
    const result = await takeNext(paperRoot, 'pensmith resume', {
      yolo: args.yolo === true,
      estimate: args.estimate === true,
      showPrompts: args['show-prompts'] === true,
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

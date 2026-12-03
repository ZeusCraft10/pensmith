// bin/cli/status.ts — `pensmith status` verb entrypoint (UX-01, UX-02).
//
// THIN ORCHESTRATOR: reads STATE.json + walks each section's PLAN.md frontmatter
// THROUGH the SHARED guarded readSectionState helper (C6-HIGH — the literal
// "reuse the router's read helper" target; status.ts MUST NOT do a raw
// parseFrontmatter(readFileSync(planPath))) and prints a status table plus the
// resolved next action.
//
// NEVER CRASHES: status is the verb the router routes BOTH a corrupt STATE.json
// (C4-HIGH attention terminus) AND a corrupt per-section PLAN.md (C6-HIGH) into,
// so it must survive both. A StateNotFoundError prints "no active paper" (or,
// while the intake is under way, where to answer it); any
// other load error prints "STATE.json unreadable/corrupt"; a corrupt PLAN.md is
// rendered as an attention row (readSectionState never throws). A read refused
// for a link out of .paper/ stops status with exit 2, as it stops every verb.
//
// stdout-only (no console.*, so stdout carries only what the verb prints).

import { existsSync } from 'node:fs';
import path from 'node:path';
import { defineCommand } from 'citty';
import { loadState, StateNotFoundError } from '../lib/state.js';
import { readOutline } from '../lib/outline-read.js';
import type { State } from '../lib/schemas/state.js';
import { decisionFlags, readSectionState } from '../lib/router.js';
import { paperDir, sectionPlan, projectRoot } from '../lib/paths.js';
import { routeNext } from './goal.js';
import { EXIT_ERROR, EXIT_REFUSED } from '../lib/exit-codes.js';
import { PaperLinkError } from '../lib/atomic-write.js';

export const statusCommand = defineCommand({
  meta: {
    name: 'status',
    description: 'Show the state of the paper in the current folder: phase, per-section status, and the next action.',
  },
  async run() {
    const paperRoot = projectRoot();

    // Load STATE.json. C4-HIGH: never crash — classify the failure.
    let state: State;
    try {
      state = await loadState(paperRoot);
    } catch (e) {
      if (e instanceof PaperLinkError) throw e;
      if (e instanceof StateNotFoundError) {
        // An intake under way has no STATE.json yet; `pensmith new` goes on with it only in the paper's own folder.
        if (existsSync(path.join(paperDir(paperRoot), 'INTAKE.pending.json'))) {
          process.stdout.write(`pensmith status: the paper in ${paperRoot} has its intake under way — run \`pensmith new\` in ${paperRoot} to answer its questions.\n`);
          process.exitCode = EXIT_REFUSED;
          return { ok: false, reason: 'intake-pending' };
        }
        process.stdout.write('pensmith status: no active paper — run `pensmith new` to start.\n');
        process.exitCode = EXIT_REFUSED;
        return { ok: false, reason: 'no-paper' };
      }
      process.stdout.write(
        `pensmith status: STATE.json is unreadable/corrupt — inspect or restore it. (${(e as Error).message})\n`,
      );
      process.exitCode = EXIT_ERROR;
      return { ok: false, reason: 'corrupt-state' };
    }

    // The sections are the outline's (outline-store.ts), the one list.
    const outline = readOutline(paperRoot);
    const sections = outline.ok ? outline.outline.sections : [];
    const lines: string[] = ['pensmith status:', `  paper: ${state.paperId}`, '  sections:'];

    if (!outline.ok && outline.problem !== 'missing') {
      lines.push(`    (${outline.detail})`);
    } else if (sections.length === 0) {
      lines.push('    (none yet)');
    } else {
      for (const { n, slug } of [...sections].sort((a, b) => a.n - b.n)) {
        // C6-HIGH: the ONE guarded per-section read path — NEVER a raw
        // parseFrontmatter(readFileSync(planPath)). readSectionState never throws
        // (beyond refusing a link out of .paper/).
        const r = readSectionState(sectionPlan(n, slug, paperRoot));
        const cell = r.absent
          ? 'not planned'
          : r.corrupt
            ? 'corrupt/unreadable PLAN.md — needs attention'
            : r.status;
        lines.push(`    §${n} ${slug}: ${cell}`);
      }
    }

    // resolveNextAction NEVER throws (C4/C5-HIGH); surface the next action.
    // Goal-aware tier: pass the goal→stopAfterResearch mapping so the surfaced
    // "next" line reflects the learning hard-stop. status is a READ-ONLY view —
    // it does NOT render TUTORIAL.md (rendering belongs to the action-taking
    // callers next/resume/bare; status only reports).
    const { decision } = await routeNext(paperRoot);
    const next =
      decision.verb === 'status'
        ? `status (${decision.reason})`
        : 'n' in decision
          ? [`${decision.verb} §${decision.n}`, ...decisionFlags(decision)].join(' ')
          : decision.verb;
    lines.push(`  next: ${next}`);
    if (decision.why) lines.push(`  why: ${decision.why}`);

    process.stdout.write(lines.join('\n') + '\n');
    return { ok: true, next: decision.verb };
  },
});

export default statusCommand;

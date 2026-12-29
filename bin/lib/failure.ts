// bin/lib/failure.ts — a failure the user can act on, in the plain words the CLI prints.
//
// The dispatcher prints an unhandled one this way, and a wave write prints
// each section's the same way, so a refusal reads the same on both paths.

import { EXIT_REFUSED } from './exit-codes.js';
import { GenerationError } from './generator.js';
import { isCostCapRefusal } from './budget.js';
import { DryRunWriteError, PaperLinkError } from './atomic-write.js';
import { RelativeProgramPathError } from './ecosystem-presence.js';
import { ApprovalLogError } from './approvals.js';
import { ActionLogError } from './actions/trace.js';
import { ProjectConfigError } from './project-config.js';
import { RuntimeConfigError } from './runtime.js';

/**
 * `e` as a line and an exit code, when it is a model call refused over the
 * cost cap (or a cap that cannot be read) or one that gave no usable answer (cut off, declined, the provider
 * failing), a read or write refused because it would go through a symbolic
 * link out of `.paper/`, or a program refused because PATH offers it only
 * through a relative entry, or an approval not applied because its line in
 * APPROVALS.log could not be written, or a step not taken because its line in
 * ACTIONS.log could not be, or a write a dry run refused (a step
 * that tried to write in one), or a setting the paper's choice rests on
 * (its citation style) in a config.toml that cannot be read, or a
 * runtime.json that cannot be read; null for anything else.
 */
export function describeFailure(e: unknown): { text: string; exitCode: number } | null {
  // The error says only what happened to the line: `next --json` and `submit` say what became of the step in words of their own.
  if (e instanceof ActionLogError) return { text: `ERROR — the step went no further: ${e.message}.`, exitCode: e.exitCode };
  if (!(e instanceof GenerationError || isCostCapRefusal(e) || e instanceof PaperLinkError || e instanceof RelativeProgramPathError || e instanceof ApprovalLogError || e instanceof DryRunWriteError || e instanceof ProjectConfigError || e instanceof RuntimeConfigError)) return null;
  return { text: `${e.exitCode === EXIT_REFUSED ? 'REFUSED' : 'ERROR'} — ${e.message}`, exitCode: e.exitCode };
}

/**
 * Print `e` as `pensmith: <line>` and set its exit code, when describeFailure
 * knows it; false (nothing printed) for anything else. Every dispatch path
 * reports through here, so a failure reads the same however the step was run.
 */
export function reportFailure(e: unknown): boolean {
  const failure = describeFailure(e);
  if (!failure) return false;
  process.stderr.write(`pensmith: ${failure.text}\n`);
  process.exitCode = failure.exitCode;
  return true;
}

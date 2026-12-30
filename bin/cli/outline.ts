// bin/cli/outline.ts — `pensmith outline`: propose the paper's sections.
//
// The outline is asked for as an agent action (bin/lib/actions/), as a plan
// and a draft are: the action is issued (its brief and its record), this
// process sends the brief's prompt to the provider and writes the answer
// where a worker would, and `submit` decides whether the proposal is kept
// (actions/run-agent.ts). Inside Claude Code the session's own worker does
// the same through `next --json`. The outline author returns the outline as
// JSON to a schema (structured output). Code checks it (bin/lib/outline-store.ts
// outlineProblems): slugs, dependencies that exist and form no cycle, the
// counterargument section when the paper needs one, assigned sources that
// LIBRARY.json holds, and headings that hold no citation. A proposal that
// fails is sent back once with the problems; if it still fails, nothing is
// kept and outline exits 2.
//
// An accepted proposal is not the outline: it is kept, in the outline's gate
// (bin/lib/outline-gate.ts), for the user's approval. This command applies
// what is kept, and only that: a person at a terminal is asked, --yolo
// approves, and without a terminal the decision is printed and the command
// exits 3. Whoever answers, the proposal approved is the one that was shown;
// no path asks for a second one to approve the first. Code renders OUTLINE.md
// and writes OUTLINE.json, the one list of sections, from which STATE.json
// and the section folders follow.
//
// An existing outline is never regenerated without --force. A hand-written
// OUTLINE.md, or a hand edit of the rendered one, is checked the same way and,
// in a terminal, taken in as the list at once. Inside Claude Code it is taken
// in only when the user has approved it: the same gate is opened on the
// table, and nothing is planned from it until it is answered. A table that
// cannot be read is refused, not overwritten.

import { defineCommand } from 'citty';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { atomicWriteFile, readFileGuardedSync, removePath } from '../lib/atomic-write.js';
import { paperDir, paperOutlineFile, projectRoot } from '../lib/paths.js';
import { answerGate, canAskForApproval, closeGate, readGate, stopForAnswer, yoloSettles, type CapturedBy, type GateRecord } from '../lib/gates.js';
import { approvedOutline, capturedByOf, recordApproval } from '../lib/approvals.js';
import { outlineUnderWay } from '../lib/gate-unfinished.js';
import { modelUnavailable, refuseNoModel } from '../lib/anthropic.js';
import { insideClaudeCode, refuseInsideClaudeCode, typedByUser, yoloEstablished } from '../lib/host.js';
import { markPlaceholder, isNoLlmMode, noLlmPlaceholderText } from '../lib/placeholder.js';
import { EXIT_REFUSED } from '../lib/exit-codes.js';
import { APPROVE, checkTable, dropNote, isTableDecision, keepOutline, keptOutline, OUTLINE_PENDING, outlineGateApplies, type KeptOutline, type OutlineFlags, type TableCheck } from '../lib/outline-gate.js';
import { hasOutline, outlineRequest, outlineRulesAt } from '../lib/outline-request.js';
import { readOutline } from '../lib/outline-read.js';
import { outlineProblems, writeOutline, type Outline } from '../lib/outline-store.js';
import { takesOneStep } from '../lib/actions/one-step.js';
import { closeRefusedWork, runToEnd } from '../lib/actions/run-agent.js';

/** Ask the person at the terminal whether to accept the outline. */
async function confirmAtTerminal(outlineMd: string, dropped = ''): Promise<boolean> {
  const clack = await import('@clack/prompts');
  clack.note(dropped ? `${outlineMd}\n\n${dropped}` : outlineMd, 'Proposed outline');
  const ok = await clack.confirm({ message: 'Accept this outline and write OUTLINE.md?' });
  return ok === true && !clack.isCancel(ok);
}

/** Print the kept outline (`outlineMd`, the text an approval applies) and stop for the user's approval (exit 3). */
function showPending(record: GateRecord, outlineMd: string): Record<string, unknown> {
  return stopForAnswer(
    'pensmith outline: the outline needs the user\'s approval and there is no terminal to ask in; it is kept until they answer.',
    record,
    OUTLINE_PENDING,
    { outline: outlineMd },
  );
}

function refuse(why: string[], hint: string): { ok: false; mode: 'refused'; problems: string[] } {
  process.stderr.write(`pensmith outline: the outline cannot be used:\n${why.map((p) => `  - ${p}\n`).join('')}${hint}\n`);
  process.exitCode = EXIT_REFUSED;
  return { ok: false, mode: 'refused', problems: why };
}

/** What Claude does in place of the proposal, in the words of the refusal given inside Claude Code. */
const PROPOSES = 'proposes the outline';

/**
 * The flags a run was typed with, as a proposal keeps them, and whether a
 * `--no-counter` was typed where it is not taken. That flag waives a
 * requirement of the paper's intake, and is the user's only in a terminal:
 * inside Claude Code the session holds the command line, as it does for
 * `--yolo`, and what it types is not their word. A waiver kept with a
 * decision (below) is theirs.
 */
function flagsOf(args: Record<string, unknown>): { flags: OutlineFlags; waiverIgnored: boolean } {
  const waived = args['counter'] === false;
  return {
    flags: { force: args['force'] === true, 'no-counter': typedByUser(waived) },
    waiverIgnored: waived && insideClaudeCode(),
  };
}

/**
 * True when a run under `flags` would go on to ask the model for an outline:
 * there is none to keep, take in or refuse, and the library can be read. It
 * only reads; the run decides the same way, step by step, in the command.
 */
function wouldPropose(root: string, flags: OutlineFlags): boolean {
  if (!flags.force && hasOutline(root)) return false;
  return outlineRulesAt(root, flags['no-counter']).problems.length === 0;
}

/**
 * Whether `outline` with `args` asks a model: only to propose an outline, and
 * not where a proposal is already kept to show, apply or approve (an
 * unanswered one that `--force` does not ask to replace, or an answered one,
 * which is applied or, once what it was about has changed, refused), nor where
 * a table, an outline in order or one that cannot be read is there to take
 * in, keep or refuse. Inside Claude Code a step that asks one is refused;
 * `--dry-run` asks this of the verb, and the run decides the same way, for
 * what it can still ask once a kept decision is dropped, with `wouldPropose`.
 */
export function asksModel(args: Record<string, unknown>, root: string): boolean {
  const { flags } = flagsOf(args);
  const kept = readGate(root, 'outline');
  if (kept !== null) {
    const applies = outlineUnderWay(root, kept) !== null || (keptOutline(root, kept) !== null && outlineGateApplies(root, kept));
    // An answered decision is applied or, once what it was about has changed,
    // refused, and one that is not answered is shown as it is until --force
    // asks for a new one in its place: neither asks the model.
    if (kept.answer !== undefined || (applies && !flags.force)) return false;
  }
  return wouldPropose(root, flags);
}

async function save(root: string, outline: Outline, keepMd?: string): Promise<number> {
  const warnings = await writeOutline(root, outline, keepMd === undefined ? {} : { keepMd });
  for (const w of warnings) process.stderr.write(`pensmith outline: WARN — ${w}.\n`);
  return outline.sections.length;
}

export const outlineCommand = defineCommand({
  meta: {
    name: 'outline',
    description: 'Propose a section outline (approval-gated unless --yolo).',
  },
  args: {
    yolo: {
      type: 'boolean',
      description: 'Skip the approval gate.',
      default: false,
    },
    force: {
      type: 'boolean',
      description: 'Propose a new outline, replacing the existing one.',
      default: false,
    },
    // Declared as `counter`, on by default, so that the parser reads the
    // typed `--no-counter` as turning it off. Declared as `no-counter`, the
    // typed flag was read as a switch named `counter` and never reached here.
    counter: {
      type: 'boolean',
      description: 'Require a counterargument and rebuttal section when the intake asks for one (the default).',
      negativeDescription: 'Do not require a counterargument and rebuttal section for this paper.',
      default: true,
    },
  },
  async run({ args }) {
    const root = projectRoot();
    const outlinePath = path.join(paperDir(root), 'OUTLINE.md');
    // A proposal kept for approval is applied with the waiver it was made
    // under, read from the gate record (pending.args) below.
    const { flags, waiverIgnored } = flagsOf(args);
    // In a terminal the flag on this command line; inside Claude Code the one the user typed to /pensmith.
    const yolo = yoloEstablished(args.yolo === true);

    // A decision kept for the user's approval, still about the intake and the
    // outline it was made for: apply their answer, approve it (--yolo), ask at
    // a terminal, or show the same decision again, with no new model call. It
    // is applied under the flags it was kept with (`--force` replaces the
    // outline, `--no-counter` waives the counterargument section). An answer
    // the user gave is applied whatever this run's flags; before an answer,
    // only --force asks for a new proposal in its place.
    const pending = readGate(root, 'outline');
    if (pending) {
      // One approved and partly in the paper's files is finished from what is kept, whatever this run's flags.
      const underWay = outlineUnderWay(root, pending);
      if (underWay !== null) {
        const noCounter = flags['no-counter'] || pending.args['no-counter'] === true;
        return decide(root, pending, underWay, { approved: true, written: underWay.written, noCounter, capturedBy: capturedByOf(pending) });
      }
      const kept = keptOutline(root, pending);
      const applies = kept !== null && outlineGateApplies(root, pending);
      if (applies && (pending.answer !== undefined || !flags.force)) return settle(root, pending, kept, flags, yolo);
      // Dropping an unanswered decision makes way for a new one, which a
      // model writes. Inside Claude Code that is refused with the kept one
      // still in place.
      if (!pending.answer && insideClaudeCode() && wouldPropose(root, flags)) return refuseInsideClaudeCode('pensmith outline', PROPOSES);
      // A decision for an intake or outline that has changed since is not the user's to approve.
      await closeGate(root, 'outline');
      if (!applies) {
        const table = isTableDecision(pending);
        process.stderr.write(`pensmith outline: the ${table ? 'table' : 'outline'} kept for approval was ${table ? 'for' : 'proposed for'} an earlier intake or outline, so it was dropped.\n`);
        // An answer to it is not a request for a new (paid) proposal.
        if (pending.answer) {
          if (table) return refuse(['the answer was for a table that has changed since'], 'Nothing was written. Run `pensmith outline` again for the table as it is now.');
          // Only a proposal made to replace an outline needs --force to be made again.
          const again = pending.args['force'] === true ? 'pensmith outline --force' : 'pensmith outline';
          return refuse(['the answer was for a proposal made before the intake or outline changed'], `Nothing was written. Run \`${again}\` for a new proposal.`);
        }
      }
    }

    // An existing outline is kept, and a hand-written or edited one checked and taken in.
    const existing = flags.force ? null : readOutline(root);
    if (existing?.ok && existing.source === 'json') {
      const stored = existing.outline.stored!;
      // A deleted OUTLINE.md is rendered again from the list.
      const count = await save(root, stored, existsSync(outlinePath) ? readFileGuardedSync(outlinePath, 'utf8') : undefined);
      process.stdout.write(`pensmith outline: OUTLINE.json already has ${count} section(s); not regenerating — pass --force to redo.\n`);
      return { ok: true, path: outlinePath, mode: 'existing', sections: count };
    }

    if (existing !== null) {
      // A table to take in, or none (null).
      const table = checkTable(root, flags['no-counter'], existing);
      if (table !== null) return takeInTable(root, flags, outlinePath, waiverIgnored, table);
      if (!existing.ok && existing.problem === 'invalid') {
        return refuse([existing.detail], 'Fix it, or run `pensmith outline --force` for a new outline.');
      }
      // missing, or a placeholder no model wrote: propose one.
    }

    // The outline's sources are checked against LIBRARY.json; without it no
    // outline could pass, so nothing is asked (or billed).
    const rules = outlineRulesAt(root, flags['no-counter']);
    if (rules.problems.length > 0) {
      return refuse(rules.problems, 'Nothing was asked or written. Run `pensmith research`, or repair .paper/LIBRARY.json.');
    }

    // Inside Claude Code the session proposes the outline, not this process;
    // in a terminal the proposal needs a key.
    const noModel = await modelUnavailable();
    if (noModel) return refuseNoModel('outline', noModel, PROPOSES);

    // The prompt, and the refusals, are the outline author's, whoever asks for
    // the outline: the checks above come first only so that nothing is billed.
    const asked = outlineRequest(root, flags.force, flags['no-counter']);
    if ('refused' in asked) {
      await closeRefusedWork(root, { role: 'outline-author', section: null, force: flags.force, noCounter: flags['no-counter'] });
      return refuse([asked.refused.reason], 'Nothing was asked or written.');
    }

    if (isNoLlmMode()) {
      // No model runs, so no work is handed to one. The placeholder is flagged
      // and is no section list, so OUTLINE.json is removed rather than left to disagree.
      await atomicWriteFile(outlinePath, markPlaceholder(noLlmPlaceholderText(asked.user)));
      await removePath(paperOutlineFile(root));
      process.stdout.write(`pensmith outline: wrote placeholder OUTLINE.md to ${outlinePath} (PENSMITH_NO_LLM: no model wrote an outline).\n`);
      return { ok: true, path: outlinePath, mode: 'placeholder', sections: 0 };
    }

    const proposed = await runToEnd(root, { role: 'outline-author', section: null, force: flags.force, noCounter: flags['no-counter'] });
    if (!proposed.ok) return refuse([proposed.reason], 'Nothing was asked or written.');
    const { outcome } = proposed;
    switch (outcome.kind) {
      case 'accepted': {
        // The proposal is kept for the user, as any decision is, and is applied
        // as one: the one just kept is the one approved, never a second.
        const kept = readGate(root, 'outline');
        const keptProposal = kept === null ? null : keptOutline(root, kept);
        if (kept === null || keptProposal === null) throw new Error('the outline proposal was accepted, and the decision it opens cannot be read');
        // In a terminal's loop the proposal is one step, and the question about it the next.
        if (takesOneStep(args)) return { ok: true, path: outlinePath, mode: 'proposed' };
        return settle(root, kept, keptProposal, flags, yolo);
      }
      case 'failed':
        // The problems may quote the answer: they are this terminal's to show its own user, and go nowhere else.
        return refuse(outcome.problems, 'Nothing was written. Run `pensmith outline` again, or write .paper/OUTLINE.md yourself.');
      case 'refused':
        // The paper changed under the action while the model wrote, or its brief did.
        return refuse([outcome.message], 'Nothing was written. Run `pensmith outline` again.');
    }
  },
});

/**
 * Take in the table of OUTLINE.md as the paper's outline: written, in a
 * terminal, at once; inside Claude Code kept for the user's approval, which
 * writes nothing until it is given. A table the outline's checks refuse
 * (`checked` says so) is refused, nothing kept.
 */
async function takeInTable(root: string, flags: OutlineFlags, outlinePath: string, waiverIgnored: boolean, checked: TableCheck): Promise<Record<string, unknown>> {
  if (!checked.ok) {
    const fix = 'Fix .paper/OUTLINE.md, or run `pensmith outline --force` for a new outline.';
    // The flag was typed where it is not taken; the user who means it says so in a terminal.
    return refuse(checked.problems, waiverIgnored && checked.kinds.has('counter')
      ? `${fix} --no-counter was typed inside Claude Code, where it is not taken as the user's word: to waive the counterargument section the intake asks for, run \`pensmith outline --no-counter\` in a terminal.`
      : fix);
  }
  const { outline, md } = checked.table;
  if (insideClaudeCode()) {
    // A table is no outline there until the user has said so.
    const record = await keepOutline(root, flags, { table: checked.table });
    return showPending(record, md);
  }
  const count = await save(root, outline, md);
  process.stdout.write(`pensmith outline: took in the ${count} section(s) of OUTLINE.md as the paper's outline.\n`);
  return { ok: true, path: outlinePath, mode: 'existing', sections: count };
}

/**
 * Apply the decision `pending` keeps, which is still about the paper as it is
 * (`kept` is what an approval would write): its answer when it has one;
 * otherwise `--yolo` approves it (yoloSettles), a person at a terminal is asked, and with
 * neither it is printed again and the command stops for the answer (exit 3).
 */
async function settle(root: string, pending: GateRecord, kept: KeptOutline, flags: OutlineFlags, yolo: boolean): Promise<Record<string, unknown>> {
  const skip = yoloSettles(pending, yolo);
  if (!pending.answer && !skip && !canAskForApproval(process.stdout)) return showPending(pending, kept.md);
  let approved: boolean;
  let capturedBy: CapturedBy;
  if (pending.answer) {
    approved = pending.answer.options[0] === APPROVE;
    capturedBy = capturedByOf(pending);
  } else if (skip) {
    const dropped = dropNote(root, kept.outline);
    if (dropped) process.stderr.write(`pensmith outline: WARN — ${dropped}\n`);
    approved = true;
    capturedBy = 'yolo';
  } else {
    approved = await confirmAtTerminal(kept.md, dropNote(root, kept.outline));
    capturedBy = capturedByOf(pending);
  }
  const noCounter = flags['no-counter'] || pending.args['no-counter'] === true;
  return decide(root, pending, kept, { approved, written: false, noCounter, capturedBy });
}

/**
 * Write the approved outline, checked again against the library and intake as
 * they are now (one already written in part is only finished); a rejected one
 * writes nothing and exits 2. An approval is kept with the decision `pending`
 * and leaves its line in APPROVALS.log before anything is written (the
 * decision stays kept when that line cannot be written). The decision is
 * closed only once the outline is written: a run killed in between applies the
 * answer again, where a proposal removed first would be asked of the model
 * again.
 */
async function decide(
  root: string,
  pending: GateRecord,
  kept: KeptOutline,
  how: { approved: boolean; written: boolean; noCounter: boolean; capturedBy: CapturedBy },
): Promise<Record<string, unknown>> {
  // The library and intake as they are after the user answered, not before the question waited.
  const rules = how.written ? null : outlineRulesAt(root, how.noCounter);
  // Whether a usable outline is already there, which a rejection keeps.
  const replacing = readOutline(root).ok;
  const problems = rules === null ? [] : [...rules.problems, ...outlineProblems(kept.outline, rules)];
  if (kept.outline.sections.length === 0) problems.push(kept.table ? 'the table has no sections' : 'the outline has no sections');
  if (how.approved && problems.length === 0) {
    if (!pending.answer) await answerGate(root, pending, [APPROVE], how.capturedBy);
    await recordApproval(root, { gate: 'outline', ref: pending.ref, options: [APPROVE], capturedBy: how.capturedBy, of: approvedOutline(kept.outline.sections) });
  }
  if (!how.approved) {
    await closeGate(root, 'outline');
    process.stdout.write(kept.table
      ? 'pensmith outline: table not taken in — OUTLINE.md is not the paper\'s outline. Change the table and run `pensmith outline` again.\n'
      : replacing
        ? 'pensmith outline: outline rejected — the existing outline is kept. Run `pensmith outline --force` for a new proposal.\n'
        : 'pensmith outline: outline rejected — no OUTLINE.md written. Run `pensmith outline` for a new proposal.\n');
    process.exitCode = EXIT_REFUSED;
    return { ok: false, mode: 'rejected' };
  }
  if (problems.length > 0) {
    await closeGate(root, 'outline');
    return refuse(problems, 'Nothing was written. Run `pensmith outline` again.');
  }
  const count = await save(root, kept.outline, kept.table ? kept.md : undefined);
  await closeGate(root, 'outline');
  if (kept.table) process.stdout.write(`pensmith outline: took in the ${count} section(s) of OUTLINE.md as the paper's outline.\n`);
  else process.stdout.write(`pensmith outline: wrote OUTLINE.md and OUTLINE.json to ${paperDir(root)} (${count} section(s)).\n`);
  return { ok: true, path: path.join(paperDir(root), 'OUTLINE.md'), mode: 'real', sections: count };
}

export default outlineCommand;

// bin/cli/outline.ts — `pensmith outline`: propose the paper's sections.
//
// The outline author returns the outline as JSON to a schema (structured
// output). Code checks it (bin/lib/outline-store.ts outlineProblems): slugs,
// dependencies that exist and form no cycle, the counterargument section when
// the paper needs one, assigned sources that LIBRARY.json holds, and headings
// that hold no citation. An outline that fails is sent back once with the
// problems; if it still fails, nothing is written and outline exits 2. The
// user then approves it (default-on; only --yolo skips it, and without a
// terminal the gate exits 3). Code renders OUTLINE.md and writes OUTLINE.json,
// the one list of sections, from which STATE.json and the section folders
// follow.
//
// An existing outline is never regenerated without --force. A hand-written
// OUTLINE.md, or a hand edit of the rendered one, is checked the same way and
// taken in as the list; one that cannot be read is refused, not overwritten.

import { defineCommand } from 'citty';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { atomicWriteFile, readFileGuardedSync, removePath } from '../lib/atomic-write.js';
import { paperDir, paperOutlineFile, projectRoot } from '../lib/paths.js';
import { closeGate, gateStillApplies, openGate, readGate, stopForAnswer, type CapturedBy, type GateRecord } from '../lib/gates.js';
import { capturedByOf, recordApproval } from '../lib/approvals.js';
import { outlineBinding } from '../lib/gate-binding.js';
import { canAskInTerminal } from '../lib/prompts.js';
import { loadPrompt, interpolate } from '../lib/prompt-loader.js';
import { modelUnavailable, refuseNoModel } from '../lib/anthropic.js';
import { insideClaudeCode, refuseInsideClaudeCode } from '../lib/host.js';
import { artifactText } from '../lib/placeholder.js';
import { EXIT_REFUSED } from '../lib/exit-codes.js';
import { escapeTemplateTokens } from '../lib/intake-parse.js';
import { readIntake, type IntakeRead } from '../lib/intake-record.js';
import { readLibrarySync, type Library } from '../lib/library.js';
import { renderLibraryContext } from '../lib/source-context.js';
import { parseOutline } from '../lib/outline-parse.js';
import { completeChecked } from '../lib/structured-call.js';
import { readOutline, type StoredOutline } from '../lib/outline-read.js';
import {
  droppedWork,
  numberOutline,
  outlineProblems,
  ProposedOutlineSchema,
  renderOutlineMd,
  writeOutline,
  type Outline,
  type OutlineRules,
} from '../lib/outline-store.js';

/** What approving `outline` would take out of the paper: its sections with work in them that it leaves out ('' when none). */
function dropNote(root: string, outline: { sections: ReadonlyArray<{ slug: string }> }): string {
  const dropped = droppedWork(root, outline);
  return dropped.length === 0 ? ''
    : `It leaves out ${dropped.length} section(s) with work in them: ${dropped.join(', ')}; their folders are kept, but they are no longer part of the paper.`;
}

/** Ask the person at the terminal whether to accept the outline. */
async function confirmAtTerminal(outlineMd: string, dropped = ''): Promise<boolean> {
  const clack = await import('@clack/prompts');
  clack.note(dropped ? `${outlineMd}\n\n${dropped}` : outlineMd, 'Proposed outline');
  const ok = await clack.confirm({ message: 'Accept this outline and write OUTLINE.md?' });
  return ok === true && !clack.isCancel(ok);
}

/** The outline approval's options; approving needs an explicit yes. */
const APPROVE = 'approve';
const REJECT = 'reject';

/** The flags a proposal was made under, kept so that the answer is applied under them too. */
type OutlineFlags = { force: boolean; 'no-counter': boolean };

/** Keep the checked proposal for the person to approve, print the decision, and stop (exit 3). */
async function awaitApproval(root: string, flags: OutlineFlags, proposal: unknown, outlineMd: string, outline: Outline): Promise<Record<string, unknown>> {
  const sections = outline.sections.length;
  const dropped = dropNote(root, outline);
  const record = await openGate(root, {
    gate: 'outline',
    args: flags,
    summary: (flags.force
      ? `Replace the paper's outline with this one of ${sections} section(s)?`
      : `Approve this outline of ${sections} section(s) and write OUTLINE.md?`) + (dropped ? ` ${dropped}` : ''),
    options: [APPROVE, REJECT],
    default: [REJECT],
    binding: outlineBinding(root),
    payload: { proposal },
    shown: { pending: OUTLINE_PENDING, extra: { outline: outlineMd } },
  });
  return showPending(record, outlineMd);
}

const OUTLINE_PENDING = 'outline-approval';

/** Print the kept proposal (`outlineMd`, rendered from the proposal an approval applies) and stop for the user's approval (exit 3). */
function showPending(record: GateRecord, outlineMd: string): Record<string, unknown> {
  return stopForAnswer(
    'pensmith outline: the outline needs the user\'s approval and there is no terminal to ask in; it is kept until they answer.',
    record,
    OUTLINE_PENDING,
    { outline: outlineMd },
  );
}

/** A heading that names an objection, for an outline whose table cannot mark the counterargument section. */
const COUNTER_TITLE = /\b(counter[- ]?arguments?|objections?|rebuttals?|replies|reply|critiques?|limitations)\b/i;

/** The checks an outline of this paper must pass, given its library (null: unreadable) and its intake. */
function rulesFor(
  library: Library | null,
  intake: IntakeRead | null,
  noCounter: boolean,
): OutlineRules & { problems: string[] } {
  return {
    libraryKeys: library ? new Set(library.entries.map((e) => e.id)) : null,
    counterargumentRequired: !noCounter && intake?.intake?.counterargument === 'required',
    problems: library ? [] : ['.paper/LIBRARY.json cannot be read, so the assigned sources cannot be checked'],
  };
}

function refuse(why: string[], hint: string): { ok: false; mode: 'refused'; problems: string[] } {
  process.stderr.write(`pensmith outline: the outline cannot be used:\n${why.map((p) => `  - ${p}\n`).join('')}${hint}\n`);
  process.exitCode = EXIT_REFUSED;
  return { ok: false, mode: 'refused', problems: why };
}

/** What Claude does in place of the proposal, in the words of the refusal given inside Claude Code. */
const PROPOSES = 'proposes the outline';

/**
 * True when a run under `flags` would go on to ask the model for an outline:
 * there is none to keep, take in or refuse, and the library can be read. It
 * only reads; the run decides the same way, step by step, in the command.
 */
function wouldPropose(root: string, flags: OutlineFlags): boolean {
  const existing = flags.force ? null : readOutline(root);
  if (existing !== null && (existing.ok || existing.problem === 'edited' || existing.problem === 'invalid')) return false;
  return rulesFor(readLibrarySync(root), readIntake(root), flags['no-counter']).problems.length === 0;
}

/** OUTLINE.md's table taken in as the list, keeping what the table cannot hold (thesis, purposes) from `prior`. */
function outlineFromTable(md: string, prior: StoredOutline | null): Outline {
  const parsed = parseOutline(md);
  const before = new Map((prior?.sections ?? []).map((s) => [s.slug, s]));
  return {
    title: parsed.paper_title || prior?.title || 'Untitled',
    thesis: prior?.thesis ?? '',
    sections: parsed.sections.map((s) => {
      const was = before.get(s.slug);
      return {
        n: s.n,
        slug: s.slug,
        title: s.title,
        purpose: was?.purpose ?? '',
        depends_on: s.depends_on,
        word_target: s.estimated_word_count ?? was?.word_target ?? 0,
        assigned_sources: s.assigned_sources ?? [],
        counterargument: was?.counterargument ?? COUNTER_TITLE.test(s.title),
      };
    }),
  };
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
    const flags: OutlineFlags = { force: args.force === true, 'no-counter': args.counter === false };

    // A proposal kept for the user's approval, still about the intake and the
    // outline it was made to replace: apply their answer, ask at a terminal,
    // or show the same decision again, with no new model call. It is applied
    // under the flags it was proposed with (`--force` replaces the outline,
    // `--no-counter` waives the counterargument section). An answer the user
    // gave is applied whatever this run's flags; before an answer, --yolo and
    // --force ask for a new proposal instead.
    const pending = readGate(root, 'outline');
    if (pending) {
      const parsed = ProposedOutlineSchema.safeParse((pending.payload as { proposal?: unknown } | null)?.proposal);
      const applies = parsed.success && gateStillApplies(pending, outlineBinding(root));
      if (applies && (pending.answer !== undefined || (args.yolo !== true && !flags.force))) {
        const kept = numberOutline(parsed.data);
        const keptMd = renderOutlineMd(kept);
        if (!pending.answer && !canAskInTerminal(process.stdout)) return showPending(pending, keptMd);
        const approved = pending.answer ? pending.answer.options[0] === APPROVE : await confirmAtTerminal(keptMd, dropNote(root, kept));
        const noCounter = flags['no-counter'] || pending.args['no-counter'] === true;
        const how = { kept: pending, ref: pending.ref, capturedBy: pending.answer ? capturedByOf(pending) : 'terminal' } as const;
        // The library and intake as they are after the user answered, not before the question waited.
        return decide(root, kept, approved, rulesFor(readLibrarySync(root), readIntake(root), noCounter), readOutline(root).ok, how);
      }
      // Dropping an unanswered proposal makes way for a new one, which a
      // model writes. Inside Claude Code that is refused with the kept one
      // still in place.
      if (!pending.answer && insideClaudeCode() && wouldPropose(root, flags)) return refuseInsideClaudeCode('pensmith outline', PROPOSES);
      // A proposal for an intake or outline that has changed since is not the user's to approve.
      await closeGate(root, 'outline');
      if (!applies) {
        process.stderr.write('pensmith outline: the outline kept for approval was proposed for an earlier intake or outline, so it was dropped.\n');
        // An answer to it is not a request for a new (paid) proposal.
        if (pending.answer) {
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

    const library = readLibrarySync(root);
    const intake = readIntake(root);
    const rules = rulesFor(library, intake, flags['no-counter']);

    if (existing !== null) {
      if ((existing.ok && existing.source === 'md') || (!existing.ok && existing.problem === 'edited')) {
        const md = readFileGuardedSync(outlinePath, 'utf8');
        // The list as last checked, when there is one: an 'md' outline has no OUTLINE.json.
        const prior: StoredOutline | null = existing.ok ? null : existing.stored;
        let outline: Outline;
        try {
          outline = outlineFromTable(md, prior);
        } catch (e) {
          return refuse([(e as Error).message], 'Fix the table in .paper/OUTLINE.md, or run `pensmith outline --force` for a new outline.');
        }
        const problems = [...rules.problems, ...outlineProblems(outline, rules)];
        if (outline.sections.length === 0) problems.push('the table has no sections');
        if (problems.length > 0) {
          return refuse(problems, 'Fix .paper/OUTLINE.md, or run `pensmith outline --force` for a new outline.');
        }
        const count = await save(root, outline, md);
        process.stdout.write(`pensmith outline: took in the ${count} section(s) of OUTLINE.md as the paper's outline.\n`);
        return { ok: true, path: outlinePath, mode: 'existing', sections: count };
      }
      if (!existing.ok && existing.problem === 'invalid') {
        return refuse([existing.detail], 'Fix it, or run `pensmith outline --force` for a new outline.');
      }
      // missing, or a placeholder no model wrote: propose one.
    }

    // The outline's sources are checked against LIBRARY.json; without it no
    // outline could pass, so nothing is asked (or billed).
    if (rules.problems.length > 0) {
      return refuse(rules.problems, 'Nothing was asked or written. Run `pensmith research`, or repair .paper/LIBRARY.json.');
    }

    // Inside Claude Code the session proposes the outline, not this process;
    // in a terminal the proposal needs a key.
    const noModel = await modelUnavailable();
    if (noModel) return refuseNoModel('outline', noModel, PROPOSES);

    const length = intake?.intake?.length_words ?? 2000;
    const system = interpolate(loadPrompt('outline-author'), {
      topic: escapeTemplateTokens(intake?.topic || '(no topic recorded; run `pensmith new`)'),
      discipline: escapeTemplateTokens(intake?.discipline ?? 'other'),
      length: String(length),
      counterargument: rules.counterargumentRequired ? 'required' : 'optional',
      candidateSources: renderLibraryContext(library),
    });
    const user = intake?.assignment || intake?.topic || 'Propose an outline for the paper.';
    const answer = await completeChecked({
      system,
      messages: [{ role: 'user', content: user }],
      role: 'outline',
      scope: 'task',
      scopeId: 'outline',
      schema: ProposedOutlineSchema,
      problemsOf: (proposed) => outlineProblems(numberOutline(proposed), rules),
      noun: 'outline',
    });
    if ('placeholder' in answer) {
      // No model ran (PENSMITH_NO_LLM): the placeholder is flagged and is no
      // section list, so OUTLINE.json is removed rather than left to disagree.
      await atomicWriteFile(outlinePath, artifactText(answer.placeholder));
      await removePath(paperOutlineFile(root));
      process.stdout.write(`pensmith outline: wrote placeholder OUTLINE.md to ${outlinePath} (PENSMITH_NO_LLM: no model wrote an outline).\n`);
      return { ok: true, path: outlinePath, mode: 'placeholder', sections: 0 };
    }
    if ('problems' in answer) return refuse(answer.problems, 'Nothing was written. Run `pensmith outline` again, or write .paper/OUTLINE.md yourself.');
    const outline = numberOutline(answer.value);

    // The approval gate (default-on): --yolo approves; a person at a terminal
    // is asked; without one the checked proposal is kept for their answer.
    const hadOutline = readOutline(root).ok;
    if (args.yolo === true) {
      const dropped = dropNote(root, outline);
      if (dropped) process.stderr.write(`pensmith outline: WARN — ${dropped}\n`);
      return decide(root, outline, true, rules, hadOutline, { kept: null, ref: null, capturedBy: 'yolo' });
    }
    const md = renderOutlineMd(outline);
    if (!canAskInTerminal(process.stdout)) return awaitApproval(root, flags, answer.value, md, outline);
    return decide(root, outline, await confirmAtTerminal(md, dropNote(root, outline)), rules, hadOutline, { kept: null, ref: null, capturedBy: 'terminal' });
  },
});

/**
 * Write the approved outline, checked again against the library and intake
 * as they are now; a rejected one writes nothing and exits 2. `replacing`
 * says whether a usable outline is already there (it is kept on a rejection).
 * `how` says how the answer was given, and which kept decision it answers:
 * that decision is closed whatever the answer, and an approval leaves its
 * line in APPROVALS.log before anything is written (the decision stays kept
 * when that line cannot be written).
 */
async function decide(
  root: string,
  outline: Outline,
  approved: boolean,
  rules: OutlineRules & { problems: string[] },
  replacing: boolean,
  how: { kept: GateRecord | null; ref: string | null; capturedBy: CapturedBy },
): Promise<Record<string, unknown>> {
  const problems = [...rules.problems, ...outlineProblems(outline, rules)];
  if (approved && problems.length === 0) await recordApproval(root, { gate: 'outline', ref: how.ref, options: [APPROVE], capturedBy: how.capturedBy });
  if (how.kept) await closeGate(root, 'outline');
  if (!approved) {
    process.stdout.write(replacing
      ? 'pensmith outline: outline rejected — the existing outline is kept. Run `pensmith outline --force` for a new proposal.\n'
      : 'pensmith outline: outline rejected — no OUTLINE.md written. Run `pensmith outline` for a new proposal.\n');
    process.exitCode = EXIT_REFUSED;
    return { ok: false, mode: 'rejected' };
  }
  if (problems.length > 0) return refuse(problems, 'Nothing was written. Run `pensmith outline` again.');
  const count = await save(root, outline);
  process.stdout.write(`pensmith outline: wrote OUTLINE.md and OUTLINE.json to ${paperDir(root)} (${count} section(s)).\n`);
  return { ok: true, path: path.join(paperDir(root), 'OUTLINE.md'), mode: 'real', sections: count };
}

export default outlineCommand;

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
// so it must survive both. A StateNotFoundError prints "no active paper",
// naming a paper above that the search passed over when there is one (or,
// while the intake is under way or has kept only the assignment, where to
// answer it); any
// other load error prints "STATE.json unreadable/corrupt"; a corrupt PLAN.md is
// rendered as an attention row (readSectionState never throws). A read refused
// for a link out of .paper/ stops status with exit 2, as it stops every verb.
//
// stdout-only (no console.*, so stdout carries only what the verb prints).
//
// It also lists the decisions waiting for the user (bin/lib/gates.ts), and
// for the outline, research's two choices and the export, how the last
// approval was given (bin/lib/approvals.ts).
//
// Inside Claude Code the reader is a session that holds a shell, as for the
// action stream: the next step is the one `next --json` hands out, in the
// stream's own words (actions/resolve.ts), and nothing is repeated that a
// file, a model or a registry wrote, nor any command. Where the outline
// cannot be used, status names the file and the row, not what the row holds.

import { existsSync } from 'node:fs';
import { defineCommand } from 'citty';
import { loadState, StateNotFoundError } from '../lib/state.js';
import { checkedList, readOutline, type OutlineRead } from '../lib/outline-read.js';
import { gapsOnRecord, relativeToPaper } from '../lib/actions/roles.js';
import { printableLine } from '../lib/printable.js';
import type { State } from '../lib/schemas/state.js';
import { decisionFlags, readSectionState, sectionDraftIsAuthors, sectionVerb, type SectionStateRead } from '../lib/router.js';
import { paperIntakeFile, paperIntakePendingFile, paperPassedOver, paperProjectFile, passedOverWords, sectionPlan, projectRoot, sectionGaps } from '../lib/paths.js';
import { resolveNext } from './goal.js';
import { agentRuns } from '../lib/actions/trace.js';
import { EXIT_ERROR, EXIT_REFUSED } from '../lib/exit-codes.js';
import { PaperLinkError } from '../lib/atomic-write.js';
import { insideClaudeCode, yoloEstablished } from '../lib/host.js';
import { askedUnasked, gateStep, listGates, type CapturedBy, type GateName, type GateRecord } from '../lib/gates.js';
import { isTableDecision } from '../lib/outline-gate.js';
import { approvedOutline, approvedResearch, approvedSources, capturedByOf, readApprovals, type ApprovalLine } from '../lib/approvals.js';
import { researchBinding, workAppliesNow } from '../lib/gate-binding.js';
import { gateStands } from '../lib/gate-unfinished.js';
import { readExportRecord } from '../lib/export-record.js';
import { fileSha256 } from '../lib/verify/verification-record.js';
import { paperDir } from '../lib/paths.js';
import path from 'node:path';
import { readLibrarySync } from '../lib/library.js';
import { isEngineSlug, workWhere } from '../lib/actions/attention.js';
import { allActionRecords } from '../lib/actions/store.js';
import { actionStep, actionWords, stepOfResolved, wordsWithRetry, type NextAction } from '../lib/actions/resolve.js';
import { typedStep } from '../lib/dry-run.js';

/** How an answer was given, as status says it. */
export const ORIGIN_WORDS: Readonly<Record<CapturedBy, string>> = {
  hook: 'approved by you in the dialog',
  terminal: 'approved by you in a terminal',
  command_line: 'given on a command line',
  yolo: 'approved by --yolo',
  model_attested: 'relayed by Claude, not confirmed',
};

/** The approvals status reports, in order, and what each is the approval of. */
const APPROVALS_SHOWN: ReadonlyArray<[GateName, string]> = [
  ['outline', 'outline'],
  ['research-scope', 'search scope'],
  ['research-candidates', 'sources'],
  ['export', 'export'],
];

/** What a waiting decision is about, in the engine's words. */
function waitingWords(g: GateRecord): string {
  switch (g.gate) {
    case 'outline':
      return isTableDecision(g) ? 'a table of sections in OUTLINE.md waits for your approval' : 'a proposed outline waits for your approval';
    case 'research-scope':
      return 'a choice of search scope waits for you';
    case 'research-candidates':
      return 'a choice of sources waits for you';
    case 'revise':
      return `a citation repair in section ${String(g.args['n'])} waits for your approval`;
    case 'export':
      return 'the export waits for your confirmation';
    case 'gptzero-consent':
      return 'whether to send the text to GPTZero waits for you';
    case 'ack':
      return `your answer about a retracted source in section ${String(g.args['n'])} is kept`;
  }
}

/** The lines for the decisions kept for the user; none when there are none. In a terminal each says how it is answered. */
function waitingLines(paperRoot: string, terminal: boolean): string[] {
  const gates = listGates(paperRoot).filter(askedUnasked);
  if (gates.length === 0) return [];
  return ['  decisions waiting:', ...gates.map((g) => {
    // One about files that have changed since is nobody's to answer or finish, so nothing says to.
    if (!gateStands(paperRoot, g)) return `    ${g.id}: no longer applies (the files it is about have changed since), so the step that asked drops it`;
    const what = g.answer ? `answered (${ORIGIN_WORDS[capturedByOf(g)]}), and the step it decides is not finished` : waitingWords(g);
    // An answer already given is finished, not asked for again.
    const how = !terminal ? ''
      : g.answer ? ` — finish it with \`pensmith gate answer ${g.ref}\``
      : ` — answer at the prompt of ${typedStep(gateStep(g))}, or with \`pensmith gate answer ${g.ref} <option>\``;
    return `    ${g.id}: ${what}${how}`;
  })];
}

/**
 * The lines for each agent action that is open: handed out and not answered
 * yet, and still wanted. A user who stopped between the two is told what is open. Its role, its
 * section and its attempt: nothing a model wrote, and no path.
 */
function openWorkLines(paperRoot: string): string[] {
  // Work issued in the same moment stays in the order it was found: the paper's own, then each section's.
  const open = allActionRecords(paperRoot).filter((r) => r.status === 'open' && workAppliesNow(paperRoot, r)).sort((a, b) => a.issued_at.localeCompare(b.issued_at));
  if (open.length === 0) return [];
  return ['  open work:', ...open.map((r) => `    ${r.role} for ${workWhere(r.section)}, attempt ${r.attempt} of ${r.max_attempts}`)];
}

/** How much of Claude Code's agent the paper has used, and whether a typed --yolo is skipping its approvals; none of either to say, no line. */
function workLines(paperRoot: string): string[] {
  const runs = agentRuns(paperRoot);
  return [
    ...(runs > 0 ? [`  agent runs: ${runs} in Claude Code (pensmith sends no tokens there)`] : []),
    ...(yoloEstablished() ? ['  --yolo: you typed it, so the approval gates are skipped until you type /pensmith without it'] : []),
  ];
}

/**
 * A test of whether the paper still holds what a line of `gate` approved. The
 * paper is read once, here, however many lines there are to test. An export
 * counts only once it was written, from the draft as it now is.
 */
function heldTest(paperRoot: string, gate: ApprovalLine['gate']): (line: ApprovalLine) => boolean {
  const holds = (now: string | null) => (line: ApprovalLine): boolean => now !== null && line.of === now;
  switch (gate) {
    case 'outline': {
      const read = readOutline(paperRoot);
      return holds(read.ok ? approvedOutline(read.outline.sections) : null);
    }
    case 'research-scope':
      return holds(approvedResearch(researchBinding(paperRoot)));
    case 'research-candidates': {
      const library = readLibrarySync(paperRoot);
      return holds(library === null ? null : approvedSources(library.entries));
    }
    case 'export': {
      const exported = readExportRecord(paperRoot);
      // The draft is read even with no export on record, so one linked out of the paper is refused.
      const draft = fileSha256(path.join(paperDir(paperRoot), 'DRAFT.md'));
      if (exported === null) return () => false;
      const asExported = holds(exported.draft_sha256 === draft ? draft : null);
      return (line) => asExported(line) && line.time <= exported.exported_at;
    }
    case 'revise':
    // Neither is an approval of the paper's content that a later change could be held against.
    case 'gptzero-consent':
    case 'ack':
      return () => false;
  }
}

/**
 * The lines for how what the paper rests on was approved: the outline, the
 * scope, the sources and the export. An approval of something since replaced
 * is not named, and there is no heading when nothing is.
 */
function approvalLines(paperRoot: string): string[] {
  const lines = readApprovals(paperRoot);
  const shown = APPROVALS_SHOWN.flatMap(([gate, what]) => {
    // Only a line that says what was approved can still hold, and only for one is the paper read.
    const recorded = lines.filter((l) => l.gate === gate && l.of !== undefined);
    const held = recorded.length === 0 ? undefined : recorded.filter(heldTest(paperRoot, gate)).at(-1);
    return held ? [`    ${what}: ${ORIGIN_WORDS[held.captured_by]}`] : [];
  });
  return shown.length === 0 ? [] : ['  approvals (how each was given):', ...shown];
}

/**
 * The line under section `n` for the claims its draft left out: how many and
 * where they are listed, never a word of them. A folder name status does not
 * repeat (inside Claude Code) is not spelled out.
 */
function gapLines(paperRoot: string, n: number, slug: string, inside: boolean): string[] {
  const gaps = gapsOnRecord(paperRoot, n, slug);
  if (gaps === null) return [];
  const file = inside && !isEngineSlug(slug)
    ? "GAPS.md in its section's folder"
    : relativeToPaper(paperRoot, sectionGaps(n, slug, paperRoot));
  const what = gaps.count === null ? 'claims' : `${gaps.count} claim${gaps.count === 1 ? '' : 's'}`;
  return [`      ${what} left out for want of a source: ${gaps.count === null ? `see ${file}` : file}`];
}

/** Section `n`'s line inside Claude Code: its slug only when the engine could have made it, and a status only when pensmith knows it. */
function sectionLineInside(n: number, slug: string, r: SectionStateRead): string {
  const cell = r.absent ? 'not planned' : r.corrupt ? 'its PLAN.md cannot be read — needs attention' : sectionVerb(r.status) === null ? 'a status this version does not know — needs attention' : r.status;
  return `    §${n}${isEngineSlug(slug) ? ` ${slug}` : ''}: ${cell}`;
}

/** Why the outline cannot be used, inside Claude Code: the file and the rows, never what they hold. */
function outlineProblemInside(outline: Exclude<OutlineRead, { ok: true }>): string {
  switch (outline.problem) {
    case 'missing':
      return 'there is no outline yet';
    case 'placeholder':
      return 'OUTLINE.md holds placeholder text, not an outline';
    case 'edited':
      return 'OUTLINE.md was changed by hand after the outline was written, and the change has not been checked yet';
    case 'invalid': {
      const { file, rows } = outline.place;
      return rows.length === 0
        ? `the outline in ${file} cannot be used: the problem is in the table as a whole; correct it by hand`
        : `the outline in ${file} cannot be used: the problem is in ${rows.join(', ')}; correct it by hand`;
    }
  }
}

/** The step an intake under way is at, as the action stream gives it. */
function intakeStep(action: NextAction): string {
  switch (action.type) {
    case 'converse':
      return action.questions[0]?.id === 'assignment'
        ? 'the assignment is still to be given'
        : `${action.questions.length} questions about the paper are waiting for your answers`;
    case 'pending_agent':
    case 'agent':
      return "the clarifier's suggested answers are still to be written";
    case 'run':
      return action.verb === 'submit' ? "the clarifier's answer is written and not taken in yet" : action.why;
    default:
      return actionWords(action);
  }
}

export const statusCommand = defineCommand({
  meta: {
    name: 'status',
    description: 'Show the state of the nearest paper at or above the current folder: phase, per-section status, and the next action.',
  },
  async run() {
    const paperRoot = projectRoot();
    const inside = insideClaudeCode();

    // Load STATE.json. C4-HIGH: never crash — classify the failure.
    let state: State;
    try {
      state = await loadState(paperRoot);
    } catch (e) {
      if (e instanceof PaperLinkError) throw e;
      if (e instanceof StateNotFoundError) {
        // A paper whose intake has not finished has no STATE.json yet; `pensmith
        // new` goes on with it only in the paper's own folder. Its intake is
        // under way, or a first `new` that stopped at its model step kept the
        // assignment and no answers yet.
        const started = existsSync(paperIntakePendingFile(paperRoot))
          ? 'has its intake under way'
          : existsSync(paperProjectFile(paperRoot)) && !existsSync(paperIntakeFile(paperRoot))
            ? 'was started and has no answers yet'
            : null;
        if (started !== null) {
          // Which step of intake it is, from the stream; a file intake cannot use is refused here by name, as `next --json` refuses it.
          const at = intakeStep((await resolveNext(paperRoot, { quiet: true })).action);
          process.stdout.write(inside
            ? `pensmith status: the paper in ${paperRoot} ${started}: ${at}. Type /pensmith there to go on.\n`
            : `pensmith status: the paper in ${paperRoot} ${started}: ${at} — run \`pensmith new\` in ${paperRoot} to answer its questions.\n`);
          process.exitCode = EXIT_REFUSED;
          return { ok: false, reason: 'intake-pending' };
        }
        // A paper above that the search did not take is named, so that this is not taken for a folder with no paper near it.
        const passed = paperPassedOver();
        const above = passed === null ? '' : ` Note that ${passedOverWords(passed)}; ${inside ? 'open Claude Code' : 'run pensmith'} in ${passed.dir} to work on it.`;
        process.stdout.write(inside
          ? `pensmith status: no active paper here; type /pensmith to start one.${above}\n`
          : `pensmith status: no active paper — run \`pensmith new\` to start.${above}\n`);
        process.exitCode = EXIT_REFUSED;
        return { ok: false, reason: 'no-paper' };
      }
      // Inside Claude Code the parser's message is not repeated (it can quote
      // the file); what is said is the stream's stop for the same state.
      process.stdout.write(inside
        ? `pensmith status: ${actionWords((await resolveNext(paperRoot, { quiet: true })).action)}\n`
        : `pensmith status: STATE.json is unreadable/corrupt — inspect or restore it. (${(e as Error).message})\n`);
      process.exitCode = EXIT_ERROR;
      return { ok: false, reason: 'corrupt-state' };
    }

    // The sections are the outline's (outline-store.ts), the one list.
    const outline = readOutline(paperRoot);
    const sections = outline.ok ? outline.outline.sections : [];
    const paperId = inside && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(state.paperId) ? '(an id status does not repeat here)' : state.paperId;
    // A paper's id is a UUID, so its title comes first once an outline gives one. The title is a model's or the
    // user's words: a terminal gets it on one line with no control character, and a session with a shell does not.
    const title = inside ? '' : printableLine(checkedList(outline)?.paper_title ?? '');
    const lines: string[] = ['pensmith status:', `  paper: ${title === '' ? paperId : `${title} (${paperId})`}`, '  sections:'];

    if (!outline.ok && outline.problem !== 'missing') {
      lines.push(`    (${inside ? outlineProblemInside(outline) : outline.detail})`);
    } else if (sections.length === 0) {
      lines.push('    (none yet)');
    } else {
      for (const { n, slug } of [...sections].sort((a, b) => a.n - b.n)) {
        // C6-HIGH: the ONE guarded per-section read path — NEVER a raw
        // parseFrontmatter(readFileSync(planPath)). readSectionState never throws
        // (beyond refusing a link out of .paper/). Inside Claude Code it says
        // nothing on stderr: its line there quotes the file.
        const r = readSectionState(sectionPlan(n, slug, paperRoot), inside);
        if (inside) {
          lines.push(sectionLineInside(n, slug, r), ...gapLines(paperRoot, n, slug, inside));
          continue;
        }
        const cell = r.absent
          ? 'not planned'
          : r.corrupt
            ? 'corrupt/unreadable PLAN.md — needs attention'
            : r.status;
        lines.push(`    §${n} ${slug}: ${cell}`, ...gapLines(paperRoot, n, slug, inside));
      }
    }
    lines.push(...waitingLines(paperRoot, !inside), ...openWorkLines(paperRoot), ...approvalLines(paperRoot), ...workLines(paperRoot));

    if (inside) {
      // The step `next --json` hands out, in the stream's words.
      const { action } = await resolveNext(paperRoot, { quiet: true });
      lines.push(`  next: ${actionStep(action)}`, `  why: ${actionWords(action)}`);
      process.stdout.write(lines.join('\n') + '\n');
      return { ok: true, next: action.type === 'run' ? action.verb : action.type === 'pending_agent' ? 'agent' : action.type };
    }

    // The step the terminal's loop would take, from the same resolver as
    // `next --json`, with the goal's stop after research applied. status is a
    // READ-ONLY view: it does NOT render TUTORIAL.md.
    const resolved = await resolveNext(paperRoot);
    const { action, decision } = resolved;
    const step = stepOfResolved(resolved);
    // The router's own decision, in its words, while it is what comes next; a question, failed work or a
    // step of the stream's own is said as the stream says it.
    // A written answer waiting to be handed in is taken by the router's own step too (`write 1` takes it), so it is named by that.
    const routed = decision !== null && (action.type === 'stop' ? action.reason !== 'failed' : step?.verb === decision.verb || step?.verb === 'submit');
    let next: string;
    let why: string | undefined;
    if (routed) {
      // A section the router sends to `write --force` for a DRAFT.md it finds missing may have a folder there, which the
      // router reads as no draft and the real write refuses, so status refuses it as `next --json` does, not offers the
      // write. An unforced write was reached through the router's own read of the draft, which refused it already.
      if (decision.verb === 'write' && decision.force === true) sectionDraftIsAuthors(paperRoot, decision.n, decision.slug);
      next =
        decision.verb === 'status'
          ? `status (${decision.reason})`
          : 'n' in decision
            ? [`${decision.verb} §${decision.n}`, ...decisionFlags(decision)].join(' ')
            : decision.verb;
      why = decision.why;
    } else {
      next = step === null ? actionStep(action) : [step.verb, ...step.args].join(' ').replace(/^(plan|write|verify) (\d+)/, '$1 §$2');
      why = wordsWithRetry(action);
    }
    lines.push(`  next: ${next}`);
    if (why) lines.push(`  why: ${why}`);

    process.stdout.write(lines.join('\n') + '\n');
    return { ok: true, next: step?.verb ?? action.type };
  },
});

export default statusCommand;

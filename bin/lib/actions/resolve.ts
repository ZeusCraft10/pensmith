// bin/lib/actions/resolve.ts — which action the next step is.
//
// The router (bin/lib/router.ts) decides the next step from the paper's files.
// This file turns that decision into the action `pensmith next --json` prints
// (types.ts). It changes nothing of the paper's content: issuing the action,
// which writes the trace, is the caller's, so anything that wants to know the
// next action without handing it out can ask here. (The one write it can
// cause is the router's: a STATE.json of an older schema is read through
// loadState, which stores it in the current one.)
//
//   router verify n            → run verify n
//   router compile             → run compile
//   router done                → run done
//   router outline, a table
//     to take in               → run outline (or a stop, for a table that cannot be)
//   router status, done        → stop done
//   router status, attention   → stop needs_user or blocked, in the words of attention.ts
//
// Before the router is asked, a decision a step kept for the user
// (bin/lib/gates.ts) comes first, the oldest one that is still about the
// paper's files as they are:
//
//   answered, not yet applied         → run gate answer <ref>, which finishes the step
//   a --yolo the user typed approves  → run gate answer <ref>
//   otherwise                         → gate: the question, built in show.ts
//                                       (`ack`, about a retracted source, is
//                                       asked only when the user asks for it)
//
// Inside Claude Code an answer that nothing can show was the user's is taken
// only where a relayed one may be (gates.ts). The export is not such a
// decision: where no hook of the session records the answers given in the
// dialog, and the question was not handed to a session whose hook did, it
// gives a stop that sends the confirmation to a terminal.
//
// A step that is a model's work comes to an agent action (roles.ts). It is
// not issued here: issuing writes a brief and a record and can change the
// section's status, so this file says which work it is (a PendingAgent), and
// `next --json` issues it (issueResolved). A dry run and `status` name the
// work from the same answer. The order, after a decision kept for the user:
//
//   an open action whose answer is written     → run submit <id>
//   an open action with no answer yet          → that action again
//   an open repair of a paper changed since    → passed over, and closed: what the router says
//   one submit could only refuse as it stands  → last, after the rest of its wave
//   router plan n or write n, whose last
//     action of that role failed               → stop failed, until --retry
//   router new, nothing kept, no file          → converse (the assignment)
//   router new, the assignment kept or in a
//     file, and the clarifier would run        → agent intake-clarifier
//   router new, questions kept, some open      → converse (the questions)
//   router outline, none to take in            → agent outline-author
//   router plan n                              → agent section-planner
//   router plan n --revise                     → agent revise-swap
//   router write n                             → agent section-drafter
//   --replan n                                 → agent section-planner, forced
//   --redo n                                   → agent section-drafter, forced
//   --retry                                    → the failed action's work, or the repair
//                                                 that changed nothing, from attempt 1
//
// Inside Claude Code the worker writes its answer through the file tools, and
// work the plugin's guard would not let it write gives a stop that sends the
// step to a terminal. A refusal of the role's own (no plan, no source in the
// library) is found before the work is given, since the role's prepare only
// reads the paper, and is worded here from its code. When an action is still
// open for work its role now refuses, `next --json` closes it as it prints
// the refusal (issueResolved), so the section is not left `writing`.
//
// Inside Claude Code the table in OUTLINE.md is no outline until the user has
// approved it: a table with no OUTLINE.json beside it, or one edited after
// OUTLINE.json was written, comes first as `run outline`, which keeps it for
// the user's answer, whichever step the router would go on to. So does work
// for a section that an earlier run left open, or that --retry asks for
// again: a plan or a draft is not handed out, nor the answer to one handed
// in, while the table it would come from is not the user's approved outline.
// A table that the outline's own checks refuse is a stop that says what is
// wrong.
//
// Starting a paper is the one step that begins with no paper, and the stream
// hands it out as questions for the user (`converse`) and the clarifier's work
// (`agent`), told apart by what intake has kept (converse.ts). The repair of a
// flagged citation is a model's work like a plan: its accepted answer is kept
// for the user's approval (the `revise` decision), and applying it asks no
// model.
//
// No text of the router's `why` is passed on: it names commands and can quote
// a file, a model or a registry. An action's words are written here from the
// verb and the section.

import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { readFileOrNullSync } from '../atomic-write.js';
import { citedKeys, findCitations } from '../citation-grammar.js';
import { deepEqual } from '../deep-equal.js';
import { ackBinding, gateAppliesNow, workAppliesNow } from '../gate-binding.js';
import { decisionsInOrder, reasonLapsed } from '../gate-unfinished.js';
import { gateStep, insideCapture, newGateRecord, readGate, reasonWaits, terminalOnlyWords, yoloAnswer, type GateRecord, type IssuedQuestion, type IssuedTo } from '../gates.js';
import { claudeSessionId, insideClaudeCode, yoloEstablished } from '../host.js';
import { checkTable, type TableProblemKind } from '../outline-gate.js';
import { intakeStage } from '../intake-stage.js';
import { lastCheckedOutline, readOutline, tableKind, unapprovedTableRead, type OutlineRead } from '../outline-read.js';
import { paperApprovalsLog, paperDir, sectionAcknowledgements, sectionDraft, sectionFolderName, sectionPlan, sectionVerification, workFolderNames } from '../paths.js';
import { MODEL_ROLES, modelRoleOf, researchStep } from '../research-store.js';
import {
  needsRealPlan,
  PAST_OUTLINE,
  readSectionState,
  recordedSectionDecision,
  resolveNextAction,
  sectionHasAuthorDraft,
  sectionVerb,
  type DoneCode,
  type RouterDecision,
  type SectionStateRead,
} from '../router.js';
import type { PlanFrontmatter } from '../schemas/plan-frontmatter.js';
import { buildWaveGraph, MAX_PARALLEL } from '../scheduler.js';
import { retractedCitation } from '../retracted-citation.js';
import { readAcknowledgements } from '../verify/acknowledgements.js';
import { resolveSectionSlug } from '../section-slug.js';
import { loadSectionPlan } from '../write-orchestrator.js';
import { attentionStop, continueOn, inTerminal, retry, sectionWords, whereAmI, workWhere } from './attention.js';
import { assertAnswersCanBeTaken, converseFor, guardRefusesAnswers } from './converse.js';
import { roleNamed, type Refusal, type Role, type RoleName, type RoleRequest, type SectionRef } from './roles.js';
import { questionFor } from './show.js';
import { heldAnswer } from './submit.js';
import {
  allActionRecords,
  answerWritten,
  byIssue,
  guardRefusesWork,
  hasOpenAction,
  issueAgentAction,
  lastRecord,
  openActionRecords,
  outputFile,
  recordFile,
  requestOf,
  supersede,
  type ActionRecord,
} from './store.js';
import type { AckAction, Action, GateAction, RunAction, StopAction, UserCan } from './types.js';

/**
 * Every verb a `run` action can carry: the engine steps that need no model
 * (`outline` is one only where it takes in a table: it never asks a model
 * inside Claude Code), `research` (only the search of the registries, and the
 * choice of sources it applies: the two steps of it that ask no model),
 * `gate`, whose `answer` finishes a decision already answered, and `submit`,
 * which hands in the answer a worker wrote to an agent action.
 */
export const RUN_VERBS = ['verify', 'compile', 'done', 'outline', 'research', 'gate', 'submit'] as const;
export type RunVerb = (typeof RUN_VERBS)[number];

/** A step the user asked for by name, in place of the one the router would pick. */
export type TargetedRequest =
  | { kind: 'redo'; n: number }
  | { kind: 'replan'; n: number }
  | { kind: 'ack'; n: number; key: string }
  | { kind: 'retry' };

export interface ResolveActionOptions {
  /** The caller's wish to stop once research has run; the router is told, and never why. */
  stopAfterResearch?: boolean;
  request?: TargetedRequest;
  /**
   * False lets the router say on stderr what it could not read. Only for a
   * caller in a terminal: those lines can quote a file.
   */
  quiet?: boolean;
  /**
   * Whether a `--yolo` the user typed is in force (the envelope's `yolo`). A
   * waiting decision it may approve is then a step to run, not a question.
   */
  yolo?: boolean;
}

/** What a stop says of a paper with nothing left to do, for each way the router finds one. */
const DONE_MESSAGE: Record<DoneCode, string> = {
  exported: 'The paper is finished: the compiled draft as it stands has been exported.',
  stopped_after_research: 'Research is done, and this paper is set to stop after research: no outline or draft is written for it.',
};

/**
 * A waiting decision handed out as a question: what handing it out writes
 * (the question into the gate's record, and the text shown before it).
 */
export interface QuestionIssue {
  record: GateRecord;
  /** The question, word for word, with the text shown as paths below `.paper/`. */
  issued: IssuedQuestion;
  issuedTo: IssuedTo;
  /** The text to show before the question; null when the question holds everything. Written at `issued.show`. */
  showText: string | null;
}

/**
 * A model's work the next step comes to, not issued yet: issuing writes a
 * brief and a record and can change the section's status, so only
 * `next --json` does it (issueResolved). Never printed.
 */
export interface PendingAgent extends RoleRequest {
  type: 'pending_agent';
  role: RoleName;
}

/** The next step as this file answers it: an action to print, or a model's work to issue first. */
export type NextAction = Action | PendingAgent;

/** The action for the next step, and what the trace records about it. */
export interface Resolved {
  action: NextAction;
  /** The folder name of the section the action is about; null for a step of the paper as a whole. */
  section: string | null;
  /**
   * The router's decision behind the action; null when the user asked for a
   * step by name, a decision of theirs comes first, or the role refused the
   * work the router decided on (the stop then says why, not the router).
   */
  decision: RouterDecision | null;
  /** For a question: what handing it out writes. */
  question?: QuestionIssue;
  /**
   * For the stop of a model's work that its role refuses (checkedWork): that
   * work. An action still open for it was issued before the paper changed,
   * and issuing the work (issueResolved) closes it.
   */
  refused?: PendingAgent;
  /**
   * Open work the paper no longer calls for (workAppliesNow), which was
   * passed over: closeOutdated closes it when the step is handed out or taken.
   */
  outdated?: RoleRecord[];
  /**
   * The question of a reason of the user's that has lapsed, which the stop says:
   * whoever prints the stop closes it after (sayThenCloseAck), so that it is
   * said once, and never dropped unsaid.
   */
  lapsed?: GateRecord;
}

/** A step as the engine names one: a verb and its arguments, never a command line. */
export interface EngineStep {
  verb: string;
  args: string[];
}

/**
 * The engine step `action` comes to, wherever it can run: the verb of a `run`,
 * the one a stop sends to a terminal because the action stream cannot hand
 * it out, for a model's work not issued yet the command that does it in a
 * terminal (`write <n>`), or for the questions of an intake the command that
 * asks them there (`new`). Null for an action that is no step of the engine's
 * own (a question, an issued agent action, any other stop).
 */
export function stepOf(action: NextAction): EngineStep | null {
  if (action.type === 'pending_agent') return roleOf(action.role).terminal(action);
  if (action.type === 'run') return { verb: action.verb, args: action.args };
  // The questions of a paper's intake are put by `new` at its own prompt in a terminal.
  if (action.type === 'converse') return { verb: 'new', args: [] };
  if (action.type !== 'stop' || action.reason !== 'needs_terminal') return null;
  const there = action.user_can.find((c) => c.where === 'terminal');
  return there ? { verb: there.verb, args: there.args } : null;
}

/**
 * The engine step `resolved` comes to: its action's, or for a question the
 * step that owns the decision, the command that asks it at its own prompt in
 * a terminal. Null as for stepOf.
 */
export function stepOfResolved(resolved: Pick<Resolved, 'action' | 'question'>): EngineStep | null {
  return stepOf(resolved.action) ?? (resolved.question ? gateStep(resolved.question.record) : null);
}

function run(verb: RunVerb, args: string[], why: string): RunAction {
  return { type: 'run', verb, args, why };
}

// ---- a model's work ----

/** The role named `name`, which the resolver named itself. */
function roleOf(name: RoleName): Role {
  const role = roleNamed(name);
  if (role === null) throw new Error(`no role is named ${JSON.stringify(name)}`);
  return role;
}

/** What the stream says of a model's work, issued or not: the role, and the section's number. */
export const modelWork = (role: string, n: number | undefined): string => `${role}${n === undefined ? '' : `, section ${n}`}`;

/** The action for the next step as it is when nothing but the step itself decided it: no router decision behind it. */
const withoutDecision = (action: NextAction, section: string | null = null): Resolved => ({ action, section, decision: null });

/**
 * The stop for a step whose file the plugin's guard would not let be written
 * in this paper's folder: `lead` says what the step is, `refused` what the
 * guard does not let be written, `doIt` what to do in a terminal instead (as
 * the message says it), and `terminal` is the way on that does it. The paper
 * is in one of the layouts the guard refuses, which this one sentence names
 * for every such stop.
 */
function guardRefusedStop(lead: string, refused: string, doIt: string, terminal: UserCan): StopAction {
  return {
    type: 'stop',
    reason: 'needs_terminal',
    code: 'work_folder_refused',
    message:
      `${lead} The plugin's guard does not let ${refused}: the paper is kept beneath another folder named .paper, ` +
      'beneath one spelled like it, or in a folder whose name holds a backslash. ' +
      `The ways on are to move the paper to a folder of its own, or to ${doIt}.`,
    report: null,
    user_can: [terminal, whereAmI()],
  };
}

/**
 * The stop for work whose worker the plugin's guard would not let write its
 * answer in this paper's folder. Only inside Claude Code: in a terminal no
 * guard runs.
 */
function workFolderRefused(role: Role, request: RoleRequest): StopAction {
  const step = role.terminal(request);
  return guardRefusedStop(
    `${role.doing(request)} is work for a model, and here it is handed to pensmith's worker agent.`,
    "the worker write in this paper's folder",
    'do this step in a terminal',
    inTerminal(step.verb, step.args, 'do this step in a terminal'),
  );
}

/** The work of `role` for `section` (null for the paper's own), to be issued. */
const pendingAgent = (role: RoleName, section: SectionRef | null, force: boolean, noCounter = false): PendingAgent =>
  ({ type: 'pending_agent', role, section, force, ...(noCounter ? { noCounter } : {}) });

/** A record of a role this version has. */
type RoleRecord = ActionRecord & { role: RoleName };

/** The work `record` was issued for, as it is asked again: the same request, with every option it was made under. */
function pendingFrom(record: RoleRecord): PendingAgent {
  const { section, force, noCounter } = requestOf(record);
  return pendingAgent(record.role, section, force, noCounter === true);
}

/** The outline as the verbs that work on one section read it (`lastCheckedOutline`). */
type Outline = ReturnType<typeof lastCheckedOutline>;

/**
 * The paper's outline, read the first time it is asked for and not before.
 * A run with no record of a section to look at never reads one, so a paper
 * that has no outline yet is not refused for a link in its place.
 */
function outlineOnce(paperRoot: string): () => Outline {
  let read: { outline: Outline } | null = null;
  return () => (read ??= { outline: lastCheckedOutline(paperRoot) }).outline;
}

/**
 * Section `n` of `outline` (the paper's as it is, unless one is given), with
 * its folder; null when the outline has no such section, or there is no outline.
 */
function outlineSection(paperRoot: string, n: number, outline: Outline = lastCheckedOutline(paperRoot)): SectionRef | null {
  const slug = resolveSectionSlug(paperRoot, n, undefined, outline);
  return slug === null ? null : { n, slug, folder: sectionFolderName(n, slug, paperRoot) };
}

/**
 * A role's record the resolver can hand on: one of a role this version has,
 * for a section the outline (the paper's as it is, unless `outline` gives
 * one) still has as it was. The outline is asked for only by a record of a
 * role this version has that is for a section.
 */
function current(paperRoot: string, record: ActionRecord, outline: () => Outline = outlineOnce(paperRoot)): RoleRecord | null {
  if (roleNamed(record.role) === null) return null;
  if (record.section !== null && outlineSection(paperRoot, record.section.n, outline())?.folder !== record.section.folder) return null;
  return record as RoleRecord;
}

/** The last record of `role` in one scope (a section's folder name) when its action failed, and is still one to hand on. */
function failedWork(paperRoot: string, role: RoleName, folder: string | null): RoleRecord | null {
  const last = lastRecord(paperRoot, role, folder);
  return last?.status === 'failed' ? current(paperRoot, last) : null;
}

/**
 * The stop for work whose last action failed: every answer to it was
 * refused, and nothing was saved. Nothing goes on until the user asks to try
 * again. `report` is the record, which holds the problems of each answer.
 */
function actionFailed(paperRoot: string, record: RoleRecord): StopAction {
  return {
    type: 'stop',
    reason: 'failed',
    code: 'action_failed',
    message:
      `${roleOf(record.role).doing(requestOf(record))} failed: every answer the model gave was refused, and nothing was saved. ` +
      'The report says what was wrong with each. Nothing goes on until you ask to try again.',
    report: recordFile(paperRoot, record),
    user_can: [retry(), whereAmI()],
  };
}

/** The hand-in of the answer written for the open action `record`. */
function handIn(paperRoot: string, record: RoleRecord): Resolved {
  const folder = record.section?.folder ?? null;
  // Where `submit` could not keep the answer, that is refused here, by name, not handed out for the hand-in
  // to fail on again and again.
  roleOf(record.role).assertCanKeep?.(paperRoot, record.section);
  return afterTable(paperRoot, withoutDecision(run('submit', [record.id], `An answer to the work for a model on ${workWhere(record.section)} is written, and is handed in next.`), folder));
}

/** A model's work as the next step, held back like any section's while the user has not approved the table. */
const give = (paperRoot: string, work: PendingAgent): Resolved => afterTable(paperRoot, withoutDecision(work, work.section?.folder ?? null));

/**
 * The open agent action that comes next, as the next step. An answer that is
 * written is handed in first, whichever open action it is for: several can be
 * open at once (parallelWork), and their workers finish in any order. With no
 * answer written it is the same work again, of the action issued first.
 *
 * An action `submit` could only refuse as it stands (heldAnswer: stuck) would
 * be given again on every call, and nothing behind it would ever be reached.
 * So it comes last: after the other open actions, and after the sections of
 * its wave that are not issued yet. Then it is given as it is, for `submit` or
 * the step itself to say what is wrong. Null when no action is open.
 *
 * Work the paper no longer calls for (workAppliesNow) is passed over, and put
 * in `outdated`: what comes next is then the router's to say.
 */
async function openAction(paperRoot: string, outdated: RoleRecord[]): Promise<Resolved | null> {
  const records = openActionRecords(paperRoot);
  if (records.length === 0) return null;
  // The outline is read once for all of them, and the records are looked at until a current one has its answer.
  const outline = outlineOnce(paperRoot);
  let waiting: RoleRecord | null = null;
  const stuck: RoleRecord[] = [];
  for (const record of records) {
    const one = current(paperRoot, record, outline);
    if (one === null) continue;
    if (!workAppliesNow(paperRoot, one)) {
      outdated.push(one);
      continue;
    }
    const held = heldAnswer(paperRoot, one);
    if (held === 'written') return handIn(paperRoot, one);
    if (held === 'stuck') stuck.push(one);
    else waiting ??= one;
  }
  if (waiting !== null) return give(paperRoot, pendingFrom(waiting));
  // Several stuck records of one wave have the same sections left to issue, so each wave is looked through once.
  const scanned = new Set<string>();
  for (const one of stuck) {
    const [unissued] = await parallelWork(paperRoot, pendingFrom(one), scanned);
    if (unissued !== undefined) return give(paperRoot, unissued);
  }
  const answered = stuck.find((one) => answerWritten(outputFile(paperRoot, one)));
  if (answered !== undefined) return handIn(paperRoot, answered);
  return stuck[0] === undefined ? null : give(paperRoot, pendingFrom(stuck[0]));
}

/**
 * `work`, or for work on a section (a plan or a draft, or the hand-in of its
 * answer) the step for the table it would be made from, when the user has not
 * approved that table (unapprovedTable). Work on the paper as a whole is not
 * held back: an outline author's own action is what the table, once there,
 * supersedes.
 */
function afterTable(paperRoot: string, work: Resolved): Resolved {
  return work.section === null ? work : unapprovedTable(paperRoot) ?? work;
}

/** The stop for a section number the outline does not have. Names no step: there is no section for one. */
function notInOutline(paperRoot: string, n: number): StopAction {
  const have = (lastCheckedOutline(paperRoot)?.sections ?? []).map((s) => s.n).sort((a, b) => a - b);
  return {
    type: 'stop',
    reason: 'blocked',
    code: 'section_not_in_outline',
    message: `Section ${n} is not in the outline, so there is nothing to do for it. ${have.length === 0 ? 'The outline has no sections.' : `The outline's sections are ${have.join(', ')}.`}`,
    report: null,
    user_can: [whereAmI()],
  };
}

/**
 * The work `--retry` asks for again: the router's own step when its last
 * action failed, or else the failed action issued last that is still the
 * last of its kind for its section. Issued afresh, from attempt 1.
 */
async function retried(paperRoot: string, opts: ResolveActionOptions): Promise<Resolved> {
  const decision = await routerDecision(paperRoot, opts);
  // The router's own step first, when its last action failed.
  if (decision.verb === 'outline') {
    // Asked for as it was: under the same --force and --no-counter, or a record made for one flag would be taken for another's.
    const last = failedWork(paperRoot, 'outline-author', null);
    if (last) return { action: pendingFrom(last), section: null, decision };
  } else if (decision.verb === 'status' && decision.reason === 'attention' && decision.code === 'revise_left_draft_unchanged' && decision.section) {
    // A refused or rejected repair reaches here as an attention decision, not as `plan --revise`, and is
    // proposed again only now that the user asks.
    const { n, slug } = decision.section;
    const section = { n, slug, folder: sectionFolderName(n, slug, paperRoot) };
    return afterTable(paperRoot, { action: pendingAgent('revise-swap', section, false), section: section.folder, decision });
  } else if (decision.verb === 'research') {
    // Research's two model steps, whichever of them it is at.
    const role = modelRoleOf(researchStep(paperRoot).step);
    const last = role === null ? null : failedWork(paperRoot, role, null);
    if (last) return { action: pendingFrom(last), section: null, decision };
  } else if (decision.verb === 'write' || (decision.verb === 'plan' && decision.revise !== true)) {
    const role = decision.verb === 'write' ? 'section-drafter' : 'section-planner';
    const section = { n: decision.n, slug: decision.slug, folder: sectionFolderName(decision.n, decision.slug, paperRoot) };
    if (failedWork(paperRoot, role, section.folder)) return afterTable(paperRoot, { action: pendingAgent(role, section, decision.force === true), section: section.folder, decision });
  }
  const records = allActionRecords(paperRoot);
  // The outline is read once, and only for a failed record of a section.
  const outline = outlineOnce(paperRoot);
  // The record issued last of each kind of work for each scope is the only one that can be tried again.
  const lastOf = new Map<string, string>();
  for (const r of [...records].sort(byIssue)) lastOf.set(`${r.role}\0${r.section?.folder ?? ''}`, r.id);
  const failed = records
    .filter((r) => r.status === 'failed')
    .map((r) => current(paperRoot, r, outline))
    .filter((r): r is NonNullable<typeof r> => r !== null && lastOf.get(`${r.role}\0${r.section?.folder ?? ''}`) === r.id)
    .sort(byIssue)
    .at(-1);
  if (failed === undefined) {
    return withoutDecision({
      type: 'stop',
      reason: 'blocked',
      code: 'nothing_to_retry',
      message: 'No work has failed, so there is nothing to try again.',
      report: null,
      user_can: [continueOn(), whereAmI()],
    });
  }
  return afterTable(paperRoot, withoutDecision(pendingFrom(failed), failed.section?.folder ?? null));
}

/** The action for a step the user asked for by name. */
async function targeted(paperRoot: string, request: TargetedRequest, opts: ResolveActionOptions): Promise<Resolved> {
  // A section is asked for again only of an outline that has been approved.
  if (request.kind === 'redo' || request.kind === 'replan') {
    const table = unapprovedTable(paperRoot);
    if (table !== null) return table;
  }
  switch (request.kind) {
    case 'redo': {
      const section = outlineSection(paperRoot, request.n);
      if (section === null) return withoutDecision(notInOutline(paperRoot, request.n));
      return withoutDecision(pendingAgent('section-drafter', section, true), section.folder);
    }
    case 'replan': {
      const section = outlineSection(paperRoot, request.n);
      if (section === null) return withoutDecision(notInOutline(paperRoot, request.n));
      return withoutDecision(pendingAgent('section-planner', section, true), section.folder);
    }
    case 'ack':
      return ackStep(paperRoot, request.n, request.key);
    case 'retry':
      return retried(paperRoot, opts);
  }
}

/**
 * The question about keeping the retracted source cited as `key` in section
 * `n`, which only the user's own answer in the dialog settles. It is asked
 * only of a citation whose recorded verdict is RETRACTED. Where no dialog of
 * this session can take the answer, the step is a terminal's. A question
 * already kept for this citation, about the paper as it is, is the one asked
 * again; a new one is written down only once it is handed out (next --json).
 */
async function ackStep(paperRoot: string, n: number, key: string): Promise<Resolved> {
  const section = outlineSection(paperRoot, n);
  if (section === null) return withoutDecision(notInOutline(paperRoot, n));
  const found = await retractedCitation(paperRoot, n, section.slug, key);
  const uncited = 'refused' in found && found.uncited === true;
  if ('refused' in found || found.verdict !== 'RETRACTED') {
    return withoutDecision({
      type: 'stop',
      reason: 'blocked',
      code: 'nothing_to_acknowledge',
      message: uncited
        ? `The draft of ${sectionWords(n, section.slug)} no longer cites that key, so there is no retracted source to keep and nothing to ask.`
        : `The verifier's recorded verdicts have no retracted citation of that key in ${sectionWords(n, section.slug)} that can be kept, so there is nothing to ask. ` +
          'Verify the section again if its sources changed since.',
      report: null,
      user_can: [continueOn(), whereAmI()],
    }, section.folder);
  }
  const held = readGate(paperRoot, 'ack', n);
  const applies = held !== null && held.args['citekey'] === key && gateAppliesNow(paperRoot, held);
  const record = applies ? held : newGateRecord({
    gate: 'ack',
    n,
    args: { n, slug: section.slug, citekey: key },
    summary: `Keep the retracted source cited as ${key} in section ${n}?`,
    options: ['decline', 'later'],
    default: ['later'],
    binding: ackBinding(paperRoot, n, section.slug),
    payload: { section: n, key, notice: [found.title, found.notice].filter((s) => s !== '').join('\n') },
    shown: { pending: 'retraction-reason', extra: { section: n, citekey: key } },
  });
  const asked = insideClaudeCode() && insideCapture(record) === 'hook' ? gateActionFor(paperRoot, record, 1, false) : null;
  return asked ?? withoutDecision({
    type: 'stop',
    reason: 'needs_terminal',
    code: 'gate_needs_terminal',
    message: insideClaudeCode()
      ? `Keeping a retracted source in ${sectionWords(n, section.slug)} takes your own reason, and nothing in this session can show that one came from you, ` +
        'so none is taken here: give it with --reason in a terminal that Claude Code did not start.'
      : `Keeping a retracted source in ${sectionWords(n, section.slug)} takes your own reason: give it with --reason, in this terminal.`,
    report: null,
    user_can: [inTerminal('ack', [String(n), key], 'keep it in a terminal, with your reason'), whereAmI()],
  }, section.folder);
}

// ---- the table in OUTLINE.md ----

/** What a stop says is wrong with a table, for each kind of problem the outline's checks find. */
const TABLE_PROBLEMS: Record<TableProblemKind, string> = {
  table: 'it cannot be read as a table of sections',
  library: 'the paper\'s library of sources cannot be read, so the sources it assigns cannot be checked',
  slug: 'a section\'s name in it is longer than an outline holds',
  counter: 'the paper needs a counterargument and rebuttal section, and no section of it has a title that says it is one',
  other: 'it does not pass the outline\'s checks (the dependencies between sections, the sources they assign, or the headings)',
};

/**
 * The stop for a table the outline's checks refuse. Says what is wrong in
 * the engine's words, one sentence for each kind of problem and none of the
 * table's own text, and that the user changes the file; the step that shows
 * every problem, with the table's own words, is the terminal's. For a table
 * that lacks a counterargument section the intake asks for, the terminal
 * also offers the waiver, as an offer of its own that says what it waives.
 */
function tableRefused(kinds: ReadonlySet<TableProblemKind>): StopAction {
  const why = (Object.keys(TABLE_PROBLEMS) as TableProblemKind[]).filter((k) => kinds.has(k)).map((k) => TABLE_PROBLEMS[k]);
  return {
    type: 'stop',
    reason: 'needs_user',
    code: 'outline_table_unusable',
    message:
      `The table of sections in OUTLINE.md cannot be taken in as the paper's outline: ${why.join('; ')}. ` +
      'Change the table in .paper/OUTLINE.md in your own editor, then continue.',
    report: null,
    user_can: [
      continueOn(),
      // The plain verb refuses the table with every problem it has, and changes nothing.
      inTerminal('outline', [], 'see everything wrong with it, in a terminal'),
      // A waiver is the user's to give, in their own words and in a terminal: it takes the table in as it is.
      ...(kinds.has('counter')
        ? [inTerminal('outline', ['--no-counter'], 'waive the counterargument section your intake asks for, and take the table in as it is, in a terminal')]
        : []),
      whereAmI(),
    ],
  };
}

/**
 * The step for a table in OUTLINE.md that is to be taken in: `run outline`,
 * which takes it in (in a terminal) or keeps it for the user's approval
 * (inside Claude Code), or the stop for a table that cannot be. `decision` is
 * the router's, when it is what asks for the step; `read` is the outline as
 * the caller read it, which holds the table.
 */
function tableStep(paperRoot: string, decision: RouterDecision | null, read: OutlineRead): Resolved {
  const checked = checkTable(paperRoot, false, read);
  if (checked !== null && !checked.ok) return withoutDecision(tableRefused(checked.kinds));
  return {
    action: run('outline', [], 'OUTLINE.md holds a table of sections that is not the paper\'s outline until it has been taken in; taking it in needs no model.'),
    section: null,
    decision,
  };
}

/** Inside Claude Code, the step for a table of sections that no one has approved (unapprovedTableRead); else null. */
function unapprovedTable(paperRoot: string): Resolved | null {
  // Every step that comes here has read the outline already, and been refused a link out of .paper/ in it.
  const read = unapprovedTableRead(paperRoot);
  return read === null ? null : tableStep(paperRoot, null, read);
}

/**
 * The action for the router's `decision` about the paper at `paperRoot`.
 * Beyond the decision it reads only what names a section's folder, whether
 * that section has a verification report to point at, and for a decision
 * about the outline, the outline.
 */
export function actionFor(paperRoot: string, decision: RouterDecision): Resolved {
  // The section a plan, write or verify decision is for, as a sentence names it and as its folder is named.
  const of = 'n' in decision && 'slug' in decision ? { n: decision.n, slug: decision.slug } : null;
  const at = of ? sectionWords(of.n, of.slug) : '';
  const folder = of ? sectionFolderName(of.n, of.slug, paperRoot) : null;
  const resolved = (action: NextAction, section: string | null = folder): Resolved => ({ action, section, decision });

  switch (decision.verb) {
    case 'verify':
      return resolved(run('verify', [String(decision.n)], `The draft of ${at} has citations and quotations that have to be checked before the section goes on.`));
    case 'compile':
      return resolved(run('compile', [], 'Every section is through verification, and no compiled draft is built from the sections and the bibliography as they are now.'));
    case 'done':
      return resolved(run('done', [], 'The paper is compiled from its sections as they are now, and that draft has not been exported.'));

    case 'status': {
      if (decision.reason === 'done') {
        // Which way it is done is the decision's to say: a paper that only finished research was not exported.
        return resolved({
          type: 'stop',
          reason: 'done',
          code: decision.code,
          message: DONE_MESSAGE[decision.code],
          report: null,
          user_can: [whereAmI()],
        });
      }
      const s = decision.section;
      const report = s ? sectionVerification(s.n, s.slug, paperRoot) : null;
      return resolved(
        attentionStop(decision, { report: report !== null && existsSync(report) ? report : null }),
        s ? sectionFolderName(s.n, s.slug, paperRoot) : null,
      );
    }

    // The steps that need a model.
    case 'new':
      return intakeStepAction(paperRoot, decision);
    case 'research':
      return researchStepAction(paperRoot, decision);
    case 'outline': {
      // A hand edit of OUTLINE.md waits to be taken in; with none, the outline is proposed.
      const read = readOutline(paperRoot);
      if (tableKind(read) === 'edited') return tableStep(paperRoot, decision, read);
      return workOrFailure(paperRoot, decision, 'outline-author', null, false);
    }
    case 'plan':
      if (decision.revise) return workOrFailure(paperRoot, decision, 'revise-swap', { n: decision.n, slug: decision.slug, folder: folder! }, false);
      return workOrFailure(paperRoot, decision, 'section-planner', { n: decision.n, slug: decision.slug, folder: folder! }, decision.force === true);
    case 'write':
      return workOrFailure(paperRoot, decision, 'section-drafter', { n: decision.n, slug: decision.slug, folder: folder! }, decision.force === true);
  }
}

/**
 * The action for starting a paper, which is as many steps as intake has kept
 * files for (intake-stage.ts): the assignment is asked of the user, the
 * clarifier words the six questions as a model's work, and the questions are
 * asked of the user. Nothing is written to say which: it is read from what
 * intake has kept, so an empty folder is asked about without a `.paper/`
 * folder being made. What the user is asked is answered in a file the
 * session writes (converse.ts), where the plugin's guard lets it.
 */
function intakeStepAction(paperRoot: string, decision: RouterDecision): Resolved {
  const stage = intakeStage(paperRoot);
  if (stage.kind === 'clarify') return workOrFailure(paperRoot, decision, 'intake-clarifier', null, false);
  if (insideClaudeCode() && guardRefusesAnswers(paperRoot)) return { action: converseFolderRefused(), section: null, decision };
  return { action: converseFor(paperRoot, stage), section: null, decision };
}

/**
 * The stop for questions whose answers the plugin's guard would not let the
 * session write in this paper's folder. Only inside Claude Code: in a
 * terminal no guard runs.
 */
function converseFolderRefused(): StopAction {
  return guardRefusedStop(
    "Starting a paper is a conversation with you, and here your answers are written to a file in the paper's folder.",
    'the session write there',
    'start it in a terminal',
    inTerminal('new', [], 'start the paper in a terminal'),
  );
}

/**
 * The action for research, which is three steps with a file kept between
 * each (research-store.ts): the topic disambiguator proposes the scopes, the
 * registries are searched under the one chosen, and the source evaluator
 * judges what was found. The two that ask a model are the model's work; the
 * search, and the decision the user is waiting on if its record was lost, are
 * `run research`, which asks no model.
 */
function researchStepAction(paperRoot: string, decision: RouterDecision): Resolved {
  const at = researchStep(paperRoot);
  switch (at.step) {
    case 'scopes':
    case 'evaluate':
      return workOrFailure(paperRoot, decision, MODEL_ROLES[at.step], null, false);
    case 'search':
      return { action: run('research', [], 'The search scope is chosen, and the registries are not searched for it yet.'), section: null, decision };
    case 'choose-scope':
    case 'choose-sources':
      // The decision these files wait on is not kept (it was answered, or its record was lost): research keeps it again.
      return { action: run('research', [], 'A choice research waits on is not kept, and is kept again from what research has found.'), section: null, decision };
  }
}

/**
 * The work of `role` for `section` (null for the paper's own) that the
 * router's `decision` asks for, or, when the last action of that role in that
 * scope failed, the stop that says so: it is not asked for again until the
 * user asks to try again (a role that goes on without its answer has no such
 * stop). The router's reason is for the work it would ask for, which is not
 * what the stop says, so the stop carries none.
 */
function workOrFailure(paperRoot: string, decision: RouterDecision, role: RoleName, section: SectionRef | null, force: boolean): Resolved {
  const folder = section?.folder ?? null;
  // A role that goes on without its answer (it keeps something in its place) has no failure to stop on: what it
  // kept answered it, and the work is asked again only once its step comes round again, for a new intake or list.
  const failed = roleNamed(role)?.exhausted === undefined ? failedWork(paperRoot, role, folder) : null;
  if (failed) return withoutDecision(actionFailed(paperRoot, failed), folder);
  return { action: pendingAgent(role, section, force), section: folder, decision };
}

/**
 * What the stream itself says of `action`, in a sentence: a run's reason, a
 * stop's message, or what is asked of the user. Never a command, never the
 * router's text, and nothing of a question but its gate's id. For a reader
 * that holds a shell: a refusal, or `status`, inside Claude Code.
 */
export function actionWords(action: NextAction): string {
  switch (action.type) {
    case 'agent':
    case 'pending_agent':
      return `Work for a model is waiting to be done (${modelWork(action.role, action.section?.n)}).`;
    case 'run':
      return action.why;
    case 'stop':
      return action.message;
    case 'gate':
      return `A decision only you can make is waiting for your answer (${action.id}).`;
    case 'ack':
      return `Your own reason for keeping a retracted source in section ${action.subject.section} is asked for.`;
    case 'converse':
      return `Questions for you to answer in conversation are waiting (${action.topic}).`;
  }
}

/** What a terminal says of a step that is not the router's: the stream's words, and for work that failed how to ask again. */
export function wordsWithRetry(action: NextAction): string {
  return action.type === 'stop' && action.reason === 'failed' ? `${actionWords(action)} Run \`pensmith next --retry\` to try again.` : actionWords(action);
}

/**
 * The next step in a few words, as `status` names it inside Claude Code: no
 * command, no text of the paper's. A dry run names a waiting decision in the
 * same words, and says the other actions in its own (dry-run.ts).
 */
export function actionStep(action: NextAction): string {
  switch (action.type) {
    case 'run':
      return [action.verb, ...action.args].join(' ');
    case 'stop':
      return `nothing to run (${action.reason.replaceAll('_', ' ')})`;
    case 'gate':
      return `a decision only you can make (${action.id})`;
    case 'ack':
      return `your reason for keeping a retracted source (section ${action.subject.section})`;
    case 'agent':
    case 'pending_agent':
      return `work for a model (${action.role})`;
    case 'converse':
      return `questions for you (${action.topic})`;
  }
}

// ---- a decision waiting for the user ----

/** The folder name of the section `record` is about; null for a decision about the paper as a whole. */
function gateSection(paperRoot: string, record: GateRecord): string | null {
  const { n, slug } = record.args;
  return (record.gate === 'revise' || record.gate === 'ack') && typeof n === 'number' && typeof slug === 'string' ? sectionFolderName(n, slug, paperRoot) : null;
}

/**
 * Where the text shown before `record`'s question goes, below `.paper/`: the
 * file it was written to when this same question was handed out before, so
 * that asking again names the same file, or else a work folder of its own
 * with a new name, in the scope of the decision (the paper, or its section).
 */
function shownFile(record: GateRecord, ask: Omit<IssuedQuestion, 'show'>, section: string | null): string {
  const before = record.issued;
  if (before !== undefined && before.show.length === 1 && deepEqual([before.question, before.header, before.options], [ask.question, ask.header, ask.options])) {
    const kept = before.show[0]!;
    const below = kept.split('/');
    const names = workFolderNames(below.at(-2) ?? '', section);
    if (names !== null && deepEqual([...names, 'SHOW.md'], below)) return kept;
  }
  const names = workFolderNames(randomBytes(16).toString('hex'), section);
  if (names === null) throw new Error(`${JSON.stringify(section)} is not a section folder name`);
  return [...names, 'SHOW.md'].join('/');
}

/**
 * The stop for a reason the user typed that nothing can record any more. It is
 * a stop, so that nothing is removed, by a --yolo either, before they have it.
 * A terminal meets it where a killed step inside Claude Code had taken the
 * reason in; there the source is kept with a command, not by asking for it.
 */
function reasonNotRecorded(paperRoot: string, record: GateRecord, tier: 1 | 2): StopAction {
  const n = Number(record.args['n']);
  const key = String(record.args['citekey']);
  // A repair may have taken the source out already: there is nothing left to type a reason for.
  const draft = readFileOrNullSync(sectionDraft(n, String(record.args['slug']), paperRoot), 'utf8');
  const next = draft !== null && !citedKeys(findCitations(draft)).includes(key)
    ? `The section's draft no longer cites it, so there is no source left to keep.`
    : (tier === 1
      ? `To keep the source, say "keep the retracted source ${key} in section ${n}" and type your reason again; if that is refused, `
      : `To keep the source, run \`pensmith ack ${n} ${key} --reason "<why the paper cites it>"\`; if that is refused, `) +
      'have the section verified again first. If you go on without doing that, a repair of that citation can be approved, by you or by a --yolo you typed.';
  return {
    type: 'stop',
    reason: 'needs_user',
    code: 'reason_no_longer_applies',
    message:
      `The reason you typed in the dialog to keep the retracted source cited as ${key} in section ${n} was not recorded: the question it answers ` +
      'was about the paper before it changed (the section\'s verdicts, CITATIONS.bib or the outline). ' + next,
    report: null,
    user_can: [continueOn(), whereAmI()],
  };
}

/**
 * The action for the decision `record` keeps, which is still about the
 * paper's files as they are; null when it is not one to ask about (what it
 * keeps cannot be read as its gate's proposal: the step that owns it deals
 * with that). `tier` is the action stream's.
 */
function gateActionFor(paperRoot: string, record: GateRecord, tier: 1 | 2, yolo: boolean): Resolved | null {
  const section = gateSection(paperRoot, record);
  const finish = (why: string): Resolved => ({ action: run('gate', ['answer', record.ref], why), section, decision: null });
  if (reasonLapsed(paperRoot, record)) return { action: reasonNotRecorded(paperRoot, record, tier), section, decision: null, lapsed: record };
  // A reason cannot be recorded in a file that does not read or take a write: said before it is
  // asked for, and instead of handing out a step that would refuse every time.
  if (record.gate === 'ack') {
    const file = sectionAcknowledgements(Number(record.args['n']), String(record.args['slug']), paperRoot);
    // A link or a folder where the reason or its approval would be written is
    // refused by every write, so it is named here too.
    const unwritable = [file, paperApprovalsLog(paperRoot)].find((f) => {
      const entry = lstatSync(f, { throwIfNoEntry: false });
      return entry !== undefined && !entry.isFile();
    });
    const problem = unwritable !== undefined
      ? `${unwritable} is a link, a folder or a device, not a file that can be written`
      : readAcknowledgements(file).unreadable ? `${file} could not be read` : null;
    if (problem !== null) {
      return {
        action: {
          type: 'stop',
          reason: 'blocked',
          code: unwritable !== undefined ? 'acknowledgement_unwritable' : 'acknowledgements_unreadable',
          message: `${problem}, so no retracted source can be kept in that section.${record.answer === undefined && !reasonWaits(record) ? '' : ' Your reason is kept.'} ` +
            'Fix or remove it, then go on.',
          report: null,
          user_can: [continueOn(), whereAmI()],
        },
        section,
        decision: null,
      };
    }
  }
  if (record.answer !== undefined) {
    return finish(`Your answer to a decision (${record.id}) is recorded, and the step it decides has not been finished with it.`);
  }
  if (reasonWaits(record)) return finish(`The reason you gave in the dialog for keeping a retracted source (${record.id}) is not taken in yet.`);
  if (yolo && yoloAnswer(record) !== null) {
    return finish(`A --yolo you typed settles this decision (${record.id}): what was kept for it is applied as it is.`);
  }
  const built = questionFor(record);
  if (built === null) return null;
  // Inside Claude Code an answer is the user's only when the dialog's hook
  // recorded it, and Claude's word for it is taken only where it may be (gates.ts).
  const inside = tier === 1 ? insideCapture(record) : null;
  if (inside === 'terminal_only') {
    const step = gateStep(record);
    return {
      action: {
        type: 'stop',
        reason: 'needs_terminal',
        code: 'gate_needs_terminal',
        message: terminalOnlyWords(record),
        report: null,
        user_can: [inTerminal(step.verb, step.args, 'answer it in a terminal')],
      },
      section,
      decision: null,
    };
  }
  const { ask } = built;
  const show = built.show === null ? [] : [shownFile(record, ask, section)];
  const asked = {
    id: record.id,
    ref: record.ref,
    ask: { ...ask, multiSelect: false as const },
    show: show.map((below) => join(paperDir(paperRoot), ...below.split('/'))),
  };
  const action: GateAction | AckAction = record.gate === 'ack'
    ? {
      // Issued only inside Claude Code, where the dialog's hook takes the answer (ackStep).
      type: 'ack',
      ...asked,
      capture: 'hook',
      yolo: 'never',
      kind: 'retracted',
      subject: { section: Number(record.args['n']), key: String(record.args['citekey']) },
    }
    : {
      type: 'gate',
      ...asked,
      // In a terminal the answer is given to `gate answer` on its command line, at its prompt or not.
      capture: inside ?? 'command_line',
      yolo: yoloAnswer(record) !== null ? 'may_approve' : 'never',
    };
  return {
    action,
    section,
    decision: null,
    question: {
      record,
      issued: { ...ask, show },
      issuedTo: { session_id: claudeSessionId(), hooks: inside === 'hook' },
      showText: built.show,
    },
  };
}

/** The action for the oldest decision kept for the user that is still about the paper as it is; null when there is none to give. */
function waitingDecision(paperRoot: string, yolo: boolean): Resolved | null {
  const tier = insideClaudeCode() ? 1 : 2;
  for (const record of decisionsInOrder(paperRoot)) {
    const resolved = gateActionFor(paperRoot, record, tier, yolo);
    if (resolved !== null) return resolved;
  }
  return null;
}

/** The router's decision, as this file asks for it. */
function routerDecision(paperRoot: string, opts: ResolveActionOptions): Promise<RouterDecision> {
  return resolveNextAction(paperRoot, { stopAfterResearch: opts.stopAfterResearch === true, quiet: opts.quiet !== false });
}

/**
 * The action for the next step of the paper at `paperRoot`: the step
 * `opts.request` names, a decision kept for the user, an open agent action,
 * or else the one the router decides. Changes nothing of the paper's content,
 * and writes nothing to stderr unless `opts.quiet` is false. A model's work
 * comes back not issued (PendingAgent); issueResolved issues it.
 */
export async function resolveAction(paperRoot: string, opts: ResolveActionOptions = {}): Promise<Resolved> {
  if (opts.request) return checkedWork(paperRoot, await targeted(paperRoot, opts.request, opts));
  const waiting = waitingDecision(paperRoot, yoloEstablished(opts.yolo === true));
  if (waiting !== null) return waiting;
  const outdated: RoleRecord[] = [];
  let next = await openAction(paperRoot, outdated);
  if (next === null) {
    const decision = await routerDecision(paperRoot, opts);
    next = (PAST_OUTLINE.has(decision.verb) ? unapprovedTable(paperRoot) : null) ?? actionFor(paperRoot, decision);
  }
  const checked = await checkedWork(paperRoot, next);
  return outdated.length === 0 ? checked : { ...checked, outdated };
}

/** Close the open work `resolved` passed over, so that nothing lists it as open and no answer to it is waited for. */
export async function closeOutdated(paperRoot: string, resolved: Pick<Resolved, 'outdated'>): Promise<void> {
  for (const record of resolved.outdated ?? []) await supersede(paperRoot, record, roleOf(record.role));
}

/**
 * `resolved`, with a model's work that cannot be handed to a worker given as
 * the stop for that, so that a dry run and `status` say what `next --json`
 * prints. Inside Claude Code that is work the plugin's guard would not let
 * the worker answer in this paper's folder (no file of the paper's is read
 * to find that out); anywhere, it is work its role would refuse to have
 * asked for (no plan, a plan that cannot be used, no source in the library).
 * The role's `prepare` only reads the paper; issuing runs it again, under
 * the scope's lock.
 */
export async function checkedWork(paperRoot: string, resolved: Resolved): Promise<Resolved> {
  const { action } = resolved;
  if (action.type !== 'pending_agent') return resolved;
  const role = roleOf(action.role);
  if (insideClaudeCode() && guardRefusesWork(paperRoot, action.section?.folder ?? null)) return { ...resolved, action: workFolderRefused(role, action) };
  const prepared = await role.prepare(paperRoot, action);
  // The router's reason is for the work it chose, which is not what is given now.
  return prepared.ok ? resolved : { ...resolved, action: refusedWork(role, action, prepared.code), decision: null, refused: action };
}

// ---- the rest of a wave ----

/** The steps of one section that models may work on side by side, the plans of a wave's sections or their drafts, by the verb of each (sectionVerb). */
const PARALLEL_VERB: Partial<Record<RoleName, 'plan' | 'write'>> = {
  'section-planner': 'plan',
  'section-drafter': 'write',
};

/**
 * The work that may be handed to other workers while `work` (the next step) is
 * done: the same kind of step for the other sections of its wave, in the order
 * of their numbers, at most MAX_PARALLEL with `work` itself. None unless
 * `work` is a plan or a draft the router would come to by itself (a redo or
 * any other request with an option of its own is of one section).
 *
 * The sections of one wave do not depend on each other, a planner reads only
 * the plans of the sections its own depends on and a drafter only its own
 * section's sources, and each writes only its own section's files: so their
 * answers can be taken in any order. Plans and drafts are not mixed, and a
 * step of the engine's own (verify) is never listed.
 *
 * A section is left out when a section it depends on is not through
 * verification, when its next step is another one, when its last such action
 * failed, when it has an open action of another kind (issuing over it would
 * close that one) or one that cannot take an answer as it stands, or when the
 * work would be refused. With waves that cannot
 * be told (a cycle, or a `wave:` number the dependencies rule out) none is
 * listed.
 *
 * A caller that asks for several works in turn may give `scanned`: a role and
 * wave already in it are not looked through again, and none is listed.
 */
export async function parallelWork(paperRoot: string, work: PendingAgent, scanned?: Set<string>): Promise<PendingAgent[]> {
  const verb = PARALLEL_VERB[work.role];
  if (verb === undefined || work.section === null || work.force || work.noCounter === true) return [];
  const outline = lastCheckedOutline(paperRoot);
  if (outline === null) return [];
  const sections = [...outline.sections].sort((a, b) => a.n - b.n);
  const waves = await waveNumbers(paperRoot, outline);
  const wave = waves?.get(work.section.slug);
  if (wave === undefined || scanned?.has(`${work.role}:${wave}`)) return [];
  scanned?.add(`${work.role}:${wave}`);

  const state = (n: number, slug: string): SectionStateRead => readSectionState(sectionPlan(n, slug, paperRoot), true);
  // Each section is judged once: the sections of a wave mostly depend on the same ones.
  const judged = new Map<string, boolean>();
  const through = (slug: string): boolean => {
    let is = judged.get(slug);
    if (is === undefined) judged.set(slug, (is = isThrough(slug)));
    return is;
  };
  const isThrough = (slug: string): boolean => {
    const s = sections.find((o) => o.slug === slug);
    if (s === undefined) return true;
    const r = state(s.n, s.slug);
    if (r.status !== 'verified' && r.status !== 'failed' && r.status !== 'unverifiable') return false;
    return recordedSectionDecision(paperRoot, { n: s.n, slug: s.slug }, r.status, r.assignedSources) === null;
  };
  const open = openActionRecords(paperRoot);

  /** Section `s`'s work, when it can be handed out beside `work`. */
  const peerOf = async (s: (typeof sections)[number]): Promise<PendingAgent | null> => {
    if (s.slug === work.section!.slug || waves!.get(s.slug) !== wave) return null;
    const r = state(s.n, s.slug);
    if (r.corrupt || needsRealPlan(r) || sectionVerb(r.status, sectionHasAuthorDraft(paperRoot, s.n, s.slug, r.status)) !== verb) return null;
    const section = { n: s.n, slug: s.slug, folder: sectionFolderName(s.n, s.slug, paperRoot) };
    if (failedWork(paperRoot, work.role, section.folder) !== null || !s.depends_on.every(through)) return null;
    // Nor is a worker started for one whose open action cannot take an answer as it stands.
    const bars = (o: ActionRecord): boolean => o.role !== work.role || o.force || o.no_counter === true || heldAnswer(paperRoot, o) === 'stuck';
    if (open.some((o) => o.section?.folder === section.folder && bars(o))) return null;
    const peer = pendingAgent(work.role, section, false);
    return (await checkedWork(paperRoot, withoutDecision(peer, section.folder))).action.type === 'pending_agent' ? peer : null;
  };

  const peers: PendingAgent[] = [];
  for (const s of sections) {
    if (peers.length >= MAX_PARALLEL - 1) break;
    // A section whose files cannot be read (a link out of `.paper/`, a folder where its draft belongs) is left
    // out: the step that comes to it says what is wrong, and the others' work does not wait for that.
    const peer = await peerOf(s).catch(() => null);
    if (peer !== null) peers.push(peer);
  }
  return peers;
}

/** Each section's wave, by slug, as a terminal's wave write reads them; null when the waves cannot be told. */
async function waveNumbers(paperRoot: string, outline: NonNullable<Outline>): Promise<Map<string, number> | null> {
  const plans = new Map<string, PlanFrontmatter>();
  for (const s of outline.sections) {
    // A section with no plan, or one that cannot be used, has no `wave:` of its own.
    const plan = await loadSectionPlan(paperRoot, s.n, s.slug).then((p) => p?.frontmatter, () => undefined);
    plans.set(s.slug, plan ?? ({} as PlanFrontmatter));
  }
  try {
    return new Map(buildWaveGraph(outline, plans).waves.flat().map((n) => [n.slug, n.computed_wave]));
  } catch {
    return null;
  }
}

// ---- issuing a model's work ----

/** How a refusal that its role does not name is worded. */
const NOT_READY: Refusal = { reason: 'blocked', why: 'the paper is not ready for it.', userCan: [whereAmI()] };

/**
 * The stop for work the role refused to have asked for (`code`, from
 * issueAgentAction). In the stream's words: no command, and none of the
 * refusal's own text, which names commands and files.
 */
function refusedWork(role: Role, request: RoleRequest, code: string): StopAction {
  if (code === 'work_folder_refused') return workFolderRefused(role, request);
  // The role words its own refusals; one it does not name is only not ready.
  const { reason, why, userCan } = role.refusal(request, code) ?? NOT_READY;
  return { type: 'stop', reason, code, message: `${role.doing(request)} is not asked for: ${why}`, report: null, user_can: userCan };
}

/**
 * The action to print for `resolved`: its own, or for a model's work the
 * agent action issued for it (its brief and its record written, and the
 * section's status changed for it), or the stop for a refusal of its role's.
 * Only `next --json` calls this: everything else that asks about the next
 * step must not hand it out.
 *
 * Work its role refuses while an action is still open for it (the paper
 * changed under that action: its library lost the sources, its plan went) is
 * issued too, so that the open action is closed as superseded and what its
 * issue changed is put back. Without that the section would stay `writing`,
 * listed as open work, behind a stop that no step can clear.
 */
export async function issueResolved(paperRoot: string, resolved: Pick<Resolved, 'action' | 'refused' | 'outdated'>, yolo = false): Promise<Action> {
  await closeOutdated(paperRoot, resolved);
  const { action, refused } = resolved;
  // Questions are handed out only where their answers could be taken, as a brief is written only where it can be.
  if (action.type === 'converse') await assertAnswersCanBeTaken(paperRoot, action.answers_file);
  let work: PendingAgent;
  if (action.type === 'pending_agent') work = action;
  else if (refused !== undefined && hasOpenAction(paperRoot, refused.role, refused.section?.folder ?? null, refused.force, refused.noCounter === true)) work = refused;
  else return action;
  const issued = await issueAgentAction(paperRoot, {
    role: work.role,
    section: work.section === null ? null : { n: work.section.n, slug: work.section.slug },
    force: work.force,
    noCounter: work.noCounter === true,
    yolo,
  });
  return issued.ok ? issued.action : refusedWork(roleOf(work.role), work, issued.code);
}

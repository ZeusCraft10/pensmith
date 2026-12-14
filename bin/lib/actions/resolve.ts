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
//
// Inside Claude Code a decision that only a step asking a model can apply
// (a choice of scope: research screens what it finds) comes first as the
// stop that sends research to a terminal, answered or not.
//
// Inside Claude Code an answer that nothing can show was the user's is taken
// only where a relayed one may be (gates.ts). The export is not such a
// decision: with pensmith's hooks not running in the session, it gives a
// stop that sends the confirmation to a terminal.
//
// The steps that need a model (new, research, outline, plan, write, and the
// requests to redo, replan, keep a retracted source or retry) are not issued
// by the action stream yet. Each gives a stop with the code
// `role_not_migrated` that names the step for a terminal, and each loses that
// case when the stream learns to issue it.
//
// No text of the router's `why` is passed on: it names commands and can quote
// a file, a model or a registry. An action's words are written here from the
// verb and the section.

import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { deepEqual } from '../deep-equal.js';
import { gateAppliesNow } from '../gate-binding.js';
import { appliedWithAModel, gateStep, insideCapture, listGates, yoloAnswer, type GateRecord, type IssuedQuestion, type IssuedTo } from '../gates.js';
import { claudeSessionId, insideClaudeCode } from '../host.js';
import { paperDir, sectionFolderName, sectionVerification, workFolderNames } from '../paths.js';
import { decisionFlags, resolveNextAction, type DoneCode, type RouterDecision } from '../router.js';
import type { Ux02Verb } from '../verbs.js';
import { attentionStop, sectionWords, whereAmI } from './attention.js';
import { questionFor } from './show.js';
import type { Action, GateAction, RunAction, StopAction, UserCan } from './types.js';

/**
 * Every verb a `run` action can carry: the engine steps that need no model,
 * and `gate`, whose `answer` finishes a decision already answered.
 */
export const RUN_VERBS = ['verify', 'compile', 'done', 'gate'] as const;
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

/** The action for the next step, and what the trace records about it. */
export interface Resolved {
  action: Action;
  /** The folder name of the section the action is about; null for a step of the paper as a whole. */
  section: string | null;
  /** The router's decision behind the action; null when the user asked for a step by name, or a decision of theirs comes first. */
  decision: RouterDecision | null;
  /** For a question: what handing it out writes. */
  question?: QuestionIssue;
}

/** A step as the engine names one: a verb and its arguments, never a command line. */
export interface EngineStep {
  verb: string;
  args: string[];
}

/**
 * The engine step `action` comes to, wherever it can run: the verb of a `run`,
 * or the one a stop sends to a terminal because the action stream cannot hand
 * it out. Null for an action that is no step of the engine's own (a question,
 * a model's work, any other stop).
 */
export function stepOf(action: Action): EngineStep | null {
  if (action.type === 'run') return { verb: action.verb, args: action.args };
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

/** A step for a terminal, as a stop offers it. */
function inTerminal(verb: Ux02Verb, args: string[], say = 'run this step in a terminal'): UserCan {
  return { say, verb, args, where: 'terminal' };
}

/** The stop for a step the action stream does not issue yet; `message` says which step and where it runs meanwhile. */
function notMigrated(message: string, userCan: UserCan[]): StopAction {
  return { type: 'stop', reason: 'needs_terminal', code: 'role_not_migrated', message, report: null, user_can: userCan };
}

/** The stop for `step`, which needs a model: named as a sentence opens ("Drafting section 2"). */
function needsModel(step: string, verb: Ux02Verb, args: string[]): StopAction {
  return notMigrated(
    `${step} needs a model, and the action stream cannot hand out a step that needs one yet. ` +
      'Until it can, that step is run in a terminal with a model configured.',
    [inTerminal(verb, args)],
  );
}

/** The stop for a step the user asked for by name. */
function targeted(request: TargetedRequest): StopAction {
  switch (request.kind) {
    case 'redo':
      return needsModel(`Drafting section ${request.n} again`, 'write', [String(request.n), '--force']);
    case 'replan':
      return needsModel(`Planning section ${request.n} again`, 'plan', [String(request.n), '--force']);
    case 'ack':
      return notMigrated(
        'Keeping a retracted source is recorded with your own reason, and the action stream cannot ask for one yet. ' +
          'Until it can, the source is acknowledged in a terminal.',
        [inTerminal('ack', [String(request.n), request.key])],
      );
    case 'retry':
      return notMigrated(
        'Trying a failed step again is not something the action stream does yet: it hands out no step that can fail. ' +
          'Until it does, a step that failed is run again in a terminal.',
        [whereAmI()],
      );
  }
}

/**
 * The action for the router's `decision` about the paper at `paperRoot`.
 * Beyond the decision it reads only what names a section's folder, and
 * whether that section has a verification report to point at.
 */
export function actionFor(paperRoot: string, decision: RouterDecision): Resolved {
  // The section a plan, write or verify decision is for, as a sentence names it and as its folder is named.
  const of = 'n' in decision && 'slug' in decision ? { n: decision.n, slug: decision.slug } : null;
  const at = of ? sectionWords(of.n, of.slug) : '';
  const folder = of ? sectionFolderName(of.n, of.slug, paperRoot) : null;
  const resolved = (action: Action, section: string | null = folder): Resolved => ({ action, section, decision });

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
      return resolved(needsModel('Starting a paper', 'new', []));
    case 'research':
      return resolved(needsModel('Research', 'research', []));
    case 'outline':
      return resolved(needsModel('Writing the outline', 'outline', []));
    case 'plan': {
      const step = decision.revise ? `Repairing the flagged citations of ${at}` : `Planning ${at}${decision.force ? ' again' : ''}`;
      return resolved(needsModel(step, 'plan', [String(decision.n), ...decisionFlags(decision)]));
    }
    case 'write':
      return resolved(needsModel(`Drafting ${at}${decision.force ? ' again' : ''}`, 'write', [String(decision.n), ...decisionFlags(decision)]));
  }
}

/**
 * What the stream itself says of `action`, in a sentence: a run's reason, a
 * stop's message, or what is asked of the user. Never a command, never the
 * router's text, and nothing of a question but its gate's id. For a reader
 * that holds a shell: a refusal, or `status`, inside Claude Code.
 */
export function actionWords(action: Action): string {
  switch (action.type) {
    case 'run':
      return action.why;
    case 'stop':
      return action.message;
    case 'gate':
      return `A decision only you can make is waiting for your answer (${action.id}).`;
    case 'ack':
      return `Your own reason for keeping a retracted source in section ${action.subject.section} is asked for.`;
    case 'agent':
      return `Work for a model is waiting to be done (${action.role}${action.section ? `, section ${action.section.n}` : ''}).`;
    case 'converse':
      return `Questions for you to answer in conversation are waiting (${action.topic}).`;
  }
}

/**
 * The next step in a few words, as `status` names it inside Claude Code and
 * a dry run names an action that is no step of the engine's own: no command,
 * no text of the paper's.
 */
export function actionStep(action: Action): string {
  switch (action.type) {
    case 'run':
      return [action.verb, ...action.args].join(' ');
    case 'stop':
      return `nothing to run (${action.reason.replaceAll('_', ' ')})`;
    case 'gate':
      return `a decision only you can make (${action.id})`;
    case 'ack':
      return `your own reason for keeping a retracted source in section ${action.subject.section}`;
    case 'agent':
      return `work for a model (${action.role}${action.section ? `, section ${action.section.n}` : ''})`;
    case 'converse':
      return `questions for you to answer in conversation (${action.topic})`;
  }
}

// ---- a decision waiting for the user ----

/** The folder name of the section `record` is about; null for a decision about the paper as a whole. */
function gateSection(paperRoot: string, record: GateRecord): string | null {
  const { n, slug } = record.args;
  return record.gate === 'revise' && typeof n === 'number' && typeof slug === 'string' ? sectionFolderName(n, slug, paperRoot) : null;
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
 * The action for the decision `record` keeps, which is still about the
 * paper's files as they are; null when it is not one to ask about (what it
 * keeps cannot be read as its gate's proposal: the step that owns it deals
 * with that). `tier` is the action stream's.
 */
function gateActionFor(paperRoot: string, record: GateRecord, tier: 1 | 2, yolo: boolean): Resolved | null {
  const section = gateSection(paperRoot, record);
  // Inside Claude Code a decision whose answer only a step that asks a model
  // can apply is not asked there, and an answer to it is not finished there:
  // that step would refuse, and be handed out again. Both go to a terminal.
  if (tier === 1 && appliedWithAModel(record)) {
    const step = gateStep(record);
    return {
      action: notMigrated(
        `A decision about research is waiting (${record.id}). Research goes on from it by screening the sources it finds, which needs a model, ` +
          'and the action stream cannot hand out a step that needs one yet. Until it can, the decision is answered and research is run in a terminal with a model configured.',
        [inTerminal(step.verb, step.args)],
      ),
      section,
      decision: null,
    };
  }
  const finish = (why: string): Resolved => ({ action: run('gate', ['answer', record.ref], why), section, decision: null });
  if (record.answer !== undefined) {
    return finish(`Your answer to a decision (${record.id}) is recorded, and the step it decides has not been finished with it.`);
  }
  if (yolo && yoloAnswer(record) !== null) {
    return finish(`A --yolo you typed for this run settles this decision (${record.id}): what was kept for it is applied as it is.`);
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
        message:
          `A decision only you can confirm is waiting (${record.id}), and pensmith's hooks are not running in this session, ` +
          'so nothing here can show that an answer came from you, and none is taken here. ' +
          "Turn the plugin's hooks on and start a new session, or answer it in a terminal that Claude Code did not start.",
        report: null,
        user_can: [inTerminal(step.verb, step.args, 'answer it in a terminal')],
      },
      section,
      decision: null,
    };
  }
  const { ask } = built;
  const show = built.show === null ? [] : [shownFile(record, ask, section)];
  const action: GateAction = {
    type: 'gate',
    id: record.id,
    ref: record.ref,
    ask: { ...ask, multiSelect: false },
    show: show.map((below) => join(paperDir(paperRoot), ...below.split('/'))),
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
  for (const record of listGates(paperRoot)) {
    if (!gateAppliesNow(paperRoot, record)) continue;
    const resolved = gateActionFor(paperRoot, record, tier, yolo);
    if (resolved !== null) return resolved;
  }
  return null;
}

/**
 * The action for the next step of the paper at `paperRoot`: the step
 * `opts.request` names, a decision kept for the user, or else the one the
 * router decides. Changes nothing of the paper's content, and writes nothing
 * to stderr unless `opts.quiet` is false.
 */
export async function resolveAction(paperRoot: string, opts: ResolveActionOptions = {}): Promise<Resolved> {
  if (opts.request) return { action: targeted(opts.request), section: null, decision: null };
  const waiting = waitingDecision(paperRoot, opts.yolo === true);
  if (waiting !== null) return waiting;
  const decision = await resolveNextAction(paperRoot, { stopAfterResearch: opts.stopAfterResearch === true, quiet: opts.quiet !== false });
  return actionFor(paperRoot, decision);
}

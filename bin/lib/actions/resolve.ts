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
// The steps that need a model (new, research, outline, plan, write, and the
// requests to redo, replan, keep a retracted source or retry) are not issued
// by the action stream yet. Each gives a stop with the code
// `role_not_migrated` that names the step for a terminal, and each loses that
// case when the stream learns to issue it.
//
// No text of the router's `why` is passed on: it names commands and can quote
// a file, a model or a registry. An action's words are written here from the
// verb and the section.

import { existsSync } from 'node:fs';
import { sectionFolderName, sectionVerification } from '../paths.js';
import { decisionFlags, resolveNextAction, type DoneCode, type RouterDecision } from '../router.js';
import { attentionStop, sectionWords, whereAmI } from './attention.js';
import type { Action, RunAction, StopAction, UserCan } from './types.js';

/** Every verb a `run` action can carry: the engine steps that need no model. */
export const RUN_VERBS = ['verify', 'compile', 'done'] as const;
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
}

/** What a stop says of a paper with nothing left to do, for each way the router finds one. */
const DONE_MESSAGE: Record<DoneCode, string> = {
  exported: 'The paper is finished: the compiled draft as it stands has been exported.',
  stopped_after_research: 'Research is done, and this paper is set to stop after research: no outline or draft is written for it.',
};

/** The action for the next step, and what the trace records about it. */
export interface Resolved {
  action: Action;
  /** The folder name of the section the action is about; null for a step of the paper as a whole. */
  section: string | null;
  /** The router's decision behind the action; null when the user asked for a step by name. */
  decision: RouterDecision | null;
}

function run(verb: RunVerb, args: string[], why: string): RunAction {
  return { type: 'run', verb, args, why };
}

/** A step for a terminal, as a stop offers it. */
function inTerminal(verb: string, args: string[]): UserCan {
  return { say: 'run this step in a terminal', verb, args, where: 'terminal' };
}

/** The stop for a step the action stream does not issue yet; `message` says which step and where it runs meanwhile. */
function notMigrated(message: string, userCan: UserCan[]): StopAction {
  return { type: 'stop', reason: 'needs_terminal', code: 'role_not_migrated', message, report: null, user_can: userCan };
}

/** The stop for `step`, which needs a model: named as a sentence opens ("Drafting section 2"). */
function needsModel(step: string, verb: string, args: string[]): StopAction {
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

    // The router never decides this; it is the resume verb's own member of the type.
    case 'resume':
      return resolved(attentionStop({ verb: 'status', reason: 'attention', code: 'router_error', why: '' }, { report: null }));
  }
}

/**
 * The action for the next step of the paper at `paperRoot`: the step
 * `opts.request` names, or else the one the router decides. Changes nothing
 * of the paper's content, and writes nothing to stderr unless `opts.quiet`
 * is false.
 */
export async function resolveAction(paperRoot: string, opts: ResolveActionOptions = {}): Promise<Resolved> {
  if (opts.request) return { action: targeted(opts.request), section: null, decision: null };
  const decision = await resolveNextAction(paperRoot, { stopAfterResearch: opts.stopAfterResearch === true, quiet: opts.quiet !== false });
  return actionFor(paperRoot, decision);
}

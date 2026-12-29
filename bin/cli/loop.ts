// bin/cli/loop.ts — a terminal's loop: bare `pensmith` and `pensmith next`.
//
// The loop asks the action stream for the step, as `next --json` does
// (resolveNext, issueResolved), takes it and asks again, until the stream says
// stop, a question has no one to answer it, or a step is refused or fails.
// What each action comes to:
//
//   run        the verb, dispatched with the flags typed
//   agent      the verb that does that work in a terminal, which issues the
//              action, asks the model and hands the answer in through `submit`'s
//              own door (run-agent.ts)
//   converse   `new`, which asks at its prompt, or prints the questions and
//   gate       exits 3; a gate's verb does the same for its decision
//   stop       said, and `status` shows where the paper stands
//
// Each action leaves its line in ACTIONS.log with `tier: 2`, the lines Tier 1's
// stream writes, so the two can be set side by side (tests/tier-trace.test.ts).
// A verb started here takes one step (actions/one-step.ts).
//
// The loop must end, and must not pay for one thing twice. An action that
// comes round again right after it was taken, or with the paper's files as
// they were before, is not taken again. Inside Claude Code none of this runs:
// the session runs the loop.

import path from 'node:path';
import { existsSync, lstatSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { RouterDecision } from '../lib/router.js';
import { readdirGuardedSync, readFileGuardedSync } from '../lib/atomic-write.js';
import { dispatchVerb, nextStepLine } from '../pensmith.js';
import { renderLearningEndState, resolveNext } from './goal.js';
import { canonicalVerb, type Ux02Verb } from '../lib/verbs.js';
import { actionWords, issueResolved, stepOfResolved, type EngineStep, type Resolved, type TargetedRequest } from '../lib/actions/resolve.js';
import { roleNamed } from '../lib/actions/roles.js';
import { recordIssued } from '../lib/actions/trace.js';
import { ONE_STEP } from '../lib/actions/one-step.js';
import { gateStep } from '../lib/gates.js';
import { paperDir, projectRoot } from '../lib/paths.js';
import { tryAcquire } from '../lib/lock.js';
import { isNoLlmMode } from '../lib/placeholder.js';
import { EXIT_NEEDS_ANSWER, EXIT_REFUSED } from '../lib/exit-codes.js';
import type { Action } from '../lib/actions/types.js';

/** The flags typed with the loop, which every step is given. */
export interface LoopFlags {
  yolo: boolean;
  estimate: boolean;
  showPrompts: boolean;
}

export interface LoopOptions {
  /** What the step lines begin with: `pensmith` or `pensmith next`. */
  prefix: string;
  flags: LoopFlags;
  /** A step the user asked for by name, taken first. */
  request?: TargetedRequest;
}

/** More actions than any paper takes in one run: a bound that holds whatever else does not. */
const MAX_STEPS = 500;

/** The files that only record what was done, and the folders whose names and contents are random. */
const NOT_THE_PAPER = /\.(?:log|jsonl)$|^(?:actions|work)$/;

/** A time as the paper's files write one. It changes without anything having happened. */
const TIMES = /\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?/g;

/** A file over this size is read once in a run while it stays as it was; a smaller one is read every time. */
const KEPT_OVER = 64 * 1024;

/** The large files a run has read: each one's stat as it was then, and the digest of its text. */
export type ReadFiles = Map<string, { was: string; digest: string }>;

/** The digest of no text: what stands for a link, a pipe or a device, which is named and never opened. */
const NO_TEXT = createHash('sha256').digest('hex');

/** The digest of the text of `file`, times aside. */
function fileDigest(file: string, read: ReadFiles): string {
  // A write moves a file's change time, which an ordinary program cannot set back, and a file replaced is another file.
  const s = lstatSync(file, { bigint: true });
  const was = `${s.dev} ${s.ino} ${s.size} ${s.mtimeNs} ${s.ctimeNs}`;
  const kept = read.get(file);
  if (kept?.was === was) return kept.digest;
  const digest = createHash('sha256').update(readFileGuardedSync(file).toString('latin1').replace(TIMES, ''), 'latin1').digest('hex');
  if (s.size > KEPT_OVER) read.set(file, { was, digest });
  return digest;
}

/** A digest of the paper's files as they are, times aside. */
export function paperDigest(root: string, read: ReadFiles): string {
  const hash = createHash('sha256');
  const walk = (dir: string): void => {
    if (!existsSync(dir)) return;
    for (const entry of readdirGuardedSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (NOT_THE_PAPER.test(entry.name)) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else hash.update(`${entry.name}\0${entry.isFile() ? fileDigest(file, read) : NO_TEXT}\0`);
    }
  };
  walk(paperDir(root));
  return hash.digest('hex');
}

/** What makes two actions the same one. */
function actionKey(action: Resolved['action'], resolved: Resolved): string {
  switch (action.type) {
    case 'run':
      return `run ${action.verb} ${action.args.join(' ')}`;
    case 'pending_agent':
      return `agent ${action.role} ${action.section?.folder ?? ''} ${action.force}`;
    case 'agent':
      return `agent ${action.id} ${action.attempt}`;
    case 'gate':
      return `gate ${action.id} ${resolved.question?.record.ref ?? ''}`;
    case 'converse':
      return `converse ${action.id}`;
    case 'ack':
      return `ack ${action.id}`;
    case 'stop':
      return `stop ${action.code}`;
  }
}

/** Which actions a run has taken, and so which it takes no more. */
export function loopGuard(): { next(key: string, paper: string): 'take' | 'repeat' | 'bound' } {
  const seen = new Set<string>();
  let previous: string | null = null;
  let taken = 0;
  return {
    next(key, paper) {
      if (taken >= MAX_STEPS) return 'bound';
      const state = `${key}\n${paper}`;
      if (key === previous || seen.has(state)) return 'repeat';
      seen.add(state);
      previous = key;
      taken++;
      return 'take';
    },
  };
}

/** The names of the words a step's verb takes, in order. */
const POSITIONALS: Partial<Record<Ux02Verb, readonly string[]>> = { plan: ['n'], write: ['n'], verify: ['n'], gate: ['action', 'ref'], ack: ['n', 'key'] };

/** The flags of a step that take the next word as their value. */
const VALUED = new Set(['format', 'queries']);

/** The arguments of `step` as its verb is dispatched with them. */
function stepArgs(verb: Ux02Verb, words: readonly string[]): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  const names = [...(POSITIONALS[verb] ?? [])];
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (word.startsWith('--')) {
      const name = word.slice(2);
      args[name] = VALUED.has(name) ? words[++i] : true;
    } else {
      const name = names.shift();
      if (name !== undefined) args[name] = word;
    }
  }
  return args;
}

/** Run the verb of `step` with the flags typed: the exit status it left, and what it returned. */
export async function runStep(step: EngineStep, flags: LoopFlags, oneStep: boolean): Promise<{ code: number; result: unknown }> {
  process.exitCode = undefined;
  let result: unknown;
  if (step.verb === 'submit') {
    const { submitCommand } = await import('./submit.js');
    result = await (submitCommand.run as (ctx: { args: Record<string, unknown> }) => Promise<unknown>)({ args: { id: step.args[0] } });
  } else {
    const verb = canonicalVerb(step.verb);
    if (verb === null) throw new Error(`the stream named a step this version does not have: ${step.verb}`);
    result = await dispatchVerb(verb, { args: { ...stepArgs(verb, step.args), ...(oneStep ? { [ONE_STEP]: true } : {}) }, globalFlags: flags });
  }
  return { code: Number(process.exitCode ?? 0), result };
}

/** Whether a step's result says it did not do its work: offline, or a placeholder where a model writes. */
function didNotWork(result: unknown): boolean {
  if (result === null || typeof result !== 'object') return false;
  const { ok, mode } = result as { ok?: unknown; mode?: unknown };
  return ok === false || mode === 'placeholder';
}

/**
 * Whether a `verify` that left exit 2 reached a verdict on its section: it
 * then returns the status it gave, and the stream says what comes next. One
 * that was refused (a write through a link, the cost cap) returns nothing, and
 * ends the run as any refusal does.
 */
function reachedVerdict(result: unknown): boolean {
  return result !== null && typeof result === 'object' && typeof (result as { status?: unknown }).status === 'string';
}

/** `decision` as a step line says it, or the step's own words and the stream's reason. */
function stepLine(prefix: string, decision: RouterDecision | null, step: EngineStep, action: Resolved['action']): string {
  // A router decision names the step the way a terminal has always read it; a question is named by the step that asks it.
  if (decision !== null && action.type !== 'gate' && !(action.type === 'run' && action.verb !== decision.verb)) {
    // Research is several steps under one reason of the router's, so each is said in the stream's words for it.
    return nextStepLine(prefix, decision.verb === 'research' ? { ...decision, why: actionWords(action) } : decision);
  }
  // The export question is named by its step alone: the format it was asked under is not what is being done.
  const words = action.type === 'gate' && step.verb === 'done' ? 'done' : [step.verb, ...step.args].join(' ');
  return `${prefix}: → ${words} — ${actionWords(action)}`;
}

/** The ways forward a stop offers, as a terminal types them. */
function waysOn(action: Extract<Action, { type: 'stop' }>): string {
  return action.user_can
    .filter((c) => !(c.verb === 'next' && c.args.join(' ') === '--json'))
    .map((c) => `  - ${c.say}: \`pensmith ${[c.verb, ...c.args.filter((a) => a !== '--json')].join(' ')}\`\n`)
    .join('');
}

/** Say a stop, and show where the paper stands. Returns the exit status of the run. */
async function stopped(root: string, resolved: Resolved, action: Extract<Action, { type: 'stop' }>, last: number, opts: Omit<LoopOptions, 'request'>, endStateSaid: boolean): Promise<number> {
  // Work the role now refuses is closed, as `next --json` closes it.
  if (resolved.refused !== undefined) await issueResolved(root, resolved);
  await recordIssued(root, { tier: 2, action }, resolved.section);
  if (action.code === 'stopped_after_research') {
    if (!endStateSaid) await renderLearningEndState(root);
    return last;
  }
  const { decision } = resolved;
  process.stderr.write(`${decision === null ? `${opts.prefix}: → status (${action.reason}) — ${action.message}` : nextStepLine(opts.prefix, decision)}\n`);
  if (action.reason === 'failed') process.stderr.write(`${waysOn(action)}`);
  const { code } = await runStep({ verb: 'status', args: [] }, opts.flags, false);
  if (last !== 0) return last;
  // Failed work stays failed until the user asks again, and a script must not read that as done.
  return action.reason === 'failed' && code === 0 ? EXIT_REFUSED : code;
}

/**
 * The next step of the paper at `root` alone, as `resume` takes it: the verb
 * the stream's action comes to, run as typed, which goes as far as that verb
 * goes. A stop is said.
 */
export async function takeNext(root: string, prefix: string, flags: LoopFlags): Promise<unknown> {
  let resolved = await resolveNext(root, { yolo: flags.yolo });
  if (resolved.action.type === 'stop' && resolved.refused !== undefined) {
    process.stderr.write(`${prefix}: ${resolved.action.message}\n`);
    await issueResolved(root, resolved);
    resolved = await resolveNext(root, { yolo: flags.yolo });
  }
  const { action, decision } = resolved;
  if (action.type === 'stop') {
    process.exitCode = await stopped(root, resolved, action, 0, { prefix, flags }, false);
    return { ok: process.exitCode === 0 };
  }
  const step = stepOfResolved(resolved);
  if (step === null) {
    process.stderr.write(`${prefix}: ${actionWords(action)}\n`);
    process.exitCode = EXIT_REFUSED;
    return { ok: false };
  }
  process.stderr.write(`${stepLine(prefix, decision, step, action)}\n`);
  return (await runStep(step, flags, false)).result;
}

/** The question a step printed with no one to answer it, which waits for the user: its step line, and its line in ACTIONS.log. */
async function noteAsked(root: string, opts: LoopOptions): Promise<void> {
  const resolved = await resolveNext(root, { yolo: opts.flags.yolo });
  const { action, decision, section } = resolved;
  if (action.type !== 'gate') return;
  process.stderr.write(`${stepLine(opts.prefix, decision, gateStep(resolved.question!.record), action)}\n`);
  await recordIssued(root, { tier: 2, action }, section);
}

/** The steps of the paper at `root`, one after the other. Returns the exit status of the run: the last step's. */
async function takeSteps(root: string, opts: LoopOptions): Promise<number> {
  const { flags } = opts;
  const guard = loopGuard();
  const closed = new Set<string>();
  let request = opts.request;
  let last = 0;
  let endStateSaid = false;
  const read: ReadFiles = new Map();
  for (let count = 0; ; count++) {
    const resolved = await resolveNext(root, { yolo: flags.yolo, ...(request ? { request } : {}) });
    request = undefined;
    const { action, decision, section } = resolved;
    // A stop that only closes work the role now refuses (a draft the author wrote since it was asked for) is
    // said, and the paper is looked at again, as the next `next --json` call looks at it.
    if (action.type === 'stop' && resolved.refused !== undefined && !closed.has(actionKey(action, resolved))) {
      closed.add(actionKey(action, resolved));
      process.stderr.write(`${opts.prefix}: ${action.message}\n`);
      await issueResolved(root, resolved);
      await recordIssued(root, { tier: 2, action }, resolved.section);
      continue;
    }
    if (action.type === 'stop') {
      const code = await stopped(root, resolved, action, last, opts, endStateSaid);
      // A step asked for by name that cannot be taken is refused.
      return opts.request !== undefined && count === 0 && action.reason === 'blocked' ? EXIT_REFUSED : code;
    }

    const step = stepOfResolved(resolved);
    const key = actionKey(action, resolved);
    const taken = guard.next(key, paperDigest(root, read));
    if (taken !== 'take') {
      const why = taken === 'bound'
        ? `stopped after ${MAX_STEPS} steps`
        : `\`${step === null ? key : [step.verb, ...step.args].join(' ')}\` came round again with nothing changed, so it is not taken again`;
      process.stderr.write(`${opts.prefix}: ${why}.\n`);
      return last === 0 ? EXIT_REFUSED : last;
    }
    if (step === null) return last;

    process.stderr.write(`${stepLine(opts.prefix, decision, step, action)}\n`);
    // An agent action's lines are written by the verb that runs it, as it is issued and handed in.
    if (action.type !== 'pending_agent' && action.type !== 'agent') await recordIssued(root, { tier: 2, action }, section);

    const { code, result } = await runStep(step, flags, true);
    last = code;
    endStateSaid ||= step.verb === 'research';
    if (code === EXIT_NEEDS_ANSWER) {
      // A step that was no question itself printed one: the run ends after the question's own line.
      if (action.type !== 'gate' && action.type !== 'converse') await noteAsked(root, opts);
      return code;
    }
    // A verdict that blocks does not end the run: the stream says what comes next. Anything else that did not go through ends it.
    if (code !== 0 && !(step.verb === 'verify' && code === EXIT_REFUSED && reachedVerdict(result))) return code;
    // With no model, work that has nothing to fall back on writes a placeholder at most: the run ends there.
    if (code === 0 && (didNotWork(result) || (action.type === 'pending_agent' && isNoLlmMode() && roleNamed(action.role)?.exhausted === undefined))) return code;
  }
}

/**
 * Run the terminal's loop in the paper of the current folder and set the
 * process's exit status. One run at a time takes a paper's steps.
 */
export async function runLoop(opts: LoopOptions): Promise<void> {
  const root = projectRoot();
  let release: () => Promise<void>;
  try {
    release = await tryAcquire(path.join(root, '.pensmith-loop'), {
      timeoutMs: 200,
      retryDelayMs: 100,
      // Suspended for longer than the lock is good for, and another run took it: the paper is that run's now,
      // and this one stops where it is, as a run that is killed does.
      onCompromised: () => {
        process.stderr.write(`${opts.prefix}: another run took over this paper while this one was suspended, so this run stops.\n`);
        process.exit(EXIT_REFUSED);
      },
    });
  } catch (e) {
    if ((e as { code?: unknown }).code !== 'ELOCKED') throw e;
    process.stderr.write(`${opts.prefix}: another run of pensmith is taking this paper's steps, so this one does nothing.\n`);
    process.exitCode = EXIT_REFUSED;
    return;
  }
  try {
    process.exitCode = await takeSteps(root, opts);
  } finally {
    await release().catch(() => undefined);
  }
}

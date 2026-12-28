// bin/cli/next.ts — `pensmith next` verb entrypoint (UX-01, UX-02).
//
// THIN ORCHESTRATOR: resolves the next WORK action via resolveNextAction()
// (which IGNORES HANDOFF per H4 and NEVER throws per C4/C5-HIGH) and dispatches
// to that verb through the SHARED dispatchVerb helper exported by bin/pensmith.ts
// — so the resolved verb receives the forwarded global flags (≥ yolo) exactly as
// if invoked explicitly (C3-HIGH-2). No business logic lives here.
//
// stdout-only rule: the resolved-verb diagnostic goes to STDERR (not stdout) so
// `next`'s stdout stays byte-equivalent to the underlying verb's stdout
// (tier/scripting parity).
//
// `next --json` is the other reader of the same decision: it runs nothing and
// prints the next step as one JSON action (bin/lib/actions/), for whoever runs
// the loop. It works inside Claude Code, where `next` itself is refused,
// because there the session is the one that runs the loop. Its stdout is that
// one object and nothing else. Its stderr is empty unless it prints no action
// at all, with one exception that is the dispatcher's: in a project an older
// pensmith laid out, the first command of any kind moves STATE.json and
// config.toml into .paper/ and says so there (migrations/layout.ts).
//
// It changes nothing of the paper's content. What it can write is the paper's
// own bookkeeping: a line in ACTIONS.log and SESSION.log, that one-time move,
// a STATE.json of an older schema stored in the current one (loadState), for
// a question it hands out, the question word for word in its gate's record
// and the text to show before it in a work folder (gates.ts), and for a
// model's work it hands out, the action's brief and record and the section's
// status while the work is open (actions/store.ts). An action still open for
// work its role now refuses is closed, and that status put back.
// It does not go with a dry run or --estimate, which hand out nothing: the
// dispatcher refuses the pair before either runs.

import { defineCommand } from 'citty';
import { decisionArgs } from '../lib/router.js';
import { dispatchVerb, nextStepLine } from '../pensmith.js';
import { renderLearningEndState, resolveNext, routeNext } from './goal.js';
import { projectRoot } from '../lib/paths.js';
import { recordIssuedQuestion, YOLO_HELP } from '../lib/gates.js';
import { errnoOf, PaperLinkError } from '../lib/atomic-write.js';
import { insideClaudeCode, refuseInsideClaudeCode, TAKES_NEXT_STEP } from '../lib/host.js';
import { EXIT_ERROR, EXIT_REFUSED } from '../lib/exit-codes.js';
import { parseSectionNumber } from '../lib/section-slug.js';
import { TARGETED_FLAGS, typedTargetFlags } from '../lib/verbs.js';
import { isPlainKey } from '../lib/verify/verdict-rows.js';
import { issueResolved, parallelWork, type TargetedRequest } from '../lib/actions/resolve.js';
import { issueAgentAction } from '../lib/actions/store.js';
import { ActionLogError, recordIssued } from '../lib/actions/trace.js';
import { EnvelopeSchema, PROTOCOL, type AgentAction, type Envelope } from '../lib/actions/types.js';

type NextArgs = Record<string, unknown> & { _?: unknown };

/**
 * A flag of TARGETED_FLAGS typed more than once, in any spelling (`--redo 1 --redo 2`,
 * `--retry --no-retry`), or null. The parser keeps only the last, so the step
 * that ran would not be the first one named.
 */
function repeatedTarget(rawArgs: readonly string[]): string | null {
  const seen = new Set<string>();
  for (const word of rawArgs) {
    if (word === '--') break;
    const name = /^--(?:no-)?([a-z]+)(?:=|$)/.exec(word)?.[1];
    if (name === undefined || !(TARGETED_FLAGS as readonly string[]).includes(name)) continue;
    if (seen.has(name)) return name;
    seen.add(name);
  }
  return null;
}

/**
 * The step the flags ask for by name: null for none, or why they cannot be
 * read. `--ack` takes two values, and the second arrives as the one word typed
 * outside the flags.
 */
function targetedRequest(args: NextArgs): TargetedRequest | null | { problem: string } {
  const extra = Array.isArray(args._) ? args._.map(String) : [];
  const typed = typedTargetFlags(args);
  if (typed.length > 1) return { problem: `${typed.map((t) => `--${t}`).join(' and ')} ask for different steps; give one` };
  const [flag] = typed;
  if (flag !== 'ack' && extra.length > 0) return { problem: `--json takes no argument besides its flags; got ${JSON.stringify(extra[0])}` };
  if (flag === undefined) return null;
  if (flag === 'retry') return { kind: 'retry' };
  // Digits only: a flag typed without its value, or with a word, is not a section.
  const typedNumber = args[flag];
  const n = typeof typedNumber === 'string' && /^\d+$/.test(typedNumber) ? parseSectionNumber(typedNumber) : null;
  if (flag === 'ack') {
    const [key] = extra;
    if (n === null || key === undefined || extra.length !== 1 || !isPlainKey(key)) {
      return { problem: '--ack takes a section number and one citation key, as in --ack 2 smith2020' };
    }
    return { kind: 'ack', n, key };
  }
  if (n === null) return { problem: `--${flag} takes a section number, as in --${flag} 2` };
  return { kind: flag, n };
}

/** Bad usage: one line on stderr, exit 2, and nothing printed or written. */
function refuseUsage(problem: string): { ok: false; mode: 'usage' } {
  process.stderr.write(`pensmith next: ${problem}.\n`);
  process.exitCode = EXIT_REFUSED;
  return { ok: false, mode: 'usage' };
}

/** `next --json`: resolve the next step, write its line to the paper's trace, print it as one JSON object. */
async function printNextAction(args: NextArgs, rawArgs: readonly string[]): Promise<{ ok: boolean; mode: string }> {
  const twice = repeatedTarget(rawArgs);
  if (twice !== null) return refuseUsage(`--${twice} is given more than once; give it once`);
  const request = targetedRequest(args);
  if (request !== null && 'problem' in request) return refuseUsage(request.problem);

  const paperRoot = projectRoot();
  const tier = insideClaudeCode() ? 1 : 2;
  // Inside Claude Code a flag on this command says nothing about what the user typed.
  const yolo = tier === 2 && args['yolo'] === true;
  // The paper's stop after research is this tier's to apply, as it is for `next` itself (resolveNext).
  const resolved = await resolveNext(paperRoot, { ...(request ? { request } : {}), yolo });
  // A model's work is issued here, and only here: its brief is on disk before the action is printed.
  const action = await issueResolved(paperRoot, resolved);
  const { question, section } = resolved;
  // The rest of the wave is issued beside it, in the order it is listed. A step
  // the user asked for by name is that one step.
  const parallel: AgentAction[] = [];
  const sections: string[] = [];
  if (request === null && action.type === 'agent' && resolved.action.type === 'pending_agent') {
    for (const work of await parallelWork(paperRoot, resolved.action)) {
      // One that cannot be issued after all (the paper changed since it was looked at, or something stands where
      // its brief goes) is left for a later call: the action itself is issued, and is not lost with it.
      const issued = await issueAgentAction(paperRoot, { role: work.role, section: { n: work.section!.n, slug: work.section!.slug }, force: false })
        .catch(() => null);
      if (issued === null || !issued.ok) continue;
      parallel.push(issued.action);
      sections.push(work.section!.folder);
    }
  }
  const envelope: Envelope = { protocol: PROTOCOL, tier, paper: paperRoot, yolo, action, parallel };

  const notIssued = (why: string): { ok: false; mode: 'json' } => {
    process.stderr.write(`pensmith next: the next step was worked out but not handed out: ${why}.\n`);
    process.exitCode = EXIT_ERROR;
    return { ok: false, mode: 'json' };
  };
  // Whatever is printed is an object the schema describes, or nothing is.
  if (!EnvelopeSchema.safeParse(envelope).success) return notIssued('it is not an action the stream can carry');
  // A question is written down as it is asked before it is handed out, so
  // that whoever checks the answer holds it to what the user was shown.
  if (question) {
    try {
      await recordIssuedQuestion(paperRoot, question.record, question.issued, question.issuedTo, question.showText);
    } catch (e) {
      if (e instanceof PaperLinkError) throw e;
      return notIssued(`the question could not be written down (${errnoOf(e) ?? 'an unexpected error'})`);
    }
  }
  try {
    // One line for each action handed out. Only agent actions stand beside one
    // another, so a step to run is always the last line written.
    await recordIssued(paperRoot, envelope, section);
    for (const [i, beside] of parallel.entries()) await recordIssued(paperRoot, { tier, action: beside }, sections[i]!);
  } catch (e) {
    if (!(e instanceof ActionLogError)) throw e;
    return notIssued(e.message);
  }
  process.stdout.write(`${JSON.stringify(envelope)}\n`);
  return { ok: true, mode: 'json' };
}

export const nextCommand = defineCommand({
  meta: {
    name: 'next',
    description: 'Resolve and execute the next pending action for the paper in the current folder.',
  },
  // Declare the four global flags so `pensmith next --yolo` parses; they are
  // forwarded into the dispatched verb's args via dispatchVerb (C3-HIGH-2).
  args: {
    'dry-run': { type: 'boolean', description: 'Show what would run; run nothing, write nothing.', default: false },
    estimate: { type: 'boolean', description: 'Project cost; do not execute.', default: false },
    yolo: { type: 'boolean', description: YOLO_HELP, default: false },
    'show-prompts': { type: 'boolean', description: 'Echo every LLM prompt to stderr.', default: false },
    json: {
      type: 'boolean',
      description: 'Run nothing: print the next step as one JSON action (a verb and its arguments, a question, or a stop), for whatever runs the loop.',
      default: false,
    },
    redo: { type: 'string', description: 'With --json: ask for a new draft of section <n>.', valueHint: 'n' },
    replan: { type: 'string', description: 'With --json: ask for a new plan of section <n>.', valueHint: 'n' },
    ack: { type: 'string', description: 'With --json: ask to keep a retracted source, as --ack <n> <key>.', valueHint: 'n' },
    retry: { type: 'boolean', description: 'With --json: ask for a failed step again.', default: false },
  },
  async run({ args, rawArgs }) {
    if (args.json === true) return printNextAction(args, rawArgs);
    const targets = typedTargetFlags(args);
    if (targets.length > 0) return refuseUsage(`--${targets[0]} asks the action stream for a step, so it goes with --json`);

    // `next` runs whatever step comes next, as a terminal's loop does. Inside
    // Claude Code the session runs the loop, so it is refused whatever that
    // step would be.
    if (insideClaudeCode()) return refuseInsideClaudeCode('pensmith next', TAKES_NEXT_STEP);
    const paperRoot = projectRoot();
    // Goal-aware tier: the goal's stop after research is applied in goal.ts,
    // not the router (H1).
    const decision = await routeNext(paperRoot);

    // Learning hard-stop: when the paper stopped after research, render the
    // per-claim learning end-state to TUTORIAL.md INSTEAD OF dispatching the
    // status verb's generic "ready to export" message.
    if (decision.verb === 'status' && decision.code === 'stopped_after_research') {
      await renderLearningEndState(paperRoot);
      return { ok: true, mode: 'learning-end-state' };
    }

    process.stderr.write(`${nextStepLine('pensmith next', decision)}\n`);

    return dispatchVerb(decision.verb, {
      args: decisionArgs(decision),
      globalFlags: {
        yolo: args.yolo === true,
        estimate: args.estimate === true,
        showPrompts: args['show-prompts'] === true,
      },
    });
  },
});

export default nextCommand;

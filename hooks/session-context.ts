// hooks/session-context.ts
//
// Builds the model context the SessionStart hook hands Claude when a session
// opens in a paper workspace: where the paper stands, and what to do about it.
// It looks in the order the action stream does (a decision kept for the user,
// then an open action, then the router's decision), so it names no step that
// `next --json` would not give, and it only looks: it issues nothing, answers
// nothing and changes nothing of the paper.
//
// Everything said here is pensmith's own words, with identifiers the engine
// made (a section's number and folder name, a gate's id). No text of the
// paper's, a model's or a registry's is repeated, and no nonce, work folder
// or command for a terminal. The text is a few sentences however many
// sections the paper has.
//
// The skill spells the command that follows an action, and holds the rules
// for approvals. After a compaction, a resume or a branch the skill's text may
// be gone from the conversation, so the command for the next action is given
// too.

import path from 'node:path';
import { lastRecord, openActionRecords } from '../bin/lib/actions/records.js';
import { attentionStop, sectionWords } from '../bin/lib/actions/attention.js';
import type { RoleName } from '../bin/lib/actions/roles.js';
import { workAppliesNow } from '../bin/lib/gate-binding.js';
import { decisionsInOrder, reasonLapsed } from '../bin/lib/gate-unfinished.js';
import { insideCapture, reasonWaits, settledInsideClaudeCode, terminalOnlyWords, yoloAnswer, yoloSettles, type GateRecord } from '../bin/lib/gates.js';
import { dialogCaptureRunning, yoloTypedIn } from '../bin/lib/host.js';
import { readOutline, tableKind, unapprovedTableRead } from '../bin/lib/outline-read.js';
import { sectionFolderName } from '../bin/lib/paths.js';
import { PAST_OUTLINE, type RouterDecision } from '../bin/lib/router.js';
import { closeSessionLog } from '../bin/lib/session-log.js';
import { andList } from '../bin/lib/verify/verdict-rows.js';
import { routeNext } from '../bin/cli/goal-config.js';

// The router takes the state lock; if a long-running pensmith command holds it,
// do not stall session start waiting for it.
const ROUTER_TIMEOUT_MS = 3000;

function safeSlug(slug: string): string {
  return slug.replace(/[^a-z0-9-]/gi, '').slice(0, 60);
}

/** Section `n` as a sentence names it. */
const section = (n: number, slug: string): string => sectionWords(n, safeSlug(slug));

/**
 * The router's decision as one sentence. A step that needs no model is named
 * by the verb the action stream gives for it. A model's work is named by what
 * it is: the skill hands it to its worker agent, and the verb that does it in
 * a terminal is not one the session runs. `dialog` is whether an answer given
 * in the question dialog is recorded in this session, and `yolo` whether a
 * --yolo the user typed holds in it: that step then asks for no approval.
 */
export function describeNextStep(d: RouterDecision, dialog = false, yolo = false): string {
  const next = (what: string): string => `Pensmith's next step is to ${what}.`;
  const workers = 'work the pensmith skill hands to its worker agent';
  switch (d.verb) {
    case 'new':
      return next('start the paper, which begins with questions to the user about it');
    case 'research':
      return next('find and screen sources');
    case 'outline':
      return next(`draft the outline, ${workers}${yolo ? '' : '; the user must approve it'}`);
    case 'plan':
      return d.revise
        ? next(`repair the citation the verifier flagged in ${section(d.n, d.slug)} (a model proposes the change${yolo ? '' : ', and the user approves it'})`)
        : next(`plan ${section(d.n, d.slug)}, ${workers}`);
    case 'write':
      return next(`draft ${section(d.n, d.slug)}${d.force ? ' again' : ''}, ${workers}`);
    case 'verify':
      return next(`verify the citations in ${section(d.n, d.slug)} (the \`verify ${d.n}\` step)`);
    case 'compile':
      return next('compile the verified sections into one draft (the `compile` step)');
    case 'done':
      if (yolo) return next('run the final audit (the `done` step); the --yolo the user typed confirms the export once its checks pass');
      return next(
        `run the final audit (the \`done\` step); the export is confirmed by the user${dialog || settledInsideClaudeCode('export') ? '' : ', in a terminal that Claude Code did not start'}`,
      );
    case 'status':
      if (d.reason === 'done') {
        // A learning paper is through once research is done; say so, not that it is complete.
        const why = d.code === 'stopped_after_research' ? 'research is done, and this paper stops after research' : 'the paper is complete';
        return `Nothing is left to do: ${why} (the \`status\` step summarises it).`;
      }
      return (
        `Pensmith needs the user${d.section ? ` for ${section(d.section.n, d.section.slug)}` : ''} before it goes on (the \`status\` step shows where the paper is). ` +
        `Pensmith tells the user: "${attentionStop(d, { report: null }).message}"`
      );
  }
}

/** What a role's work is, in a few words; every role has them. */
const WORK: Readonly<Record<RoleName, string>> = {
  'intake-clarifier': 'the suggestions for the intake questions',
  'topic-disambiguator': "research's search scopes",
  'source-evaluator': 'the screening of the sources found',
  'outline-author': 'the outline',
  'section-planner': 'the plan',
  'section-drafter': 'the draft',
  'revise-swap': 'the repair of a flagged citation',
};

/** A decision kept for the user that is still about the paper as it is, in the stream's words; null for none. */
function waitingDecision(paperRoot: string, sessionId: string | null, yolo: boolean): string | null {
  const record: GateRecord | void = decisionsInOrder(paperRoot, sessionId).next().value;
  if (record === undefined) return null;
  if (reasonLapsed(paperRoot, record, sessionId)) return `The user gave a reason in the dialog for keeping a retracted source, and it can no longer be recorded because the paper changed since (${record.id}): the next action says so to the user.`;
  if (reasonWaits(record, sessionId)) return `The user gave a reason in the dialog for keeping a retracted source, and it is not taken in yet (${record.id}): the next action takes it in, before any other step.`;
  if (record.answer !== undefined) return `The user has answered a decision (${record.id}), and the step it decides is not finished yet.`;
  if (yoloSettles(record, yolo, sessionId) && yoloAnswer(record) !== null) {
    return `The --yolo the user typed settles the decision that is kept (${record.id}): the next action applies what was kept for it.`;
  }
  if (insideCapture(record) === 'terminal_only') return `Pensmith tells the user: "${terminalOnlyWords(record)}"`;
  return `A decision only the user can make is waiting (${record.id}): it is asked as pensmith words it, and an answer is never chosen for the user.`;
}

/** The work that is open and still wanted, by role and section; null for none. */
function openWork(paperRoot: string): string | null {
  // Several can be open at once: the sections of a wave are worked on side by side.
  const open = openActionRecords(paperRoot).filter((r) => Object.hasOwn(WORK, r.role) && workAppliesNow(paperRoot, r));
  if (open.length === 0) return null;
  const work = open.map((r) => `${WORK[r.role as RoleName]}${r.section === null ? '' : ` of ${section(r.section.n, r.section.slug)}`}`);
  const roles = [...new Set(open.map((r) => r.role))];
  const as = open.length === 1 ? 'an `agent` action' : '`agent` actions';
  return `Work for a model is open: ${andList(work)} (${as}, ${roles.length === 1 ? 'role' : 'roles'} ${roles.join(' and ')}).`;
}

const WAIT_FOR_NOTICE =
  'An agent started earlier in this session may still be running, so wait for its notice before starting one for the same `id` again.';

/** A branch made with `/branch` stays in the process that runs the agents and hears from them; `--fork-session` starts another. */
const AGENTS_OF_A_BRANCH =
  'An agent started for it before a `/branch` in this window goes on, and its notice comes here, so start none for the same `id` before that. One started in another window is not heard from here.';

/** The roles whose failed work stops the stream until the user asks to try again, by the router's verb. */
const ROLE_OF_VERB = { outline: 'outline-author', plan: 'section-planner', write: 'section-drafter' } as const;

/** Where the stream gives something other than the decision's own step; null where it gives that step. */
function insteadOf(paperRoot: string, d: RouterDecision): string | null {
  // An edited table of sections in OUTLINE.md is taken in by the outline step, and inside Claude Code a table no
  // one has approved yet is taken in before anything is planned or drafted from it.
  const takeIn = d.verb === 'outline'
    ? tableKind(readOutline(paperRoot)) === 'edited'
    : PAST_OUTLINE.has(d.verb) && unapprovedTableRead(paperRoot) !== null;
  if (takeIn) return 'OUTLINE.md holds a table of sections, which the outline step reads (the `outline` step).';
  if (d.verb !== 'outline' && d.verb !== 'plan' && d.verb !== 'write') return null;
  if (d.verb === 'plan' && d.revise) return null;
  const folder = d.verb === 'outline' ? null : sectionFolderName(d.n, d.slug, paperRoot);
  const last = lastRecord(paperRoot, ROLE_OF_VERB[d.verb], folder);
  if (last?.status !== 'failed') return null;
  const where = d.verb === 'outline' ? '' : ` of ${section(d.n, d.slug)}`;
  return `Work for a model failed (${WORK[ROLE_OF_VERB[d.verb]]}${where}): nothing goes on until the user asks to try again.`;
}

async function nextStepWithin(projectDir: string, ms: number): Promise<RouterDecision | null> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([routeNext(projectDir), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Where the paper stands, in a sentence or two; a paper that cannot be read is left to `status` to describe. */
async function whereItStands(projectDir: string, source: string, sessionId: string | null): Promise<string> {
  const unknown = 'The `status` step shows the next step.';
  // What the user typed holds as long as the session's record says so, which the stream reads too.
  const yolo = yoloTypedIn(sessionId);
  try {
    const decision = waitingDecision(projectDir, sessionId, yolo);
    if (decision !== null) return decision;
    const work = openWork(projectDir);
    // A compaction forgets which agents were started and stops none. A resume needs no wait: a background agent ends
    // with the process that ran it, and waiting for its notice would stall the session. A branch (`fork`) can be either.
    if (work !== null) return source === 'compact' ? `${work} ${WAIT_FOR_NOTICE}` : source === 'fork' ? `${work} ${AGENTS_OF_A_BRANCH}` : work;
    const next = await nextStepWithin(projectDir, ROUTER_TIMEOUT_MS);
    return next === null ? unknown : (insteadOf(projectDir, next) ?? describeNextStep(next, dialogCaptureRunning(), yolo));
  } catch {
    // A link out of .paper/, or a file that is not what it should be: the step that meets it says what.
    return unknown;
  }
}

/**
 * The command that asks for the next action, spelled as the skill spells it,
 * with the plugin's own folder put in; null when there is no folder to name,
 * or one that a shell would not take as written between double quotes.
 */
function nextActionCommand(pluginRoot: string | undefined): string | null {
  if (pluginRoot === undefined || !path.isAbsolute(pluginRoot)) return null;
  const root = pluginRoot.split(path.sep).join('/');
  return /["`$\\\r\n]/.test(root) ? null : `node "${root}/dist/pensmith.mjs" next --json`;
}

/**
 * The additionalContext text for a session that opened in `projectDir`.
 * `source` is why the session started, `pluginRoot` the folder the plugin is
 * installed in, and `sessionId` the session's id as the hook was given it
 * (null for none).
 */
export async function buildSessionContext(projectDir: string, source: string, pluginRoot: string | undefined, sessionId: string | null): Promise<string> {
  const stands = await whereItStands(projectDir, source, sessionId);
  try {
    await closeSessionLog();
  } catch {
    // Logging is best-effort here; never let it block session start.
  }
  // The sources that go on with a conversation already held: `fork` is a session branched from another.
  const command = ['compact', 'resume', 'fork'].includes(source) ? nextActionCommand(pluginRoot) : null;
  return [
    'This project contains a pensmith academic-paper workspace (.paper/).',
    stands,
    command === null
      ? 'When the user wants to work on the paper, use the pensmith skill: it asks pensmith for the next action and follows it, and relays the approval questions (the plugin puts no pensmith command on PATH).'
      : `When the user wants to work on the paper, run \`${command}\` in the paper's folder and follow the action it prints, as the pensmith skill says. Do not act from memory of earlier steps.`,
    'Change paper files through pensmith rather than editing .paper/ by hand, so citation verification stays valid.',
  ].join(' ');
}

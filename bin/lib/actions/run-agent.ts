// bin/lib/actions/run-agent.ts — a terminal runs an agent action itself.
//
// Inside Claude Code the worker agent reads an action's brief, does the work
// and writes its answer to the action's output file, and `submit` takes it.
// In a terminal pensmith asks the model itself, and runs the action the same
// way: the prompt is read back out of the brief the engine wrote, sent to the
// provider, and the answer is written to the output file in the envelope the
// brief asks for, then handed in through `submitAction` (submit.ts), the one
// door a model's text comes into the paper by. Both tiers hold an answer to
// the same checks, in the same order.
//
// The prompt sent is the one read back out of the brief, checked against the
// hash in the record: what the record says was asked is what was asked. A
// refused answer is sent back as a request of its own, the next attempt's
// brief (its first prompt, the refused answer as data and its problems),
// never as a further turn of a conversation.
//
// An action issued inside Claude Code can be answered there and not handed
// in: the session stopped between the worker's answer and `submit`. A
// terminal that runs the same action hands that answer in first, and asks
// the model only for the repair it leads to, or when what is written is no
// answer at all. The model's answer would otherwise be written over the
// worker's, which no check would ever have judged, and paid for.

import path from 'node:path';
import { complete, requireModel } from '../anthropic.js';
import { readFileGuardedSync } from '../atomic-write.js';
import { insideClaudeCode } from '../host.js';
import { MAX_WORK_ATTEMPTS, sectionFolderName } from '../paths.js';
import { modelJsonSchema } from '../schemas/model-json.js';
import { writeWorkFile } from '../work-file.js';
import { promptSha256, readBrief } from './brief.js';
import { roleNamed } from './roles.js';
import { briefFile, hasOpenAction, issueAgentAction, outputFile, readActionRecord, requestOf, type IssueRequest, type Issued } from './store.js';
import { readOutput, submitAction, type SubmitOutcome } from './submit.js';
import { recordIssued } from './trace.js';
import type { AgentAction } from './types.js';

/** What came of running one attempt of an action. */
export interface AgentRun {
  outcome: SubmitOutcome;
  /** The answer's `result` as the model gave it. Only an accepted one is part of the paper. */
  result: unknown;
}

/**
 * Run the current attempt of the open action `action` of the paper at
 * `paperRoot`: send the prompt its brief holds to the provider, write the
 * answer to its output file, and hand it in. Throws when the action is not
 * open, when its brief is not the one the engine wrote, and when the call to
 * the model fails; the action then stays open, to be handed out again.
 */
export async function runAgentAction(paperRoot: string, action: AgentAction): Promise<AgentRun> {
  const root = path.resolve(paperRoot);
  const record = readActionRecord(root, action.id);
  if (record === null || record.status !== 'open') throw new Error(`the action ${action.id} is not open, so it is not run`);
  const role = roleNamed(record.role);
  if (role === null) throw new Error(`the action ${action.id} is of a role this version does not have`);

  // The brief as it is on disk, read back by the lengths the record keeps.
  const read = readBrief(readFileGuardedSync(briefFile(root, record), 'utf8'), record.prompt);
  if (read === null || promptSha256(read.prompt) !== record.prompt_sha256 || read.slot.id !== record.id || read.slot.output !== outputFile(root, record)) {
    throw new Error(`the brief of the action ${action.id} is not the one the engine wrote, so it is not sent to the model`);
  }

  // A key removed since the work was issued, or between two attempts of it, stops here: nothing more is asked.
  await requireModel();
  const answer = await complete({
    system: read.prompt.system ?? '',
    messages: [{ role: 'user', content: read.prompt.user }],
    ...role.call(requestOf(record)),
    jsonSchema: modelJsonSchema(role.schema),
    paperRoot: root,
  });
  // Under PENSMITH_NO_LLM no model ran, and a placeholder is no answer: the caller writes its placeholder without an action.
  if (answer.placeholder === true) throw new Error('no model ran (PENSMITH_NO_LLM), so the action has no answer');

  // The envelope the brief asks a worker for, with the model's answer as its result.
  await writeWorkFile(root, read.slot.output, JSON.stringify({ action: read.slot.id, nonce: read.slot.nonce, result: answer.json }));
  return { outcome: await submitAction(root, record.id), result: answer.json };
}

/** The `result` of the answer envelope `text`, as it was written; undefined when it holds none. */
function resultOf(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === 'object' && 'result' in parsed ? (parsed as { result: unknown }).result : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Hand in the answer already written to the current attempt of the open
 * action `action` (by a worker, inside Claude Code), as any answer is handed
 * in. Null when nothing is written, or what is written is no file submit
 * could judge (missing, empty, a link, too large, not UTF-8): that is no
 * answer, and the model's is written in its place.
 */
async function handInWritten(paperRoot: string, action: AgentAction): Promise<AgentRun | null> {
  const root = path.resolve(paperRoot);
  const record = readActionRecord(root, action.id);
  if (record === null) return null;
  const read = readOutput(root, record);
  if (!read.ok) return null;
  return { outcome: await submitAction(root, action.id), result: resultOf(read.text) };
}

/** A run to its end: the last attempt's outcome, which is never one that leads to a further attempt. */
export interface EndedRun {
  ok: true;
  outcome: Exclude<SubmitOutcome, { kind: 'repair' }>;
  result: unknown;
}

/**
 * Issue the work `request` asks for in the paper at `paperRoot` and run it
 * to an end, as a terminal does: each attempt is written to ACTIONS.log as
 * handed out, run, and handed in, and the attempt a refused answer leads to
 * is run in turn. An action already open for the same work is the one run,
 * and an answer already written to its attempt is handed in before any model
 * is asked. Returns the last attempt's outcome, or the role's refusal (no
 * plan, no source in the library: `reason` is written for a terminal and may
 * name a command).
 */
export async function runToEnd(paperRoot: string, request: IssueRequest): Promise<Extract<Issued, { ok: false }> | EndedRun> {
  // Every answer is sent at most once per attempt an action has; a paper
  // that keeps changing under the work cannot keep a paid loop going.
  for (let round = 0; round < MAX_WORK_ATTEMPTS * 2; round++) {
    const issued = await issueAgentAction(paperRoot, request);
    if (!issued.ok) return issued;
    // Handed out before, and answered: the answer is handed in, as `submit` would be run on it.
    let run = await handInWritten(paperRoot, issued.action);
    if (run === null) {
      // Written as `next --json` writes it: what was handed out, and to whom.
      await recordIssued(paperRoot, { tier: insideClaudeCode() ? 1 : 2, action: issued.action }, issued.action.section?.folder ?? null);
      run = await runAgentAction(paperRoot, issued.action);
    }
    const { outcome, result } = run;
    if (outcome.kind !== 'repair') return { ok: true, outcome, result };
  }
  throw new Error('the work was refused and issued again more often than any action allows');
}

/**
 * For work its role refuses (a terminal found the refusal before issuing
 * anything): close an action still open for that same work, issued before
 * the paper changed, so the section is not left `writing` with work no step
 * can do. Issuing the work again does that, and meets the same refusal. An
 * open action asked otherwise (a forced redo, where a plain write is refused
 * as already drafted) is other work, and is left as it is.
 */
export async function closeRefusedWork(paperRoot: string, request: IssueRequest): Promise<void> {
  const folder = request.section === null ? null : sectionFolderName(request.section.n, request.section.slug, paperRoot);
  if (hasOpenAction(paperRoot, request.role, folder, request.force === true, request.noCounter === true)) await issueAgentAction(paperRoot, request);
}

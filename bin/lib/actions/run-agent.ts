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

import path from 'node:path';
import { complete } from '../anthropic.js';
import { readFileGuardedSync } from '../atomic-write.js';
import { insideClaudeCode } from '../host.js';
import { MAX_WORK_ATTEMPTS } from '../paths.js';
import { modelJsonSchema } from '../schemas/model-json.js';
import { writeWorkFile } from '../work-file.js';
import { promptSha256, readBrief } from './brief.js';
import { roleNamed } from './roles.js';
import { briefFile, issueAgentAction, outputFile, readActionRecord, requestOf, type IssueRequest } from './store.js';
import { submitAction, type SubmitOutcome } from './submit.js';
import { recordIssued } from './trace.js';
import { PROTOCOL, type AgentAction } from './types.js';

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

/** The work could not be asked for: the role's own refusal (no plan, no source in the library). */
export interface NotIssued {
  ok: false;
  code: string;
  /** Written for a terminal, and may name a command. */
  reason: string;
}

/**
 * Issue the work `request` asks for in the paper at `paperRoot` and run it
 * to an end, as a terminal does: each attempt is written to ACTIONS.log as
 * handed out, run, and handed in, and the attempt a refused answer leads to
 * is run in turn. An action already open for the same work is the one run.
 * Returns the last attempt's outcome, or the role's refusal.
 */
export async function runToEnd(paperRoot: string, request: IssueRequest): Promise<NotIssued | ({ ok: true } & AgentRun)> {
  // Every answer is sent at most once per attempt an action has; a paper
  // that keeps changing under the work cannot keep a paid loop going.
  for (let round = 0; round < MAX_WORK_ATTEMPTS * 2; round++) {
    const issued = await issueAgentAction(paperRoot, request);
    if (!issued.ok) return issued;
    // Written as `next --json` writes it: what was handed out, and to whom.
    await recordIssued(
      paperRoot,
      { protocol: PROTOCOL, tier: insideClaudeCode() ? 1 : 2, paper: path.resolve(paperRoot), yolo: false, action: issued.action, parallel: [] },
      issued.action.section?.folder ?? null,
    );
    const run = await runAgentAction(paperRoot, issued.action);
    if (run.outcome.kind !== 'repair') return { ok: true, ...run };
  }
  throw new Error('the work was refused and issued again more often than any action allows');
}

// bin/lib/actions/trace.ts — the paper's ACTIONS.log: one line for each action handed out.
//
// "The session ran the step the engine gave it" is checked against this file:
// a test compares two runs of a paper by it, and the plugin's guard hook
// (hooks/guard-rules.ts) reads its last line to approve, without a prompt, the
// `run` step just issued. So a line says what the action was and nothing else:
//
//   {"time":"2026-12-13T09:30:00.000Z","event":"issued","tier":1,"key_in_env":false,
//    "type":"run","verb":"verify","args":["2"],"section":"02-methods"}
//   {"time":"…","event":"issued","tier":1,"key_in_env":false,
//    "type":"stop","reason":"blocked","code":"unresolved_entry","section":"02-methods"}
//
// What is left out: an absolute path (the paper may be moved, and a path says
// who the user is), any message (words are for the user, not the record), and
// anything only one action may know. `key_in_env` says whether a model
// provider's API key variable was set, never what it held: inside Claude Code
// a key changes nothing, and the trace is where that can be seen.
//
// The answers to a `converse` action have one line when they are taken in:
// `accepted`, naming the action by id and its topic (recordAnswered).
//
// The answer to an agent action has lines of its own, written when it is
// handed in (bin/lib/actions/submit.ts): `accepted`, with the hash of the
// prompt it answers; `refused`, with how many problems it had and whether a
// further attempt follows; `failed`, once the attempts are used up; and
// `superseded`, when the paper changed under the action. Each names the
// action by id, role, attempt and section. None holds a nonce, the name of a
// work folder, or a word of the answer.
//
//   {"time":"…","event":"accepted","tier":1,"type":"agent","id":"section-drafter-02-methods-1f9c2ab4",
//    "role":"section-drafter","attempt":1,"section":"02-methods","prompt_sha256":"…"}
//
// A line is written before its action is printed, and every time one is
// printed, also when the paper has not changed and the action is the same as
// the last: the log is what was handed out, not what was new. An action whose
// line cannot be written is not handed out (ActionLogError). Without a
// `.paper/` folder there is no log, and none is made for a line. With one
// there is: the paper is the folder named `.paper` at the project root,
// whatever it holds. Every verb takes such a folder for the paper, so one
// that holds only another tool's files gets the log too.

import { atomicAppendFile, errnoOf, PaperLinkError, readFileOrNullSync } from '../atomic-write.js';
import { loadProviderCapabilities } from '../capabilities.js';
import { EXIT_ERROR } from '../exit-codes.js';
import { insideClaudeCode } from '../host.js';
import { isFolder, paperActionsLog, paperDir } from '../paths.js';
import type { Action, Envelope } from './types.js';

/** An action's line could not be written, so the action was not handed out. */
export class ActionLogError extends Error {
  readonly code = 'PENSMITH_ACTIONS_LOG';
  readonly exitCode = EXIT_ERROR;
  constructor(cause: unknown) {
    super(`its line could not be written to .paper/ACTIONS.log (${errnoOf(cause) ?? 'the file cannot be written'})`, { cause });
    this.name = 'ActionLogError';
  }
}

/** What a line says of the action itself. */
function described(action: Action): Record<string, unknown> {
  switch (action.type) {
    case 'run':
      return { type: action.type, verb: action.verb, args: action.args };
    case 'stop':
      return { type: action.type, reason: action.reason, code: action.code };
    case 'agent':
      return { type: action.type, id: action.id, role: action.role, attempt: action.attempt };
    case 'gate':
    case 'ack':
    case 'converse':
      return { type: action.type, id: action.id };
  }
}

/**
 * Whether the API key variable of a configured model provider is set. Settings
 * that cannot be read name no variable, so none counts as set.
 */
async function keyInEnv(): Promise<boolean> {
  try {
    return (await loadProviderCapabilities()).some((p) => p.present);
  } catch {
    return false;
  }
}

/**
 * How many times Claude Code's agent was asked for this paper, as its
 * ACTIONS.log has it: each attempt handed out inside Claude Code counts once,
 * however often it was printed before its answer closed it. It is Tier 1's
 * measure of work, where pensmith sends no tokens to count.
 */
export function agentRuns(paperRoot: string): number {
  const open = new Set<string>();
  let runs = 0;
  for (const text of (readFileOrNullSync(paperActionsLog(paperRoot), 'utf8') ?? '').split('\n')) {
    let line: Record<string, unknown>;
    try {
      line = JSON.parse(text) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (line?.['type'] !== 'agent') continue;
    const attempt = `${String(line['id'])} ${String(line['attempt'])}`;
    if (line['event'] !== 'issued') open.delete(attempt);
    else if (line['tier'] === 1 && !open.has(attempt)) {
      open.add(attempt);
      runs++;
    }
  }
  return runs;
}

/** Append one line to the paper's ACTIONS.log. */
async function appendLine(paperRoot: string, line: Record<string, unknown>): Promise<void> {
  try {
    await atomicAppendFile(paperActionsLog(paperRoot), `${JSON.stringify(line)}\n`);
  } catch (cause) {
    // A link out of .paper/ is refused in its own words, as everywhere.
    if (cause instanceof PaperLinkError) throw cause;
    throw new ActionLogError(cause);
  }
}

/** What became of the answer to an agent action. */
export interface ActionResult {
  event: 'accepted' | 'refused' | 'failed' | 'superseded';
  id: string;
  role: string;
  attempt: number;
  /** The folder name of the section the action is for; null for the paper's own. */
  section: string | null;
  /** The hash of the prompt an accepted answer was written for. */
  prompt_sha256?: string;
  /** How many problems a refused answer had. */
  problems?: number;
  /** After a refused answer: a further attempt, or none. */
  next?: 'repair' | 'stop';
}

/**
 * Write the line for `result` in the paper at `paperRoot`. Throws
 * ActionLogError when it cannot be written (PaperLinkError when that is
 * because of a link).
 */
export async function recordResult(paperRoot: string, result: ActionResult): Promise<void> {
  const { event, ...rest } = result;
  await appendLine(paperRoot, { time: new Date().toISOString(), event, tier: insideClaudeCode() ? 1 : 2, type: 'agent', ...rest });
}

/**
 * Write the line for the answers taken in to a `converse` action: `accepted`,
 * naming the action by id and its topic. Like every line of an action's
 * result it holds none of the answer: not a word the user wrote.
 */
export async function recordAnswered(paperRoot: string, answered: { id: string; topic: string }): Promise<void> {
  await appendLine(paperRoot, { time: new Date().toISOString(), event: 'accepted', tier: insideClaudeCode() ? 1 : 2, type: 'converse', ...answered });
}

/**
 * Write the line for `envelope`'s action (and the tier it is handed out to),
 * about to be handed out for the paper at `paperRoot`; `section` is the
 * folder name of the section the action is about. Call it before printing.
 * Throws ActionLogError when the paper has a `.paper/` folder and the line
 * cannot be written there (PaperLinkError when that is because of a link).
 */
export async function recordIssued(paperRoot: string, envelope: { tier: Envelope['tier']; action: Action }, section: string | null): Promise<void> {
  await appendIssued(paperRoot, envelope.tier, described(envelope.action), section);
}

async function appendIssued(paperRoot: string, tier: Envelope['tier'], action: Record<string, unknown>, section: string | null): Promise<void> {
  if (!isFolder(paperDir(paperRoot))) return;
  const line = {
    time: new Date().toISOString(),
    event: 'issued',
    tier,
    key_in_env: await keyInEnv(),
    ...action,
    section,
  };
  await appendLine(paperRoot, line);
}

/** The line of the question of gate `gate`, asked by a step of a terminal's loop at its own prompt. */
export async function recordIssuedGate(paperRoot: string, gate: string): Promise<void> {
  await appendIssued(paperRoot, 2, { type: 'gate', id: gate }, null);
}

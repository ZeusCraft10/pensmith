// bin/lib/actions/trace.ts — the paper's ACTIONS.log: one line for each action handed out.
//
// "The session ran the step the engine gave it" is checked against this file:
// a test compares two runs of a paper by it, and the plugin's hook lets a
// command through unprompted only when it is the last `run` action written
// here. So a line says what the action was and nothing else:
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
// A line is written before its action is printed, and every time one is
// printed, also when the paper has not changed and the action is the same as
// the last: the log is what was handed out, not what was new. An action whose
// line cannot be written is not handed out (ActionLogError). Without a
// `.paper/` folder there is no log, and none is made for a line.

import { atomicAppendFile, PaperLinkError } from '../atomic-write.js';
import { loadProviderCapabilities } from '../capabilities.js';
import { isFolder, paperActionsLog, paperDir } from '../paths.js';
import type { Action, Envelope } from './types.js';

/** An action's line could not be written, so the action was not handed out. */
export class ActionLogError extends Error {
  readonly code = 'PENSMITH_ACTIONS_LOG';
  constructor(cause: unknown) {
    super(`its line could not be written to .paper/ACTIONS.log (${reasonOf(cause)})`, { cause });
    this.name = 'ActionLogError';
  }
}

/** Why a write failed, in a few words: the system's error code when it has one. */
function reasonOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^E[A-Z0-9]+$/.test(code) ? code : 'the file cannot be written';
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
 * Write the line for `envelope`, about to be handed out for the paper at
 * `paperRoot`; `section` is the folder name of the section its action is
 * about. Call it before printing. Throws ActionLogError when the paper has a
 * `.paper/` folder and the line cannot be written there (PaperLinkError when
 * that is because of a link).
 */
export async function recordIssued(paperRoot: string, envelope: Envelope, section: string | null): Promise<void> {
  if (!isFolder(paperDir(paperRoot))) return;
  const line = {
    time: new Date().toISOString(),
    event: 'issued',
    tier: envelope.tier,
    key_in_env: await keyInEnv(),
    ...described(envelope.action),
    section,
  };
  try {
    await atomicAppendFile(paperActionsLog(paperRoot), `${JSON.stringify(line)}\n`);
  } catch (cause) {
    // A link out of .paper/ is refused in its own words, as everywhere.
    if (cause instanceof PaperLinkError) throw cause;
    throw new ActionLogError(cause);
  }
}

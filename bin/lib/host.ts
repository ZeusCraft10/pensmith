// bin/lib/host.ts — whether Claude Code started this process.
//
// Inside Claude Code the user's own session does the writing, so pensmith
// calls no model there, with or without an API key. This file is the one place
// that reads Claude Code's variables to tell, and it words the refusal a step
// gives there in place of a model call.

import { lstatSync } from 'node:fs';
import { readRegularFileOrNullSync } from './atomic-write.js';
import { EXIT_REFUSED } from './exit-codes.js';
import { isSessionId, pensmithSessionRecord } from './paths.js';

/**
 * The variables that each say Claude Code started this process: CLAUDECODE is
 * the documented one, CLAUDE_CODE_CHILD_SESSION is set for tool and hook
 * processes only.
 */
const STARTED_BY = ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION'] as const;

/**
 * The variables Claude Code sets for the commands it runs, that pensmith
 * reads: the ones insideClaudeCode() goes by, and the session's id. The test
 * harness removes exactly these (scripts/run-tests.mjs, tests/lib/cli-env.ts),
 * so that no test depends on the session it is run from; nothing else removes
 * them.
 */
export const HOST_ENV_VARS = [...STARTED_BY, 'CLAUDE_CODE_SESSION_ID'] as const;

/**
 * True when Claude Code started this process: a command its Bash tool runs
 * (for a subagent too), a hook, or a terminal it opened. Either variable of
 * STARTED_BY is enough.
 */
export function insideClaudeCode(): boolean {
  return STARTED_BY.some((k) => process.env[k] === '1');
}

/**
 * Whether a flag typed on the command line is the user's word: only in a
 * terminal. Inside Claude Code the session holds the command line, and what it
 * types is not theirs. `flag` is whether it was typed.
 */
export function typedByUser(flag: boolean): boolean {
  return flag && !insideClaudeCode();
}

/**
 * Whether a `--yolo` the user typed is in force. In a terminal the command
 * line is theirs, so it is the flag `typed` there. Inside Claude Code the
 * session composes the command line and a flag on it says nothing: it is what
 * pensmith's hook wrote in the session's record when the user typed
 * `/pensmith --yolo` (hooks/capture.ts), whatever this command line says. No
 * record that can be believed is no.
 */
export function yoloEstablished(typed: boolean = false): boolean {
  if (!insideClaudeCode()) return typed;
  const id = claudeSessionId();
  return id !== null && readSessionRecord(id)?.yolo === true;
}

/** What a command that carries `--yolo` inside Claude Code says when the session's record does not show the user typed it. */
export const YOLO_NOT_CONFIRMED = 'pensmith could not confirm that you typed --yolo; type `/pensmith --yolo` yourself';

/**
 * The id Claude Code gave the session that started this process, or null:
 * outside Claude Code, when it gave none, or when what it gave is not a
 * plain name (a file is named by it, so nothing else is taken).
 */
export function claudeSessionId(): string | null {
  const id = process.env['CLAUDE_CODE_SESSION_ID'];
  return insideClaudeCode() && isSessionId(id) ? id : null;
}

/**
 * What pensmith's hooks keep about one Claude Code session, in the file
 * pensmithSessionRecord() names. Only the hooks write it
 * (hooks/session-record.ts); the engine reads it here and never writes it.
 * A record of schema version 1 may hold keys this code does not know, and a
 * writer keeps them. A record of another version is not believed, so the
 * next write replaces it: a new key is added without raising the version.
 */
export interface SessionRecord {
  $schemaVersion: 1;
  /** The session's id, which is also the file's name. */
  session_id: string;
  /** The hooks keep this record: they are running in the session. */
  hooks: true;
  /**
   * Whether the plugin that started the session has a hook that records the
   * user's answers in the question dialog (hooks/capture.ts).
   */
  dialog_capture: boolean;
  /** Whether the user's last typed `/pensmith` of this session carried `--yolo`. */
  yolo: boolean;
  /** The dialogs with a question of pensmith's that the capture hook let through, latest last. */
  asked: AskedInDialog[];
  /** What the user answered in such a dialog, at most one answer to one decision. */
  answers: DialogAnswer[];
  [key: string]: unknown;
}

/** A dialog the capture hook saw before it was shown. */
export interface AskedInDialog {
  tool_use_id: string;
  ref: string;
  /** The question as it was issued, word for word, hashed (gates.ts, questionSha256). */
  question_sha256: string;
  /** The session's permission mode when the dialog was asked for. */
  mode: string;
}

/** What the capture hook saw the user answer. */
export interface DialogAnswer {
  tool_use_id: string;
  ref: string;
  question_sha256: string;
  /** The label the user chose, or the words they typed where the decision takes them. */
  answer: string;
  answered_at: string;
}

/** The entries of `value` that are objects with a string under each of `keys`; anything else is not one. */
function entries<T>(value: unknown, keys: ReadonlyArray<keyof T & string>): T[] {
  if (!Array.isArray(value)) return [];
  return value.filter((e): e is T => e !== null && typeof e === 'object' && keys.every((k) => typeof (e as Record<string, unknown>)[k] === 'string'));
}

/**
 * The record of the session `id`, or null when there is none that can be
 * believed: no file; a link, a pipe or a folder in its place (none is
 * followed or waited on); a file another user owns; text that is not a
 * record; a record of another session or of a version this one does not know.
 * Never throws.
 */
export function readSessionRecord(id: string): SessionRecord | null {
  let text: string | null;
  try {
    const file = pensmithSessionRecord(id);
    text = readRegularFileOrNullSync(file);
    // What another user wrote is not what this user typed or chose. Windows gives no user ids.
    if (text !== null && process.getuid !== undefined && lstatSync(file).uid !== process.getuid()) return null;
  } catch {
    // Not a session id, or no data folder to look in (Windows without LOCALAPPDATA).
    return null;
  }
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (record['$schemaVersion'] !== 1 || record['session_id'] !== id || record['hooks'] !== true) return null;
    return {
      ...record,
      $schemaVersion: 1,
      session_id: id,
      hooks: true,
      dialog_capture: record['dialog_capture'] === true,
      yolo: record['yolo'] === true,
      asked: entries<AskedInDialog>(record['asked'], ['tool_use_id', 'ref', 'question_sha256', 'mode']),
      answers: entries<DialogAnswer>(record['answers'], ['tool_use_id', 'ref', 'question_sha256', 'answer', 'answered_at']),
    };
  } catch {
    return null;
  }
}

/** Whether anything stands where the record of the session `id` is kept, readable as one or not. */
function somethingKept(id: string): boolean {
  try {
    lstatSync(pensmithSessionRecord(id));
    return true;
  } catch (e) {
    // Only "nothing there" says so; a file that cannot be looked at may well be a record. No data folder to look in throws with no code.
    const code = (e as NodeJS.ErrnoException).code;
    return code !== undefined && code !== 'ENOENT' && code !== 'ENOTDIR';
  }
}

/**
 * Whether a hook of this session records the user's answers in the question
 * dialog, which is what a gate goes by (gates.ts). Running hooks are not
 * enough, so a record alone does not say yes: with no hook that records an
 * answer, a gate held for the dialog could be answered by nobody. False with
 * the hooks turned off, in a bare session, and outside Claude Code.
 *
 * Something kept for the session that cannot be read as its record (too
 * large, damaged, of another version) says yes: what it held may be that
 * answers are recorded, and a question asked again costs less than an answer
 * taken on Claude's word.
 */
export function dialogCaptureRunning(): boolean {
  const id = claudeSessionId();
  if (id === null) return false;
  const record = readSessionRecord(id);
  return record === null ? somethingKept(id) : record.dialog_capture;
}

/** Why a step that would ask a model does not, inside Claude Code: the first sentence of each such refusal. */
const NO_MODEL_INSIDE = 'inside Claude Code pensmith does not call a model, with or without an API key.';

/**
 * What a step says inside Claude Code in place of calling a model: why it
 * stopped, what the user types, and the command Claude runs. `claudeDoes`
 * names the step as Claude's ("drafts this section").
 */
export function insideClaudeCodeRefusal(claudeDoes: string): string {
  return (
    `${NO_MODEL_INSIDE}\n` +
    `Type /pensmith and Claude ${claudeDoes} in your own session.\n` +
    '(For Claude: run `next --json` and follow the action it prints.)'
  );
}

/**
 * What verify's two advisory judges give for a row inside Claude Code, where
 * neither asks a model: the row is left UNCLEAR, and says why.
 */
export const NOT_JUDGED = 'not judged: no model is called inside Claude Code';

/** What Claude does in place of the terminal's loop (bare `pensmith`, `next`, `resume`), for the refusal. */
export const TAKES_NEXT_STEP = 'takes the next step';

/** Say `text` on stderr, exit 2, and give the result of a refused step: what each refuse function below ends with. */
function refused<M extends string>(text: string, mode: M): { ok: false; mode: M } {
  process.stderr.write(text);
  process.exitCode = EXIT_REFUSED;
  return { ok: false, mode };
}

/**
 * Refuse `command` (as it is typed: "pensmith write") inside Claude Code:
 * the refusal on stderr, and exit 2. A step calls this at the point it would
 * ask the model, before it changes any file.
 */
export function refuseInsideClaudeCode(command: string, claudeDoes: string): { ok: false; mode: 'inside-claude-code' } {
  return refused(`${command}: ${insideClaudeCodeRefusal(claudeDoes)}\n`, 'inside-claude-code');
}

/**
 * Refuse `command` (as it is typed: "pensmith plan") inside Claude Code for a
 * step a model does that the action stream does not hand out yet, so there is
 * no loop for Claude to follow to it: `what` names the step ("the repair of a
 * flagged citation") and `typeIt` is the command the user runs in a terminal
 * that Claude Code did not start. The refusal is on stderr, with exit 2; a step
 * calls this at the point it would ask the model, before it changes any file.
 */
export function refuseModelStepInTerminal(command: string, what: string, typeIt: string): { ok: false; mode: 'inside-claude-code' } {
  return refused(
    `${command}: ${NO_MODEL_INSIDE}\n` +
    `In this alpha ${what} is made in a terminal that Claude Code did not start. In that terminal, in this folder, run \`${typeIt}\`.\n` +
    '(For Claude: tell the user this. Do not run it yourself or look for another way.)\n',
    'inside-claude-code',
  );
}

/**
 * Refuse `command` (as it is typed: "pensmith ack") inside Claude Code because
 * what it records is the user's own decision, which nothing the session types
 * can stand for: `what` names the decision ("keeping a retracted source"), and
 * `typeIt` is the command the user runs in a terminal. The refusal is on
 * stderr, with exit 2; a step calls this before it reads or writes anything.
 */
export function refuseTerminalOnly(command: string, what: string, typeIt: string): { ok: false; mode: 'terminal-only' } {
  return refused(
    `${command}: ${what} is your own decision, so it is made in a terminal that Claude Code did not start. Nothing was recorded.\n` +
    `In that terminal, in this folder: ${typeIt}\n` +
    `(For Claude: do not run ${command.replace(/^pensmith /, '')} yourself or give a reason of your own; tell the user this command.)\n`,
    'terminal-only',
  );
}

// bin/lib/host.ts — whether Claude Code started this process.
//
// Inside Claude Code the user's own session does the writing, so pensmith
// calls no model there, with or without an API key. This file is the one place
// that reads Claude Code's variables to tell, and it words the refusal a step
// gives there in place of a model call.

import { existsSync } from 'node:fs';
import { EXIT_REFUSED } from './exit-codes.js';
import { pensmithSessionRecord } from './paths.js';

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
 * The id Claude Code gave the session that started this process, or null:
 * outside Claude Code, when it gave none, or when what it gave is not a
 * plain name (a file is named by it, so nothing else is taken).
 */
export function claudeSessionId(): string | null {
  const id = process.env['CLAUDE_CODE_SESSION_ID'];
  return insideClaudeCode() && id !== undefined && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id) ? id : null;
}

/**
 * Whether pensmith's hooks are running in this Claude Code session: the
 * session's start hook is to keep a record named by the session's id, which
 * only it writes. No hook writes that record yet, so inside Claude Code this
 * is false today. With no record (hooks turned off, a bare session, a plugin
 * from before the hooks kept one) nothing can vouch that an answer came from
 * the user's own dialog.
 */
export function hooksRunning(): boolean {
  const id = claudeSessionId();
  return id !== null && existsSync(pensmithSessionRecord(id));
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

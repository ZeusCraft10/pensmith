#!/usr/bin/env node
// hooks/guard.ts — the plugin's PreToolUse hook on Claude's file tools and on
// its Bash tool (bundled, readable, to plugin/dist/guard.mjs).
//
// Claude Code runs this before every Write, Edit, NotebookEdit, Read and Bash
// call, in every project where the plugin is enabled, with the tool call as
// JSON on stdin. hooks/guard-rules.ts holds what it decides and why.
//
// How it answers:
//   - a decision is one JSON line on stdout and exit 0;
//   - no decision is no output and exit 0, which is what nearly every call in
//     a project without a paper gets;
//   - exit 2 blocks the call, with one line on stderr for Claude. It is used
//     when the input cannot be read and may concern a paper or a worker
//     agent, and when the guard itself fails.
// hooks.json sets `onFailure: "block"` on the file tools' hooks, so any other
// exit code, a crash or a timeout blocks those calls too: a guard that failed
// open would stop guarding without anyone noticing. On the Bash hook it sets
// `continue`, and a Bash call that is read is answered with exit 0 whatever
// happens here: the guard only ever spares the user a prompt there, and must
// never stop their shell. When standard input cannot be read at all, the guard
// cannot tell which tool it was asked about, so it neither blocks (exit 2) nor
// passes (exit 0): it fails with exit 1, and hooks.json's `onFailure` settles
// each case, blocking a file tool's call and letting a Bash call go on.
//
// Nothing printed here repeats the path or any other text from the call.

import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { readRegularFileOrNullSync } from '../bin/lib/atomic-write.js';
import { WORK_BRIEF, findPaperRoot, paperActionsLog, paperDir } from '../bin/lib/paths.js';
import { decide, decideBash, guardPlace, isAbsoluteAsTyped, issuedStep, readGuardInput, resolveToolPath, strictest, type GuardInput, type GuardVerdict } from './guard-rules.js';

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  // No time limit of its own: a guard that judged half an input could let a
  // call through. Claude Code's timeout for the hook ends a read that hangs,
  // and that blocks the call.
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString('utf8');
}

/** Write `text` to `stream`, then exit with `code` once it has been flushed. */
function finish(code: number, stream?: NodeJS.WriteStream, text?: string): Promise<never> {
  return new Promise<never>(() => {
    if (stream === undefined || text === undefined) process.exit(code);
    stream.write(text, () => process.exit(code));
  });
}

const block = (why: string): Promise<never> => finish(2, process.stderr, `pensmith guard: ${why}\n`);

function answer(verdict: GuardVerdict): Promise<never> {
  if (verdict.decision === 'none') return finish(0);
  const frame = {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: verdict.decision,
      permissionDecisionReason: verdict.reason,
    },
  };
  return finish(0, process.stdout, `${JSON.stringify(frame)}\n`);
}

const UNREADABLE = 'this tool call could not be read, so it is blocked. pensmith\'s files change only through its own commands.';

/**
 * Whether the folder `file` lies in holds a brief: a regular file named
 * BRIEF.md. A link of that name is not one, wherever it leads. The engine
 * writes the brief into a work folder before it starts a worker, so this is
 * how the guard tells a folder the engine made from a path that looks like one.
 */
function holdsBrief(file: string): boolean {
  try {
    return lstatSync(path.join(path.dirname(file), WORK_BRIEF)).isFile();
  } catch {
    // No such folder, no such file, or one that cannot be looked at: no brief.
    return false;
  }
}

/**
 * Whether writing `file` writes that file and no other: nothing is there yet,
 * or a regular file with this one name. A second name (a hard link) would
 * carry the write into whatever else is called by it.
 */
function isOwnFile(file: string): boolean {
  try {
    const at = lstatSync(file);
    return at.isFile() && at.nlink === 1;
  } catch (err) {
    // Only "nothing there" passes: a path that cannot be looked at is not approved.
    return (err as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

/**
 * One path of a call, resolved, with what the rules cannot find out for
 * themselves. The rules decide which caller and tool each fact matters to.
 */
function judged(given: string): ReturnType<typeof resolveToolPath> & { brief: boolean; ownFile: boolean } {
  const resolved = resolveToolPath(given);
  // Both are looked for where the path really lands: an approval rests on the real path alone.
  return { ...resolved, brief: holdsBrief(resolved.target), ownFile: isOwnFile(resolved.target) };
}

// An ACTIONS.log is a few hundred lines of a few hundred bytes. One past this is not read.
const ACTIONS_LOG_MAX = 4 * 1024 * 1024;

/**
 * The step the paper's ACTIONS.log ends with, for a session standing in `cwd`:
 * the paper is the one the engine would work on from there. The engine finds it
 * from the folder as the system gives it, with every link resolved, so `cwd` is
 * resolved first: read as written, a link inside one paper's folder that leads
 * into another's would take the first one's log for a step the engine runs on
 * the second. (A folder that is itself under a linked one, as a temporary
 * folder is on macOS, resolves to the same paper.) Null when there is
 * no paper, or when its log is not a plain file of its own in a real .paper
 * folder, is too large, cannot be read, or does not end with a whole line that
 * issued a step.
 */
function lastIssuedStep(cwd: string | null): string | null {
  if (cwd === null || !isAbsoluteAsTyped(cwd, path.sep)) return null;
  try {
    const root = findPaperRoot(realpathSync.native(cwd));
    if (root === null) return null;
    const file = paperActionsLog(root);
    // Both looked at before the read: Windows has no flag that refuses a link.
    if (!lstatSync(paperDir(root)).isDirectory() || !lstatSync(file).isFile()) return null;
    const text = readRegularFileOrNullSync(file, { maxBytes: ACTIONS_LOG_MAX, oneName: true });
    // The engine ends every line it writes. A last line with no end is not one it finished.
    if (text === null || !text.endsWith('\n')) return null;
    return issuedStep(text.slice(text.lastIndexOf('\n', text.length - 2) + 1, -1));
  } catch {
    return null;
  }
}

/**
 * Whether the input's text names the Bash tool: all there is to go by when it
 * cannot be read as JSON. Inside a JSON string the quotes are escaped, so a
 * file's content cannot look like this.
 */
const mayBeBash = (raw: string): boolean => /"tool_name"\s*:\s*"Bash"/.test(raw);

/** The hook input `raw`, read as far as the guard needs it. Text that is not JSON is one more call that cannot be read. */
function readCall(raw: string): GuardInput {
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch {
    // Whether a worker agent sent it can then only be read off the text.
    if (mayBeBash(raw)) return { kind: 'skip' };
    return { kind: 'unreadable', caller: /"agent_type"\s*:\s*"pensmith:/.test(raw) ? 'pensmith' : 'other' };
  }
  return readGuardInput(input);
}

// Set once the call is known to be Bash's: such a call is never blocked, not even when the guard itself fails.
let bash = false;

async function main(): Promise<never> {
  let raw: string;
  try {
    raw = await readStdin();
  } catch {
    return finish(1, process.stderr, 'pensmith guard: the tool call could not be read from standard input.\n');
  }
  const call = readCall(raw);
  if (call.kind === 'skip') return finish(0);
  // A call that cannot be read is blocked when it may concern a paper or a worker agent, and left alone otherwise.
  const unreadable = (): Promise<never> => (call.caller === 'pensmith' || /\.paper/i.test(raw) ? block(UNREADABLE) : finish(0));
  if (call.kind === 'unreadable') return unreadable();
  if (call.kind === 'bash') {
    bash = true;
    return answer(decideBash(call, process.env['CLAUDE_PLUGIN_ROOT'], path.sep, () => lastIssuedStep(call.cwd)));
  }
  const place = guardPlace();
  const verdict = strictest(call.paths.map((p) => decide({ tool: call.tool, caller: call.caller, plan: call.plan, ...judged(p) }, place)));
  // Beside a path key that could not be read, a refusal of the path that could still stands. Nothing is approved:
  // the call gets what an unreadable one gets.
  return call.partial && verdict.decision !== 'deny' ? unreadable() : answer(verdict);
}

try {
  await main();
} catch (err) {
  if (bash) await finish(0);
  // The error's own message may hold the path, so only its code is given.
  const code = (err as { code?: unknown } | null)?.code;
  await block(`it failed while checking this tool call, so the call is blocked${typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? ` (${code})` : ''}.`);
}

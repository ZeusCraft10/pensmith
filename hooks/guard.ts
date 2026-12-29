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
// A Read by the main session, once read, is treated as a Bash call is: the
// guard only spares the user a prompt for the skill's reference files, and
// answers exit 0 whatever happens while it looks.
//
// Nothing printed here repeats the path or any other text from the call.

import { lstatSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRegularFileOrNullSync } from '../bin/lib/atomic-write.js';
import { WORK_BRIEF, paperActionsLog, paperDir, paperOfHookFolder, systemFoldsCase } from '../bin/lib/paths.js';
import { decide, decideBash, decideReferenceRead, guardPlace, isAbsoluteAsTyped, issuedStep, namesReferenceFolder, readGuardInput, REFERENCE_FOLDER, resolveFolder, resolveToolPath, strictest, type GuardInput, type GuardVerdict } from './guard-rules.js';
import { decidePreToolUse, finish, readStdin } from './hook-io.js';

const block = (why: string): Promise<never> => finish(2, process.stderr, `pensmith guard: ${why}\n`);

function answer(verdict: GuardVerdict): Promise<never> {
  if (verdict.decision === 'none') return finish(0);
  return decidePreToolUse(verdict.decision, verdict.reason);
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

/**
 * The reference folder of the plugin this hook runs from, as it really lands:
 * the built guard is <plugin>/dist/guard.mjs. The script's own place is used,
 * not CLAUDE_PLUGIN_ROOT: Claude Code starts the hook from that folder, so the
 * two name the same one, and where the variable is unset or names another, the
 * copy that is running is the one whose files this hook speaks for. Null when
 * the folder is missing or is reached through a link below the plugin's root.
 */
function referenceFolder(): string | null {
  const root = resolveFolder(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
  if (root === null) return null;
  const folder = path.join(root, ...REFERENCE_FOLDER);
  try {
    return lstatSync(folder).isDirectory() && resolveFolder(folder) === folder ? folder : null;
  } catch {
    return null;
  }
}

/** Whether what is at `file` is a regular file with one name. A missing one is not. */
function isSoleFile(file: string): boolean {
  try {
    const at = lstatSync(file);
    return at.isFile() && at.nlink === 1;
  } catch {
    return false;
  }
}

/** The answer for the main session's Read of `given`: only a path that names a reference folder is looked up at all. */
function mainRead(given: string, plan: boolean): GuardVerdict {
  const place = { sep: path.sep, foldsCase: systemFoldsCase() };
  if (!namesReferenceFolder(given, place)) return { decision: 'none', reason: '' };
  const { target } = resolveToolPath(given);
  return decideReferenceRead({ plan, typed: given, target, file: isSoleFile(target) }, { ...place, folder: referenceFolder() });
}

// An ACTIONS.log is a few hundred lines of a few hundred bytes. One past this is not read.
const ACTIONS_LOG_MAX = 4 * 1024 * 1024;

/**
 * The step the paper's ACTIONS.log ends with, for a session standing in `cwd`:
 * the paper is the one the engine would work on from there (paperOfHookFolder),
 * so a linked folder cannot borrow another paper's log for a step the engine
 * runs there. Null when there is no paper, or when its log is not a plain file of its own in a real .paper
 * folder, is too large, cannot be read, or does not end with a whole line that
 * issued a step.
 */
function lastIssuedStep(cwd: string | null): string | null {
  if (cwd === null || !isAbsoluteAsTyped(cwd, path.sep)) return null;
  try {
    const root = paperOfHookFolder(cwd);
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

// Set once the call is known to be Bash's or the main session's Read: such a call is never blocked, not even when
// the guard itself fails.
let neverBlocked = false;

async function main(): Promise<never> {
  let raw: string;
  try {
    raw = await readStdin();
  } catch {
    return finish(1, process.stderr, 'pensmith guard: the tool call could not be read from standard input.\n');
  }
  const call = readCall(raw);
  if (call.kind === 'skip') return finish(0);
  if (call.kind === 'main_read') {
    neverBlocked = true;
    return call.path === null ? finish(0) : answer(mainRead(call.path, call.plan));
  }
  // A call that cannot be read is blocked when it may concern a paper or a worker agent, and left alone otherwise.
  const unreadable = (): Promise<never> => (call.caller === 'pensmith' || /\.paper/i.test(raw) ? block(UNREADABLE) : finish(0));
  if (call.kind === 'unreadable') return unreadable();
  if (call.kind === 'bash') {
    neverBlocked = true;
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
  if (neverBlocked) await finish(0);
  // The error's own message may hold the path, so only its code is given.
  const code = (err as { code?: unknown } | null)?.code;
  await block(`it failed while checking this tool call, so the call is blocked${typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? ` (${code})` : ''}.`);
}

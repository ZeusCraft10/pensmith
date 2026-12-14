#!/usr/bin/env node
// hooks/guard.ts — the plugin's PreToolUse hook on Claude's file tools
// (bundled, readable, to plugin/dist/guard.mjs).
//
// Claude Code runs this before every Write, Edit, NotebookEdit and Read, in
// every project where the plugin is enabled, with the tool call as JSON on
// stdin. hooks/guard-rules.ts holds what it decides and why.
//
// How it answers:
//   - a decision is one JSON line on stdout and exit 0;
//   - no decision is no output and exit 0, which is what nearly every call in
//     a project without a paper gets;
//   - exit 2 blocks the call, with one line on stderr for Claude. It is used
//     when the input cannot be read and may concern a paper or a worker
//     agent, and when the guard itself fails.
// hooks.json sets `onFailure: "block"` on this hook, so any other exit code,
// a crash or a timeout blocks the call too: a guard that failed open would
// stop guarding without anyone noticing.
//
// Nothing printed here repeats the path or any other text from the call.

import { lstatSync } from 'node:fs';
import path from 'node:path';
import { WORK_BRIEF, pensmithSessionsDir } from '../bin/lib/paths.js';
import { decide, readGuardInput, resolveFolder, resolveToolPath, strictest, type GuardInput, type GuardVerdict } from './guard-rules.js';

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

/** Where pensmith's hooks keep their session records; null when the user's data folder cannot be named. */
function sessionsDir(): string | null {
  try {
    return pensmithSessionsDir();
  } catch {
    // Windows with LOCALAPPDATA unset: pensmith cannot find the folder either, so nothing is kept there.
    return null;
  }
}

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
 * One path of a call, resolved, with what the rules cannot find out for
 * themselves. The brief is looked for only where the rules read it
 * (`needsBrief`: a worker agent's write), and is false elsewhere.
 */
function judged(given: string, needsBrief: boolean): ReturnType<typeof resolveToolPath> & { brief: boolean } {
  const resolved = resolveToolPath(given);
  // The brief is looked for where the path really lands: an approval rests on the real path alone.
  return { ...resolved, brief: needsBrief && holdsBrief(resolved.target) };
}

/** The hook input `raw`, read as far as the guard needs it. Text that is not JSON is one more call that cannot be read. */
function readCall(raw: string): GuardInput {
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch {
    // Whether a worker agent sent it can then only be read off the text.
    return { kind: 'unreadable', pensmithAgent: /"agent_type"\s*:\s*"pensmith:/.test(raw) };
  }
  return readGuardInput(input);
}

async function main(): Promise<never> {
  const raw = await readStdin();
  const call = readCall(raw);
  if (call.kind === 'skip') return finish(0);
  // A call that cannot be read is blocked when it may concern a paper or a worker agent, and left alone otherwise.
  const unreadable = (): Promise<never> => (call.pensmithAgent || /\.paper/i.test(raw) ? block(UNREADABLE) : finish(0));
  if (call.kind === 'unreadable') return unreadable();
  const place = { sep: path.sep, sessionsDir: resolveFolder(sessionsDir()) };
  const verdict = strictest(call.paths.map((p) => decide({ tool: call.tool, pensmithAgent: call.pensmithAgent, ...judged(p, call.tool === 'write' && call.pensmithAgent) }, place)));
  // Beside a path key that could not be read, a refusal of the path that could still stands. Nothing is approved:
  // the call gets what an unreadable one gets.
  return call.partial && verdict.decision !== 'deny' ? unreadable() : answer(verdict);
}

try {
  await main();
} catch (err) {
  // The error's own message may hold the path, so only its code is given.
  const code = (err as { code?: unknown } | null)?.code;
  await block(`it failed while checking this tool call, so the call is blocked${typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? ` (${code})` : ''}.`);
}

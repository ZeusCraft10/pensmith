// hooks/guard-rules.ts — what the guard decides, and how it finds where a
// path really lands.
//
// The guard (hooks/guard.ts) runs before Claude's file tools. It answers one
// of three things for a tool call: allow (no permission prompt), deny, or
// nothing, which leaves the call to Claude Code's own permissions. It allows
// two writes only: a worker agent's output file, and the main session's intake
// answers file. Neither is allowed in plan mode, or for a path that is not
// absolute as it was typed.
//
//   - A worker agent (a caller whose agent type starts with `pensmith:`)
//     writes exactly one kind of file, the output file of an action's work
//     folder, and reads only that folder's brief and output. The write is
//     allowed only where the folder already holds its brief: the engine
//     writes that before it starts the worker, so a folder without one is
//     not a folder the engine made, whatever its path looks like. Everything
//     else, anywhere on disk, is denied: text inside a source may try to turn
//     the agent, and it must not be able to write a git hook or a shell
//     profile, or copy the user's other files into its answer.
//   - A write under a .paper folder by the main session or by any other agent
//     is denied, because a paper's files change only through pensmith's own
//     commands, which check what they take in. One file is the exception, the
//     intake answers file of a work folder, which intake could not go on
//     without. The main session's Write of it is allowed where it is the
//     paper's own work folder: it holds only what the user has just typed,
//     and `submit` checks it before anything is kept. No brief or other file
//     is in that folder, so this approval rests on the path's shape. Every
//     other write of an answers file (an edit, another agent's, a section's
//     folder) gets no answer, so the user's own permissions decide.
//   - Nobody writes pensmith's session records, where its hooks note what the
//     user typed and answered.
//   - A write outside every .paper folder by the main session gets no answer.
//
// A path is judged by where it really lands: links are resolved first. The
// session's working folder is never consulted, because it moves when Claude
// runs `cd`. The outermost folder named .paper decides, so a `work` folder
// nested inside a paper's own files is not a work folder. A refusal also goes
// by the path as it was written: a .paper folder that is a link, or a link
// inside one, leads out of the paper, and the name still says .paper. An
// approval never does: it rests on the real path alone.
//
// The guard covers Claude's file tools only. A shell command or another
// program can still write these files; what protects the paper then is that
// pensmith checks every text it takes in and computes every verdict itself.

import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { WORK_ANSWERS, WORK_BRIEF, isWorkOutputName, pensmithSessionsDir, workFolderFile } from '../bin/lib/paths.js';

/**
 * Who made a call: Claude Code's main session, one of pensmith's own agents, or
 * anyone else. `main` is said only of an input that names no agent at all;
 * whatever else is in the agent's place makes the caller `other`, which is
 * approved nothing.
 */
export type GuardCaller = 'main' | 'pensmith' | 'other';

/** The Write tool is a `write`; Edit, MultiEdit and NotebookEdit are an `edit`; Read is a `read`. */
export type GuardTool = 'write' | 'edit' | 'read';

/** One file-tool call, with its path already resolved (resolveToolPath). */
export interface GuardCall {
  tool: GuardTool;
  caller: GuardCaller;
  /** Claude Code is in plan mode, in which nothing is approved. */
  plan?: boolean;
  /** The path as the tool input holds it. */
  typed: string;
  /** The path as given, made absolute, with no link resolved. */
  given: string;
  /** The path as given, with every folder above its last component resolved. */
  entry: string;
  /** Where the path really lands, the last component resolved too. */
  target: string;
  /** The last component is a link. */
  link: boolean;
  /**
   * The folder the path really lands in holds a brief: a regular file named
   * BRIEF.md, not a link. The caller looks (hooks/guard.ts); the rules read
   * no file.
   */
  brief: boolean;
  /**
   * Where the path really lands there is nothing yet, or a regular file that
   * has no second name. The caller looks.
   */
  ownFile: boolean;
}

/** What the rules need to know about the machine. */
export interface GuardPlace {
  /** The separator the running system's paths use (`path.sep`). */
  sep: string;
  /** The real path of pensmith's session records folder; null when it has none. */
  sessionsDir: string | null;
  /** The system's file names ignore letter case (Windows and macOS as they ship), so .Paper is .paper. */
  foldsCase: boolean;
}

export interface GuardVerdict {
  /** `none` leaves the call to Claude Code's own permissions. */
  decision: 'allow' | 'deny' | 'none';
  /** A fixed sentence. It never repeats the path or anything else from the call. */
  reason: string;
}

// The reasons are read by Claude. They are fixed text: a path would carry a
// work-folder token, and words a model wrote, into the main session.
//
// `paper` also says whose change a hand edit is. Some of pensmith's stops ask
// for a change to a paper file by hand, and the skill's command would only
// print the same stop again, so a reason that sent Claude back to the skill
// and said no more would send it round in a circle, or on to a shell command.
const REASON = {
  output: 'pensmith: this is the worker agent\'s own output file.',
  answers: 'pensmith: this is the file the user\'s own intake answers are saved in.',
  agentWrite:
    'A pensmith worker agent writes only its own output file, at the path its brief names. Nothing else may be written.',
  agentRead: 'A pensmith worker agent reads only its brief and its own output file.',
  paper:
    'pensmith\'s files change only through its own commands. Do not edit files under .paper/ directly: use the pensmith skill, whose commands check what they write. ' +
    'Where pensmith itself asked for a change by hand, that change is the user\'s to make, in their own editor: pass pensmith\'s message on to the user, and do not make the change another way.',
  sessions: 'pensmith\'s session records are written only by its own hooks.',
} as const;

const NONE: GuardVerdict = { decision: 'none', reason: '' };
const allow = (reason: string): GuardVerdict => ({ decision: 'allow', reason });
const deny = (reason: string): GuardVerdict => ({ decision: 'deny', reason });

/** A path's folder and file names. Both separators split, so a Windows path is read the same on every system. */
const names = (p: string): string[] => p.split(/[\\/]+/).filter((s) => s !== '');

/**
 * Whether `name` could open a folder called .paper: in any letter case, and
 * with what Windows drops from a name when it opens it (trailing dots and
 * spaces, a stream suffix). Used to protect, so it errs towards yes.
 */
function opensPaperFolder(name: string): boolean {
  return name.toLowerCase().replace(/:.*$/, '').replace(/[. ]+$/, '') === '.paper';
}

/**
 * Where `p` stands in a paper: the names below the outermost .paper folder,
 * or null when no folder on the path is one. `name` is that folder's name as
 * the path spells it.
 */
function inPaper(p: string): { below: string[]; name: string } | null {
  const parts = names(p);
  const at = parts.findIndex(opensPaperFolder);
  if (at < 0) return null;
  return { below: parts.slice(at + 1), name: parts[at]! };
}

/**
 * The file and its folder's scope, when `p` is a file directly in an action's work folder:
 * `.paper/work/paper/<token>/<file>` or `.paper/work/sections/<section>/<token>/<file>`.
 * Null for every other path, a folder that only Windows would open as
 * .paper (a trailing dot, a stream name) among them. The folder's shape is
 * the engine's own account of it (bin/lib/paths.ts), which is also what
 * builds the folder.
 */
function workFile(p: string, place: GuardPlace): ReturnType<typeof workFolderFile> {
  // On POSIX a backslash is part of a name, not a separator.
  if (place.sep === '/' && p.includes('\\')) return null;
  const where = inPaper(p);
  return where === null || !/^\.paper$/i.test(where.name) ? null : workFolderFile(where.below);
}

/**
 * Whether `p` spells the paper's folder as this system takes it for one. An
 * approval needs this: where letter case tells two folders apart, .Paper is
 * not the folder pensmith made, and nothing in it is approved. A refusal
 * never asks: every letter case is protected on every system.
 */
function namesPaperFolder(p: string, place: GuardPlace): boolean {
  const name = inPaper(p)?.name;
  return name !== undefined && (place.foldsCase ? name.toLowerCase() : name) === '.paper';
}

/**
 * Whether `p` is absolute as it was written, for the system whose separator
 * is `sep`. On Windows that takes a drive letter or a share: a path that
 * only starts at a separator lands on whichever drive is current.
 */
export function isAbsoluteAsTyped(p: string, sep: string): boolean {
  return sep === '\\' ? /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/])/.test(p) : p.startsWith('/');
}

/** Whether `p` is `dir` or anything in it. Letter case is ignored, as Windows and macOS ignore it. */
function isUnder(p: string, dir: string | null): boolean {
  if (dir === null) return false;
  const inner = names(p).map((s) => s.toLowerCase());
  const outer = names(dir).map((s) => s.toLowerCase());
  return outer.length > 0 && outer.length <= inner.length && outer.every((s, i) => s === inner[i]);
}

/** `verdict` with its approval taken back when `may` says none is to be given. A refusal stands. */
function withheld(verdict: GuardVerdict, may: boolean): GuardVerdict {
  return may || verdict.decision !== 'allow' ? verdict : NONE;
}

/**
 * The guard's answer for one file-tool call. No call is approved in plan
 * mode, or by a path that is not absolute as it was typed: the approval could
 * not say which file it was for.
 */
export function decide(call: GuardCall, place: GuardPlace): GuardVerdict {
  return withheld(judge(call, place), call.plan !== true && isAbsoluteAsTyped(call.typed, place.sep));
}

/** What the call gets by its path and its caller. */
function judge(call: GuardCall, place: GuardPlace): GuardVerdict {
  if (call.tool === 'read') {
    // Only a worker agent's reads are confined.
    if (call.caller !== 'pensmith') return NONE;
    const file = workFile(call.target, place)?.file;
    return file !== undefined && (file === WORK_BRIEF || isWorkOutputName(file)) ? NONE : deny(REASON.agentRead);
  }
  if (isUnder(call.target, place.sessionsDir) || isUnder(call.entry, place.sessionsDir)) return deny(REASON.sessions);
  // A link is neither the worker's output file nor the answers file, wherever it leads.
  const work = call.link ? null : workFile(call.target, place);
  if (call.caller === 'pensmith') {
    // The shape of the path is not enough: without the engine's brief beside it, this is a folder anyone could name.
    const own = work !== null && isWorkOutputName(work.file) && call.brief && namesPaperFolder(call.target, place);
    return own ? allow(REASON.output) : deny(REASON.agentWrite);
  }
  // Under a paper by where it lands, by where its name stands, or by how it
  // was written. `work` is read off the real path only, so the last of the
  // three can refuse a write and cannot spare one.
  if ([call.target, call.entry, call.given].every((p) => inPaper(p) === null)) return NONE;
  if (work?.file !== WORK_ANSWERS) return deny(REASON.paper);
  // The engine asks the user from a work folder of the paper as a whole only, so no section's is approved.
  const approved = call.caller === 'main' && call.tool === 'write' && call.ownFile && work.sectionFolder === null && namesPaperFolder(call.target, place);
  return approved ? allow(REASON.answers) : NONE;
}

/** The strictest of several answers: a denial wins, then no answer, then an allow. */
export function strictest(verdicts: GuardVerdict[]): GuardVerdict {
  return (
    verdicts.find((v) => v.decision === 'deny') ??
    verdicts.find((v) => v.decision === 'none') ??
    verdicts[0] ??
    NONE
  );
}

// A chain of links longer than this is taken for a loop.
const MAX_LINK_HOPS = 40;

/**
 * Where `p` really lands. The deepest part of it that exists is resolved
 * through every link, and the names below that are kept as given: a file
 * about to be created has no real path of its own yet. A link that leads to
 * nothing is followed to where it points.
 */
function realTarget(p: string, hops = { left: MAX_LINK_HOPS }): string {
  try {
    return realpathSync.native(p);
  } catch {
    // Missing, a link to nothing, or a loop of links: resolved from the parent below.
  }
  const parent = path.dirname(p);
  if (parent === p) return p;
  const here = path.join(realTarget(parent, hops), path.basename(p));
  const to = linkTarget(here);
  if (to === null || hops.left-- <= 0) return here;
  return realTarget(path.resolve(path.dirname(here), to), hops);
}

/** What the link at `p` points to; null when `p` is missing or is not a link. */
function linkTarget(p: string): string | null {
  try {
    return lstatSync(p).isSymbolicLink() ? readlinkSync(p) : null;
  } catch {
    return null;
  }
}

/**
 * Resolve the path a file tool was given. Claude Code hands a hook an
 * absolute path with `..` already folded but with no link resolved. A
 * relative path is resolved as the tool itself would resolve it, from this
 * process's working folder.
 */
export function resolveToolPath(given: string): Pick<GuardCall, 'typed' | 'given' | 'entry' | 'target' | 'link'> {
  const abs = path.resolve(given);
  const parent = path.dirname(abs);
  const entry = parent === abs ? abs : path.join(realTarget(parent), path.basename(abs));
  return { typed: given, given: abs, entry, target: realTarget(abs), link: linkTarget(entry) !== null };
}

/** The real path of the folder `dir`, for comparing with a resolved tool path; null stays null. */
export function resolveFolder(dir: string | null): string | null {
  return dir === null ? null : realTarget(path.resolve(dir));
}

/**
 * What the rules need to know about this machine, as the guard is told it:
 * the engine asks the guard's own rules whether a worker may write
 * (bin/lib/actions/store.ts), so both build it here.
 */
export function guardPlace(): GuardPlace {
  let sessions: string | null;
  try {
    sessions = pensmithSessionsDir();
  } catch {
    // Windows with LOCALAPPDATA unset: pensmith cannot find the folder either, so nothing is kept there.
    sessions = null;
  }
  return { sep: path.sep, sessionsDir: resolveFolder(sessions), foldsCase: process.platform === 'win32' || process.platform === 'darwin' };
}

/** One hook input, read as far as the guard needs it. */
export type GuardInput =
  /** Not a call the guard decides: another event, another tool, or a read by anyone but a worker agent. */
  | { kind: 'skip' }
  /** Input that is no hook input the guard can read, or a call the guard decides whose path it could not find. */
  | { kind: 'unreadable'; caller: GuardCaller }
  /**
   * A call the guard decides, with every path it could read. `partial` says
   * another path key was there and could not be read: the paths are judged
   * all the same, and the call is treated as an unreadable one besides.
   */
  | { kind: 'call'; tool: GuardTool; caller: GuardCaller; plan: boolean; paths: string[]; partial: boolean };

/** Claude Code names an agent in `agent_type`, and a subagent in `agent_id` too; the main session has neither key. */
function callerOf(input: Record<string, unknown>): GuardCaller {
  const agent = input['agent_type'];
  if (typeof agent === 'string' && agent.startsWith('pensmith:')) return 'pensmith';
  return 'agent_type' in input || 'agent_id' in input ? 'other' : 'main';
}

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/**
 * Read the JSON Claude Code gives a PreToolUse hook. Only the keys the guard
 * needs are looked at; newer versions and the terminal UI add others.
 */
export function readGuardInput(input: unknown): GuardInput {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return { kind: 'unreadable', caller: 'other' };
  const o = input as Record<string, unknown>;
  const caller = callerOf(o);
  const event = o['hook_event_name'];
  const toolName = o['tool_name'];
  if (typeof event !== 'string') return { kind: 'unreadable', caller };
  if (event !== 'PreToolUse') return { kind: 'skip' };
  if (typeof toolName !== 'string') return { kind: 'unreadable', caller };
  const read = toolName === 'Read';
  if (!read && !WRITE_TOOLS.has(toolName)) return { kind: 'skip' };
  if (read && caller !== 'pensmith') return { kind: 'skip' };
  const args = o['tool_input'];
  const given = args !== null && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  // Write and Edit name their file in file_path, NotebookEdit in notebook_path.
  // Whichever is there is judged, and both when both are. A key that holds
  // no path must not hide the other one: a path that can be read is judged.
  const keys = [given['file_path'], given['notebook_path']].filter((p) => p !== undefined);
  const paths = keys.filter((p): p is string => typeof p === 'string' && p !== '');
  if (paths.length === 0) return { kind: 'unreadable', caller };
  // A Write is Claude Code's Write with its one path key: with a notebook's key beside it, it is judged as an edit, which approves less.
  const tool = read ? 'read' : toolName === 'Write' && given['notebook_path'] === undefined ? 'write' : 'edit';
  return { kind: 'call', tool, caller, plan: o['permission_mode'] === 'plan', paths, partial: paths.length < keys.length };
}

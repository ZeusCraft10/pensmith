// hooks/guard-rules.ts — what the guard decides, and how it finds where a
// path really lands.
//
// The guard (hooks/guard.ts) runs before Claude's file tools and before its
// Bash tool. It answers one of three things for a tool call: allow (no
// permission prompt), deny, or nothing, which leaves the call to Claude Code's
// own permissions. It allows four things only: a worker agent's output file,
// the main session's intake answers file, the loop's own engine commands, and
// the main session's Read of one of the skill's reference files. Nothing is
// allowed in plan mode.
//
// A reference file is the plugin's own text, in skills/pensmith/reference/ of
// the plugin the guard itself runs from. It is outside the project, so Claude
// Code would ask the user before every Read of one (and a session with no one
// to ask would deny it). Only a regular file with one name that really lies
// directly in that folder is approved, so a link or a second name there cannot
// carry the approval to another file. A Read by the main session is never
// refused or blocked, whatever goes wrong while it is judged.
//
// A Bash command is never refused. It is allowed only where the whole string
// is the engine command, as the skill spells it, followed by one of these:
// `next --json`, `submit <an action id>`, `gate answer <a reference>` with no
// option, `status`, or the step the engine just issued (the last line of the
// paper's ACTIONS.log). The string is compared as it stands, with no reading
// of shell syntax: anything added to it, joined to it or spelled otherwise is
// left to the user. It is the main session's loop, so a subagent's command is
// left to the user too.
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
// The guard keeps Claude's file tools off these files and no more. A shell
// command or another program can still write them; what protects the paper
// then is that pensmith checks every text it takes in and computes every
// verdict itself. ACTIONS.log is such a file, so its line is read as data: it
// can name only a step of a shape the engine issues.

import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { RunVerb } from '../bin/lib/actions/resolve.js';
import { WORK_ANSWERS, WORK_BRIEF, isWorkOutputName, parseActionId, pensmithSessionsDir, spellsPaperFolder, systemFoldsCase, workFolderFile } from '../bin/lib/paths.js';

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
  loop: 'pensmith: this is one of the engine\'s own commands of the loop.',
  step: 'pensmith: this is the step the engine just issued.',
  reference: 'pensmith: this is one of the skill\'s own reference files.',
} as const;

export const NONE: GuardVerdict = { decision: 'none', reason: '' };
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
  return name !== undefined && spellsPaperFolder(name, place.foldsCase);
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

/** Nothing is approved in plan mode. */
const mayApprove = (plan: boolean | undefined): boolean => plan !== true;

/** Nor, of a file, for a path that is not absolute as it was typed: it could not say which file it was for. */
const mayApprovePath = (plan: boolean | undefined, typed: string, sep: string): boolean => mayApprove(plan) && isAbsoluteAsTyped(typed, sep);

/**
 * The guard's answer for one file-tool call. A refusal stands as judge() gives
 * it. An approval is taken back in plan mode, for a path that is not absolute
 * as it was typed (it could not say which file it was for), and where the
 * paper's folder is not spelled as this system takes it for one.
 */
export function decide(call: GuardCall, place: GuardPlace): GuardVerdict {
  const verdict = judge(call, place);
  if (verdict.decision !== 'allow') return verdict;
  return mayApprovePath(call.plan, call.typed, place.sep) && namesPaperFolder(call.target, place) ? verdict : NONE;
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
  const approved = call.caller === 'main' && call.tool === 'write' && call.ownFile && work.sectionFolder === null;
  return approved ? allow(REASON.answers) : NONE;
}

/** The folder of the skill's reference files, below the plugin's root. */
export const REFERENCE_FOLDER = ['skills', 'pensmith', 'reference'] as const;

/** What the rules need to know about the machine to judge a Read of a reference file. */
export interface ReferencePlace {
  sep: string;
  foldsCase: boolean;
  /**
   * The reference folder of the plugin the guard runs from, as it really
   * lands; null when there is none, or a link leads to it from inside the plugin.
   */
  folder: string | null;
}

/** A Read by the main session, as far as the reference folder is concerned. */
export interface ReferenceRead {
  plan: boolean;
  /** The path as the tool input holds it. */
  typed: string;
  /** Where the path really lands. */
  target: string;
  /** What is there is a regular file with one name. The caller looks. */
  file: boolean;
}

/**
 * A path's names as the system reads them: on POSIX a backslash is part of a
 * name, on Windows both separators split. Folded where letter case tells
 * nothing apart.
 */
function namesFor(p: string, place: Pick<ReferencePlace, 'sep' | 'foldsCase'>): string[] {
  const parts = p.split(place.sep === '\\' ? /[\\/]+/ : /\/+/).filter((s) => s !== '');
  return place.foldsCase ? parts.map((s) => s.toLowerCase()) : parts;
}

/**
 * Whether `typed` names a file in some reference folder of the skill, by its
 * words alone. Asked before anything is looked up on disk, so that every other
 * Read of the main session costs no look at its path and cannot fail on it.
 */
export function namesReferenceFolder(typed: string, place: Pick<ReferencePlace, 'sep' | 'foldsCase'>): boolean {
  // No name holds a '/', so the joined texts are equal only where the names are.
  return namesFor(typed, place).slice(-1 - REFERENCE_FOLDER.length, -1).join('/') === REFERENCE_FOLDER.join('/');
}

/**
 * The guard's answer for a Read by the main session: an approval or nothing,
 * never a refusal. Approved is a path absolute as typed, with no step back in
 * it (a step back past a link lands elsewhere than the words say), that
 * really is a file directly in the plugin's own reference folder.
 */
export function decideReferenceRead(read: ReferenceRead, place: ReferencePlace): GuardVerdict {
  if (!mayApprovePath(read.plan, read.typed, place.sep) || place.folder === null || !read.file) return NONE;
  if (namesFor(read.typed, place).some((s) => s === '.' || s === '..')) return NONE;
  const inside = namesFor(read.target, place).slice(0, -1).join('/') === namesFor(place.folder, place).join('/');
  return inside ? allow(REASON.reference) : NONE;
}

/**
 * The openings of the engine command for the plugin installed at `root`, as the
 * skill spells it, up to its first word. None for a folder whose command is
 * not approved: one that is not absolute, or that holds a character a shell
 * reads inside the double quotes the command puts it in (on Windows a single
 * backslash separates folders, and only a doubled one is read). Where a
 * backslash separates folders there are two: the folder as the hook's
 * environment gives it, and with forward slashes, which is how the install
 * path is put into the skill's text (scripts/skill-command.mjs).
 */
function engineCommandStarts(root: string | undefined, sep: string): string[] {
  if (root === undefined || !isAbsoluteAsTyped(root, sep)) return [];
  if (/["$`\p{Cc}]/u.test(root) || root.includes(sep === '/' ? '\\' : '\\\\')) return [];
  const spelled = sep === '\\' ? [root, root.replaceAll('\\', '/')] : [root];
  return spelled.map((folder) => `node "${folder}/dist/pensmith.mjs" `);
}

// The forms the engine gives a gate's reference (bin/lib/gates.ts) and a
// section's number. Both open with no dash, so neither can be read as a flag.
const GATE_REF = /^[a-z]+(?:-[a-z]+)*(?:-\d{1,2})?-[0-9a-f]{12}$/;
const SECTION_NUMBER = /^[1-9]\d?$/;
// Far longer than any id the engine makes, and short of one that takes long to judge.
const ACTION_ID_MAX = 200;
const isActionId = (s: string): boolean => s.length <= ACTION_ID_MAX && parseActionId(s) !== null;

const noArgs = (args: string[]): boolean => args.length === 0;

/**
 * The arguments the engine gives each verb of a `run` action
 * (bin/lib/actions/resolve.ts). A line that names any other verb or shape is
 * not one the engine wrote, and approves nothing.
 */
const RUN_SHAPES: Readonly<Record<RunVerb, (args: string[]) => boolean>> = {
  verify: (a) => a.length === 1 && SECTION_NUMBER.test(a[0]!),
  compile: noArgs,
  done: noArgs,
  outline: noArgs,
  research: noArgs,
  submit: (a) => a.length === 1 && isActionId(a[0]!),
  gate: (a) => a.length === 2 && a[0] === 'answer' && GATE_REF.test(a[1]!),
};

/**
 * The engine step a line of ACTIONS.log (bin/lib/actions/trace.ts) says was
 * handed to this loop, as the words after the engine command: an `issued` line
 * of a `run` action, in the shape the engine gives one, written inside Claude
 * Code. Null for anything else.
 */
export function issuedStep(line: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object') return null;
  const { event, tier, type, verb, args } = parsed as Record<string, unknown>;
  if (event !== 'issued' || tier !== 1 || type !== 'run') return null;
  if (typeof verb !== 'string' || !Object.hasOwn(RUN_SHAPES, verb)) return null;
  if (!Array.isArray(args) || !args.every((a): a is string => typeof a === 'string')) return null;
  return RUN_SHAPES[verb as RunVerb](args) ? [verb, ...args].join(' ') : null;
}

/** Whether `words`, after the engine command, is a command of the loop that is approved whatever the paper's log says. */
function isLoopCommand(words: string): boolean {
  if (words === 'next --json' || words === 'status') return true;
  // Split at single spaces, so an extra space is a word of its own and fits no shape.
  const [verb, ...args] = words.split(' ');
  return (verb === 'submit' || verb === 'gate') && RUN_SHAPES[verb](args);
}

/**
 * The guard's answer for one Bash call: an approval or nothing, never a
 * refusal. `pluginRoot` is where the hook's own environment says the plugin is
 * installed, and `justIssued` the step the paper's log ends with, asked for
 * only when the command is the engine's and is none of the loop's fixed ones.
 */
export function decideBash(
  call: Extract<GuardInput, { kind: 'bash' }>,
  pluginRoot: string | undefined,
  sep: string,
  justIssued: () => string | null,
): GuardVerdict {
  if (call.caller !== 'main' || !mayApprove(call.plan) || call.command === null) return NONE;
  const command = call.command;
  const start = engineCommandStarts(pluginRoot, sep).find((opening) => command.startsWith(opening));
  if (start === undefined) return NONE;
  const words = command.slice(start.length);
  if (isLoopCommand(words)) return allow(REASON.loop);
  return justIssued() === words ? allow(REASON.step) : NONE;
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

/** Where `p` really lands, a relative one taken from this process's working folder. */
export function resolveTarget(p: string): string {
  return realTarget(path.resolve(p));
}

/** The real path of the folder `dir`, for comparing with a resolved tool path; null stays null. */
export function resolveFolder(dir: string | null): string | null {
  return dir === null ? null : resolveTarget(dir);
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
  return { sep: path.sep, sessionsDir: resolveFolder(sessions), foldsCase: systemFoldsCase() };
}

/** One hook input, read as far as the guard needs it. */
export type GuardInput =
  /**
   * Not a call the guard decides: another event, another tool, a read by an agent that is not pensmith's, or a
   * read by the main session whose input does not name one file.
   */
  | { kind: 'skip' }
  /** A Read by the main session whose input names one file and nothing else to judge. */
  | { kind: 'main_read'; plan: boolean; path: string }
  /**
   * A Bash call. `command` is null unless the tool's input asks for nothing
   * but running it; `cwd` is the session's working folder as the input gives it.
   */
  | { kind: 'bash'; caller: GuardCaller; plan: boolean; command: string | null; cwd: string | null }
  /** Input that is no hook input the guard can read, or a call the guard decides whose path it could not find. */
  | { kind: 'unreadable'; caller: GuardCaller }
  /**
   * A call the guard decides, with every path it could read. `partial` says
   * another path key was there and could not be read: the paths are judged
   * all the same, and the call is treated as an unreadable one besides.
   */
  | { kind: 'call'; tool: GuardTool; caller: GuardCaller; plan: boolean; paths: string[]; partial: boolean };

/** Claude Code names an agent in `agent_type`, and a subagent in `agent_id` too; the main session has neither key. */
export function callerOf(input: Record<string, unknown>): GuardCaller {
  const agent = input['agent_type'];
  if (typeof agent === 'string' && agent.startsWith('pensmith:')) return 'pensmith';
  return 'agent_type' in input || 'agent_id' in input ? 'other' : 'main';
}

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/**
 * The keys of the Bash tool's input an approved call may carry. A call that
 * would run in the background or outside the sandbox, or that has a key this
 * version does not know, asks for more than to run its command.
 */
const BASH_KEYS: Readonly<Record<string, (value: unknown) => boolean>> = {
  command: (v) => typeof v === 'string',
  description: (v) => typeof v === 'string',
  timeout: (v) => typeof v === 'number',
  run_in_background: (v) => v === false,
  dangerouslyDisableSandbox: (v) => v === false,
};

/** The command of a Bash tool's input that asks for nothing but running it; null otherwise. */
function plainCommand(input: unknown): string | null {
  if (input === null || typeof input !== 'object') return null;
  const plain = Object.entries(input).every(([key, v]) => Object.hasOwn(BASH_KEYS, key) && BASH_KEYS[key]!(v));
  const command = (input as Record<string, unknown>)['command'];
  return plain && typeof command === 'string' ? command : null;
}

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
  const plan = o['permission_mode'] === 'plan';
  // Before anything can count as unreadable: a Bash call is never blocked, whatever else is wrong with it.
  if (toolName === 'Bash') {
    if (event !== 'PreToolUse') return { kind: 'skip' };
    const cwd = o['cwd'];
    return { kind: 'bash', caller, plan, command: plainCommand(o['tool_input']), cwd: typeof cwd === 'string' ? cwd : null };
  }
  if (typeof event !== 'string') return { kind: 'unreadable', caller };
  if (event !== 'PreToolUse') return { kind: 'skip' };
  if (typeof toolName !== 'string') return { kind: 'unreadable', caller };
  const read = toolName === 'Read';
  if (!read && !WRITE_TOOLS.has(toolName)) return { kind: 'skip' };
  if (read && caller === 'other') return { kind: 'skip' };
  const args = o['tool_input'];
  const given = args !== null && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  // Before anything can count as unreadable: the main session's Read is never blocked.
  if (read && caller === 'main') {
    const file = given['file_path'];
    return typeof file === 'string' && file !== '' && given['notebook_path'] === undefined ? { kind: 'main_read', plan, path: file } : { kind: 'skip' };
  }
  // Write and Edit name their file in file_path, NotebookEdit in notebook_path.
  // Whichever is there is judged, and both when both are. A key that holds
  // no path must not hide the other one: a path that can be read is judged.
  const keys = [given['file_path'], given['notebook_path']].filter((p) => p !== undefined);
  const paths = keys.filter((p): p is string => typeof p === 'string' && p !== '');
  if (paths.length === 0) return { kind: 'unreadable', caller };
  // A Write is Claude Code's Write with its one path key: with a notebook's key beside it, it is judged as an edit, which approves less.
  const tool = read ? 'read' : toolName === 'Write' && given['notebook_path'] === undefined ? 'write' : 'edit';
  return { kind: 'call', tool, caller, plan, paths, partial: paths.length < keys.length };
}

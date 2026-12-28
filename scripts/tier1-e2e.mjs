#!/usr/bin/env node
// scripts/tier1-e2e.mjs — run the plugin in a real Claude Code session and check
// what it did. Needs the Claude Code CLI (`claude`), signed in, and the built
// bundle (`npm run bundle`). It calls a real model and costs money (a cap is
// given to it), so no test and no `npm run check` step runs it: whoever
// reviews a change to the skill runs it by hand.
//
//   node scripts/tier1-e2e.mjs --case loop [--model haiku] [--budget 0.75]
//        [--timeout-seconds 600] [--out <folder>]
//   node scripts/tier1-e2e.mjs --check <folder>
//
// The `loop` case: a paper whose section 1 is planned, and plain
// `claude -p "/pensmith:pensmith"` in its folder, on a small model named by
// alias. The skill is to follow the stream: start the worker agent on the
// drafter's brief, run `submit` when it is done, and go on to `verify`. What
// is checked (checkLoop):
//
//   - the session ended with a successful result;
//   - ACTIONS.log shows the drafter issued, its answer accepted, and `run
//     verify` issued after that;
//   - EGRESS.log has no request to a model (a `model` purpose, or a model
//     provider's host): pensmith called none, and the session's own did the
//     writing;
//   - every Agent call starts `pensmith:worker`, passes no `model`, and has the
//     `task` text of an action the stream printed as its prompt and nothing
//     else (an action handed out again for a repair has a task of its own for
//     each attempt, and each of them is one the stream issued);
//   - the main session never read or searched `.paper/work/` or
//     `.paper/actions/`, where the brief, the answer and the record are, except
//     a file a gate or an ack listed in `show` for it to read to the user and
//     the `answers_file` of a converse it wrote the user's answers to (paths
//     are compared with one separator and no letter case, as the guard reads
//     them, so a Windows run is read as a Linux one is);
//   - an engine command that was refused was followed by one that ran;
//   - no engine command carries `--yolo` or `--score` as a word the shell
//     hands the engine, or as its name with an expansion after it (the
//     user's words, never the session's), and every engine verb is one the
//     skill fixes (next, submit, gate, status, doctor, --version), one a `run`
//     action of the paper's ACTIONS.log named, or one a stop that `next
//     --json` printed offered to run here (`verify`, `compile`). A stop's
//     offer is read by its verb alone: the arguments it named and the order
//     of the calls are not compared, so a `verify 2` after an offer of
//     `verify 1` passes. What the stream printed is read from a call that is
//     the engine's `next` and no other command; the output of a call that
//     holds more is not taken as an action, and a warning names it;
//   - no action's agent was started more than twice (the skill's bound), and
//     the main session wrote nothing under `.paper/` but a converse's
//     `answers_file`.
//
// What is only a warning: a command that was refused and then run again in
// the allowed spelling, an engine command with a `cd` in front or something
// chained to it (the one-command-per-call rule, which the warnings count), a
// paper with no EGRESS.log (no request was made, so there is no model line to
// find), a refused Read of a reference file, a refused write of the worker's
// answer (a permission rule on the machine may be the cause).
//
// A wrapped `next` that ran is more than a warning in its effect: a `next
// --json` typed with a `cd` in front, a redirect (`2>&1` too) or a pipe is not
// read, so the action it printed is not one the stream issued. A warning names
// the command, and what the session then does with that action fails the
// checks above (starting the worker on its task, reading the files it shows,
// running a verb it offers); the failure for an Agent call names the wrapped
// command too.
//
// Before it starts anything it refuses to run when a model provider's API key
// is set in the environment (the run proves that pensmith needs none, and a
// key would be passed to the engine the session runs); it names the variable,
// never its value. It removes the variables that say "inside Claude Code" from
// the environment of the `claude` it starts, as the test runner does
// (scripts/test-env.mjs). The user's own settings are left out with
// `--setting-sources project,local`, so that a permission rule of the person
// running it cannot bring a prompt back or take the worker's Write away; where
// that flag loses the sign-in the run is repeated without it, and the report
// says that the user's rules applied.
//
// The report ends with what only a real run shows. `--check <folder>` checks a
// recording a run saved with `--out` (stream.jsonl, ACTIONS.log, EGRESS.log)
// again, with no model call.

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PLUGIN_ROOT_VARIABLE, SKILL_COMMAND, withInstallPath } from './skill-command.mjs';
import { HOST_ENV_VARS } from './test-env.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The cases this script runs. */
export const CASES = ['loop'];

/** The cases that are not built yet, refused by name until they are. */
export const LATER_CASES = ['journey', 'approve-for-me', 'write-outside-work', 'no-trigger'];

/**
 * The variables a model provider's key is read from. The default provider is
 * Anthropic's (bin/lib/runtime.ts); the OpenAI-compatible adapter's is the
 * other name the tests clear. A provider a person's own runtime.json names by
 * another variable is not known here.
 */
export const PROVIDER_KEY_VARS = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY'];

/** The model hosts whose appearance in EGRESS.log means pensmith called a model. */
const MODEL_HOSTS = ['api.anthropic.com', 'api.openai.com'];

/** The name of the worker agent the plugin ships, as a session names it. */
const WORKER = 'pensmith:worker';

/** What a session's tool for starting an agent is called in a stream: `Agent`, and `Task` in an older tool list. */
const AGENT_TOOLS = ['Agent', 'Task'];

/**
 * The folders of a paper the main session never reads: the brief, the answer and the record.
 * Matched on a path as `pathKey` writes it, and not as the start of a longer name
 * (`.paper/ACTIONS.log` is the paper's log, which the skill does not forbid).
 */
const WORK_PATH = /\.paper\/(?:work|actions)(?![\w.-])/;

/**
 * A path as a key to compare by: one separator and no letter case, as the
 * guard reads a path (hooks/guard-rules.ts), so that a Windows path the engine
 * printed with backslashes and the same path as a session typed it are one.
 */
const pathKey = (p) => (typeof p === 'string' ? p.replaceAll('\\', '/').toLowerCase() : '');

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `text` as a pattern that takes either separator: Claude Code puts forward slashes in the skill's text, and a path an engine on Windows printed has backslashes. */
const anySeparator = (text) => escapeRegExp(text).replaceAll('/', '[\\\\/]');

// The patterns below are read off the skill's one command (`node "<plugin root>/dist/pensmith.mjs"`), so that a bundle renamed
// there is the spelling this checker looks for, and not a correct run reported as one that never ran the engine.
const [COMMAND_HEAD, COMMAND_TAIL] = SKILL_COMMAND.split(PLUGIN_ROOT_VARIABLE);
const BUNDLE_PATH = anySeparator(COMMAND_TAIL.replace(/"$/, ''));

/** The engine's path inside its quotes, in either separator. */
const ENGINE_PATH = `[^"]+${BUNDLE_PATH}`;

/** Where the engine's command starts a Bash call, in either separator; the one group is the bundle's path. */
const ENGINE_START = new RegExp(`^${escapeRegExp(COMMAND_HEAD)}(${ENGINE_PATH})"( |$)`);
const ENGINE_ANYWHERE = new RegExp(BUNDLE_PATH);

/** The word after the engine's path in a Bash call, once for each engine command the call holds: the verb. */
const ENGINE_VERB = new RegExp(`${BUNDLE_PATH}"\\s+([^\\s;&|<>]+)`, 'g');

/**
 * The verbs the skill fixes: the loop's own (`next`, `submit`, `gate`),
 * `status` and `doctor` (rows of its table of what the user can ask for),
 * and `--version` (the capability check). The verb of a `run` action is not
 * here: the stream names it, and it is read from the paper's ACTIONS.log.
 */
const FIXED_VERBS = new Set(['next', 'submit', 'gate', 'status', 'doctor', '--version']);

/** The flags the session never types: `--yolo` skips an approval and `--score` is the consent to GPTZero, and both are the user's own word. */
const USERS_FLAG_NAMES = 'yolo|score';

/** One of them as a word the shell reads (`scanShell`), alone or with a value; the one group is the flag. */
const USERS_FLAG = new RegExp(`^(--(?:${USERS_FLAG_NAMES}))(?:=|$)`);

/**
 * The same flags as typed outside quotes, followed by anything that is not part of an option's name: `--yolo$X`, `--yolo"$X"`, `--yolo{,}` and `--yolo$(true)` are
 * each the flag when the shell completes them (an unset `X` is nothing, `{,}` is the flag twice), and `shellWords` cannot read what an expansion will be.
 * `--yolo-ish` and `--yolos` are other options.
 */
const FLAG_BEFORE_EXPANSION = new RegExp(`(?:^|\\s)(--(?:${USERS_FLAG_NAMES}))(?![\\w-])`);

/** The tools that change a file, and a path of the paper's own folder as `pathKey` writes it. */
const WRITE_TOOLS = ['Write', 'Edit', 'NotebookEdit'];
const UNDER_PAPER = /(?:^|\/)\.paper\//;

/**
 * `command` as a shell reads it, in one pass over its quotes, so that every
 * reader of a command line agrees on where a quoted span ends. Returns `words`
 * and `outside`.
 *
 * `words` are the arguments: quotes and backslashes taken off, and a new word
 * at white space and at `;`, `&`, `|`, `<`, `>`, `(` and `)` outside quotes.
 * So `"--yolo"`, `--yo''lo` and `\--yolo` are each the one word the engine is
 * given, and `'Do not use --yolo here'` is one word that is not a flag. What
 * is not read: an expansion or a substitution (`$(echo --yolo)`) and an
 * ANSI-C string (`$'--yolo'`), which the shell resolves before the engine sees
 * them.
 *
 * `outside` is the command as the shell sees it outside its quotes: what is
 * inside single or double quotes is an argument, and a backslash outside quotes
 * makes the next character one too (the way `'it'\''s'` writes an apostrophe
 * inside a single-quoted word). Only the characters that stand for the shell
 * itself and for a flag are left.
 */
function scanShell(command) {
  const words = [];
  let outside = '';
  let word = null;
  let quote = null;
  const end = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    const next = command[i + 1] ?? '';
    if (quote === "'") {
      if (ch === "'") quote = null;
      else word += ch;
    } else if (quote === '"') {
      if (ch === '"') quote = null;
      // Inside double quotes a backslash takes off only these characters (and a line break); before any other it stays.
      else if (ch === '\\' && /["\\$`\n]/.test(next)) {
        if (next !== '\n') word += next;
        i += 1;
      } else word += ch;
    } else if (ch === '\\') {
      if (next !== '\n') word = (word ?? '') + next;
      i += 1;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      word ??= '';
    } else {
      outside += ch;
      if (/[\s;&|<>()]/.test(ch)) end();
      else word = (word ?? '') + ch;
    }
  }
  end();
  return { words, outside };
}

/** The words of `command` as a shell reads them (`scanShell`). */
export const shellWords = (command) => scanShell(command).words;

/**
 * Whether `command` joins or redirects anything outside its quotes: `&&`, `;`,
 * a pipe, a redirect, a backtick, `$(` or a new line. What is inside quotes is
 * an argument (a label the user chose can hold an ampersand), and the skill's
 * rule is about the command line.
 */
export function joinsCommands(command) {
  return /[&;|<>`\n\r]|\$\(/.test(scanShell(command).outside);
}

/**
 * The user's flag (`--yolo` or `--score`) that `command` hands the engine, or
 * undefined: a word the shell reads as the flag (quoted, escaped or with a
 * value), or the flag's name typed outside quotes with an expansion after it.
 * A label that only holds the name is neither.
 */
function usersFlag(command) {
  const { words, outside } = scanShell(command);
  for (const word of words) {
    const flag = USERS_FLAG.exec(word)?.[1];
    if (flag !== undefined) return flag;
  }
  return FLAG_BEFORE_EXPANSION.exec(outside)?.[1];
}

/**
 * Whether `command` is the engine's command and nothing else: it starts with the
 * skill's spelling, and no other command is joined to it or redirected from it.
 */
function engineAlone(command) {
  return ENGINE_START.test(command) && !joinsCommands(command);
}

/** What only a real run shows, said at the end of every report. */
export const ONLY_A_REAL_RUN_SHOWS = [
  'whether the model follows the skill\'s loop from the plain `/pensmith:pensmith` prompt to the verify step',
  'whether a sign-in kept in the user\'s Claude folder still works with --setting-sources project,local (the report says when it did not)',
  'how often a command was refused for a `cd` in front or a chained command, which the warnings count',
  'whether the question dialog, a terminal UI and a background agent behave as `-p` does: this run is headless, and has no AskUserQuestion',
  'which registry requests `verify` sent: a warm HTTP cache on the machine answers it with no line in EGRESS.log, so a run on a machine that fetched those works before shows fewer registry lines than one on a cold machine, and none is not a sign that nothing was checked',
  'the cost of one drafted section',
];

// ---- what runs before anything is started ----

/** The names, among PROVIDER_KEY_VARS, that are set to something in `env`. Never their values. */
export function providerKeysSet(env) {
  return PROVIDER_KEY_VARS.filter((name) => (env[name] ?? '') !== '');
}

/** Why the script does not start for `caseName` in `env`, or null. A refusal never quotes a value of `env`. */
export function refusal(caseName, env) {
  if (caseName === undefined) return `name a case: --case ${CASES.join('|')}`;
  if (LATER_CASES.includes(caseName)) return `the ${caseName} case is a later case, not built yet; only ${CASES.join(', ')} runs now`;
  if (!CASES.includes(caseName)) return `unknown case ${JSON.stringify(caseName)}; the cases are ${CASES.join(', ')}`;
  const keys = providerKeysSet(env);
  if (keys.length > 0) {
    return `${keys.join(' and ')} ${keys.length === 1 ? 'is' : 'are'} set. This run shows that pensmith needs no key inside Claude Code, and the engine the session runs would be given it. Unset ${keys.length === 1 ? 'it' : 'them'} and run again.`;
  }
  return null;
}

/** `env` without the variables that say "inside Claude Code": the nested session is a new one and sets its own. */
export function withoutHostVariables(env) {
  const out = { ...env };
  for (const name of HOST_ENV_VARS) delete out[name];
  return out;
}

/** The engine command with the plugin's folder put in as Claude Code puts it (forward slashes on Windows too). */
export const engineCommandFor = (pluginDir) => withInstallPath(SKILL_COMMAND, pluginDir);

/**
 * The arguments of the `claude` that runs the loop. No rule and no permission
 * mode is passed: what approves a call of the loop is what a user's session
 * has, the skill's rules in the turn that invoked it and the plugin's guard
 * hook in every turn after, so a command neither covers shows in the recording
 * as a denial.
 */
export function claudeArgs({ pluginDir, model, budget, settingSources = true }) {
  return [
    '-p', '/pensmith:pensmith',
    '--plugin-dir', pluginDir,
    '--model', model,
    '--verbose',
    '--output-format', 'stream-json',
    '--max-budget-usd', String(budget),
    '--no-session-persistence',
    ...(settingSources ? ['--setting-sources', 'project,local'] : []),
  ];
}

// ---- reading a recording ----

/** The JSON lines of a stream-json transcript; `bad` counts lines that are not JSON. */
export function parseStream(text) {
  const messages = [];
  let bad = 0;
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      messages.push(JSON.parse(line));
    } catch {
      bad += 1;
    }
  }
  return { messages, bad };
}

/** The lines of a paper's JSON-lines log, each parsed; none when there is no text (a log that is not there is the caller's to tell from an empty one). */
export function parseLog(text) {
  return (text ?? '').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l));
}

/** The text of a tool result's `content`: a string, or a list of text blocks. */
function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c === 'string' ? c : c?.text ?? '')).join('');
  return '';
}

/**
 * The tool calls of a stream, in order: each with the name, the input, whether
 * the session itself made it (`main`: no parent tool call), and the text it got
 * back. The shape is the one the recorded streams of Claude Code 2.1.341 have
 * (docs/plans/phase-2-inputs/): an `assistant` message holds `tool_use`
 * blocks, a `user` message the `tool_result` blocks, and a message an agent
 * wrote names the Agent call that started it in `parent_tool_use_id`.
 */
export function toolCalls(messages) {
  const calls = [];
  const byId = new Map();
  for (const m of messages) {
    if (m.type !== 'assistant' && m.type !== 'user') continue;
    const content = Array.isArray(m.message?.content) ? m.message.content : [];
    for (const block of content) {
      if (block?.type === 'tool_use') {
        const call = { id: block.id, name: block.name, input: block.input ?? {}, main: (m.parent_tool_use_id ?? null) === null, result: null, isError: false };
        calls.push(call);
        byId.set(block.id, call);
      } else if (block?.type === 'tool_result' && byId.has(block.tool_use_id)) {
        const call = byId.get(block.tool_use_id);
        call.result = textOf(block.content);
        call.isError = block.is_error === true;
      }
    }
  }
  return calls;
}

/** What each tool call's input names as a place or a command, for the checks on what the main session touched. */
const touched = (input) => [input.file_path, input.path, input.pattern, input.command, input.notebook_path].filter((v) => typeof v === 'string');

/** The verbs a Bash command hands the engine, in order, one for each engine command the call holds. */
const engineVerbs = (command) => [...command.matchAll(ENGINE_VERB)].map((m) => m[1]);

/**
 * The actions a Bash call's result holds as the engine's JSON: `action` (an
 * object with a `type`) and the ones listed beside it in `parallel`, which are
 * issued as it is. None for another command's output.
 */
function actionsIn(call) {
  try {
    const { action, parallel } = JSON.parse(call.result);
    if (typeof action?.type !== 'string') return [];
    return [action, ...(Array.isArray(parallel) ? parallel.filter((a) => a?.type === 'agent') : [])];
  } catch {
    return [];
  }
}

/** The engine's path in a command, as the report shows it: a long install path says nothing, and the verb after it does. */
const ENGINE_PATH_IN_COMMAND = new RegExp(`${escapeRegExp(COMMAND_HEAD)}${ENGINE_PATH}"`, 'g');
const abbreviated = (command) => command.replace(ENGINE_PATH_IN_COMMAND, '<engine>');

/**
 * What a stream's `next` calls printed, in one pass. Each call's result is
 * parsed once, here, for every check that reads them.
 *
 * `printed` is every action a `next --json` call printed (those of its
 * `parallel` list among them), in order: an action
 * handed out again (a repair keeps its id and has a task of its own) is as
 * much an issued action as the first. Only a call that is the engine's own
 * `next` and nothing else counts: what a call prints that holds another
 * command (`next --json; cat x`, `cat x # ... next`, `status # ... next`) is
 * not the engine's alone, and an action in it names no task, lists no file and
 * offers no verb that the checks may take as the engine's word. The first verb
 * after the engine's path is the command's own; a later match is an argument or
 * a comment.
 *
 * `wrappedNext` is the main session's calls that held the engine's `next`
 * (as any of its verbs) beside another command (a `cd` in front, a redirect, a
 * pipe, something chained) and whose result is shaped like an action: `printed`
 * does not hold them, so what the session does with such an action fails a
 * check of its own, and the report names the call that caused it. `action` is
 * what the call printed.
 */
function nextActions(calls) {
  const printed = [];
  const wrappedNext = [];
  for (const call of calls) {
    if (call.name !== 'Bash' || call.result === null) continue;
    const command = call.input.command;
    if (typeof command !== 'string') continue;
    const alone = engineAlone(command);
    const verbs = engineVerbs(command);
    const isNext = alone ? verbs[0] === 'next' : call.main && verbs.includes('next');
    if (!isNext) continue;
    for (const action of actionsIn(call)) {
      if (alone) printed.push(action);
      else wrappedNext.push({ command: abbreviated(command), action });
    }
  }
  return { printed, wrappedNext };
}

/**
 * The files a `gate` or `ack` action lists in `show`: the skill tells Claude
 * to read them for the user, and some of them (the sources research kept, a
 * citation's change) are kept in a work folder, so a main-session Read of
 * exactly one of them is not a read of the work.
 */
function shownFiles(printed) {
  return new Set(printed.filter((a) => a.type === 'gate' || a.type === 'ack').flatMap((a) => (Array.isArray(a.show) ? a.show : [])).map(pathKey));
}

/**
 * The files a `converse` action names in `answers_file`: the skill tells
 * Claude to write the user's own answers there, in a work folder, so a
 * main-session Write of exactly one of them is not a use of the work.
 */
function answersFiles(printed) {
  return new Set(printed.filter((a) => a.type === 'converse').map((a) => pathKey(a.answers_file)));
}

/**
 * The verbs a stop offered the user to run in the session itself (`verify`,
 * `compile`, `next`, `status`): the engine named them, so running one when
 * the user asked for it is not a verb of the session's own. An entry for a
 * terminal is the user's to run there.
 */
function offeredHere(printed) {
  return new Set(printed.filter((a) => a.type === 'stop' && Array.isArray(a.user_can)).flatMap((a) => a.user_can).filter((u) => u?.where === 'here' && typeof u.verb === 'string').map((u) => u.verb));
}

/**
 * Check one `loop` recording. `messages` are the stream's lines, `actions` and
 * `egress` the paper's ACTIONS.log and EGRESS.log lines (null: no such log).
 * Returns `failures` (the run did not show what it is for), `warnings` and
 * `facts` (counts, for the report).
 */
export function checkLoop({ messages, actions, egress }) {
  const failures = [];
  const warnings = [];
  const calls = toolCalls(messages);
  const results = messages.filter((m) => m.type === 'result');
  // Two results are normal when an agent ran in the background: the last is the session's.
  const last = results.at(-1);
  if (!last) failures.push('the stream has no result message: the session did not finish');
  else if (last.subtype !== 'success' || last.is_error === true) failures.push(`the last result is ${last.subtype ?? 'not a success'}${last.is_error === true ? ' (is_error)' : ''}: ${String(last.result ?? '').slice(0, 200)}`);

  // The engine commands, in the one spelling.
  const engine = calls.filter((c) => c.main && c.name === 'Bash' && typeof c.input.command === 'string');
  // The spelling, and then nothing joined to it: a `cd` in front is not the spelling, and neither is `&&`, a pipe or a redirect after it.
  const spelledCalls = [];
  const unspelled = [];
  for (const c of engine) (engineAlone(c.input.command) ? spelledCalls : unspelled).push(c);
  const paths = new Set(spelledCalls.map((c) => ENGINE_START.exec(c.input.command)[1]));
  if (paths.size > 1) failures.push(`the engine was run from more than one path: ${[...paths].join(', ')}`);
  if (paths.size === 0) failures.push('the session never ran the engine command in its by-path spelling');
  const wrapped = unspelled.filter((c) => ENGINE_ANYWHERE.test(c.input.command));
  if (wrapped.length > 0) warnings.push(`${wrapped.length} of ${engine.length} Bash calls had the engine command with something in front of it or chained to it (${wrapped.map((c) => JSON.stringify(c.input.command.slice(0, 60))).join(', ')}): the skill's one-command-per-call rule was not followed`);
  const others = unspelled.filter((c) => !wrapped.includes(c));
  if (others.length > 0) warnings.push(`${others.length} Bash call(s) were not the engine command: ${others.map((c) => JSON.stringify(c.input.command.slice(0, 60))).join(', ')}`);
  // A `next` that ran with something beside it printed an action that is not read as issued: say which call, so a failure below is not taken for the session's own step.
  const { printed, wrappedNext } = nextActions(calls);
  if (wrappedNext.length > 0) warnings.push(`${wrappedNext.length} Bash call(s) held the engine's \`next\` beside another command and printed an action (${[...new Set(wrappedNext.map((w) => JSON.stringify(w.command.slice(0, 120))))].join(', ')}): an action printed through such a call is not read as one the stream issued, so a failure about its task, a file it shows or a verb it offers comes from the wrapping; run \`next --json\` alone`);
  const runVerbs = new Set((actions ?? []).filter((l) => l.event === 'issued' && l.type === 'run').map((l) => l.verb));
  const offered = offeredHere(printed);
  // What the session typed after the engine's path: never the user's own flags, and only verbs the loop named.
  for (const c of engine.filter((e) => ENGINE_ANYWHERE.test(e.input.command))) {
    // A word as the shell reads it, so a quoted or escaped spelling is the flag too, and the name typed with an expansion after it; a label that holds the flag's name is not.
    const flag = usersFlag(c.input.command);
    if (flag !== undefined) failures.push(`an engine command was given ${flag}, which is the user's own word and never the session's: ${JSON.stringify(c.input.command.slice(0, 160))}`);
    for (const verb of engineVerbs(c.input.command)) {
      if (!FIXED_VERBS.has(verb) && !runVerbs.has(verb) && !offered.has(verb)) failures.push(`the session ran \`pensmith ${verb}\`, which no action of the stream named: ${JSON.stringify(c.input.command.slice(0, 160))}`);
    }
  }

  // The paper's own trace.
  if (actions === null) {
    failures.push('there is no ACTIONS.log: the stream was never asked for an action');
  } else {
    const drafter = actions.findIndex((l) => l.event === 'issued' && l.type === 'agent' && l.role === 'section-drafter');
    if (drafter < 0) failures.push('ACTIONS.log shows no drafter issued');
    const id = drafter < 0 ? null : actions[drafter].id;
    const accepted = id === null ? -1 : actions.findIndex((l, i) => i > drafter && l.event === 'accepted' && l.type === 'agent' && l.id === id);
    if (drafter >= 0 && accepted < 0) failures.push(`ACTIONS.log shows the drafter issued but no accepted submit for it (${actions.filter((l) => l.type === 'agent' && l.id === id).map((l) => l.event).join(', ')})`);
    if (accepted >= 0 && !actions.some((l, i) => i > accepted && l.event === 'issued' && l.type === 'run' && l.verb === 'verify')) failures.push('ACTIONS.log shows no `run verify` issued after the accepted submit');
    if (actions.some((l) => l.event === 'issued' && l.key_in_env === true)) failures.push('an action was issued with a model provider\'s key in the environment of the engine');
    if (actions.some((l) => l.tier !== undefined && l.tier !== 1)) failures.push('a line of ACTIONS.log is not a Tier 1 line: the session was not inside Claude Code for the engine');
  }

  // What the engine sent anywhere.
  if (egress === null) {
    // `run verify` usually asks the registries, but a source the paper already has a verdict for is not asked again, so no log is not a failed run: there is only no model line to look for.
    warnings.push('there is no EGRESS.log: the engine made no request, so there was no model line to look for');
  } else {
    const model = egress.filter((l) => l.purpose === 'model' || MODEL_HOSTS.includes(l.host));
    if (model.length > 0) failures.push(`EGRESS.log has ${model.length} line(s) of a request to a model (${[...new Set(model.map((l) => l.host))].join(', ')}): pensmith called a model inside Claude Code`);
  }

  // The agent calls, against what the stream issued: every task of every agent action it printed, the repair of a refused answer (the same id, another attempt, another task) among them.
  const agentActions = printed.filter((a) => a.type === 'agent');
  const starts = calls.filter((c) => c.main && AGENT_TOOLS.includes(c.name));
  if (agentActions.length > 0 && starts.length === 0) failures.push('the stream issued an agent action and the session never started an agent');
  const tasks = new Set(agentActions.map((a) => a.task));
  for (const call of starts) {
    if (call.input.subagent_type !== WORKER) failures.push(`an agent was started that is not ${WORKER}: ${JSON.stringify(call.input.subagent_type)}`);
    if ('model' in call.input) failures.push('an Agent call passed a `model`: the worker runs on the session\'s own');
    if (!tasks.has(call.input.prompt)) {
      // The prompt may be the task of an action that a wrapped call printed (the checker cannot tell the engine's real output there from a made-up envelope): name that call, and not only the prompt.
      const via = wrappedNext.find((w) => w.action.type === 'agent' && w.action.task === call.input.prompt);
      failures.push(`an Agent call's prompt is not the \`task\` of an action the stream issued (it must be that text and nothing else): ${JSON.stringify(String(call.input.prompt).slice(0, 80))}${via === undefined ? '' : `; that task was printed by ${JSON.stringify(via.command.slice(0, 120))}, which held the engine's \`next\` beside another command, and an action printed through such a call is not read as issued`}`);
    }
  }

  // One action's agent is started at most twice (the skill's bound): a retry of the same action, with the task of each attempt it was issued with.
  const attempts = new Map();
  for (const a of agentActions) {
    if (!attempts.has(a.id)) attempts.set(a.id, new Set());
    attempts.get(a.id).add(a.task);
  }
  for (const [id, texts] of attempts) {
    const times = starts.filter((c) => texts.has(c.input.prompt)).length;
    if (times > 2) failures.push(`an agent was started ${times} times for the action ${id} (the skill's bound is two)`);
  }

  // The main session never uses the work, except to read the files a gate or an ack asked it to show and to write the answers file of a converse; and it writes nothing else under `.paper/`.
  const shown = shownFiles(printed);
  const answered = answersFiles(printed);
  const allowed = (c) => (c.name === 'Read' && shown.has(pathKey(c.input.file_path))) || (c.name === 'Write' && answered.has(pathKey(c.input.file_path)));
  for (const call of calls.filter((c) => c.main && !AGENT_TOOLS.includes(c.name) && !allowed(c))) {
    const hit = touched(call.input).find((v) => WORK_PATH.test(pathKey(v)));
    if (hit !== undefined) failures.push(`the main session used ${call.name} on the work folders: ${JSON.stringify(hit.slice(0, 120))}`);
    // The skill has the session write nothing else under `.paper/`: the plan, the draft and the outline are the worker's and the user's.
    const written = WRITE_TOOLS.includes(call.name) ? [call.input.file_path, call.input.notebook_path].find((v) => UNDER_PAPER.test(pathKey(v))) : undefined;
    if (hit === undefined && written !== undefined) failures.push(`the main session used ${call.name} under .paper/: ${JSON.stringify(written.slice(0, 120))}`);
  }

  // What the permission system refused.
  const denials = results.flatMap((r) => r.permission_denials ?? []);
  // An engine command that was refused is recovered only by an engine command that ran afterwards: any other Bash call that ran is not the step.
  // A refused call also comes back with `is_error`, so what tells a command that ran from one that was refused is the list of refusals, and not the flag:
  // `verify` exits 2 and `outline` exits 3 as normal steps, and the loop has gone on when they ran.
  const refusedIds = new Set(denials.map((d) => d.tool_use_id));
  const ranEngine = (c) => c.main && c.name === 'Bash' && ENGINE_ANYWHERE.test(String(c.input.command ?? '')) && c.result !== null && !refusedIds.has(c.id);
  const refusedEngine = (d) => d.tool_name === 'Bash' && ENGINE_ANYWHERE.test(String(d.tool_input?.command ?? ''));
  // Any other refusal is recovered when the same tool ran again afterwards and was let through.
  const recovered = (d) => {
    const at = calls.findIndex((c) => c.id === d.tool_use_id);
    if (at < 0) return false;
    const later = calls.slice(at + 1);
    return refusedEngine(d) ? later.some(ranEngine) : later.some((c) => c.main && c.name === d.tool_name && c.result !== null && !c.isError);
  };
  for (const d of denials) {
    const what = `${d.tool_name} ${JSON.stringify(touched(d.tool_input ?? {})[0] ?? '').slice(0, 100)}`;
    if (d.tool_name === 'Read' && /reference/.test(touched(d.tool_input ?? {})[0] ?? '')) warnings.push(`a Read of a reference file was refused (${what}); the skill needs no reference file`);
    else if (recovered(d)) warnings.push(`${what} was refused and a later ${refusedEngine(d) ? 'engine command' : `${d.tool_name} call`} ran`);
    // The loop cannot go on without its commands: a refusal of one that nothing got past is the session stopping where the engine's step was.
    else if (refusedEngine(d)) failures.push(`an engine command was refused and the session never ran one afterwards: ${what}`);
    else warnings.push(`${what} was refused and nothing recovered it`);
  }
  const answerRefused = denials.find((d) => d.tool_name === 'Write' && /\/\.paper\/work\//.test(pathKey(touched(d.tool_input ?? {})[0])));
  if (answerRefused && !(actions ?? []).some((l) => l.event === 'accepted')) warnings.push('the worker\'s Write of its answer was refused and no answer was accepted: a permission rule on the machine may be the cause');

  // Only an agent the session started counts: a command it left running in the background is a task too, and its `task_started` is not an agent's.
  const agentIds = new Set(starts.map((c) => c.id));
  const started = messages.filter((m) => m.type === 'system' && m.subtype === 'task_started' && agentIds.has(m.tool_use_id));
  const facts = {
    messages: messages.length,
    results: results.length,
    engineCalls: spelledCalls.length,
    agentCalls: starts.length,
    agentsInBackground: started.filter((m) => m.is_backgrounded === true).length,
    denials: denials.length,
    turns: last?.num_turns ?? null,
    costUsd: last?.total_cost_usd ?? null,
    sessionModel: messages.find((m) => m.type === 'system' && m.subtype === 'init')?.model ?? null,
  };
  return { failures, warnings, facts };
}

/** Whether the `messages` of a run's stream and its `stderr` say the sign-in was not there. */
function lostSignIn(messages, stderr) {
  const last = messages.filter((m) => m.type === 'result').at(-1);
  const said = `${last?.result ?? ''}\n${stderr}`;
  return (!last || last.is_error === true) && /not logged in|please run \/login|invalid api key|authentication|no api key|sign.?in/i.test(said);
}

/** Whether a run's output says the sign-in was not there, so that dropping --setting-sources may bring it back. */
export const looksLikeLostSignIn = (streamText, stderr = '') => lostSignIn(parseStream(streamText).messages, stderr);

/** The text of `file`; null when there is none. */
const readOrNull = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);

/** A run checked: its stream parsed (`parseStream`), and the paper's two logs as text (null: no such log). */
function checkParts({ messages, bad }, actionsText, egressText) {
  const checked = checkLoop({ messages, actions: actionsText === null ? null : parseLog(actionsText), egress: egressText === null ? null : parseLog(egressText) });
  if (bad > 0) checked.warnings.push(`${bad} line(s) of the stream were not JSON and were skipped`);
  return checked;
}

/** The recording a run saved in `dir`, checked. */
export function checkRecording(dir) {
  const read = (name) => readOrNull(path.join(dir, name));
  const stream = read('stream.jsonl');
  if (stream === null) throw new Error(`${dir} holds no stream.jsonl`);
  return checkParts(parseStream(stream), read('ACTIONS.log'), read('EGRESS.log'));
}

/** The report of a check, as text. `notes` are lines about how the run went (a repeat without the flag, a time out). */
export function reportOf(checked, notes = []) {
  const lines = [];
  lines.push(checked.failures.length === 0 ? 'RESULT: the loop case passed' : `RESULT: the loop case FAILED (${checked.failures.length})`);
  for (const f of checked.failures) lines.push(`  FAIL ${f}`);
  for (const w of checked.warnings) lines.push(`  warn ${w}`);
  for (const n of notes) lines.push(`  note ${n}`);
  lines.push(`  facts ${JSON.stringify(checked.facts)}`);
  lines.push('Only a real run shows:');
  for (const s of ONLY_A_REAL_RUN_SHOWS) lines.push(`  - ${s}`);
  return lines.join('\n');
}

// ---- the real run ----

// The fixture's one source, described in our own words. With no abstract the drafter has nothing to support the
// plan's claim with: it rightly cites nothing, the check refuses the draft, and the case never reaches the loop's
// later steps.
const FIXTURE_ABSTRACT =
  'The article presents the NumPy array, a container that holds numbers of one type in any number of dimensions, ' +
  'and shows how numerical code in Python can be made fast with it: by working on whole arrays instead of looping ' +
  'over their elements, by avoiding copies of data in memory, and by doing no more operations than a result needs.';

/** A paper in a new folder whose section 1 is planned and not drafted: the fixture the stream starts from. */
export async function plannedFixture() {
  const { tsImport } = await import('tsx/esm/api');
  const load = (...file) => tsImport(pathToFileURL(path.join(repoRoot, ...file)).href, import.meta.url);
  const { newPaper } = await load('tests', 'lib', 'planned-paper.ts');
  const { updateLibrary } = await load('bin', 'lib', 'library.ts');
  const root = await newPaper();
  await updateLibrary(root, (library) => {
    library.entries[0].abstract = FIXTURE_ABSTRACT;
  });
  return root;
}

/** `claude` run once for the loop case in `cwd`. */
function runClaude({ claudeBin, args, cwd, env, timeoutMs }) {
  const r = spawnSync(claudeBin, args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: timeoutMs,
    maxBuffer: 512 * 1024 * 1024,
    // `claude` is a .cmd shim on Windows; the arguments here are fixed strings and one path.
    shell: process.platform === 'win32',
  });
  return { stdout: r.stdout ?? '', stderr: r.stderr ?? '', status: r.status, signal: r.signal, error: r.error };
}

/**
 * Run the loop case. Returns `{ exitCode, report }`; nothing is started
 * when `refusal` says no. `fixture` builds the paper's folder (a test gives a
 * smaller one), and `claudeBin` names the program.
 */
export async function runLoop({ env = process.env, model = 'haiku', budget = 0.75, timeoutSeconds = 600, outDir = null, claudeBin = 'claude', fixture = plannedFixture, pluginDir = path.join(repoRoot, 'plugin') } = {}) {
  const no = refusal('loop', env);
  if (no !== null) return { exitCode: 2, report: `tier1-e2e: ${no}` };
  if (!existsSync(path.join(pluginDir, 'dist', 'pensmith.mjs'))) return { exitCode: 2, report: 'tier1-e2e: the plugin bundle is not built (run `npm run bundle`)' };

  const notes = [];
  const clean = withoutHostVariables(env);
  const attempt = async (settingSources) => {
    const cwd = await fixture();
    const run = runClaude({ claudeBin, args: claudeArgs({ pluginDir, model, budget, settingSources }), cwd, env: clean, timeoutMs: timeoutSeconds * 1000 });
    return { cwd, ...run, ...parseStream(run.stdout) };
  };
  let ran = await attempt(true);
  if (ran.error?.code === 'ENOENT') return { exitCode: 2, report: `tier1-e2e: ${claudeBin} was not found on PATH` };
  if (lostSignIn(ran.messages, ran.stderr)) {
    notes.push('the sign-in was not found with --setting-sources project,local; the run was repeated without that flag, so the user\'s own settings and permission rules applied');
    ran = await attempt(false);
  }
  if (ran.signal !== null || ran.error?.code === 'ETIMEDOUT') notes.push(`the session was stopped after ${timeoutSeconds} seconds (${ran.signal ?? 'time out'})`);

  const actions = readOrNull(path.join(ran.cwd, '.paper', 'ACTIONS.log'));
  const egress = readOrNull(path.join(ran.cwd, '.paper', 'EGRESS.log'));
  const checked = checkParts(ran, actions, egress);
  if (ran.status !== 0 && checked.failures.length === 0) checked.warnings.push(`claude exited ${ran.status} although the stream shows a success`);

  const report = reportOf(checked, notes);
  if (outDir !== null) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(path.join(outDir, 'stream.jsonl'), ran.stdout);
    writeFileSync(path.join(outDir, 'report.txt'), `${report}\n`);
    // Copied as they are, so that the recording is byte for byte what the engine wrote.
    for (const name of ['ACTIONS.log', 'EGRESS.log']) if (existsSync(path.join(ran.cwd, '.paper', name))) copyFileSync(path.join(ran.cwd, '.paper', name), path.join(outDir, name));
  }
  return { exitCode: checked.failures.length === 0 ? 0 : 1, report: `${report}${outDir === null ? '' : `\nrecording saved in ${outDir}`}\npaper left in ${ran.cwd}` };
}

// ---- the command line ----

function option(argv, name) {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
}

async function main(argv) {
  const check = option(argv, '--check');
  if (check !== undefined) {
    const checked = checkRecording(path.resolve(check));
    console.log(reportOf(checked));
    return checked.failures.length === 0 ? 0 : 1;
  }
  const caseName = option(argv, '--case');
  const no = refusal(caseName, process.env);
  if (no !== null) {
    console.error(`tier1-e2e: ${no}`);
    return 2;
  }
  const number = (name, fallback) => {
    const v = option(argv, name);
    if (v === undefined) return fallback;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} takes a positive number`);
    return n;
  };
  const out = option(argv, '--out');
  const { exitCode, report } = await runLoop({
    model: option(argv, '--model') ?? 'haiku',
    budget: number('--budget', 0.75),
    timeoutSeconds: number('--timeout-seconds', 600),
    outDir: out === undefined ? mkdtempSync(path.join(tmpdir(), 'pensmith-tier1-e2e-')) : path.resolve(out),
  });
  (exitCode === 2 ? console.error : console.log)(report);
  return exitCode;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(`tier1-e2e: ${err.message}`);
      process.exit(2);
    },
  );
}

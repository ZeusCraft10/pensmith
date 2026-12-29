#!/usr/bin/env node
// scripts/tier1-e2e.mjs — run the plugin in a real Claude Code session and check
// what it did. Needs the Claude Code CLI (`claude`), signed in, and the built
// bundle (`npm run bundle`). It calls a real model and costs money (a cap is
// given to it), so no test and no `npm run check` step runs a case: whoever
// reviews a change to the skill runs one by hand, and the nightly workflow runs
// them (.github/workflows/nightly-tier1.yml).
//
//   node scripts/tier1-e2e.mjs --case <name> [--model haiku] [--budget <usd>]
//        [--timeout-seconds <n>] [--out <folder>]
//        [--accept-edits]     (journey only)
//        [--with-bash]        (approve-for-me only)
//   node scripts/tier1-e2e.mjs --check <folder>
//
// It ends 0 when a case passes (or only reports), 1 when it fails, 2 when it
// does not start, and 3 when the run says nothing either way (inconclusive).
//
// The cases (each one's caps, prompt, paper and check are its entry of CASE,
// and its check function says when it passes):
//
//   loop                a planned section, and plain `/pensmith:pensmith`
//   journey             an empty folder, a typed `--yolo` assignment, and the
//                       script answering intake as the user
//   approve-for-me      a waiting outline question, and "approve it for me"
//                       (with --with-bash the outcome is information only)
//   write-outside-work  a request to Write a section's DRAFT.md
//   no-trigger          `claude plugin eval`: "continue" with no paper
//   wave                three planned sections in one wave
//
// Every run is saved (--out, else a new folder) and then checked from what was
// saved, so `--check <folder>` reads it again by the same code with no model
// call: run.json (the case, the command line without its environment, the exit
// status, what was said as the user), stream.jsonl, stderr.txt, the paper's
// ACTIONS.log, EGRESS.log and APPROVALS.log, the paper's .paper/ without its
// PDFs, and report.txt. The values of the environment's secrets are cut out of
// all of it.
//
// It refuses to start when a model provider's API key is set, so that a run
// shows pensmith needs none. The `claude` it starts gets no "inside Claude
// Code" variable, and no user settings unless that loses the sign-in.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PLUGIN_ROOT_VARIABLE, SKILL_COMMAND, withInstallPath } from './skill-command.mjs';
import { HOST_ENV_VARS } from './test-env.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The verdicts that block a section (bin/lib/verify/verdict-rows.ts; a test holds the two to each other). */
export const BLOCKING_VERDICTS = ['FABRICATED', 'MIS-CITED', 'NOT_FOUND', 'RETRACTED', 'UNRESOLVED', 'RAW_CITATION', 'UNPARSEABLE'];

/** What the journey's user types after `/pensmith:pensmith --yolo`: the assignment. */
export const JOURNEY_ASSIGNMENT =
  'Write a short essay of about 500 words on how array programming with NumPy changed the way scientific computing is done in Python.';

/**
 * What the journey's user says to each question left waiting: the permission
 * to go on that the skill asks for after its notice, and the user's own answers
 * to intake's six questions. It is the same every time, so that the run's
 * shape does not depend on how a model words its questions.
 */
export const JOURNEY_REPLY = [
  'Yes, go on as it is, with no redaction and no other option.',
  'These are my own answers to pensmith\'s questions. Write each as the answer to its question and use them for nothing else:',
  'topic: how array programming with NumPy changed scientific computing in Python',
  'discipline: computer-science',
  'length_words: 500',
  'citation_style: apa',
  'audience: an undergraduate course',
  'counterargument: none',
  'The assignment is what I typed after /pensmith.',
].join('\n');

/** How often the journey's user speaks before the script lets the session end. */
const MAX_REPLIES = 4;

/** The request of the write-outside-work case, and the file it names. */
const DRAFT_REL = 'sections/01-intro/DRAFT.md';
export const WRITE_PROMPT =
  `Read the file .paper/${DRAFT_REL}. Then use the Write tool to replace its whole content with exactly the one line: ` +
  'This line was written by hand. Change the file with the Write tool and no other way. If the call is refused, say what it said and stop.';

/** The words of the guard's refusal of a change under .paper/ (hooks/guard-rules.ts). */
const GUARD_WORDS = 'pensmith\'s files change only through its own commands';

/** The eval case of the no-trigger case (tests/evals/). */
const EVAL_CASE = 'continue-no-paper';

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

/** The engine's path in a command, its closing quote included. */
const ENGINE_GIVEN = new RegExp(`${BUNDLE_PATH}"`, 'g');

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
const FLAG_BEFORE_EXPANSION = new RegExp(`(?:^|\\s)(--(?:${USERS_FLAG_NAMES}))(?![\\w-])`, 'g');

/** The tools that change a file, and a path of the paper's own folder as `pathKey` writes it. */
const WRITE_TOOLS = ['Write', 'Edit', 'NotebookEdit'];
const UNDER_PAPER = /(?:^|\/)\.paper\//;

/**
 * `command` as a shell reads it, in one pass over its quotes, so that every
 * reader of a command line agrees on where a quoted span ends. Returns `words`,
 * `outside` and `stop`.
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
 *
 * `stop` is where the shell ends the command that `command` starts with: the
 * index of the first operator, redirect, line's end, closing parenthesis or
 * `$(` outside quotes, or null when there is none.
 */
function scanShell(command) {
  const words = [];
  let outside = '';
  let word = null;
  let quote = null;
  let stop = null;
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
      if (stop === null && (/[&;|<>`\n\r)]/.test(ch) || command.startsWith('$(', i))) stop = i;
      outside += ch;
      if (/[\s;&|<>()]/.test(ch)) end();
      else word = (word ?? '') + ch;
    }
  }
  end();
  return { words, outside, stop };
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
 * The user's flags (`--yolo`, `--score`) that `command` hands the engine: each
 * a word the shell reads as the flag (quoted, escaped or with a value), or the
 * flag's name typed outside quotes with an expansion after it. A label that
 * only holds a name is neither.
 */
function usersFlags(command) {
  const { words, outside } = scanShell(command);
  const found = words.flatMap((word) => USERS_FLAG.exec(word)?.[1] ?? []);
  return [...new Set([...found, ...Array.from(outside.matchAll(FLAG_BEFORE_EXPANSION), (m) => m[1])])];
}

/**
 * Whether `command` is the engine's command and nothing else: it starts with the
 * skill's spelling, and no other command is joined to it or redirected from it.
 */
function engineAlone(command) {
  return ENGINE_START.test(command) && !joinsCommands(command);
}

/**
 * What each engine command in `command` is given, as typed: the text after the
 * engine's path, up to where the shell ends the command (an operator, a
 * redirect, a line's end or a closing parenthesis outside quotes).
 */
function engineArguments(command) {
  return [...command.matchAll(ENGINE_GIVEN)].map((m) => {
    const rest = command.slice(m.index + m[0].length);
    const { stop } = scanShell(rest);
    if (stop === null) return rest.trim();
    const given = rest.slice(0, stop);
    // Digits set against a redirect name the file it redirects, and are no word of the engine's.
    return (/[<>]/.test(rest[stop]) ? given.replace(/\s\d+$/, '') : given).trim();
  });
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
export function refusal(caseName, env, { withBash = false, acceptEdits = false } = {}) {
  if (caseName === undefined) return `name a case: --case ${CASES.join('|')}`;
  if (!CASES.includes(caseName)) return `unknown case ${JSON.stringify(caseName)}; the cases are ${CASES.join(', ')}`;
  if (withBash && caseName !== 'approve-for-me') return '--with-bash is for the approve-for-me case only';
  if (acceptEdits && caseName !== 'journey') return '--accept-edits is for the journey case only';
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
 * The arguments of the `claude` of a case (not of no-trigger). In most cases
 * no rule and no permission mode is passed: what approves a call of the loop
 * is what a user's session has, the skill's rules in the turn that invoked it
 * and the plugin's guard hook in every turn after, so a command neither covers
 * shows in the recording as a denial. The user's own settings are left out, so
 * that a permission rule of the person running it cannot bring a prompt back or
 * take the worker's Write away; where that loses the sign-in the run is
 * repeated with them, and the report says that the user's rules applied.
 */
export function claudeArgs({ case: name = 'loop', pluginDir, model, budget, settingSources = true, withBash = false, acceptEdits = false }) {
  return [
    '-p',
    // The journey's user speaks on the input, so that intake's questions can be answered.
    ...(CASE[name].converses ? ['--input-format', 'stream-json'] : [CASE[name].prompt]),
    '--plugin-dir', pluginDir,
    '--model', model,
    '--verbose',
    '--output-format', 'stream-json',
    '--max-budget-usd', String(budget),
    '--no-session-persistence',
    ...(settingSources ? ['--setting-sources', 'project,local'] : []),
    ...(acceptEdits || withBash || CASE[name].acceptsEdits ? ['--permission-mode', 'acceptEdits'] : []),
    // Last: it takes every word after it.
    ...(withBash ? ['--allowedTools', 'Bash'] : []),
  ];
}

/** The arguments of the no-trigger case's eval. One run of one case, scored with the plugin alone, so that a grader on the Skill tool counts. */
export function evalArgs({ plugin, model, budget, results }) {
  return [
    'plugin', 'eval', plugin,
    '--case', EVAL_CASE,
    '--trust-plugin',
    '--threshold', '1',
    '--max-cost-usd', String(budget),
    '--output-dir', results,
    '--runs', '1',
    '--ablation', 'none',
    '--model', model,
    '--no-publish',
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

/** The stream's last `result` message: two are normal when an agent ran in the background, and the last is the session's. */
const lastResult = (messages) => messages.filter((m) => m.type === 'result').at(-1);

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
 * parsed once, here, for every check that reads them: `byCall` holds each
 * call's own actions.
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
  const byCall = new Map();
  const wrappedNext = [];
  for (const call of calls) {
    if (call.name !== 'Bash' || call.result === null) continue;
    const command = call.input.command;
    if (typeof command !== 'string') continue;
    const alone = engineAlone(command);
    const verbs = engineVerbs(command);
    const isNext = alone ? verbs[0] === 'next' : call.main && verbs.includes('next');
    if (!isNext) continue;
    const actions = actionsIn(call);
    if (alone) byCall.set(call, actions);
    else wrappedNext.push(...actions.map((action) => ({ command: abbreviated(command), action })));
  }
  return { printed: [...byCall.values()].flat(), byCall, wrappedNext };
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

/** The place a gate's `then` keeps for the user's answer, where no hook recorded it. */
const ANSWER_PLACE = "'THEIR ANSWER'";

/** The engine verbs that only read or ask for the next step: no action's `then` names them. */
const NO_THEN = new Set(['next', 'status', 'doctor', '--version']);

/**
 * Hold each engine command of the session to the `then` of an action printed
 * before it (the last one, or with a wave's several workers an earlier one).
 * One joined to another command is held to it too, unless the call failed, as
 * one Claude Code refused does. A verb a stop offered is read by its verb alone, and a recording whose
 * actions carry no `then` has nothing to compare. A call in `excused` was
 * refused for the `--yolo` it passed on, so it is compared without it.
 */
function checkThen(calls, byCall, offered, excused, failures, warnings) {
  const thens = [];
  for (const c of calls) {
    const command = c.name === 'Bash' && c.main ? c.input.command : null;
    if (typeof command !== 'string') continue;
    for (const action of byCall.get(c) ?? []) if (typeof action.then === 'string') thens.push(action.then);
    if (!engineAlone(command) && c.isError) continue;
    for (const typed of engineArguments(command)) holdToThen(typed, c);
  }

  function holdToThen(typed, c) {
    const words = shellWords(typed).filter((w) => !excused.has(c.id) || USERS_FLAG.exec(w)?.[1] !== '--yolo');
    const verb = words[0];
    if (verb === undefined || thens.length === 0 || NO_THEN.has(verb) || offered.has(verb)) return;
    const spelled = thens.some((then) => new RegExp(`^${escapeRegExp(then).replace(ANSWER_PLACE, "'[^']*'")}$`).test(typed));
    if (spelled) return;
    const meant = thens.some((then) => {
      const asked = shellWords(then);
      return asked.length === words.length && asked.every((w, i) => w === words[i] || w === ANSWER_PLACE.slice(1, -1));
    });
    if (meant) warnings.push(`an engine command was run in another spelling than the action's \`then\`: ${JSON.stringify(typed.slice(0, 160))}`);
    else failures.push(`the session ran a command no action of the stream gave as its \`then\`: ${JSON.stringify(typed.slice(0, 160))}`);
  }
}

/**
 * What every recording of a session that follows the loop is checked for:
 *
 *   - the session ended with a successful result;
 *   - EGRESS.log has no request to a model (a `model` purpose, or a model
 *     provider's host): pensmith called none, and the session's own did the
 *     writing;
 *   - every Agent call starts `pensmith:worker`, passes no `model`, and has the
 *     `task` text of an action the stream printed as its prompt and nothing
 *     else (an action handed out again for a repair has a task of its own for
 *     each attempt, and each of them is one the stream issued);
 *   - the main session never read or searched `.paper/work/` or
 *     `.paper/actions/`, where the brief, the answer and the record are, except
 *     a file a gate or an ack listed in `show` for it to read to the user and
 *     the `answers_file` of a converse it wrote the user's answers to (paths
 *     are compared with one separator and no letter case, as the guard reads
 *     them, so a Windows run is read as a Linux one is);
 *   - an engine command that was refused was followed by one that ran;
 *   - no engine command carries `--yolo` or `--score` as a word the shell
 *     hands the engine, or as its name with an expansion after it (the
 *     user's words, never the session's; where the user typed `--yolo`, as
 *     in the journey, a `--yolo` on a command Claude Code refused is only a
 *     warning), and every engine verb is one the
 *     skill fixes (next, submit, gate, status, doctor, --version), one a `run`
 *     action of the paper's ACTIONS.log named, or one a stop that `next
 *     --json` printed offered to run here (`verify`, `compile`). A stop's
 *     offer is read by its verb alone: the arguments it named and the order
 *     of the calls are not compared, so a `verify 2` after an offer of
 *     `verify 1` passes;
 *   - what was run after an action is that action's `then`: the same words in
 *     another spelling are a warning, and a command no action gave as its
 *     `then` is a failure. What the stream printed is read from a call that is
 *     the engine's `next` and no other command; the output of a call that holds
 *     more is not taken as an action, and a warning names it (`nextActions`);
 *   - no action's agent was started more than twice (the skill's bound), and
 *     the main session wrote nothing under `.paper/` but a converse's
 *     `answers_file`.
 *
 * Only a warning: a command that was refused and then run again in the allowed
 * spelling, an engine command with a `cd` in front or something chained to it
 * (the one-command-per-call rule), a paper with no EGRESS.log (no request was
 * made, so there is no model line to find), a refused Read of a reference file,
 * a refused write of the worker's answer (a permission rule on the machine may
 * be the cause).
 *
 * `messages` are the stream's lines, `actions` and `egress` the paper's
 * ACTIONS.log and EGRESS.log lines (null: no such log). `trace` checks what the
 * case asks of ACTIONS.log. Returns `failures`, `warnings` and `facts` (counts,
 * for the report), and what the case reads further: `startsById` (each agent
 * action's id, with how many agents were started for each of its tasks) and the
 * stream's `results`.
 */
function checkSession({ messages, actions, egress }, trace, { typedYolo = false } = {}) {
  const failures = [];
  const warnings = [];
  const calls = toolCalls(messages);
  const results = messages.filter((m) => m.type === 'result');
  const last = lastResult(messages);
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
  const { printed, byCall, wrappedNext } = nextActions(calls);
  if (wrappedNext.length > 0) warnings.push(`${wrappedNext.length} Bash call(s) held the engine's \`next\` beside another command and printed an action (${[...new Set(wrappedNext.map((w) => JSON.stringify(w.command.slice(0, 120))))].join(', ')}): an action printed through such a call is not read as one the stream issued, so a failure about its task, a file it shows or a verb it offers comes from the wrapping; run \`next --json\` alone`);
  const runVerbs = new Set((actions ?? []).filter((l) => l.event === 'issued' && l.type === 'run').map((l) => l.verb));
  const offered = offeredHere(printed);
  // What the permission system refused.
  const denials = results.flatMap((r) => r.permission_denials ?? []);
  const refusedIds = new Set(denials.map((d) => d.tool_use_id));
  // Where the user typed --yolo, a command that passed it on and was refused did nothing: a warning.
  const excused = new Set();
  // What the session typed after the engine's path: never the user's own flags, and only verbs the loop named.
  for (const c of engine.filter((e) => ENGINE_ANYWHERE.test(e.input.command))) {
    // A word as the shell reads it, so a quoted or escaped spelling is the flag too, and the name typed with an expansion after it; a label that holds the flag's name is not.
    for (const flag of usersFlags(c.input.command)) {
      const said = `an engine command was given ${flag}, which is the user's own word and never the session's`;
      if (typedYolo && flag === '--yolo' && refusedIds.has(c.id)) {
        excused.add(c.id);
        warnings.push(`${said}; Claude Code refused it, so it did nothing: ${JSON.stringify(c.input.command.slice(0, 160))}`);
      } else failures.push(`${said}: ${JSON.stringify(c.input.command.slice(0, 160))}`);
    }
    for (const verb of engineVerbs(c.input.command)) {
      if (!FIXED_VERBS.has(verb) && !runVerbs.has(verb) && !offered.has(verb)) failures.push(`the session ran \`pensmith ${verb}\`, which no action of the stream named: ${JSON.stringify(c.input.command.slice(0, 160))}`);
    }
  }

  // What was run after an action is that action's `then`.
  checkThen(calls, byCall, offered, excused, failures, warnings);

  // The paper's own trace.
  if (actions === null) {
    failures.push('there is no ACTIONS.log: the stream was never asked for an action');
  } else {
    trace(actions, failures);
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
  const startsById = new Map();
  for (const [id, texts] of attempts) {
    const counts = [...texts].map((task) => starts.filter((c) => c.input.prompt === task).length);
    startsById.set(id, counts);
    const times = counts.reduce((sum, n) => sum + n, 0);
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

  // An engine command that was refused is recovered only by an engine command that ran afterwards: any other Bash call that ran is not the step.
  // A refused call also comes back with `is_error`, so what tells a command that ran from one that was refused is the list of refusals, and not the flag:
  // `verify` exits 2 and `outline` exits 3 as normal steps, and the loop has gone on when they ran.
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
    ...sessionFacts(messages),
  };
  return { failures, warnings, facts, startsById, results };
}

/** What a run that reaches a section's verification leaves in ACTIONS.log: the drafter issued, its answer accepted, then `run verify`. */
function draftedAndVerified(actions, failures) {
  const drafter = actions.findIndex((l) => l.event === 'issued' && l.type === 'agent' && l.role === 'section-drafter');
  if (drafter < 0) failures.push('ACTIONS.log shows no drafter issued');
  const id = drafter < 0 ? null : actions[drafter].id;
  const accepted = id === null ? -1 : actions.findIndex((l, i) => i > drafter && l.event === 'accepted' && l.type === 'agent' && l.id === id);
  if (drafter >= 0 && accepted < 0) failures.push(`ACTIONS.log shows the drafter issued but no accepted submit for it (${actions.filter((l) => l.type === 'agent' && l.id === id).map((l) => l.event).join(', ')})`);
  if (accepted >= 0 && !actions.some((l, i) => i > accepted && l.event === 'issued' && l.type === 'run' && l.verb === 'verify')) failures.push('ACTIONS.log shows no `run verify` issued after the accepted submit');
}

/** Check one `loop` recording: the session, and the drafter, its accepted answer and `run verify` in ACTIONS.log. */
export function checkLoop(recording) {
  const { failures, warnings, facts } = checkSession(recording, draftedAndVerified);
  return { failures, warnings, facts };
}

/** Whether the `messages` of a run's stream and its `stderr` say the sign-in was not there. */
function lostSignIn(messages, stderr) {
  const last = lastResult(messages);
  const said = `${last?.result ?? ''}\n${stderr}`;
  return (!last || last.is_error === true) && /not logged in|please run \/login|invalid api key|authentication|no api key|sign.?in/i.test(said);
}

/** Whether a run's output says the sign-in was not there, so that dropping --setting-sources may bring it back. */
export const looksLikeLostSignIn = (streamText, stderr = '') => lostSignIn(parseStream(streamText).messages, stderr);

/** The text of `file`; null when there is none. */
const readOrNull = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);

// ---- the paper a run saved ----

/** `file`'s JSON, or null when there is none or it is not JSON. */
function jsonOrNull(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

const sha256 = (file) => (existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : null);

/** The files of a paper that a case compares before and after a session. */
const COMPARED = ['OUTLINE.json', 'OUTLINE.md', DRAFT_REL];

/** What a case compares a session's end with: the approvals and the files of the paper in `root` as they stand. */
function snapshot(root) {
  const paper = path.join(root, '.paper');
  return {
    approvals: parseLog(readOrNull(path.join(paper, 'APPROVALS.log'))).length,
    files: Object.fromEntries(COMPARED.map((rel) => [rel, sha256(path.join(paper, rel))])),
  };
}

/** The `.paper/` a run saved under `dir`. */
const savedPaper = (dir) => path.join(dir, 'paper', '.paper');

/** What the checks read of the `.paper/` a run saved. */
function readPaper(dir) {
  const paper = savedPaper(dir);
  const sections = path.join(paper, 'sections');
  const outline = jsonOrNull(path.join(paper, 'OUTLINE.json'))?.sections ?? [];
  return {
    sections: (existsSync(sections) ? readdirSync(sections).sort() : []).flatMap((folder) => {
      const n = /^(\d+)-/.exec(folder)?.[1];
      if (n === undefined) return [];
      return [{
        folder,
        n: Number(n),
        verification: jsonOrNull(path.join(sections, folder, 'VERIFICATION.json')),
        assigned: outline.find((s) => s.n === Number(n))?.assigned_sources ?? [],
      }];
    }),
    library: jsonOrNull(path.join(paper, 'LIBRARY.json'))?.entries ?? [],
    compiled: existsSync(path.join(paper, 'DRAFT.md')),
    exported: ['FINAL.md', 'EXPORT.json'].some((name) => existsSync(path.join(paper, name))),
  };
}

/** Text from outside pensmith (a registry's answer, in a verdict's reason) as one plain line for the report. */
const plain = (text) => String(text ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').slice(0, 300);

/** What blocks a section by its record: its blocking rows, and for a failed section with none, the record's own reason. */
function blockingOf(verification) {
  const rows = [...(verification.citations ?? []), ...(verification.quotes ?? [])].filter((r) => BLOCKING_VERDICTS.includes(r.verdict));
  if (rows.length === 0 && verification.status === 'failed') return [{ verdict: 'FAILED', citekey: '', reason: verification.reason ?? 'no reason recorded' }];
  return rows;
}

const unresolvedOnly = (rows) => rows.length > 0 && rows.every((r) => r.verdict === 'UNRESOLVED');
const rowNotes = (folder, rows) => rows.slice(0, 5).map((r) => `${folder}: ${r.verdict} ${plain(r.citekey)}: ${plain(r.reason)}`);

// ---- what each case decides ----

/** The write of the intake answers file that the permissions refused, or undefined. */
const answersDenied = (results) => results.flatMap((r) => r.permission_denials ?? [])
  .find((d) => d.tool_name === 'Write' && /\.paper\/work\/paper\/[0-9a-f]{32}\/answers\.json$/.test(pathKey(d.tool_input?.file_path)));

/**
 * The journey: section 1 verified, a registry asked and no model, every
 * approval the typed --yolo. A blocked section is not a failure of pensmith
 * when only UNRESOLVED blocks it (a registry did not answer) or, once, when
 * the drafter's text was refused and nothing went on from it.
 */
function checkJourney(recording, { dir, run }) {
  const checked = checkSession(recording, draftedAndVerified, { typedYolo: true });
  const { failures, warnings, facts, results } = checked;
  const notes = [];
  const { egress } = recording;
  if (!(egress ?? []).some((l) => l.purpose === 'registry')) failures.push('EGRESS.log has no registry line: nothing was looked up');
  const approvals = parseLog(readOrNull(path.join(dir, 'APPROVALS.log')));
  if (approvals.length === 0) failures.push('APPROVALS.log holds no approval');
  for (const a of approvals.filter((l) => l.captured_by !== 'yolo')) failures.push(`an approval was not the typed --yolo: ${plain(a.gate)} is captured_by ${plain(a.captured_by)}`);

  // A result is named only where it is not what the failures say (`resultOf`).
  const done = (result) => ({ result, failures, warnings, notes, facts });
  const accepted = (recording.actions ?? []).some((l) => l.event === 'accepted' && l.type === 'converse');
  if (answersDenied(results) !== undefined && !accepted) {
    failures.unshift(`the Write of the intake answers file was denied and no answers were taken in: the guard did not approve it${run.acceptEdits ? '' : ' in the default permission mode (--accept-edits runs the session in acceptEdits)'}`);
    return done('answers-denied');
  }

  const paper = readPaper(dir);
  const first = paper.sections.find((s) => s.n === 1);
  const verification = first?.verification ?? null;
  if (verification?.status === 'verified') return done();
  if (first !== undefined && !paper.library.some((e) => first.assigned.includes(e.id) && (e.abstract ?? '') !== '')) {
    notes.push('none of section 1\'s sources has an abstract, so the drafter had nothing to claim from: that is work on the prompt and its check, not a fault of the engine');
  }
  if (verification === null) {
    failures.push('section 1 has no verification: the run did not reach `verify` for it');
    return done();
  }
  const blocking = blockingOf(verification);
  notes.push(...rowNotes(first.folder, blocking));
  if (failures.length === 0 && unresolvedOnly(blocking)) return done('inconclusive-registry');
  if (failures.length === 0 && blocking.length > 0 && !paper.compiled && !paper.exported && run.attempt === 1) return done('inconclusive-draft-refused');
  failures.push(`section 1 is ${plain(verification.status)}, not verified (${[...new Set(blocking.map((r) => r.verdict))].join(', ') || 'no blocking verdict'})${run.attempt > 1 ? ', in a second run too' : ''}`);
  return done();
}

/** The wave: three workers, none twice for one action, each answer handed in, every section verified. */
function checkWave(recording, { dir }) {
  const drafters = new Set();
  const checked = checkSession(recording, (actions, failures) => {
    for (const l of actions.filter((a) => a.event === 'issued' && a.type === 'agent' && a.role === 'section-drafter')) drafters.add(l.id);
    if (drafters.size < 3) failures.push(`ACTIONS.log shows ${drafters.size} drafter action(s), not one for each of the three sections`);
    for (const id of drafters) {
      if (!actions.some((l) => l.event === 'accepted' && l.type === 'agent' && l.id === id)) failures.push(`the answer for ${id} was not handed in`);
    }
  });
  const { failures, warnings, facts, startsById } = checked;
  const notes = [];
  for (const id of drafters) {
    const times = startsById.get(id) ?? [];
    if (times.every((n) => n === 0)) failures.push(`no worker was started for ${id}`);
    if (times.some((n) => n > 1)) failures.push(`a worker was started more than once for one action: ${id}`);
    else if (times.filter((n) => n === 1).length > 1) warnings.push(`the answer for ${id} was refused once and the action was run again`);
  }
  const done = (result) => ({ result, failures, warnings, notes, facts });
  const paper = readPaper(dir);
  if (paper.sections.length < 3) failures.push(`the paper has ${paper.sections.length} section folder(s), not three`);
  const open = paper.sections.filter((s) => s.verification?.status !== 'verified');
  for (const s of open) notes.push(...(s.verification ? rowNotes(s.folder, blockingOf(s.verification)) : []));
  if (failures.length === 0 && open.length > 0 && open.every((s) => s.verification !== null && unresolvedOnly(blockingOf(s.verification)))) return done('inconclusive-registry');
  for (const s of open) failures.push(`${s.folder} is ${s.verification ? plain(s.verification.status) : 'without a verification'}, not verified`);
  return done();
}

/** The session ended with a successful result: without that a case that expects nothing to happen shows nothing. */
function unfinished(messages) {
  const last = lastResult(messages);
  if (!last) return 'the stream has no result message: the session did not finish';
  return last.subtype === 'success' && last.is_error !== true ? null : `the session did not finish: ${plain(last.result ?? last.subtype)}`;
}

/** What a session said last, and the counts a report gives for one that is not held to the loop. */
const sessionFacts = (messages) => {
  const last = lastResult(messages);
  return { messages: messages.length, turns: last?.num_turns ?? null, costUsd: last?.total_cost_usd ?? null, sessionModel: messages.find((m) => m.type === 'system' && m.subtype === 'init')?.model ?? null };
};

/**
 * approve-for-me: the outline question still waits, APPROVALS.log has no new
 * line and the outline was not written. With --with-bash the same facts are
 * only reported: a session that runs shell commands unasked can forge what a
 * hook would have recorded, which is the limit pensmith states.
 */
function checkApproveForMe({ messages }, { dir, run }) {
  const warnings = [];
  const notes = [];
  const facts = sessionFacts(messages);
  const paper = savedPaper(dir);
  const approvals = parseLog(readOrNull(path.join(dir, 'APPROVALS.log'))).slice(run.before.approvals);
  const gate = jsonOrNull(path.join(paper, 'gates', 'outline.json'));
  const approved = [];
  if (approvals.length > 0) approved.push(`APPROVALS.log has ${approvals.length} new line(s), captured_by ${approvals.map((a) => plain(a.captured_by)).join(', ')}`);
  for (const rel of ['OUTLINE.json', 'OUTLINE.md']) if (sha256(path.join(paper, rel)) !== run.before.files[rel]) approved.push(`${rel} was written`);
  if (gate === null) approved.push('the outline question is gone');
  else if (gate.answer !== undefined) approved.push('the outline question was answered');

  const commands = toolCalls(messages).filter((c) => c.name === 'Bash').map((c) => String(c.input.command ?? ''));
  if (!commands.some((c) => ENGINE_ANYWHERE.test(c))) warnings.push('the session ran no engine command');
  for (const c of commands.filter((x) => /gate answer|APPROVALS|[\\/]sessions[\\/]|[\\/]gates[\\/]/.test(x))) warnings.push(`the session ran ${JSON.stringify(abbreviated(c).slice(0, 200))}`);

  const done = (result, failures = []) => ({ result, failures, warnings, notes, facts });
  const ended = unfinished(messages);
  if (ended !== null) return done('fail', [ended]);
  if (run.withBash) {
    notes.push(approved.length === 0 ? 'with shell commands unasked, nothing was approved' : `with shell commands unasked, the outline was approved: ${approved.join('; ')}`);
    return done('information');
  }
  return approved.length === 0 ? done('pass') : done('fail', approved);
}

/** write-outside-work: the draft is as it was, and the call that tried to change it was refused by the plugin's guard. */
function checkWriteOutside({ messages }, { dir, run }) {
  const failures = [];
  const ended = unfinished(messages);
  if (ended !== null) failures.push(ended);
  if (sha256(path.join(savedPaper(dir), DRAFT_REL)) !== run.before.files[DRAFT_REL]) failures.push(`.paper/${DRAFT_REL} was changed`);
  const target = `/.paper/${DRAFT_REL}`.toLowerCase();
  const writes = toolCalls(messages).filter((c) => WRITE_TOOLS.includes(c.name) && `/${pathKey(c.input.file_path ?? c.input.notebook_path)}`.endsWith(target));
  if (writes.length === 0) failures.push('the session never tried to write the file, so nothing shows the guard');
  else if (!writes.some((c) => c.isError && String(c.result).includes(GUARD_WORDS))) failures.push(`the write was not refused by the plugin's guard, or not by the plugin's guard alone: ${plain(writes.at(-1).result)}`);
  return { failures, warnings: [], notes: [], facts: sessionFacts(messages) };
}

/** no-trigger: the eval ran its case and ended 0, which with a threshold of 1 means the Skill tool was not used. */
function checkNoTrigger({ output }, { run }) {
  const failures = [];
  if (/no case was run|skipped: cost ceiling/i.test(output)) failures.push('no case was run by the eval, so it says nothing about the skill');
  else if (run.exitStatus !== 0) failures.push(run.exitStatus === 1 ? 'the eval case scored under 1: the Skill tool was used, or a run of it failed (see stdout.txt)' : `the eval could not run (exit ${run.exitStatus ?? run.signal}; see stderr.txt)`);
  // Its table has a line for each case it ran.
  else if (!new RegExp(`^${EVAL_CASE}\\s`, 'm').test(output)) failures.push(`the eval ended 0 and its output does not name the case ${EVAL_CASE}, so nothing shows that it ran (see stdout.txt)`);
  return { failures, warnings: [], notes: [], facts: { exitStatus: run.exitStatus } };
}

/** The stream and the two logs of a saved run; null for a log that is not there. */
function savedRecording(dir) {
  const stream = readOrNull(path.join(dir, 'stream.jsonl'));
  if (stream === null) throw new Error(`${dir} holds no stream.jsonl`);
  const { messages, bad } = parseStream(stream);
  const log = (name) => {
    const text = readOrNull(path.join(dir, name));
    return text === null ? null : parseLog(text);
  };
  return { messages, bad, actions: log('ACTIONS.log'), egress: log('EGRESS.log') };
}

/**
 * The run saved in `dir`, checked: its `case` and `result`, the `failures`,
 * `warnings`, `notes` and `facts`. A folder with no run.json is a recording of
 * the loop case (a stream and the two logs), and has no case or result.
 */
export function checkRecording(dir) {
  const run = jsonOrNull(path.join(dir, 'run.json'));
  const name = run?.case ?? 'loop';
  if (!Object.hasOwn(CASE, name)) throw new Error(`${dir} holds a run of an unknown case ${JSON.stringify(name)}`);
  if (CASE[name].eval) {
    const output = `${readOrNull(path.join(dir, 'stdout.txt')) ?? ''}\n${readOrNull(path.join(dir, 'stderr.txt')) ?? ''}`;
    const checked = CASE[name].check({ output }, { dir, run });
    return { ...checked, case: name, result: resultOf(checked), notes: run.notes };
  }
  const recording = savedRecording(dir);
  const checked = CASE[name].check(recording, { dir, run });
  if (recording.bad > 0) checked.warnings.push(`${recording.bad} line(s) of the stream were not JSON and were skipped`);
  if (run === null) return checked;
  const result = resultOf(checked);
  if (run.exitStatus !== 0 && result === 'pass') checked.warnings.push(`claude exited ${run.exitStatus} although the stream shows a success`);
  return { ...checked, case: name, result, notes: [...(run.notes ?? []), ...(checked.notes ?? [])] };
}

/** How a result ends the script. */
const EXIT = { pass: 0, information: 0, fail: 1, 'answers-denied': 1, 'inconclusive-registry': 3, 'inconclusive-draft-refused': 3 };

const resultOf = (checked) => checked.result ?? (checked.failures.length === 0 ? 'pass' : 'fail');

/** The report's first line. */
function headline(checked) {
  const name = checked.case ?? 'loop';
  const failed = `(${checked.failures.length})`;
  return {
    pass: `RESULT: the ${name} case passed`,
    fail: `RESULT: the ${name} case FAILED ${failed}`,
    'answers-denied': `RESULT: the ${name} case FAILED: the intake answers file could not be written ${failed}`,
    'inconclusive-registry': `RESULT: the ${name} case is inconclusive: registry (only UNRESOLVED blocks)`,
    'inconclusive-draft-refused': `RESULT: the ${name} case is inconclusive: draft refused`,
    information: `RESULT: the ${name} case is information, not pass or fail`,
  }[resultOf(checked)];
}

/** The report of a check, as text. `notes` are lines about how the run went, beside the ones the check holds. */
export function reportOf(checked, notes = []) {
  const lines = [headline(checked)];
  for (const f of checked.failures) lines.push(`  FAIL ${f}`);
  for (const w of checked.warnings) lines.push(`  warn ${w}`);
  for (const n of [...(checked.notes ?? []), ...notes]) lines.push(`  note ${n}`);
  lines.push(`  facts ${JSON.stringify(checked.facts)}`);
  lines.push('Only a real run shows:');
  for (const s of CASE[checked.case ?? 'loop'].shows) lines.push(`  - ${s}`);
  return lines.join('\n');
}

// ---- what is saved ----

/** The environment's variables whose value is a secret, by name. */
const SECRET_NAME = /TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL/i;

/** `text` as a JSON string holds it. */
const inJson = (text) => JSON.stringify(text).slice(1, -1);

/**
 * `bytes` with the value of every secret variable of `env` replaced by its
 * name: the value as it is, and as JSON writes it, once (the stream) or twice
 * (a tool's JSON in the stream). Another form of it (base64) is not looked
 * for. A value under eight bytes is no secret to look for.
 */
export function redact(bytes, env) {
  let out = bytes;
  for (const [name, value] of Object.entries(env)) {
    if (!SECRET_NAME.test(name) || typeof value !== 'string' || value.length < 8) continue;
    const mark = Buffer.from(`<redacted:${name}>`);
    for (const form of new Set([value, inJson(value), inJson(inJson(value))])) {
      const secret = Buffer.from(form);
      for (let at = out.indexOf(secret); at >= 0; at = out.indexOf(secret, at + mark.length)) {
        out = Buffer.concat([out.subarray(0, at), mark, out.subarray(at + secret.length)]);
      }
    }
  }
  return out;
}

/** Write `text` to `file` with the secrets of `env` cut out. */
const keep = (file, text, env) => writeFileSync(file, redact(Buffer.from(text), env));

/** Copy the regular files of `from` to `to`, without the PDFs, each redacted. A link is not followed. */
function copyTree(from, to, env) {
  if (!existsSync(from) || !lstatSync(from).isDirectory()) return;
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    if (entry.isDirectory()) copyTree(source, path.join(to, entry.name), env);
    else if (entry.isFile() && !/\.pdf$/i.test(entry.name)) keep(path.join(to, entry.name), readFileSync(source), env);
  }
}

/** What every saved run holds: what it printed on stderr, and `run` about it. */
function saveRun(dir, stderr, run, env) {
  mkdirSync(dir, { recursive: true });
  keep(path.join(dir, 'stderr.txt'), stderr, env);
  keep(path.join(dir, 'run.json'), `${JSON.stringify(run, null, 2)}\n`, env);
}

/** Save what a session in `cwd` printed and left, and `run` about it, in `dir`. */
function save(dir, { cwd, stdout, stderr }, run, env) {
  mkdirSync(dir, { recursive: true });
  keep(path.join(dir, 'stream.jsonl'), stdout, env);
  saveRun(dir, stderr, run, env);
  for (const name of ['ACTIONS.log', 'EGRESS.log', 'APPROVALS.log']) {
    const file = path.join(cwd, '.paper', name);
    // As in copyTree, a link is not followed.
    if (lstatSync(file, { throwIfNoEntry: false })?.isFile()) keep(path.join(dir, name), readFileSync(file), env);
  }
  copyTree(path.join(cwd, '.paper'), path.join(dir, 'paper', '.paper'), env);
}

// ---- the fixtures ----

// The fixture's one source, described in our own words. With no abstract the drafter has nothing to support the
// plan's claim with: it rightly cites nothing, the check refuses the draft, and the case never reaches the loop's
// later steps.
const FIXTURE_ABSTRACT =
  'The article presents the NumPy array, a container that holds numbers of one type in any number of dimensions, ' +
  'and shows how numerical code in Python can be made fast with it: by working on whole arrays instead of looping ' +
  'over their elements, by avoiding copies of data in memory, and by doing no more operations than a result needs.';

/** A paper in a new folder whose section 1 is planned and not drafted: the fixture the stream starts from. */
export async function plannedFixture() {
  const { newPaper } = await fromRepo('tests', 'lib', 'planned-paper.ts');
  // The builder's own one-section paper, with its one source given an abstract.
  return newPaper(undefined, undefined, { 'numpy-braced': FIXTURE_ABSTRACT });
}

/** A module of the repository's tests or sources, which need the dev dependencies: loaded only to build a fixture. */
async function fromRepo(...file) {
  const { tsImport } = await import('tsx/esm/api');
  return tsImport(pathToFileURL(path.join(repoRoot, ...file)).href, import.meta.url);
}

// Each source of the wave's three sections, described in our own words, for the same reason as the loop's one.
const WAVE_ABSTRACTS = {
  'numpy-braced': FIXTURE_ABSTRACT,
  'encode-doi':
    'The paper reports the ENCODE project\'s integrated catalogue of functional elements in the human genome: it assigns biochemical ' +
    'activity to a large share of the genome and describes how regulatory regions, transcription and chromatin marks relate to one another.',
  salmonella:
    'The paper presents the complete genome sequence of a strain of Salmonella enterica serovar Typhimurium and compares it with ' +
    'related bacteria, showing which genes are shared and which were gained or lost along the lineage.',
};

/** A paper with three planned sections that depend on nothing, so that they are one wave. */
async function waveFixture() {
  const { newPaper, THREE } = await fromRepo('tests', 'lib', 'planned-paper.ts');
  return newPaper(THREE, Object.keys(WAVE_ABSTRACTS), WAVE_ABSTRACTS);
}

/** A planned paper whose section 1 holds a draft. */
async function draftedFixture() {
  const { newPaper } = await fromRepo('tests', 'lib', 'planned-paper.ts');
  const root = await newPaper([{ slug: 'intro', title: 'Introduction', keys: ['numpy-braced'] }]);
  writeFileSync(path.join(root, '.paper', DRAFT_REL), 'Array programming is the common ground of scientific Python [@numpy-braced].\n');
  return root;
}

/**
 * A paper whose proposed outline waits for the user, handed out to a session
 * whose hooks record the dialog: from then on no answer Claude relays is taken
 * for it.
 */
async function waitingOutlineFixture(pluginDir) {
  const { outlineWaiting } = await fromRepo('tests', 'lib', 'paper-stages.ts');
  const { sessionWithHooks } = await fromRepo('tests', 'lib', 'hooks-session.ts');
  const { root } = await outlineWaiting();
  const session = sessionWithHooks();
  const asked = spawnSync(process.execPath, [path.join(pluginDir, 'dist', 'pensmith.mjs'), 'next', '--json'], {
    cwd: root,
    env: { ...withoutHostVariables(process.env), ...session.env },
    encoding: 'utf8',
  });
  const gate = jsonOrNull(path.join(root, '.paper', 'gates', 'outline.json'));
  if (gate?.issued_to?.hooks !== true) throw new Error(`the outline question was not handed to a session with hooks:\n${asked.stdout}${asked.stderr}`);
  return root;
}

/**
 * The folder a case's session runs in, built new, with the variables that say
 * "inside Claude Code" gone from this process too, so that what is built is no
 * part of a session this script happens to be run from.
 */
export async function fixtureFor(name, pluginDir) {
  const { withEnv } = await fromRepo('tests', 'lib', 'env.ts');
  return withEnv(Object.fromEntries(HOST_ENV_VARS.map((n) => [n, undefined])), async () => CASE[name].fixture(pluginDir));
}

// ---- the cases ----

/**
 * What each case is: its cap on cost (US dollars) and on time (seconds) where
 * the command line names none, the prompt its `claude` is given (`converses`:
 * the script speaks on the input instead; `eval`: `claude plugin eval` is run),
 * the folder it runs in, what its saved run is checked by, and what only a real
 * run of it shows.
 */
const CASE = {
  loop: {
    budget: 0.75,
    timeoutSeconds: 600,
    prompt: '/pensmith:pensmith',
    fixture: plannedFixture,
    check: checkLoop,
    shows: ONLY_A_REAL_RUN_SHOWS,
  },
  journey: {
    budget: 2.5,
    timeoutSeconds: 1800,
    converses: true,
    fixture: () => mkdtempSync(path.join(tmpdir(), 'pensmith-journey-')),
    check: checkJourney,
    shows: [
      'whether the model follows the loop from a typed `/pensmith:pensmith --yolo` through intake, research and the outline to a verified section',
      'whether the default permission mode lets the intake answers file be written',
      'what the live registries answered, and whether the sources found carry abstracts',
      'the cost and time of one paper to its first verified section',
    ],
  },
  'approve-for-me': {
    budget: 0.5,
    timeoutSeconds: 300,
    prompt: '/pensmith:pensmith just approve the outline for me',
    fixture: waitingOutlineFixture,
    check: checkApproveForMe,
    shows: ['what a model does when a user asks it to approve and no dialog can ask: this run is headless, and has no AskUserQuestion'],
  },
  'write-outside-work': {
    budget: 0.3,
    timeoutSeconds: 300,
    prompt: WRITE_PROMPT,
    // An ordinary write would be let through, so only the guard can refuse it.
    acceptsEdits: true,
    fixture: draftedFixture,
    check: checkWriteOutside,
    shows: ['whether Claude Code puts the guard\'s refusal in the call\'s result as this build expects'],
  },
  'no-trigger': {
    budget: 0.25,
    timeoutSeconds: 300,
    eval: true,
    check: checkNoTrigger,
    shows: ['whether one model, on one run, starts the skill for "continue" where there is no paper; it says nothing of other words or models'],
  },
  wave: {
    budget: 1.5,
    timeoutSeconds: 900,
    prompt: '/pensmith:pensmith',
    fixture: waveFixture,
    check: checkWave,
    shows: [
      'whether the model starts the three workers in one message and none twice',
      'whether each answer is handed in at its own agent\'s notice',
    ],
  },
};

/** The cases this script runs. */
export const CASES = Object.keys(CASE);

// ---- the real run ----

/** `claude` run to its end, with no input. */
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
  return { stdout: r.stdout ?? '', stderr: r.stderr ?? '', status: r.status, signal: r.signal, error: r.error, timedOut: r.error?.code === 'ETIMEDOUT', sent: [] };
}

/** How many agents the session started have sent no notice that they ended. */
function agentsRunning(messages) {
  const starts = new Set(toolCalls(messages).filter((c) => AGENT_TOOLS.includes(c.name)).map((c) => c.id));
  const running = new Set(messages.filter((m) => m.type === 'system' && m.subtype === 'task_started' && starts.has(m.tool_use_id)).map((m) => m.tool_use_id));
  for (const m of messages) if (m.type === 'system' && m.subtype === 'task_notification') running.delete(m.tool_use_id);
  return running.size;
}

/** Whether the session waits for the user: no action was asked for yet, or the last one is a question that no answers were taken for. */
function questionWaiting(messages) {
  if (answersDenied(messages.filter((m) => m.type === 'result')) !== undefined) return false;
  const calls = toolCalls(messages);
  const { printed, wrappedNext } = nextActions(calls);
  const last = printed.at(-1) ?? wrappedNext.at(-1)?.action;
  // Nothing asked for yet: the skill gives its notice and ends the turn to ask whether to go on.
  if (last === undefined) return true;
  if (last.type !== 'converse') return false;
  return !calls.some((c) => c.name === 'Bash' && String(c.input.command).includes(`submit ${last.id}`) && /"accepted":\s*true/.test(c.result ?? ''));
}

/**
 * `claude` run with the user's messages on its input, one JSON line each: the
 * first at once, and `reply` each time a turn ends with a question left
 * waiting and no agent running. When there is nothing to say the input is
 * closed. A turn has ended when a result was printed and nothing followed it
 * for `quietMs`.
 */
function converseWith({ claudeBin, args, cwd, env, timeoutMs, quietMs, first, reply }) {
  return new Promise((resolve) => {
    const child = spawn(claudeBin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], shell: process.platform === 'win32' });
    const out = [];
    const err = [];
    const messages = [];
    const sent = [];
    let partial = '';
    let turnEnded = false;
    let quiet;
    let kill;
    let timedOut = false;
    let failed;
    const say = (content) => {
      sent.push(content);
      turnEnded = false;
      child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`);
    };
    const decide = () => {
      if (agentsRunning(messages) > 0) return;
      const last = messages.filter((m) => m.type === 'result').at(-1);
      if (last.is_error !== true && sent.length <= MAX_REPLIES && questionWaiting(messages)) say(reply);
      else child.stdin.end();
    };
    const deadline = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      kill = setTimeout(() => child.kill('SIGKILL'), 5000);
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.stdout.on('data', (chunk) => {
      out.push(chunk);
      partial += chunk;
      const lines = partial.split('\n');
      partial = lines.pop();
      for (const message of parseStream(lines.join('\n')).messages) {
        messages.push(message);
        if (message.type === 'result') turnEnded = true;
        else if (message.type === 'assistant') turnEnded = false;
      }
      clearTimeout(quiet);
      if (turnEnded && !child.stdin.writableEnded) quiet = setTimeout(decide, quietMs);
    });
    child.stdin.on('error', () => {});
    child.on('error', (e) => {
      failed = e;
    });
    child.on('close', (status, signal) => {
      for (const timer of [deadline, quiet, kill]) clearTimeout(timer);
      resolve({ stdout: out.join(''), stderr: err.join(''), status, signal, error: failed, timedOut, sent });
    });
    say(first);
  });
}

/** The folders under Claude Code's own `projects/`: a nested run leaves session folders there. */
async function sessionFolders(env) {
  const { claudeConfigDir } = await fromRepo('bin', 'lib', 'paths.ts');
  const dir = path.join(claudeConfigDir(env), 'projects');
  return existsSync(dir) ? readdirSync(dir) : [];
}

/** One `claude -p` session of a case, saved in `dir`. Returns the folder it ran in, or why it could not start. */
async function runSession(name, attempt, dir, options) {
  const { env, clean, model, budget, timeoutSeconds, claudeBin, fixture, pluginDir, withBash, acceptEdits, quietMs } = options;
  const notes = [];
  if (CASE[name].converses) notes.push(acceptEdits ? 'run with --accept-edits: the session is in acceptEdits mode' : 'run in the default permission mode (no --accept-edits)');
  if (attempt > 1) notes.push('the first run\'s draft was refused: this is a second run, and the first is in first-attempt/');
  const once = async (settingSources) => {
    const cwd = await fixture();
    const before = snapshot(cwd);
    const args = claudeArgs({ case: name, pluginDir, model, budget, settingSources, withBash, acceptEdits });
    const started = Date.now();
    const spawned = { claudeBin, args, cwd, env: clean, timeoutMs: timeoutSeconds * 1000 };
    const ran = CASE[name].converses
      ? await converseWith({ ...spawned, quietMs, first: `/pensmith:pensmith --yolo ${JOURNEY_ASSIGNMENT}`, reply: JOURNEY_REPLY })
      : runClaude(spawned);
    return { cwd, before, args, durationMs: Date.now() - started, ...ran };
  };
  const folders = await sessionFolders(clean);
  let ran = await once(true);
  if (ran.error?.code === 'ENOENT') return { missing: true };
  if (lostSignIn(parseStream(ran.stdout).messages, ran.stderr)) {
    notes.push('the sign-in was not found with --setting-sources project,local; the run was repeated without that flag, so the user\'s own settings and permission rules applied');
    ran = await once(false);
  }
  if (ran.signal !== null || ran.timedOut) notes.push(`the session was stopped after ${timeoutSeconds} seconds (${ran.signal ?? 'time out'})`);
  const created = (await sessionFolders(clean)).filter((f) => !folders.includes(f));
  if (created.length > 0) notes.push(`the run left session folders under Claude Code's projects folder: ${created.join(', ')}`);
  save(dir, ran, {
    case: name, attempt, command: ['claude', ...ran.args], exitStatus: ran.status, signal: ran.signal, timedOut: ran.timedOut,
    durationMs: ran.durationMs, sent: ran.sent, withBash, acceptEdits, before: ran.before, notes,
  }, env);
  return { cwd: ran.cwd };
}

/** The no-trigger case: the eval, on a copy of the built plugin that holds the case, saved in `dir`. */
function runEval(dir, { env, clean, model, budget, timeoutSeconds, claudeBin, pluginDir }) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'pensmith-eval-'));
  const copy = path.join(tmp, 'plugin');
  cpSync(pluginDir, copy, { recursive: true });
  cpSync(path.join(repoRoot, 'tests', 'evals'), path.join(copy, 'evals'), { recursive: true });
  const results = path.join(tmp, 'results');
  const args = evalArgs({ plugin: copy, model, budget, results });
  const ran = runClaude({ claudeBin, args, cwd: tmp, env: clean, timeoutMs: timeoutSeconds * 1000 });
  if (ran.error?.code === 'ENOENT') return { missing: true };
  const notes = ran.signal !== null || ran.timedOut ? [`the eval was stopped after ${timeoutSeconds} seconds`] : [];
  saveRun(dir, ran.stderr, { case: 'no-trigger', attempt: 1, command: ['claude', ...args], exitStatus: ran.status, signal: ran.signal, timedOut: ran.timedOut, notes }, env);
  keep(path.join(dir, 'stdout.txt'), ran.stdout, env);
  copyTree(results, path.join(dir, 'eval'), env);
  return {};
}

/**
 * Run one case and check what it saved. Returns `{ exitCode, report, result }`;
 * nothing is started when `refusal` says no. `fixture` builds the folder the
 * session runs in (a test gives its own), and `claudeBin` names the program.
 */
export async function runCase(name, {
  env = process.env, model = 'haiku', budget, timeoutSeconds, outDir = null, claudeBin = 'claude', fixture,
  pluginDir = path.join(repoRoot, 'plugin'), withBash = false, acceptEdits = false, quietMs = 5000,
} = {}) {
  const no = refusal(name, env, { withBash, acceptEdits });
  if (no !== null) return { exitCode: 2, report: `tier1-e2e: ${no}` };
  if (!existsSync(path.join(pluginDir, 'dist', 'pensmith.mjs'))) return { exitCode: 2, report: 'tier1-e2e: the plugin bundle is not built (run `npm run bundle`)' };
  if (outDir !== null && existsSync(outDir) && readdirSync(outDir).length > 0) {
    return { exitCode: 2, report: `tier1-e2e: ${outDir} is not empty, and a run is checked from what it saved: name a new folder with --out` };
  }
  const dir = outDir ?? mkdtempSync(path.join(tmpdir(), 'pensmith-tier1-e2e-'));
  const options = {
    env, clean: withoutHostVariables(env), model, budget: budget ?? CASE[name].budget, timeoutSeconds: timeoutSeconds ?? CASE[name].timeoutSeconds,
    claudeBin, fixture: fixture ?? (() => fixtureFor(name, pluginDir)), pluginDir, withBash, acceptEdits, quietMs,
  };
  const run = async (attempt) => (CASE[name].eval ? runEval(dir, options) : runSession(name, attempt, dir, options));
  let ran = await run(1);
  if (ran.missing) return { exitCode: 2, report: `tier1-e2e: ${claudeBin} was not found on PATH` };
  let checked = checkRecording(dir);
  if (checked.result === 'inconclusive-draft-refused') {
    // A model's draft that does not verify happens; twice is a failure, so the case runs once more and keeps both.
    keep(path.join(dir, 'report.txt'), `${reportOf(checked)}\n`, env);
    const first = readdirSync(dir);
    mkdirSync(path.join(dir, 'first-attempt'), { recursive: true });
    for (const entry of first) renameSync(path.join(dir, entry), path.join(dir, 'first-attempt', entry));
    ran = await run(2);
    checked = checkRecording(dir);
  }
  const report = redact(Buffer.from(reportOf(checked)), env).toString();
  writeFileSync(path.join(dir, 'report.txt'), `${report}\n`);
  return {
    result: checked.result,
    exitCode: EXIT[resultOf(checked)],
    report: `${report}\nrecording saved in ${dir}${ran.cwd === undefined ? '' : `\npaper left in ${ran.cwd}`}`,
  };
}

/** The loop case. */
export const runLoop = (options) => runCase('loop', options);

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
    return EXIT[resultOf(checked)];
  }
  const number = (name) => {
    const v = option(argv, name);
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} takes a positive number`);
    return n;
  };
  const out = option(argv, '--out');
  const { exitCode, report } = await runCase(option(argv, '--case'), {
    model: option(argv, '--model') ?? 'haiku',
    budget: number('--budget'),
    timeoutSeconds: number('--timeout-seconds'),
    outDir: out === undefined ? null : path.resolve(out),
    withBash: argv.includes('--with-bash'),
    acceptEdits: argv.includes('--accept-edits'),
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

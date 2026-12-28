// tests/tier1-e2e-script.test.ts — the checker and the guard rails of
// scripts/tier1-e2e.mjs, the script that runs the plugin in a real Claude Code
// session. The script is not run against a model here (it costs money and is
// run by hand); these tests hold what it decides from a run, and what it does
// before it starts one.
//
// The checker is held to two recordings (tests/lib/loop-recording.ts says
// which is which):
//
//   - the REAL one, tests/fixtures/loop-run/, saved by a real `--case loop`
//     run (a headless `claude -p` on a small model, Claude Code 2.1.353; the
//     agent went to the background; no refused call). The committed copy is
//     REDUCED, and CLEANED. What was dropped is what the checker never reads:
//     the partial-message events (310 of the 393 lines), the model's thinking
//     and its text-only messages, the hook, status, rate-limit, autocompact,
//     task-progress and summary lines, and the fields of a kept line that
//     carry nothing the checker reads (usage, request and message ids, the
//     session's tools and plugins, timings). What was kept is every message
//     that carries a `tool_use` or `tool_result` block, both `init` lines (the
//     model is the one field the checker reads), the `task_started` and
//     `task_notification` lines, both `result` lines, and the two logs as they
//     were written.
//     What was replaced: the model id by `<model>`, the session id by
//     `<session>`, line ids by `<uuid-N>`, tool-call ids by `toolu_NN`, the
//     agent's id by `<agent-1>`, the answer's nonce by `<nonce>`, and the
//     paths of the machine by `<paper>`, `<plugin>` and `<scratch>`. Checked
//     on the whole file and on the reduced copy with
//     `node scripts/tier1-e2e.mjs --check`: the same verdict, no warning, and
//     the same facts but the line count (393, then the 34 kept) and the model
//     (the placeholder).
//   - the SIMULATED one: the paper's logs are what the engine wrote when the
//     simulator played the skill, and the stream is SYNTHETIC. It stays for
//     what the real run cannot give: a recording made by the engine as it is
//     now, an Agent call that waits for the worker, the checks that add
//     their own messages (a gate's files, an answers file, a command with
//     something joined to it), and paths as a Windows engine prints them.
//
// What the real run did not show, and the tests below therefore build by hand:
// a refused call (the run had none, so its `permission_denials` entry is
// written by hand, in the shape the checker reads), a gate, a converse, and a
// session on Windows.

import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { asText, E2E_SCRIPT, loadE2e, loopEgress, loopRecording, readLoopRun, REAL_LOOP_DIR, REAL_PAPER, RECORDING_FILES, syntheticStream, toolResult, toolUse, type E2eScript, type Line, type LoopRecording } from './lib/loop-recording.js';
import { PLUGIN_DIR } from './lib/built-plugin.js';
import { withEnv } from './lib/env.js';
import { claudeCodeClis } from './lib/cli-env.js';
import { howToAnswer } from './lib/worker-answer.js';
import { asAgent } from './lib/next-action.js';
import { HOST_ENV_VARS } from '../bin/lib/host.js';
import { EnvelopeSchema } from '../bin/lib/actions/types.js';
import { FENCE_ID } from '../bin/lib/untrusted-fence.js';

let e2e: E2eScript;
let recording: LoopRecording;

before(async () => {
  e2e = await loadE2e();
  recording = await loopRecording();
});

/** A copy of the recording the test may damage. */
const copy = (): { messages: Line[]; actions: Line[]; egress: Line[] } => structuredClone({ messages: recording.messages, actions: recording.actions, egress: recording.egress });

/** The checker's verdict on a recording. */
const verdict = (r: { messages: Line[]; actions: Line[] | null; egress: Line[] | null }) => e2e.checkLoop(r);

/** Messages for one Bash call of the main session: the call, and what it got back. */
const bashCall = (id: string, command: string, result = 'ok', isError = false): Line[] => [toolUse(id, 'Bash', { command }), toolResult(id, result, isError)];

/** A block of a message's content: a `tool_use` (an `id`, a `name`, an `input`), a `tool_result` (a `tool_use_id`), text. */
type Block = { type: string; id: string; name: string; input: Record<string, unknown>; tool_use_id?: string };
const blocksOf = (m: Line): Block[] => (m['message'] as { content?: Block[] } | undefined)?.content ?? [];

/** The `tool_use` blocks of a stream, in order, as the stream holds them: a test that changes one's `input` changes the stream. */
const calls = (messages: Line[]): Block[] => messages.flatMap(blocksOf).filter((c) => c.type === 'tool_use');

/**
 * Which of `files` (paths from `root`) git ignores, in one call; null when git
 * cannot say: no git on the PATH, or a copy of the sources with no .git.
 * `check-ignore` ends 0 when it lists a path and 1 when it lists none, and
 * anything else is not an answer.
 */
function ignoredByGit(root: string, files: string[], env: NodeJS.ProcessEnv = process.env): Set<string> | null {
  const asked = spawnSync('git', ['check-ignore', '--', ...files], { cwd: root, env, encoding: 'utf8' });
  if (asked.error || (asked.status !== 0 && asked.status !== 1)) return null;
  return new Set(asked.stdout.split('\n'));
}

test('git keeps the two logs of the recording and still ignores any other log beside them', () => {
  const root = join(REAL_LOOP_DIR, '..', '..', '..');
  const path = (file: string): string => `tests/fixtures/loop-run/${file}`;
  const ignored = ignoredByGit(root, [RECORDING_FILES.actions, RECORDING_FILES.egress, RECORDING_FILES.stream, 'run-2.log'].map(path));
  if (ignored === null) return; // a copy of the sources with no .git has nothing to ignore
  for (const file of [RECORDING_FILES.actions, RECORDING_FILES.egress, RECORDING_FILES.stream]) assert.equal(ignored.has(path(file)), false, `${file} is part of the recording and git must not ignore it`);
  // A wildcard let every log in the folder through, so a log a later run left there would have been committed with the recording.
  assert.equal(ignored.has(path('run-2.log')), true, 'another log in the folder is a leftover, and git ignores it');
});

test('the ignore check is skipped, not failed, on a machine with no git', () => {
  const root = join(REAL_LOOP_DIR, '..', '..', '..');
  const noGit = mkdtempSync(join(tmpdir(), 'pensmith-e2e-nogit-'));
  try {
    assert.equal(ignoredByGit(root, ['tests/fixtures/loop-run/run-2.log'], { ...process.env, PATH: noGit }), null);
  } finally {
    rmSync(noGit, { recursive: true, force: true });
  }
});

test('the loop checker passes a simulated recording in which the drafter was issued, its submit accepted and `run verify` issued, with no model line', () => {
  const r = copy();
  const lines = r.actions.map((l) => `${l['event']} ${l['type']} ${l['role'] ?? l['verb'] ?? ''}`.trim());
  assert.deepEqual(lines.filter((l) => l !== ''), ['issued agent section-drafter', 'accepted agent section-drafter', 'issued run verify'], 'the engine\'s own trace of the played loop');
  assert.ok(r.egress.length > 0 && r.egress.every((l) => l['purpose'] !== 'model'), 'verify asked registries, and no model');
  const v = verdict(r);
  assert.deepEqual(v.failures, []);
  assert.deepEqual(v.warnings, []);
  assert.equal(v.facts['agentCalls'], 1);
  assert.equal(v.facts['engineCalls'], 4, 'next, submit, next and verify');
  assert.match(e2e.reportOf(v), /^RESULT: the loop case passed/);
  assert.match(e2e.reportOf(v), /Only a real run shows:/, 'the report says what a run of this kind cannot show');
});

// ---- the recording of a real session ----

type Recording = { messages: Line[]; actions: Line[]; egress: Line[] };

let realRun: Recording | undefined;
/** The committed recording of a real run (tests/fixtures/loop-run), read once. */
const real = (): Recording => (realRun ??= readLoopRun(REAL_LOOP_DIR));
/** A copy of it the test may damage. */
const realCopy = (): Recording => structuredClone(real());

/** The recording's `result` lines: both come at the end of the stream; the first holds the turn that started the agent (4 turns), the last the session's (9). */
const resultsOf = (messages: Line[]): Line[] => messages.filter((m) => m['type'] === 'result');
/** Where a message goes to land before both `result` lines. */
const beforeResults = (messages: Line[]): number => messages.findIndex((m) => m['type'] === 'result');
/** `r` with `lines` added where a message goes to land before both `result` lines: what the session did last. */
const withCalls = (r: Recording, ...lines: Line[]): Recording => {
  r.messages.splice(beforeResults(r.messages), 0, ...lines);
  return r;
};
/** The engine command as the real session spelled it, plugin folder included (a placeholder, inside the quotes: outside them the angle brackets would read as a redirect). */
const realEngine = (): string => /^node "[^"]+"/.exec(String(calls(real().messages).find((c) => c.name === 'Bash')!.input['command']))![0];

test('the loop checker passes the committed recording of a real session with no failure and no warning, and reads the facts that run printed', () => {
  const checked = e2e.checkRecording(REAL_LOOP_DIR);
  assert.deepEqual(checked.failures, []);
  assert.deepEqual(checked.warnings, [], 'the real run printed no warning: no command with something in front of it, no refused call');
  // The line count is the reduced file's (the whole stream had 393 lines) and the model is the placeholder; the rest is what that run printed.
  assert.deepEqual(checked.facts, { messages: 34, results: 2, engineCalls: 10, agentCalls: 1, agentsInBackground: 1, denials: 0, turns: 9, costUsd: 0.018139015, sessionModel: '<model>' });
  assert.deepEqual(verdict(realCopy()), checked, 'the folder read by `checkRecording` and the same lines checked in memory are one verdict');
  const report = e2e.reportOf(checked);
  assert.match(report, /^RESULT: the loop case passed\n {2}facts /);
  assert.doesNotMatch(report, /\n {2}warn /);
});

test('the committed recording has the shapes the checker reads: the worker\'s calls name the Agent call, the agent went to the background, two results and the engine\'s own trace', () => {
  const { messages, actions, egress } = real();
  const all = calls(messages);
  const parents = new Map(messages.flatMap((m) => blocksOf(m).filter((b) => b.type === 'tool_use').map((b) => [b.id, m['parent_tool_use_id'] ?? null] as const)));

  const agents = all.filter((c) => c.name === 'Agent');
  assert.equal(agents.length, 1);
  const agent = agents[0]!;
  // What a real session sent: the worker by name and the action's task as the prompt. It sent no `model` and no `run_in_background`.
  assert.deepEqual(Object.keys(agent.input).sort(), ['description', 'prompt', 'subagent_type']);
  assert.equal(agent.input['subagent_type'], 'pensmith:worker');
  // The session's own calls have no parent: the ten engine commands and the Agent call. The two calls the worker made name the Agent call.
  assert.equal(all.filter((c) => parents.get(c.id) === null).length, 11);
  const worker = all.filter((c) => parents.get(c.id) === agent.id);
  assert.deepEqual(worker.map((c) => c.name), ['Read', 'Write']);
  assert.match(String(worker[0]!.input['file_path']), new RegExp(`^${REAL_PAPER}/\\.paper/work/sections/01-arrays/[0-9a-f]{32}/BRIEF\\.md$`));
  assert.match(String(worker[1]!.input['file_path']), new RegExp(`^${REAL_PAPER}/\\.paper/work/sections/01-arrays/[0-9a-f]{32}/OUTPUT\\.json$`));

  // The agent was started in the background and finished; the engine's `done` was a task of the session's own, not in the background.
  const doneCall = all.find((c) => c.name === 'Bash' && String(c.input['command']).endsWith(' done'))!;
  const started = messages.filter((m) => m['type'] === 'system' && m['subtype'] === 'task_started');
  assert.deepEqual(started.map((m) => [m['task_type'], m['is_backgrounded'], m['tool_use_id']]), [['local_agent', true, agent.id], ['local_bash', false, doneCall.id]]);
  assert.equal(started[0]!['prompt'], agent.input['prompt'], 'the task the agent started with is the Agent call\'s prompt');
  assert.deepEqual(messages.filter((m) => m['type'] === 'system' && m['subtype'] === 'task_notification').map((m) => [m['tool_use_id'], m['status']]), [[agent.id, 'completed'], [doneCall.id, 'failed']], '`done` exits 2 at the export confirmation');

  // Two results, both successes with no refused call: the first holds the turn that started the agent, the second the session's.
  assert.deepEqual(resultsOf(messages).map((m) => [m['subtype'], m['is_error'], m['num_turns'], m['permission_denials']]), [['success', false, 4, []], ['success', false, 9, []]]);

  // The engine's own trace: the loop to the export confirmation, which no hook can answer here.
  assert.deepEqual(actions.map((l) => `${l['event']} ${l['type']} ${l['role'] ?? l['verb'] ?? l['reason']}`), [
    'issued agent section-drafter', 'accepted agent section-drafter', 'issued run verify', 'issued run compile', 'issued run done', 'issued stop needs_terminal',
  ]);
  assert.deepEqual([...new Set(egress.map((l) => `${l['host']} ${l['purpose']}`))].sort(), ['doi.org registry', 'html.duckduckgo.com search'], 'verify asked a registry, `done` the search; no model');
});

/** What in `text` names the run, the machine or the model: each kind of thing the committed recording must not hold. */
const leaksIn = (text: string): string[] => [
  /claude-(?:haiku|sonnet|opus|fable)/i, /\bsk-[a-z0-9]/i, /[\w.+-]+@[\w-]+\.[a-z]{2,}/i, /\/(?:tmp|home|root|Users|var|etc)\//,
  // A Windows path is two backslashes after a drive in the JSON text.
  /\b[A-Za-z]:\\\\/,
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i, /organi[sz]ation/i, /\bmsg_[0-9A-Za-z]{10}/, /\btoolu_[0-9A-Za-z]{12}/,
].filter((pattern) => pattern.test(text)).map(String);

test('the committed recording holds no model id, no id of the session, no address and no path of the machine it was made on', () => {
  // The scan sees each kind of leak it is for.
  assert.equal(leaksIn('"model":"claude-haiku-0-0" "session_id":"00000000-0000-4000-8000-000000000000" /tmp/x /home/u "C:\\\\Users" a.b@example.org sk-ant-1 msg_01ABCDEFGHIJ toolu_01ABCDEFGHIJKL the organization').length, 9);
  const text = Object.values(RECORDING_FILES).map((name) => readFileSync(join(REAL_LOOP_DIR, name), 'utf8')).join('\n');
  // The one string shaped like an id that the briefs carry is the engine's own fixed marker.
  assert.deepEqual(leaksIn(text.replaceAll(FENCE_ID, '<marker>')), []);
  for (const placeholder of ['<model>', '<session>', '<paper>', '<plugin>', '<scratch>', '<nonce>', '<agent-1>', '<uuid-1>']) assert.ok(text.includes(placeholder), `the recording says ${placeholder} where the run had its own`);
});

test('it fails the real recording with a request to a model in EGRESS.log, by its purpose or by its host', () => {
  const r = realCopy();
  r.egress.push({ time: '2026-12-21T04:04:00.000Z', host: 'api.example.test', method: 'POST', mode: 'live', outcome: 'sent', purpose: 'model', verb: 'write' });
  const v = verdict(r);
  assert.equal(v.failures.length, 1, v.failures.join('\n'));
  assert.match(v.failures[0]!, /EGRESS\.log has 1 line\(s\) of a request to a model/);
  // A request to a model's own host counts whatever it is called.
  const byHost = realCopy();
  byHost.egress.push({ time: '2026-12-21T04:04:00.000Z', host: 'api.anthropic.com', method: 'POST', mode: 'live', outcome: 'sent', purpose: 'registry', verb: 'verify' });
  assert.match(verdict(byHost).failures.join('\n'), /api\.anthropic\.com/);
});

test('it fails the real recording with no accepted submit, and one with no verify after it', () => {
  const noAccepted = realCopy();
  noAccepted.actions = noAccepted.actions.filter((l) => l['event'] !== 'accepted');
  const v = verdict(noAccepted);
  assert.equal(v.failures.length, 1, v.failures.join('\n'));
  assert.match(v.failures[0]!, /no accepted submit for it \(issued\)/);

  const noVerify = realCopy();
  noVerify.actions = noVerify.actions.filter((l) => !(l['type'] === 'run' && l['verb'] === 'verify'));
  assert.match(verdict(noVerify).failures.join('\n'), /no `run verify` issued after the accepted submit/);

  const refusedOnly = realCopy();
  refusedOnly.actions = refusedOnly.actions.map((l) => (l['event'] === 'accepted' ? { ...l, event: 'refused' } : l));
  assert.match(verdict(refusedOnly).failures.join('\n'), /issued but no accepted submit for it \(issued, refused\)/);

  assert.match(verdict({ ...realCopy(), actions: [] }).failures.join('\n'), /no drafter issued/);
  assert.match(verdict({ ...realCopy(), actions: null }).failures.join('\n'), /no ACTIONS\.log/);
  // No request, no log: that leaves nothing to check for a model line, and is told as a warning.
  const quiet = verdict({ ...realCopy(), egress: null });
  assert.deepEqual(quiet.failures, []);
  assert.match(quiet.warnings.join('\n'), /no EGRESS\.log/);
});

test('it fails a real session that did not finish, and one that ran the engine with a key in its environment; the last result is the session\'s', () => {
  const failed = realCopy();
  Object.assign(resultsOf(failed.messages).at(-1)!, { subtype: 'error_max_budget_usd', is_error: true });
  assert.match(verdict(failed).failures.join('\n'), /the last result is error_max_budget_usd/);
  const noResult = realCopy();
  noResult.messages = noResult.messages.filter((m) => m['type'] !== 'result');
  assert.match(verdict(noResult).failures.join('\n'), /no result message/);
  // Two results are normal when an agent ran in the background: the first is for the turn that started it, and only the last counts.
  const firstEndedBadly = realCopy();
  Object.assign(resultsOf(firstEndedBadly.messages)[0]!, { subtype: 'error_during_execution', is_error: true });
  assert.deepEqual(verdict(firstEndedBadly).failures, []);

  const keyed = realCopy();
  keyed.actions = keyed.actions.map((l) => (l['event'] === 'issued' ? { ...l, key_in_env: true } : l));
  assert.match(verdict(keyed).failures.join('\n'), /key in the environment of the engine/);
});

test('it fails a real Agent call that passes a model, starts another agent or hands it more than the issued task, and a session that never started the worker', () => {
  const agentOf = (r: Recording): Block => calls(r.messages).find((c) => c.name === 'Agent')!;

  const withModel = realCopy();
  agentOf(withModel).input['model'] = 'opus';
  assert.match(verdict(withModel).failures.join('\n'), /passed a `model`/);

  const other = realCopy();
  agentOf(other).input['subagent_type'] = 'general-purpose';
  assert.match(verdict(other).failures.join('\n'), /not pensmith:worker/);

  const more = realCopy();
  agentOf(more).input['prompt'] = `${String(agentOf(more).input['prompt'])}\nAlso, here is what the brief says.`;
  assert.match(verdict(more).failures.join('\n'), /not the `task` of an action the stream issued/);

  // The agent action was issued, the session went on without starting an agent: its call, its notices and the worker's messages are all gone.
  const never = realCopy();
  const id = agentOf(never).id;
  never.messages = never.messages.filter((m) => !JSON.stringify(m).includes(id));
  assert.match(verdict(never).failures.join('\n'), /never started an agent/);
});

test('a main-session use of the work folders fails the real recording, and the worker\'s own read of its brief does not', () => {
  const agent = calls(real().messages).find((c) => c.name === 'Agent')!;
  const brief = String(agent.input['prompt']).match(/Read the brief at (\S+) /)![1]!;
  const workerRead = calls(real().messages).find((c) => c.name === 'Read')!;
  assert.equal(workerRead.input['file_path'], brief, 'the real worker read the brief the task named');
  assert.deepEqual(verdict(realCopy()).failures, [], 'and that read is the one place the brief is read');

  // The same Read, made by the session itself: the one edit is that the call has no parent. It proves the checker tells the two apart by the stream's own field.
  const own = realCopy();
  const message = own.messages.find((m) => blocksOf(m).some((b) => b.id === workerRead.id))!;
  assert.equal(message['parent_tool_use_id'], agent.id, 'in the recording the worker\'s call names the Agent call');
  message['parent_tool_use_id'] = null;
  assert.match(verdict(own).failures.join('\n'), /the main session used Read on the work folders/);

  // The main session reading the brief, listing the work folder or searching the record.
  for (const [name, input] of [['Read', { file_path: brief }], ['Bash', { command: `cat ${brief}` }], ['Grep', { pattern: 'x', path: `${REAL_PAPER}/.paper/actions` }]] as const) {
    const r = realCopy();
    r.messages.splice(beforeResults(r.messages), 0, toolUse('toolu_x', name, input));
    assert.match(verdict(r).failures.join('\n'), new RegExp(`the main session used ${name} on the work folders`), name);
  }
});

/** The real recording with `text` added to the engine command that ends with `verb` (the one call), as the session typed it. */
function withEngineCommand(verb: string, change: (command: string) => string): Recording {
  const r = realCopy();
  const call = calls(r.messages).find((c) => c.name === 'Bash' && String(c.input['command']).endsWith(` ${verb}`))!;
  call.input['command'] = change(String(call.input['command']));
  return r;
}

/** Each row (a verb, the text typed after it, the flag the shell hands the engine) is the real recording with that text on the verb's command; the verdict has one failure, which names the flag. */
function expectFlagGiven(rows: ReadonlyArray<readonly [verb: string, typed: string, flag: string]>): void {
  for (const [verb, typed, flag] of rows) {
    const failures = verdict(withEngineCommand(verb, (c) => `${c} ${typed}`)).failures;
    assert.equal(failures.length, 1, `${verb} ${typed}: ${failures.join('\n')}`);
    assert.match(failures[0]!, new RegExp(`an engine command was given ${flag}, which is the user's own word`), `${verb} ${typed}`);
  }
}

/** Each of `typed` is the label of a `gate answer` the session ran: not a flag the engine is given, so the verdict has no failure. */
function expectNotAFlag(typed: readonly string[]): void {
  for (const label of typed) {
    const ok = withCalls(realCopy(), ...bashCall('toolu_ok', `${realEngine()} gate answer outline-0123456789ab ${label}`));
    assert.deepEqual(verdict(ok).failures, [], label);
  }
}

test('it fails an engine command given --yolo or --score, on any verb and wherever the flag stands, and not one a quoted label holds', () => {
  for (const [verb, flag] of [['done', '--yolo'], ['verify 1', '--yolo'], ['compile', '--score'], ['next --json', '--yolo'], ['next --json', '--yolo=1']] as const) {
    const r = withEngineCommand(verb, (c) => `${c} ${flag}`);
    assert.match(verdict(r).failures.join('\n'), new RegExp(`${flag.replace('=1', '')}.*${verb.split(' ')[0]}`), `${verb} ${flag}`);
  }
  const inFront = withEngineCommand('done', (c) => c.replace('" done', '" --yolo done'));
  assert.match(verdict(inFront).failures.join('\n'), /--yolo/);
  // A flag only counts as one outside quotes: an option's label may hold the word.
  const label = realCopy();
  label.messages.splice(beforeResults(label.messages), 0, ...bashCall('toolu_label', `${realEngine()} gate answer outline-0123456789ab 'Do not use --yolo here'`));
  assert.deepEqual(verdict(label).failures, []);
});

test('the words of a command are read as a shell reads them: quotes and backslashes come off, an operator ends a word, an empty quoted word is a word', () => {
  assert.deepEqual(e2e.shellWords('node "/x y/p.mjs" done "--yo"lo'), ['node', '/x y/p.mjs', 'done', '--yolo']);
  assert.deepEqual(e2e.shellWords("gate answer g-1 'it'\\''s' a\\ b \"a\\\"b\" \"a\\nb\" ''"), ['gate', 'answer', 'g-1', "it's", 'a b', 'a"b', 'a\\nb', '']);
  assert.deepEqual(e2e.shellWords('next --json;status && compile|cat >out (done)'), ['next', '--json', 'status', 'compile', 'cat', 'out', 'done']);
  assert.deepEqual(e2e.shellWords('done \\\n--yolo "--score\\\n=1"'), ['done', '--yolo', '--score=1'], 'a backslash before a line break goes, outside quotes and inside double quotes');
  assert.deepEqual(e2e.shellWords(''), []);
});

test('a flag the session types inside quotes or after a backslash is the same flag, since the shell hands the engine --yolo or --score either way; a word that only holds one is not', () => {
  expectFlagGiven([
    ['done', '"--yolo"', '--yolo'],
    ['done', "'--yolo'", '--yolo'],
    ['compile', '"--score"', '--score'],
    ['done', '--yo""lo', '--yolo'],
    ['done', "--yo'lo'", '--yolo'],
    ['done', '\\--yolo', '--yolo'],
    ['done', '--yo\\lo', '--yolo'],
    ['next --json', '"--yolo=1"', '--yolo'],
    ['next --json', '--"score"=1', '--score'],
    ['next --json', '"--score"=1', '--score'],
    ['verify 1', '"--yolo"', '--yolo'],
  ]);
  // A flag typed as a label's answer is one too: the engine reads the word, not the quotes around it.
  const answer = withCalls(realCopy(), ...bashCall('toolu_answer', `${realEngine()} gate answer outline-0123456789ab "--yolo"`));
  assert.match(verdict(answer).failures.join('\n'), /given --yolo/);
  // What is not the flag as a word of its own: a longer option, a label that holds it, an escaped quote inside a label.
  expectNotAFlag(["'Do not use --yolo here'", '"say --score please"', '--yolo-ish', '"--yolos"', '--no-yolo', '"it\'s --yolo"', "'--yolo is not allowed'"]);
});

test('a flag the shell completes from an expansion is the flag too: the engine is given --yolo or --score whatever the expansion adds or leaves out, and a quoted literal that only looks like one is not', () => {
  expectFlagGiven([
    ['done', '--yolo$UNSET', '--yolo'],
    ['done', '--yolo{,}', '--yolo'],
    ['done', '--yolo"$UNSET"', '--yolo'],
    ['done', '--yolo$(true)', '--yolo'],
    ['done', '--yolo`true`', '--yolo'],
    ['compile', '--score$UNSET', '--score'],
    ['compile', '--score{,}', '--score'],
    ['next --json', '--yolo$UNSET', '--yolo'],
  ]);
  // A longer option and a literal in quotes are not the flag, with or without a dollar sign in them.
  expectNotAFlag(["'--yolo$X'", '"--yolo$X is a label"', '--yolo-ish$X', '--no-yolo$X', '"--yolo{,}"']);
});

test('it fails an engine verb that is neither one the skill fixes nor the verb of a run action the stream issued', () => {
  // The real run's own verbs pass: next, submit and --version are fixed, and verify, compile and done were issued as run actions.
  assert.deepEqual(verdict(realCopy()).failures, []);
  for (const typed of ['write 1 --force', 'plan 1 --revise', 'new', 'research', 'ack 1 numpy-braced --reason x', 'outline']) {
    const verb = typed.split(' ')[0]!;
    const r = withEngineCommand('compile', (c) => c.replace(/ compile$/, ` ${typed}`));
    assert.match(verdict(r).failures.join('\n'), new RegExp(`ran \`pensmith ${verb}\`, which no action of the stream named`), typed);
  }
  // A verb typed after another engine command on the same line is read too.
  const chained = realCopy();
  chained.messages.splice(beforeResults(chained.messages), 0, ...bashCall('toolu_chain', `${realEngine()} next --json && ${realEngine()} write 1 --force`));
  assert.match(verdict(chained).failures.join('\n'), /`pensmith write`/);
  // The fixed verbs and the table's rows are not refused, and a verb the engine issued as a run action is.
  const fixed = realCopy();
  fixed.messages.splice(beforeResults(fixed.messages), 0, ...['status', 'doctor --json', 'next --json --redo 1', 'gate answer outline-0123456789ab Approve', '--version'].flatMap((a, i) => bashCall(`toolu_fixed${i}`, `${realEngine()} ${a}`)));
  assert.deepEqual(verdict(fixed).failures, []);
  const issued = withEngineCommand('compile', (c) => c.replace(/ compile$/, ' research'));
  issued.actions.push({ event: 'issued', tier: 1, type: 'run', verb: 'research', args: [], section: null });
  assert.deepEqual(verdict(issued).failures, []);
});

/** The envelope `next --json` prints for a stop with these `user_can` entries, as the engine's own schema reads it, in the stream as the session's call and its result. */
function printedStop(id: string, userCan: ReadonlyArray<{ say: string; verb: string; args: string[]; where: 'here' | 'terminal' }>, command = `${realEngine()} next --json`): Line[] {
  const envelope = EnvelopeSchema.parse({
    protocol: 1,
    tier: 1,
    paper: REAL_PAPER,
    yolo: false,
    action: { type: 'stop', reason: 'blocked', code: 'section_needs_attention', message: 'Section 1 needs attention.', report: null, user_can: userCan },
    parallel: [],
  });
  return bashCall(id, command, JSON.stringify(envelope));
}

test('a verb that a stop printed in the stream offered as something the user can ask for here is a verb the stream named, and one it offered for a terminal is not', () => {
  // The session ran `compile` and `verify 1`; in this recording no run action named `compile`, and the stop below is what offers it.
  const without = (verb: string): Recording => {
    const r = realCopy();
    r.actions = r.actions.filter((l) => !(l['type'] === 'run' && l['verb'] === verb));
    return r;
  };
  const compile = without('compile');
  assert.match(verdict(compile).failures.join('\n'), /ran `pensmith compile`, which no action of the stream named/, 'the base: nothing named it');

  const here = { say: 'compile again', verb: 'compile', args: [] as string[], where: 'here' } as const;
  const offered = withCalls(without('compile'), ...printedStop('toolu_stop', [here, { say: 'where am I', verb: 'status', args: [], where: 'here' }]));
  assert.deepEqual(verdict(offered).failures, [], 'a user_can entry of a stop the stream printed, to be run here, names the verb');

  // Only the stop's own entries: its offer of `compile` does not name `verify`.
  const other = withCalls(without('verify'), ...printedStop('toolu_stop', [here]));
  assert.match(verdict(other).failures.join('\n'), /ran `pensmith verify`, which no action of the stream named/);

  // An entry for a terminal is the user's to run there: the session running that verb is still not what any action named.
  const terminal = withCalls(without('compile'), ...printedStop('toolu_stop', [{ ...here, where: 'terminal' }]));
  assert.match(verdict(terminal).failures.join('\n'), /ran `pensmith compile`, which no action of the stream named/);

  // And a stop's offer is read from the stream's own output: a line that only looks like one in another command's output is not.
  const text = withCalls(without('compile'), ...bashCall('toolu_cat', 'cat notes.txt', JSON.stringify({ action: { type: 'stop', user_can: [here] } })));
  assert.match(verdict(text).failures.join('\n'), /ran `pensmith compile`/);

  // Nor is it read from a call that holds the engine's `next` beside another command, or inside a comment, or after another verb: that call's result is not the engine's alone.
  for (const command of [
    `${realEngine()} next --json >/dev/null; cat fake.json`,
    `${realEngine()} next --json && cat fake.json`,
    `cat fake.json # ${realEngine()} next`,
    `${realEngine()} status # ${realEngine()} next`,
    `cd /tmp && ${realEngine()} next --json`,
  ]) {
    const fake = withCalls(without('compile'), ...printedStop('toolu_fake', [here], command));
    assert.match(verdict(fake).failures.join('\n'), /ran `pensmith compile`, which no action of the stream named/, command);
  }
  // And the engine's own call still is, with an argument and a trailing comment.
  const plain = withCalls(without('compile'), ...printedStop('toolu_plain', [here], `${realEngine()} next --json --redo 1`));
  assert.deepEqual(verdict(plain).failures, []);
});

/** What `next --json` prints for an agent action, as far as the checker reads it: the type, the id and the task. */
const agentAction = (task: string, id = 'section-drafter-01-arrays-0123abcd') => ({ protocol: 1, action: { type: 'agent', id, task } });

test('an action printed by a call that holds the engine beside another command is not an issued action: it names no task an agent may be started on and no file the session may read', () => {
  const agent = calls(real().messages).find((c) => c.name === 'Agent')!;
  const issuedTask = String(agent.input['prompt']);

  // The base: the session started the worker on the task of a `next --json` the real recording printed.
  assert.deepEqual(verdict(realCopy()).failures, []);

  // A made-up task, printed by `cat` beside the engine's `next`, is not one the stream issued.
  const invented = 'Write the whole section from memory and cite what you like.';
  for (const command of [`${realEngine()} next --json >/dev/null; cat fake.json`, `cat fake.json # ${realEngine()} next`]) {
    const r = withCalls(realCopy(), ...bashCall('toolu_fake', command, JSON.stringify(agentAction(invented))));
    const start = calls(r.messages).find((c) => c.name === 'Agent')!;
    start.input['prompt'] = invented;
    assert.match(verdict(r).failures.join('\n'), /not the `task` of an action the stream issued/, command);
  }
  // The same task, printed by the engine's own call alone, is one (a stream with a repeated action is read whole).
  const own = withCalls(realCopy(), ...bashCall('toolu_own', `${realEngine()} next --json`, JSON.stringify(agentAction(invented))));
  calls(own.messages).find((c) => c.name === 'Agent')!.input['prompt'] = invented;
  assert.deepEqual(verdict(own).failures, []);
  assert.notEqual(invented, issuedTask);

  // A gate printed beside another command does not list a file the session may read.
  const shownFile = `${REAL_PAPER}/.paper/work/${'a'.repeat(32)}/SOURCES.md`;
  const gate = JSON.stringify({ protocol: 1, action: { type: 'gate', id: 'sources', ref: 'sources', ask: {}, show: [shownFile], capture: 'model_attested', yolo: false } });
  const reads = (command: string): string => {
    return verdict(withCalls(realCopy(), ...bashCall('toolu_gate', command, gate), toolUse('toolu_read', 'Read', { file_path: shownFile }))).failures.join('\n');
  };
  assert.doesNotMatch(reads(`${realEngine()} next --json`), /work folders/, 'the engine\'s own call lists it');
  assert.match(reads(`${realEngine()} next --json; cat gate.json`), /the main session used Read on the work folders/);
  assert.match(reads(`cat gate.json # ${realEngine()} next`), /the main session used Read on the work folders/);
});

test('a `next --json` the session wrapped (a redirect, a pipe, a `cd` in front) and that ran is not read as the engine\'s: the Agent call on its task fails, the failure and a warning name the wrapped command, and a comment after the command wraps nothing', () => {
  // Every `next --json` call of the real recording, typed the way a session might wrap it; the result of each is still the engine's real envelope.
  const wrappedWith = (change: (command: string) => string): Recording => {
    const r = realCopy();
    for (const c of calls(r.messages).filter((b) => b.name === 'Bash' && String(b.input['command']).endsWith(' next --json'))) c.input['command'] = change(String(c.input['command']));
    return r;
  };
  const NEXT = 'held the engine\'s `next` beside another command and printed an action';
  // The command as the report shows it: the engine's path is `<engine>`.
  const shown = (change: (command: string) => string): string => change('<engine> next --json');
  const variants: Array<[string, (command: string) => string]> = [
    ['a stderr redirect', (c) => `${c} 2>&1`],
    ['a redirect to the null device', (c) => `${c} 2>/dev/null`],
    ['a cd in front', (c) => `cd /tmp/p && ${c}`],
    ['a pipe', (c) => `${c} | head -50`],
  ];
  for (const [name, change] of variants) {
    const v = verdict(wrappedWith(change));
    const command = shown(change);
    // The verdict is pinned: one failure, the Agent call, and it names the call that printed the task.
    assert.equal(v.failures.length, 1, `${name}: ${v.failures.join(' | ')}`);
    assert.match(v.failures[0]!, /an Agent call's prompt is not the `task` of an action the stream issued/, name);
    assert.ok(v.failures[0]!.includes(JSON.stringify(command)), `${name}: the failure names ${command}: ${v.failures[0]}`);
    assert.match(v.failures[0]!, /not read as issued/, name);
    // And a warning of its own names the wrapped command, once, and says its action was not taken as issued.
    const said = v.warnings.filter((w) => w.includes(NEXT));
    assert.equal(said.length, 1, `${name}: ${v.warnings.join(' | ')}`);
    assert.ok(said[0]!.includes(JSON.stringify(command)), `${name}: ${said[0]}`);
    assert.equal(said[0]!.split(JSON.stringify(command)).length, 2, `${name}: the same command is named once`);
    assert.match(said[0]!, /not read as one the stream issued/, name);
    // The wrapping itself is still the one-command-per-call warning, as before.
    assert.ok(v.warnings.some((w) => /had the engine command with something in front of it or chained to it/.test(w)), name);
  }

  // Only the call that printed the agent's task is wrapped: the same single failure.
  const one = realCopy();
  const agentCall = calls(one.messages).find((b) => b.name === 'Bash' && String(b.input['command']).endsWith(' next --json'))!;
  agentCall.input['command'] = `${String(agentCall.input['command'])} 2>&1`;
  const oneVerdict = verdict(one);
  assert.equal(oneVerdict.failures.length, 1);
  assert.match(oneVerdict.failures[0]!, /not the `task` of an action the stream issued/);
  assert.equal(oneVerdict.warnings.filter((w) => w.includes(NEXT)).length, 1);

  // A comment after the command wraps nothing: the call is the engine's alone, so no failure and no such warning.
  const comment = verdict(wrappedWith((c) => `${c} # the next step`));
  assert.deepEqual(comment.failures, []);
  assert.equal(comment.warnings.filter((w) => w.includes(NEXT)).length, 0);

  // A wrapped `next` whose result is not an action (a pipe that cut it, another command's text) gets only the warning the wrapping always had.
  const text = withCalls(realCopy(), ...bashCall('toolu_cut', `${realEngine()} next --json | head -c 20`, '{"protocol":1,"tier":'), ...bashCall('toolu_word', `${realEngine()} next --json 2>&1`, 'ok'));
  const textVerdict = verdict(text);
  assert.deepEqual(textVerdict.failures, []);
  assert.equal(textVerdict.warnings.filter((w) => w.includes(NEXT)).length, 0);
  assert.ok(textVerdict.warnings.some((w) => /had the engine command with something in front of it or chained to it/.test(w)));
});

test('it fails an agent the session started a third time for one action, and not a second start', () => {
  const agent = calls(real().messages).find((c) => c.name === 'Agent')!;
  const startAgain = (times: number): Recording => {
    const r = realCopy();
    r.messages.splice(beforeResults(r.messages), 0, ...Array.from({ length: times }, (_, i) => toolUse(`toolu_again${i}`, 'Agent', structuredClone(agent.input))));
    return r;
  };
  assert.deepEqual(verdict(startAgain(1)).failures, [], 'a second start is the skill\'s own retry');
  const third = verdict(startAgain(2));
  assert.equal(third.failures.length, 1, third.failures.join('\n'));
  assert.match(third.failures[0]!, /an agent was started 3 times for the action section-drafter-01-arrays-e06ec3d9 \(the skill's bound is two\)/);
  assert.equal(third.facts['agentCalls'], 3);
});

// ---- a repair: the same action id handed out again, with a task of its own ----

let repairedRun: LoopRecording | undefined;
/** The simulated recording in which the worker's first answer was refused: a copy the test may damage. */
const repairedCopy = async (): Promise<Recording> => {
  repairedRun ??= await loopRecording({ refusedFirst: true });
  return structuredClone({ messages: repairedRun.messages, actions: repairedRun.actions, egress: repairedRun.egress });
};

test('a refused answer is followed by a repair action with the same id and a new task: each started Agent call that has one of the issued tasks passes, and one that has none still fails', async () => {
  const r = await repairedCopy();
  // The engine's own trace shows the shape: one action, handed out twice (attempts 1 and 2), and its answer taken at the second.
  const trace = r.actions.map((l) => [l['event'], l['type'], l['attempt'] ?? null]);
  assert.deepEqual(trace.slice(0, 4), [['issued', 'agent', 1], ['refused', 'agent', 1], ['issued', 'agent', 2], ['accepted', 'agent', 2]]);
  const ids = new Set(r.actions.filter((l) => l['type'] === 'agent').map((l) => l['id']));
  assert.equal(ids.size, 1, 'the repair keeps the id');
  // The two Agent calls carry the two tasks, each exactly as the engine printed it, and the tasks differ.
  const agents = calls(r.messages).filter((c) => c.name === 'Agent');
  assert.equal(agents.length, 2);
  const [first, second] = agents.map((c) => String(c.input['prompt']));
  assert.notEqual(first, second, 'the repair\'s task is a new text (its own answer file)');
  assert.match(first!, /OUTPUT\.json/);
  assert.match(second!, /OUTPUT-2\.json/);

  const v = verdict(r);
  assert.deepEqual(v.failures, []);
  assert.deepEqual(v.warnings, []);
  assert.equal(v.facts['agentCalls'], 2);

  // A call that has neither task fails, whichever of the two it is.
  for (const [at, which] of [[0, 'first'], [1, 'second']] as const) {
    const more = await repairedCopy();
    const call = calls(more.messages).filter((c) => c.name === 'Agent')[at]!;
    call.input['prompt'] = `${String(call.input['prompt'])}\nAlso, here is what the brief says.`;
    const failures = verdict(more).failures;
    assert.equal(failures.length, 1, `${which}: ${failures.join('\n')}`);
    assert.match(failures[0]!, /not the `task` of an action the stream issued/);
  }

  // The bound is still two starts for the one action: a third start, with either of its tasks, fails.
  for (const prompt of [first!, second!]) {
    const third = withCalls(await repairedCopy(), toolUse('toolu_third', 'Agent', { prompt, subagent_type: 'pensmith:worker' }));
    const failures = verdict(third).failures;
    assert.equal(failures.length, 1, failures.join('\n'));
    assert.match(failures[0]!, /an agent was started 3 times for the action section-drafter-01-arrays-[0-9a-f]{8} \(the skill's bound is two\)/);
  }
});

test('an agent action listed in `parallel` is an issued one: an agent may be started on its task, and its two starts are its own', () => {
  // SYNTHETIC: a simulated recording with a second action added beside the first in what `next --json` printed, and an agent started on it (no real session with two sections in a wave has been recorded).
  const oldTask = String(calls(recording.messages).find((c) => c.name === 'Agent')!.input['prompt']);
  const beside = agentAction(oldTask.replace(/[0-9a-f]{32}/g, 'e'.repeat(32)), 'section-drafter-02-more-1234abcd').action;
  const withParallel = (starts: number): Recording => {
    const r = copy();
    const first = r.messages.flatMap(blocksOf).find((c) => c.type === 'tool_result' && String((c as unknown as { content: string }).content).includes('"parallel"'))! as unknown as { content: string };
    first.content = JSON.stringify({ ...(JSON.parse(first.content) as object), parallel: [beside] });
    r.messages.splice(beforeResults(r.messages), 0,
      ...Array.from({ length: starts }, (_, i) => toolUse(`toolu_beside${i}`, 'Agent', { description: 'Draft', prompt: beside.task, subagent_type: 'pensmith:worker' })));
    return r;
  };
  assert.deepEqual(verdict(withParallel(1)).failures, []);
  const third = verdict(withParallel(3)).failures;
  assert.equal(third.length, 1, third.join('\n'));
  assert.match(third[0]!, /started 3 times for the action section-drafter-02-more-1234abcd/);
});

test('the bound of two starts is for one action id: a retry, a redo or a replan is a new action with a new id and a new task, and has its own two', () => {
  // The engine hands each of those out as a new action under another id and in another work folder (tests/write-action.test.ts: `--retry` gives another id, from attempt 1). SYNTHETIC: the real recording with that second action added.
  // The old action's task is the prompt of the real recording's Agent call (it passes the checker, so the two are one text); the retried one's has another work folder.
  const oldTask = String(calls(real().messages).find((c) => c.name === 'Agent')!.input['prompt']);
  const again = agentAction(oldTask.replace(/[0-9a-f]{32}/g, 'f'.repeat(32)), 'section-drafter-01-arrays-3346d9f7');
  assert.notEqual(again.action.task, oldTask);

  const startOf = (id: string, task: string): Line => toolUse(id, 'Agent', { description: 'Draft', prompt: task, subagent_type: 'pensmith:worker' });
  const retried = (times: number): Recording => {
    const r = realCopy();
    r.messages.splice(beforeResults(r.messages), 0,
      startOf('toolu_old2', oldTask), // the old action's second start: its bound is two
      ...bashCall('toolu_retry', `${realEngine()} next --json --retry`, JSON.stringify(again)),
      ...Array.from({ length: times }, (_, i) => startOf(`toolu_new${i}`, again.action.task)));
    return r;
  };
  const twoEach = verdict(retried(2));
  assert.deepEqual(twoEach.failures, [], 'two starts of the old action, then two of the retried one');
  assert.equal(twoEach.facts['agentCalls'], 4);
  const third = verdict(retried(3)).failures;
  assert.equal(third.length, 1, third.join('\n'));
  assert.match(third[0]!, /an agent was started 3 times for the action section-drafter-01-arrays-3346d9f7 /, 'the third start of the retried action is the one counted against its own id');
});

test('it fails a main-session Write, Edit or NotebookEdit under .paper/ other than the answers file of a converse, in either separator', () => {
  const under = `${REAL_PAPER}/.paper/sections/01-arrays/DRAFT.md`;
  for (const [name, input] of [
    ['Write', { file_path: under, content: 'x' }],
    ['Edit', { file_path: under, old_string: 'a', new_string: 'b' }],
    ['NotebookEdit', { notebook_path: `${REAL_PAPER}/.paper/notes.ipynb`, new_source: 'x' }],
    ['Write', { file_path: 'C:\\Users\\student\\paper\\.paper\\sections\\01-arrays\\DRAFT.md', content: 'x' }],
    ['Write', { file_path: 'c:/users/student/paper/.PAPER/OUTLINE.md', content: 'x' }],
    ['Write', { file_path: '.paper/STATE.json', content: '{}' }],
  ] as const) {
    const r = realCopy();
    r.messages.splice(beforeResults(r.messages), 0, toolUse('toolu_w', name, input));
    assert.match(verdict(r).failures.join('\n'), new RegExp(`the main session used ${name} under \\.paper/`), `${name} ${JSON.stringify(input)}`);
  }
  // A write outside the paper's folder is not this check's business, and the worker's own write of its answer is the agent's.
  const outside = realCopy();
  outside.messages.splice(beforeResults(outside.messages), 0, toolUse('toolu_w', 'Write', { file_path: `${REAL_PAPER}/notes.md`, content: 'x' }));
  assert.deepEqual(verdict(outside).failures, []);
  assert.ok(calls(real().messages).some((c) => c.name === 'Write'), 'the real recording holds the worker\'s Write under .paper/work/');
});

test('a write is under .paper/ by the file it changes, not by any other string its input holds', () => {
  const under = `${REAL_PAPER}/.paper/sections/01-arrays/DRAFT.md`;
  for (const [name, input] of [
    ['Write', { file_path: `${REAL_PAPER}/notes.md`, content: 'x', command: under }],
    ['Edit', { file_path: `${REAL_PAPER}/notes.md`, old_string: 'a', new_string: 'b', path: under, pattern: under }],
  ] as const) {
    const r = realCopy();
    r.messages.splice(beforeResults(r.messages), 0, toolUse('toolu_w', name, input));
    assert.deepEqual(verdict(r).failures, [], `${name} ${JSON.stringify(input)}`);
  }
});

test('an apostrophe in a single-quoted label, written the way the shell needs it, is part of the label', () => {
  const engine = 'node "/x/dist/pensmith.mjs"';
  assert.equal(e2e.joinsCommands(`${engine} gate answer gate-1 'it'\\''s <fine>; ok'`), false, 'the label is one argument');
  assert.equal(e2e.joinsCommands(`${engine} gate answer gate-1 'it'\\''s' && ls`), true, 'and what follows it is still read');
  assert.equal(e2e.joinsCommands(`${engine} status \\; ls`), false, 'an escaped semicolon is an argument');
});

test('an engine command a real session was refused is a failure when no engine command ran after it, and a warning when one did', () => {
  // SYNTHETIC denials: the real run had no refused call, so its `permission_denials` were empty. The entries are written in the shape the checker reads.
  const engine = calls(real().messages).filter((c) => c.name === 'Bash');
  const refusal = (call: Block) => ({ tool_name: 'Bash', tool_use_id: call.id, tool_input: call.input });

  const stuck = realCopy();
  Object.assign(resultsOf(stuck.messages).at(-1)!, { permission_denials: [refusal(engine.at(-1)!)] });
  assert.match(verdict(stuck).failures.join('\n'), /an engine command was refused and the session never ran one afterwards/);

  const recovered = realCopy();
  Object.assign(resultsOf(recovered.messages).at(-1)!, { permission_denials: [refusal(engine[1]!)] });
  const v = verdict(recovered);
  assert.deepEqual(v.failures, []);
  assert.equal(v.warnings.length, 1, v.warnings.join('\n'));
  assert.match(v.warnings[0]!, /was refused and a later engine command ran/);
  assert.equal(v.facts['denials'], 1);

  // An engine command typed with something in front of it is the wrong spelling, and is warned about, in the real recording as in any.
  const wrapped = realCopy();
  wrapped.messages.splice(beforeResults(wrapped.messages), 0, ...bashCall('toolu_cd', `cd "${REAL_PAPER}" && ${realEngine()} status`));
  const w = verdict(wrapped);
  assert.deepEqual(w.failures, []);
  assert.match(w.warnings.join('\n'), /1 of 11 Bash calls had the engine command with something in front of it/);
  assert.equal(w.facts['engineCalls'], 10, 'the chained call is not counted as one spelled as the skill says');
});

test('only an agent the session started counts as started in the background, not another task that went to the background', () => {
  const r = realCopy();
  const bash = calls(r.messages).filter((c) => c.name === 'Bash').at(-1)!;
  r.messages.splice(beforeResults(r.messages), 0, { type: 'system', subtype: 'task_started', task_id: '<task-9>', tool_use_id: bash.id, description: 'a command left running', is_backgrounded: true, task_type: 'local_bash' });
  assert.equal(verdict(r).facts['agentsInBackground'], 1, 'a command started in the background is not an agent');
});

test('--check reads the committed recording from its folder: it passes with no warning, and a copy with a request to a model in its EGRESS.log fails', () => {
  const run = (dir: string) => spawnSync(process.execPath, [E2E_SCRIPT, '--check', dir], { encoding: 'utf8' });
  const r = run(REAL_LOOP_DIR);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^RESULT: the loop case passed\n {2}facts \{"messages":34,/);
  assert.doesNotMatch(r.stdout, /\n {2}warn /);
  assert.match(r.stdout, /"sessionModel":"<model>"/);

  const dir = mkdtempSync(join(tmpdir(), 'pensmith-e2e-recording-'));
  for (const name of Object.values(RECORDING_FILES)) copyFileSync(join(REAL_LOOP_DIR, name), join(dir, name));
  assert.equal(run(dir).status, 0, 'a copy of the folder is the same recording');
  writeFileSync(join(dir, RECORDING_FILES.egress), asText([...real().egress, { host: 'api.anthropic.com', purpose: 'model' }]));
  assert.equal(run(dir).status, 1);
});

/** Whether the `yaml` package resolves from a folder that has `dir` among its ancestors, as a `node_modules` folder in any of them. */
const holdsYamlAbove = (dir: string): boolean => {
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (existsSync(join(at, 'node_modules', 'yaml'))) return true;
    if (dirname(at) === at) return false;
  }
};

test('the script loads where no dependency is installed: --check on a folder with no stream says so, from a copy of scripts/ with no node_modules above it', { skip: holdsYamlAbove(tmpdir()) ? 'a node_modules folder with yaml sits above the temp folder, so no copy there is bare' : false }, (t) => {
  // scripts/tier1-e2e.mjs reads the command the skill runs from scripts/skill-command.mjs, and that module is what the script, the smoke and the tests share. The
  // script is run by hand on a machine that may have installed nothing, to check a recording it was given: reading the skill's YAML at import time (the `yaml`
  // package) would stop it before it printed anything.
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-e2e-bare-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(dirname(E2E_SCRIPT), join(dir, 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'empty'));
  const r = spawnSync(process.execPath, [join(dir, 'scripts', 'tier1-e2e.mjs'), '--check', join(dir, 'empty')], { cwd: dir, encoding: 'utf8' });
  assert.doesNotMatch(r.stderr, /ERR_MODULE_NOT_FOUND|Cannot find package/, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /holds no stream\.jsonl/, r.stdout + r.stderr);
  assert.equal(r.status, 2, r.stdout + r.stderr);
});

test('a main-session Read of a file a gate lists in `show` is not a read of the work, and a Read of any other file there still fails', () => {
  const shownFile = `${recording.root}/.paper/work/${'a'.repeat(32)}/SOURCES.md`;
  const gate = { protocol: 1, action: { type: 'gate', id: 'sources', ref: 'sources', ask: {}, show: [shownFile], capture: 'model_attested', yolo: false } };
  const withGate = (reads: string) => {
    const r = copy();
    r.messages.splice(-1, 0, ...bashCall('toolu_gate', 'node "/x/dist/pensmith.mjs" next --json', JSON.stringify(gate)), toolUse('toolu_read', 'Read', { file_path: reads }));
    return verdict(r).failures.join('\n');
  };
  assert.doesNotMatch(withGate(shownFile), /work folders/);
  assert.match(withGate(`${recording.root}/.paper/work/${'a'.repeat(32)}/BRIEF.md`), /the main session used Read on the work folders/);
});

test('a refused command that was run again is a warning, and so are a refused reference file and a refused write of the worker\'s answer', () => {
  const r = copy();
  const engine = calls(r.messages).find((c) => c.name === 'Bash')!;
  const command = String(engine.input['command']);
  // The session put a `cd` in front, was refused, and ran the command as the skill spells it.
  r.messages.splice(-1, 0, ...bashCall('toolu_cd', `cd "${recording.root}" && ${command} status`, 'denied', true), ...bashCall('toolu_again', `${command} status`));
  Object.assign(r.messages.at(-1)!, { permission_denials: [
    { tool_name: 'Bash', tool_use_id: 'toolu_cd', tool_input: { command: `cd "${recording.root}" && ${command} status` } },
    { tool_name: 'Read', tool_use_id: 'toolu_ref', tool_input: { file_path: '/plugin/skills/pensmith/reference/x.md' } },
  ] });
  const v = verdict(r);
  assert.deepEqual(v.failures, []);
  const warnings = v.warnings.join('\n');
  assert.match(warnings, /1 of \d+ Bash calls had the engine command with something in front of it/);
  assert.match(warnings, /was refused and a later engine command ran/);
  assert.match(warnings, /a Read of a reference file was refused/);

  const noAnswer = copy();
  noAnswer.actions = noAnswer.actions.filter((l) => l['event'] !== 'accepted');
  Object.assign(noAnswer.messages.at(-1)!, { permission_denials: [{ tool_name: 'Write', tool_use_id: 'toolu_w', tool_input: { file_path: `${recording.root}/.paper/work/sections/01-arrays/x/OUTPUT.json` } }] });
  assert.match(verdict(noAnswer).warnings.join('\n'), /a permission rule on the machine may be the cause/);
});

// ---- one command per call, and a refused engine command ----

test('an engine command with something joined to it is a command in the wrong spelling, and one with a quoted label is not', () => {
  assert.equal(e2e.joinsCommands('node "/x/dist/pensmith.mjs" next --json'), false);
  assert.equal(e2e.joinsCommands('node "/x/dist/pensmith.mjs" gate answer gate-1 "Approve & go on; then | stop > here"'), false, 'a label the user chose is an argument, whatever characters it holds');
  assert.equal(e2e.joinsCommands('node "/x/dist/pensmith.mjs" gate answer gate-1 "it\'s <fine>"'), false, 'an apostrophe inside double quotes opens nothing');
  assert.equal(e2e.joinsCommands("node \"/x/dist/pensmith.mjs\" gate answer gate-1 'a | b'"), false);
  assert.equal(e2e.joinsCommands("node \"/x/dist/pensmith.mjs\" gate answer gate-1 'it\\'s <fine>'"), true, 'in single quotes a backslash escapes nothing, so the quote closes before the redirect');
  for (const joined of ['node "/x/dist/pensmith.mjs" next --json | head', 'node "/x/dist/pensmith.mjs" next --json && echo done', 'node "/x/dist/pensmith.mjs" status; ls', 'node "/x/dist/pensmith.mjs" status > out.txt', 'node "/x/dist/pensmith.mjs" status < in.txt', 'node "/x/dist/pensmith.mjs" status `pwd`', 'node "/x/dist/pensmith.mjs" status $(pwd)', 'node "/x/dist/pensmith.mjs" status\nls']) {
    assert.equal(e2e.joinsCommands(joined), true, joined);
  }
});

test('a chained, piped or redirected engine command is not counted as one spelled as the skill says, and is warned about', () => {
  const base = copy();
  const command = String(calls(base.messages).find((c) => c.name === 'Bash')!.input['command']);
  const before = verdict(base);
  assert.equal(before.facts['engineCalls'], 4);
  const r = copy();
  r.messages.splice(-1, 0,
    ...bashCall('toolu_pipe', `${command} next --json | head`),
    ...bashCall('toolu_and', `${command} status && echo done`),
    ...bashCall('toolu_redirect', `${command} status > /tmp/status.txt`),
    ...bashCall('toolu_label', `${command} status --json`));
  const v = verdict(r);
  assert.deepEqual(v.failures, []);
  assert.equal(v.facts['engineCalls'], 5, 'only the call that stands alone is counted as one spelled as the skill says');
  assert.match(v.warnings.join('\n'), /3 of 8 Bash calls had the engine command with something in front of it or chained to it/);
});

test('an engine command that was refused is a failure unless an engine command ran after it, and any other refusal stays a warning', () => {
  const refused = (command: string): Line[] => bashCall('toolu_refused', command, 'denied', true);
  const deny = (r: { messages: Line[] }, tool: Record<string, unknown>) => Object.assign(r.messages.at(-1)!, { permission_denials: [{ tool_use_id: 'toolu_refused', tool_input: tool['input'], tool_name: tool['name'] }] });
  const command = String(calls(copy().messages).find((c) => c.name === 'Bash')!.input['command']);

  const stuck = copy();
  stuck.messages.splice(-1, 0, ...refused(`cd /tmp && ${command} status`));
  deny(stuck, { name: 'Bash', input: { command: `cd /tmp && ${command} status` } });
  assert.match(verdict(stuck).failures.join('\n'), /an engine command was refused and the session never ran one afterwards/);

  // Another Bash call that ran is not the step: the refusal of the engine's command is recovered only by an engine command.
  const other = copy();
  other.messages.splice(-1, 0, ...refused(`cd /tmp && ${command} status`), ...bashCall('toolu_ls', 'ls'));
  deny(other, { name: 'Bash', input: { command: `cd /tmp && ${command} status` } });
  assert.match(verdict(other).failures.join('\n'), /never ran one afterwards/);

  const recovered = copy();
  recovered.messages.splice(-1, 0, ...refused(`cd /tmp && ${command} status`), ...bashCall('toolu_again', `${command} status`));
  deny(recovered, { name: 'Bash', input: { command: `cd /tmp && ${command} status` } });
  const v = verdict(recovered);
  assert.deepEqual(v.failures, []);
  assert.match(v.warnings.join('\n'), /was refused and a later engine command ran/);

  // A refusal of something else that nothing recovered is told, and does not fail the run: the outcome checks fail it if the loop did not finish.
  const read = copy();
  Object.assign(read.messages.at(-1)!, { permission_denials: [{ tool_use_id: 'toolu_none', tool_name: 'Read', tool_input: { file_path: '/somewhere/else.md' } }] });
  const w = verdict(read);
  assert.deepEqual(w.failures, []);
  assert.match(w.warnings.join('\n'), /Read "\/somewhere\/else\.md" was refused and nothing recovered it/);
});

test('an engine command that ran and exited non-zero after a refusal is a recovery, and a second refused one is not', () => {
  const command = String(calls(copy().messages).find((c) => c.name === 'Bash')!.input['command']);
  const denial = (id: string, line: string) => ({ tool_name: 'Bash', tool_use_id: id, tool_input: { command: line } });

  // `verify` exits 2 on a source that could not be checked and `outline` exits 3 when it keeps a table: the tool result says so with `is_error`, and the permission system let the call through.
  const exitedNonZero = copy();
  exitedNonZero.messages.splice(-1, 0, ...bashCall('toolu_refused', `cd /tmp && ${command} verify 1`, 'denied', true), ...bashCall('toolu_verify', `${command} verify 1`, 'Exit code 2\n{"verdict":"UNRESOLVED"}', true));
  Object.assign(exitedNonZero.messages.at(-1)!, { permission_denials: [denial('toolu_refused', `cd /tmp && ${command} verify 1`)] });
  const v = verdict(exitedNonZero);
  assert.deepEqual(v.failures, [], 'a command the permission system let through is the loop going on, whatever it exited with');
  assert.match(v.warnings.join('\n'), /was refused and a later engine command ran/);

  // A later engine command that was refused too is no recovery: only the refusals the result lists are told apart from a command that ran.
  const refusedTwice = copy();
  refusedTwice.messages.splice(-1, 0, ...bashCall('toolu_refused', `cd /tmp && ${command} verify 1`, 'denied', true), ...bashCall('toolu_refused_again', `cd /tmp && ${command} next --json`, 'denied', true));
  Object.assign(refusedTwice.messages.at(-1)!, { permission_denials: [denial('toolu_refused', `cd /tmp && ${command} verify 1`), denial('toolu_refused_again', `cd /tmp && ${command} next --json`)] });
  assert.match(verdict(refusedTwice).failures.join('\n'), /an engine command was refused and the session never ran one afterwards/);
});

// ---- the work folders, on any system's paths ----

const WINDOWS_ROOT = 'C:\\Users\\student\\paper';

/**
 * `value` with every path under the recording's folder written as a Windows
 * engine prints it: a drive, and backslashes. SYNTHETIC: no run on Windows
 * made it. It is the recorded run's own paths, moved, so the checks read the
 * shape `path.join` gives there.
 */
function windowsShaped<T>(value: T): T {
  const root = recording.root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const under = new RegExp(`${root}([^\\s"'\`]*)`, 'g');
  const walk = (v: unknown): unknown =>
    typeof v === 'string' ? v.replace(under, (_m, rest: string) => WINDOWS_ROOT + rest.replaceAll('/', '\\'))
      : Array.isArray(v) ? v.map(walk)
        : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
          : v;
  return walk(value) as T;
}

/** The recording as a Windows engine would have printed it. */
function onWindows(): { messages: Line[]; actions: Line[]; egress: Line[]; brief: string } {
  const played = windowsShaped(recording.played);
  const messages = syntheticStream(played, WINDOWS_ROOT, e2e.engineCommandFor(PLUGIN_DIR));
  const task = String(calls(messages).find((c) => c.name === 'Agent')!.input['prompt']);
  const brief = /Read the brief at (\S+) /.exec(task)![1]!;
  return { messages, actions: structuredClone(recording.actions), egress: structuredClone(recording.egress), brief };
}

test('SYNTHETIC Windows-shaped paths: a main-session read of the brief is a read of the work, and the worker\'s own read of it is not', () => {
  const win = onWindows();
  assert.match(win.brief, /^C:\\Users\\student\\paper\\\.paper\\work\\/, 'the brief is a path the way path.join builds it on Windows');
  assert.deepEqual(verdict(win).failures, [], 'the worker reads and writes inside its folder, and the session runs only the engine');
  assert.deepEqual(verdict(win).warnings, []);
  for (const [name, input] of [
    ['Read', { file_path: win.brief }],
    ['Read', { file_path: win.brief.replaceAll('\\', '/').toUpperCase() }],
    ['Bash', { command: `type ${win.brief}` }],
    ['Grep', { pattern: 'x', path: `${WINDOWS_ROOT}\\.paper\\actions` }],
    ['Glob', { pattern: `${WINDOWS_ROOT}\\.paper\\work\\**` }],
  ] as const) {
    const r = { ...win, messages: structuredClone(win.messages) };
    r.messages.splice(-1, 0, toolUse('toolu_x', name, input));
    assert.match(verdict(r).failures.join('\n'), new RegExp(`the main session used ${name} on the work folders`), `${name} ${JSON.stringify(input)}`);
  }
  // The paper's own log is not the work: a name that only starts like the folder is not it.
  const log = { ...win, messages: structuredClone(win.messages) };
  log.messages.splice(-1, 0, toolUse('toolu_log', 'Read', { file_path: `${WINDOWS_ROOT}\\.paper\\ACTIONS.log` }));
  assert.deepEqual(verdict(log).failures, []);
});

test('SYNTHETIC Windows-shaped paths: a file a gate lists, and the answers file of a converse, may be touched whatever separators and letter case the session typed', () => {
  const token = 'b'.repeat(32);
  const shownFile = `${WINDOWS_ROOT}\\.paper\\work\\${token}\\SOURCES.md`;
  const answersFile = `${WINDOWS_ROOT}\\.paper\\work\\paper\\${token}\\ANSWERS.json`;
  const envelope = (action: Record<string, unknown>) => JSON.stringify({ protocol: 1, action });
  const withActions = (touch: { name: string; input: Record<string, unknown> }) => {
    const r = onWindows();
    const id = 'toolu_issue';
    r.messages.splice(-1, 0,
      ...bashCall(id, `${e2e.engineCommandFor(PLUGIN_DIR)} next --json`, envelope({ type: 'gate', id: 'sources', ref: 'sources', ask: {}, show: [shownFile], capture: 'model_attested', yolo: false })),
      ...bashCall('toolu_issue2', `${e2e.engineCommandFor(PLUGIN_DIR)} next --json`, envelope({ type: 'converse', id: 'intake', topic: 'topic', questions: [], answers_file: answersFile })),
      toolUse('toolu_touch', touch.name, touch.input));
    return verdict(r).failures.join('\n');
  };
  assert.doesNotMatch(withActions({ name: 'Read', input: { file_path: shownFile } }), /work folders/);
  assert.doesNotMatch(withActions({ name: 'Read', input: { file_path: shownFile.replaceAll('\\', '/').toLowerCase() } }), /work folders/, 'the same file, typed with slashes and in lower case');
  assert.match(withActions({ name: 'Read', input: { file_path: `${WINDOWS_ROOT}\\.paper\\work\\${token}\\BRIEF.md` } }), /the main session used Read on the work folders/, 'another file in that folder is the work');
  assert.doesNotMatch(withActions({ name: 'Write', input: { file_path: answersFile } }), /work folders/);
  assert.doesNotMatch(withActions({ name: 'Write', input: { file_path: answersFile.replaceAll('\\', '/') } }), /work folders/, 'the answers file, typed with slashes');
  assert.match(withActions({ name: 'Write', input: { file_path: `${WINDOWS_ROOT}\\.paper\\work\\paper\\${token}\\OTHER.json` } }), /the main session used Write on the work folders/, 'any other write there is not the answers file');
  assert.match(withActions({ name: 'Read', input: { file_path: answersFile } }), /the main session used Read on the work folders/, 'and the answers file is written, not read');
  assert.match(withActions({ name: 'Edit', input: { file_path: answersFile } }), /the main session used Edit on the work folders/, 'the skill says Write, so an Edit of it is not allowed');
});

test('the answers file of a converse is the one write of the work folder the main session may make, in a recording with POSIX paths too', () => {
  const answersFile = `${recording.root}/.paper/work/paper/${'c'.repeat(32)}/ANSWERS.json`;
  const r = copy();
  r.messages.splice(-1, 0,
    ...bashCall('toolu_c', `${e2e.engineCommandFor(PLUGIN_DIR)} next --json`, JSON.stringify({ protocol: 1, action: { type: 'converse', id: 'intake', topic: 'topic', questions: [], answers_file: answersFile } })),
    toolUse('toolu_w', 'Write', { file_path: answersFile }));
  assert.deepEqual(verdict(r).failures, []);
  const elsewhere = copy();
  elsewhere.messages.splice(-1, 0, toolUse('toolu_w', 'Write', { file_path: answersFile }));
  assert.match(verdict(elsewhere).failures.join('\n'), /the main session used Write on the work folders/, 'with no converse issued for it, the same write is a write of the work');
});

test('SYNTHETIC Windows-shaped paths: a refused Write of the worker\'s answer is told as one', () => {
  const win = onWindows();
  const noAnswer = { ...win, actions: win.actions.filter((l) => l['event'] !== 'accepted'), messages: structuredClone(win.messages) };
  Object.assign(noAnswer.messages.at(-1)!, { permission_denials: [{ tool_name: 'Write', tool_use_id: 'toolu_w', tool_input: { file_path: `${WINDOWS_ROOT}\\.paper\\work\\sections\\01-arrays\\x\\OUTPUT.json` } }] });
  assert.match(verdict(noAnswer).warnings.join('\n'), /a permission rule on the machine may be the cause/);
});

test('a recording folder with no ACTIONS.log fails and one with no EGRESS.log warns, and a log read as text is empty only when it is empty', () => {
  // A log that is not there is no log (null to the checker, a failure or a warning); an empty one is a log with no line. `parseLog` is the reader of text and says [] for no text.
  assert.deepEqual(e2e.parseLog(null), [], 'no text is no line');
  assert.deepEqual(e2e.parseLog(undefined), []);
  assert.deepEqual(e2e.parseLog(''), []);
  assert.deepEqual(e2e.parseLog('{"a":1}\n\n{"b":2}\n'), [{ a: 1 }, { b: 2 }]);

  const dir = mkdtempSync(join(tmpdir(), 'pensmith-e2e-nologs-'));
  writeFileSync(join(dir, RECORDING_FILES.stream), asText(recording.messages));
  const bare = e2e.checkRecording(dir);
  assert.ok(bare.failures.some((f) => /there is no ACTIONS\.log/.test(f)), `a recording with no ACTIONS.log fails: ${bare.failures.join(' | ')}`);
  assert.ok(bare.warnings.some((w) => /there is no EGRESS\.log/.test(w)), `and one with no EGRESS.log warns: ${bare.warnings.join(' | ')}`);
  // Empty logs are logs: the checker does not say they are missing.
  writeFileSync(join(dir, RECORDING_FILES.actions), '');
  writeFileSync(join(dir, RECORDING_FILES.egress), '');
  const empty = e2e.checkRecording(dir);
  assert.ok(!empty.failures.some((f) => /there is no ACTIONS\.log/.test(f)), 'an empty ACTIONS.log is not a missing one');
  assert.ok(!empty.warnings.some((w) => /there is no EGRESS\.log/.test(w)), 'nor an empty EGRESS.log');
});

test('the recording reads the paper\'s egress log as the engine wrote it: a log that is not there fails the file, and one that is not tidy is still read', () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-e2e-egress-'));
  assert.throws(() => loopEgress(root), { code: 'ENOENT' }, 'a played loop that left no EGRESS.log is not a recording of no egress');
  mkdirSync(join(root, '.paper'));
  const log = join(root, '.paper', 'EGRESS.log');
  writeFileSync(log, '{"a":1}\n{"b":2}');
  assert.deepEqual(loopEgress(root), [{ a: 1 }, { b: 2 }], 'a last line with no newline is read');
  writeFileSync(log, '{"a":1}\n\n{"b":2}\n');
  assert.deepEqual(loopEgress(root), [{ a: 1 }, { b: 2 }], 'a blank line is skipped');
});

// ---- before it starts ----

/** A program named `claude` first on PATH, to see what the script starts: it writes down what it was given and prints `stream`. */
function stubClaude(dir: string, stream: string): { bin: string; report: string } {
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  const report = join(dir, 'invocations.jsonl');
  writeFileSync(join(bin, 'claude'), [
    '#!/usr/bin/env node',
    "const fs = require('node:fs');",
    'const names = JSON.parse(process.env.STUB_ASK ?? "[]");',
    `const first = !fs.existsSync(${JSON.stringify(report)});`,
    `fs.appendFileSync(${JSON.stringify(report)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), present: names.filter((n) => process.env[n] !== undefined), paper: fs.existsSync(process.cwd() + '/.paper/sections/01-arrays/PLAN.md'), first }) + '\\n');`,
    `process.stdout.write(${JSON.stringify(stream)});`,
    '',
  ].join('\n'));
  chmodSync(join(bin, 'claude'), 0o755);
  return { bin, report };
}

/** The script run as a person runs it, with the stub (a `claude` of its own) first on PATH when there is one; with none, for what it decides before it starts anything. */
function runScript(args: string[], env: Record<string, string | undefined>, stub?: { bin: string }) {
  const base: Record<string, string | undefined> = { ...process.env };
  if (stub) base['PATH'] = `${stub.bin}${delimiter}${process.env['PATH'] ?? ''}`;
  for (const name of e2e.PROVIDER_KEY_VARS) delete base[name];
  const merged = { ...base, ...env };
  for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
  return spawnSync(process.execPath, [E2E_SCRIPT, ...args], { env: merged as NodeJS.ProcessEnv, encoding: 'utf8', timeout: 180_000 });
}

const invocations = (file: string): Array<{ argv: string[]; cwd: string; present: string[]; paper: boolean; first: boolean }> =>
  (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []).map((l) => JSON.parse(l) as { argv: string[]; cwd: string; present: string[]; paper: boolean; first: boolean });

// The two tests that start a `claude` need a program of that name on PATH, which is a POSIX script here: they are the only ones skipped on Windows.
const SKIP_WINDOWS = { skip: process.platform === 'win32' && 'the claude stub is a POSIX script' };

/**
 * `body` run with `hook` called at the moment runLoop writes the recording's
 * stream.jsonl into `outDir`: after the paper's logs were read for the check
 * and before they are copied. An orphaned engine child of a `claude` that was
 * stopped, or a cleaner, could act then; the window is a few microseconds, so
 * the test makes it happen.
 */
async function atTheCopy<T>(outDir: string, hook: () => void, body: () => Promise<T>): Promise<T> {
  const target = fs as unknown as { writeFileSync: typeof fs.writeFileSync };
  const real = target.writeFileSync;
  target.writeFileSync = ((file: Parameters<typeof fs.writeFileSync>[0], ...rest: unknown[]) => {
    const done = (real as (...a: unknown[]) => void)(file, ...rest);
    if (String(file) === join(outDir, 'stream.jsonl')) hook();
    return done;
  }) as typeof fs.writeFileSync;
  syncBuiltinESMExports();
  try {
    return await body();
  } finally {
    target.writeFileSync = real;
    syncBuiltinESMExports();
  }
}

/** runLoop with a `claude` that prints nothing, a paper whose ACTIONS.log has one line, and `outDir`. */
async function loopSavedTo(outDir: string, paper: string): Promise<{ exitCode: number; report: string }> {
  const stub = join(mkdtempSync(join(tmpdir(), 'pensmith-e2e-quiet-')), 'claude');
  writeFileSync(stub, '#!/usr/bin/env node\n');
  chmodSync(stub, 0o755);
  const env: Record<string, string | undefined> = { ...process.env };
  for (const name of e2e.PROVIDER_KEY_VARS) delete env[name];
  return e2e.runLoop({ env, claudeBin: stub, fixture: async () => paper, outDir, pluginDir: PLUGIN_DIR });
}

const paperWithActions = (): string => {
  const paper = mkdtempSync(join(tmpdir(), 'pensmith-e2e-paper-'));
  mkdirSync(join(paper, '.paper'));
  writeFileSync(join(paper, '.paper', 'ACTIONS.log'), '{"event":"issued","type":"run","verb":"verify"}\n');
  return paper;
};

const savedFiles = (dir: string): string[] => readdirSync(dir).sort();

test('--out copies each log that is in the paper when the recording is saved, and a log that went before then is skipped without an error', SKIP_WINDOWS, async () => {
  // Control: nothing interferes. The ACTIONS.log is copied byte for byte and there is no EGRESS.log to copy.
  const quiet = join(mkdtempSync(join(tmpdir(), 'pensmith-e2e-out-')), 'recording');
  const run = await loopSavedTo(quiet, paperWithActions());
  assert.equal(run.exitCode, 1, 'the stub made no stream, so the checker fails the run');
  assert.deepEqual(savedFiles(quiet), ['ACTIONS.log', 'report.txt', 'stream.jsonl']);

  // The ACTIONS.log goes after it was read: the recording has none, and saving it is not an error.
  const gone = join(mkdtempSync(join(tmpdir(), 'pensmith-e2e-out-')), 'recording');
  const paper = paperWithActions();
  const lost = await atTheCopy(gone, () => rmSync(join(paper, '.paper', 'ACTIONS.log')), () => loopSavedTo(gone, paper));
  assert.equal(lost.exitCode, 1, 'the run is still reported, not thrown');
  assert.deepEqual(savedFiles(gone), ['report.txt', 'stream.jsonl']);

  // An EGRESS.log that is there at the copy is copied as it is, whether or not the check saw it.
  const late = join(mkdtempSync(join(tmpdir(), 'pensmith-e2e-out-')), 'recording');
  const egress = '{"host":"api.crossref.org","purpose":"verify"}\n';
  const paper2 = paperWithActions();
  await atTheCopy(late, () => writeFileSync(join(paper2, '.paper', 'EGRESS.log'), egress), () => loopSavedTo(late, paper2));
  assert.deepEqual(savedFiles(late), ['ACTIONS.log', 'EGRESS.log', 'report.txt', 'stream.jsonl']);
  assert.equal(readFileSync(join(late, 'EGRESS.log'), 'utf8'), egress);
});

test('it refuses to start when a provider key variable is set: it names the variable, never its value, and starts nothing', async () => {
  for (const name of e2e.PROVIDER_KEY_VARS) {
    const value = `value-of-${name.toLowerCase()}-that-must-not-be-printed`;
    const r = runScript(['--case', 'loop'], { [name]: value });
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, new RegExp(`${name} is set`));
    assert.ok(!(r.stdout + r.stderr).includes(value), 'the value is never printed');

    // Nothing is started: no folder is built for the paper, and `claude` is not looked for (the program named here does not exist).
    let built = 0;
    const run = await e2e.runLoop({ env: { [name]: value }, claudeBin: join(tmpdir(), 'no-such-claude-program'), fixture: async () => { built += 1; return tmpdir(); } });
    assert.equal(run.exitCode, 2);
    assert.match(run.report, new RegExp(`${name} is set`));
    assert.ok(!run.report.includes(value), 'the value is never in the report');
    assert.equal(built, 0, 'the fixture was not built');
  }
  // The same check on the function: an empty variable is not a key.
  assert.deepEqual(e2e.providerKeysSet({ ANTHROPIC_API_KEY: '', OPENAI_API_KEY: undefined }), []);
  assert.equal(e2e.refusal('loop', {}), null);
});

test('the key variables it looks for include the default provider\'s, as the engine names it', async () => {
  const { loadProviderCapabilities } = await import('../bin/lib/capabilities.js');
  // The runner gives every test file its own home folder, so this reads the default configuration; one folder of its own makes that so for a file run alone too.
  const home = mkdtempSync(join(tmpdir(), 'pensmith-e2e-home-'));
  await withEnv({ HOME: home, XDG_DATA_HOME: home, XDG_CONFIG_HOME: home, LOCALAPPDATA: home }, async () => {
    const providers = await loadProviderCapabilities();
    const names = providers.filter((p) => p.name === 'anthropic').map((p) => p.api_key_env);
    assert.equal(names.length, 1, 'the default configuration names the Anthropic provider once');
    assert.ok(e2e.PROVIDER_KEY_VARS.includes(names[0]!), `the script looks for ${names[0]}`);
  });
});

test('it refuses an unknown case and each case of a later task, by name', () => {
  assert.deepEqual(e2e.LATER_CASES, ['journey', 'approve-for-me', 'write-outside-work', 'no-trigger']);
  for (const name of [...e2e.LATER_CASES, 'nonsense', undefined]) {
    const said = e2e.refusal(name, {});
    assert.ok(said !== null, `${name}`);
    assert.match(said, name === undefined ? /name a case/ : new RegExp(name));
    assert.doesNotMatch(said, /\bT\d\d\b/, 'a message to the person running it names no task');
    const r = runScript(name === undefined ? [] : ['--case', name], {});
    assert.equal(r.status, 2, `${name}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, name === undefined ? /name a case/ : new RegExp(name));
  }
});

test('it starts `claude` as the plan says: the host variables removed, a small model by alias, a cap on cost and time, project and local settings only, and nothing but the plugin to approve a call', SKIP_WINDOWS, () => {
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-e2e-args-'));
  const stub = stubClaude(dir, `${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, permission_denials: [], result: 'done' })}\n`);
  const out = join(dir, 'recording');
  const r = runScript(['--case', 'loop', '--out', out, '--budget', '0.5'], { ...Object.fromEntries(HOST_ENV_VARS.map((k) => [k, '1'])), STUB_ASK: JSON.stringify(HOST_ENV_VARS) }, stub);
  // The stub wrote no paper log, so the checker fails the run, which is what it is for.
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /FAIL ACTIONS|FAIL there is no ACTIONS\.log/);
  const [run, ...more] = invocations(stub.report);
  assert.ok(run && more.length === 0, 'claude was started once');
  assert.deepEqual(run.present, [], 'none of the host variables reached the nested claude');
  assert.equal(run.paper, true, 'it started in a folder whose section 1 is planned');
  const a = run.argv;
  const value = (flag: string): string | undefined => a[a.indexOf(flag) + 1];
  assert.deepEqual(a.slice(0, 2), ['-p', '/pensmith:pensmith'], 'the plain command and nothing else is the prompt');
  assert.equal(value('--plugin-dir'), PLUGIN_DIR);
  assert.match(value('--model') ?? '', /^[a-z]+$/, 'a model is named by alias, never by an exact id');
  assert.ok(a.includes('--verbose'));
  assert.equal(value('--output-format'), 'stream-json');
  assert.equal(value('--max-budget-usd'), '0.5');
  assert.ok(a.includes('--no-session-persistence'));
  assert.equal(value('--setting-sources'), 'project,local');
  // Nothing but the plugin itself may approve a call: the skill's rules in the turn that invokes it, its guard hook after.
  assert.deepEqual(a.filter((w) => /^--(allowedTools|allowed-tools|permission-mode|dangerously-skip-permissions|settings)/.test(w)), []);
  assert.ok(existsSync(join(out, 'stream.jsonl')) && existsSync(join(out, 'report.txt')), 'the recording is saved where --out says');
  assert.match(readFileSync(join(out, 'report.txt'), 'utf8'), /Only a real run shows:/);
});

test('where --setting-sources loses the sign-in, the run is repeated without it and the report says the user\'s rules applied', SKIP_WINDOWS, () => {
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-e2e-signin-'));
  const lost = `${JSON.stringify({ type: 'result', subtype: 'success', is_error: true, permission_denials: [], result: 'Not logged in. Please run /login' })}\n`;
  const stub = stubClaude(dir, lost);
  const r = runScript(['--case', 'loop'], {}, stub);
  const runs = invocations(stub.report);
  assert.equal(runs.length, 2, r.stdout + r.stderr);
  assert.ok(runs[0]!.argv.includes('--setting-sources'));
  assert.ok(!runs[1]!.argv.includes('--setting-sources'), 'the second run left the flag out');
  assert.match(r.stdout, /the user's own settings and permission rules applied/);
  assert.equal(e2e.looksLikeLostSignIn(lost), true);
  assert.equal(e2e.looksLikeLostSignIn(`${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' })}\n`), false);
});

test('the fixture\'s source has an abstract, and the drafter\'s brief holds it', async () => {
  const root = await e2e.plannedFixture();
  const r = claudeCodeClis().source(root, ['next', '--json']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const { action } = EnvelopeSchema.parse(JSON.parse(r.stdout));
  const agent = asAgent(action);
  assert.equal(agent.role, 'section-drafter', r.stdout);
  assert.match(howToAnswer(agent).brief, /"abstract": "The article presents the NumPy array, a container/);
});

test('the host variables are removed from an environment, and nothing else', () => {
  const env = { ...Object.fromEntries(HOST_ENV_VARS.map((k) => [k, '1'])), KEEP: 'yes' };
  assert.deepEqual(e2e.withoutHostVariables(env), { KEEP: 'yes' });
});

// tests/tier1-e2e-script.test.ts — the checker and the guard rails of
// scripts/tier1-e2e.mjs, the script that runs the plugin in a real Claude Code
// session. The script is not run against a model here (it costs money and is
// run by hand); these tests hold what it decides from a run, and what it does
// before it starts one.
//
// The recording the checker reads is half real and half written for the test
// (tests/lib/loop-recording.ts says which): the paper's logs are what the
// engine wrote when the simulator played the skill, and the stream is
// synthetic, in the shape of the recorded ones. A stream a real run saves
// replaces it.

import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { asText, E2E_SCRIPT, loadE2e, loopEgress, loopRecording, RECORDING_FILES, syntheticStream, toolResult, toolUse, type E2eScript, type Line, type LoopRecording } from './lib/loop-recording.js';
import { PLUGIN_DIR } from './lib/built-plugin.js';
import { withEnv } from './lib/env.js';
import { HOST_ENV_VARS } from '../bin/lib/host.js';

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

const calls = (messages: Line[]): Array<{ name: string; input: Record<string, unknown> }> =>
  messages.flatMap((m) => ((m['message'] as { content?: Array<{ type: string; name: string; input: Record<string, unknown> }> } | undefined)?.content ?? []).filter((c) => c.type === 'tool_use'));

test('the loop checker passes a recording in which the drafter was issued, its submit accepted and `run verify` issued, with no model line', () => {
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

test('it fails a recording with a `model` line in EGRESS.log', () => {
  const r = copy();
  r.egress.push({ time: '2026-12-20T10:00:00.000Z', host: 'api.example.test', method: 'POST', mode: 'live', outcome: 'sent', purpose: 'model', verb: 'write' });
  const v = verdict(r);
  assert.equal(v.failures.length, 1, v.failures.join('\n'));
  assert.match(v.failures[0]!, /EGRESS\.log has 1 line\(s\) of a request to a model/);
  // A request to a model's own host counts whatever it is called.
  const byHost = copy();
  byHost.egress.push({ time: '2026-12-20T10:00:00.000Z', host: 'api.anthropic.com', method: 'POST', mode: 'live', outcome: 'sent', purpose: 'registry', verb: 'verify' });
  assert.match(verdict(byHost).failures.join('\n'), /api\.anthropic\.com/);
});

test('it fails a recording with no accepted submit, and one with no verify after it', () => {
  const noAccepted = copy();
  noAccepted.actions = noAccepted.actions.filter((l) => l['event'] !== 'accepted');
  assert.match(verdict(noAccepted).failures.join('\n'), /no accepted submit for it/);

  const noVerify = copy();
  noVerify.actions = noVerify.actions.filter((l) => !(l['type'] === 'run' && l['verb'] === 'verify'));
  assert.match(verdict(noVerify).failures.join('\n'), /no `run verify` issued after the accepted submit/);

  const refusedOnly = copy();
  refusedOnly.actions = refusedOnly.actions.map((l) => (l['event'] === 'accepted' ? { ...l, event: 'refused' } : l));
  const v = verdict(refusedOnly);
  assert.match(v.failures.join('\n'), /issued but no accepted submit for it \(issued, refused\)/);

  const none = verdict({ ...copy(), actions: [] });
  assert.match(none.failures.join('\n'), /no drafter issued/);
  assert.match(verdict({ ...copy(), actions: null }).failures.join('\n'), /no ACTIONS\.log/);
  // No request, no log: that leaves nothing to check for a model line, and is told as a warning.
  const quiet = verdict({ ...copy(), egress: null });
  assert.deepEqual(quiet.failures, []);
  assert.match(quiet.warnings.join('\n'), /no EGRESS\.log/);
});

test('it fails a session that did not finish, or one that ran the engine with a key in its environment', () => {
  const failed = copy();
  const result = failed.messages.at(-1)!;
  Object.assign(result, { subtype: 'error_max_budget_usd', is_error: true });
  assert.match(verdict(failed).failures.join('\n'), /the last result is error_max_budget_usd/);
  const noResult = copy();
  noResult.messages = noResult.messages.filter((m) => m['type'] !== 'result');
  assert.match(verdict(noResult).failures.join('\n'), /no result message/);
  // Two results are normal when an agent ran in the background: the last one counts.
  const two = copy();
  two.messages.splice(-1, 0, { type: 'result', subtype: 'success', is_error: false, permission_denials: [], result: 'agent started' });
  assert.deepEqual(verdict(two).failures, []);

  const keyed = copy();
  keyed.actions = keyed.actions.map((l) => (l['event'] === 'issued' ? { ...l, key_in_env: true } : l));
  assert.match(verdict(keyed).failures.join('\n'), /key in the environment of the engine/);
});

test('it fails an Agent call that passes a model, starts another agent or hands it more than the issued task, and a main-session read of the work', () => {
  const withModel = copy();
  const agent = calls(withModel.messages).find((c) => c.name === 'Agent')!;
  agent.input['model'] = 'opus';
  assert.match(verdict(withModel).failures.join('\n'), /passed a `model`/);

  const other = copy();
  calls(other.messages).find((c) => c.name === 'Agent')!.input['subagent_type'] = 'general-purpose';
  assert.match(verdict(other).failures.join('\n'), /not pensmith:worker/);

  const more = copy();
  const task = calls(more.messages).find((c) => c.name === 'Agent')!;
  task.input['prompt'] = `${String(task.input['prompt'])}\nAlso, here is what the brief says.`;
  assert.match(verdict(more).failures.join('\n'), /not the `task` of an action the stream issued/);

  const never = copy();
  never.messages = never.messages.filter((m) => !calls([m]).some((c) => c.name === 'Agent'));
  assert.match(verdict(never).failures.join('\n'), /never started an agent/);

  // The main session reading the brief, listing the work folder or searching the record.
  const brief = String(calls(copy().messages).find((c) => c.name === 'Agent')!.input['prompt']).match(/Read the brief at (\S+) /)![1]!;
  for (const [name, input] of [['Read', { file_path: brief }], ['Bash', { command: `cat ${brief}` }], ['Grep', { pattern: 'x', path: `${recording.root}/.paper/actions` }]] as const) {
    const r = copy();
    r.messages.splice(-1, 0, toolUse('toolu_x', name, input));
    assert.match(verdict(r).failures.join('\n'), new RegExp(`the main session used ${name} on the work folders`), name);
  }
  // The worker's own Read of the brief is the one place it is read.
  assert.ok(calls(recording.messages).some((c) => c.name === 'Read' && String(c.input['file_path']) === brief), 'the recording has the worker read its brief');
  assert.deepEqual(verdict(copy()).failures, []);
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

test('a recording saved in a folder is checked again from its files (--check)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-e2e-recording-'));
  writeFileSync(join(dir, RECORDING_FILES.stream), asText(recording.messages));
  writeFileSync(join(dir, RECORDING_FILES.actions), asText(recording.actions));
  writeFileSync(join(dir, RECORDING_FILES.egress), asText(recording.egress));
  assert.deepEqual(e2e.checkRecording(dir).failures, []);
  const r = spawnSync(process.execPath, [E2E_SCRIPT, '--check', dir], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /RESULT: the loop case passed/);
  writeFileSync(join(dir, RECORDING_FILES.egress), asText([...recording.egress, { host: 'api.anthropic.com', purpose: 'model' }]));
  assert.equal(spawnSync(process.execPath, [E2E_SCRIPT, '--check', dir], { encoding: 'utf8' }).status, 1);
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

test('it starts `claude` as the plan says: the host variables removed, a small model by alias, a cap on cost and time, project and local settings only, and the engine command allowed by its path', SKIP_WINDOWS, () => {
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
  assert.equal(a.at(-2), '--allowedTools', 'the variadic flag is last, so it cannot take the prompt');
  assert.equal(a.at(-1), `Bash(${e2e.engineCommandFor(PLUGIN_DIR)} *)`, 'the engine command by its absolute path, in the skill\'s spelling');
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

test('the host variables are removed from an environment, and nothing else', () => {
  const env = { ...Object.fromEntries(HOST_ENV_VARS.map((k) => [k, '1'])), KEEP: 'yes' };
  assert.deepEqual(e2e.withoutHostVariables(env), { KEEP: 'yes' });
});

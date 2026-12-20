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
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { asText, E2E_SCRIPT, loadE2e, loopRecording, PLUGIN_DIR, RECORDING_FILES, type E2eScript, type Line, type LoopRecording } from './lib/loop-recording.js';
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
    r.messages.splice(-1, 0, { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'toolu_x', name, input }] } });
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
    const id = 'toolu_gate';
    r.messages.splice(-1, 0,
      { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'node "/x/dist/pensmith.mjs" next --json' } }] } },
      { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id, content: JSON.stringify(gate) }] } },
      { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'toolu_read', name: 'Read', input: { file_path: reads } }] } });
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
  r.messages.splice(-1, 0,
    { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'toolu_cd', name: 'Bash', input: { command: `cd "${recording.root}" && ${command} status` } }] } },
    { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_cd', content: 'denied', is_error: true }] } },
    { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'toolu_again', name: 'Bash', input: { command: `${command} status` } }] } },
    { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_again', content: 'ok' }] } });
  Object.assign(r.messages.at(-1)!, { permission_denials: [
    { tool_name: 'Bash', tool_use_id: 'toolu_cd', tool_input: { command: `cd "${recording.root}" && ${command} status` } },
    { tool_name: 'Read', tool_use_id: 'toolu_ref', tool_input: { file_path: '/plugin/skills/pensmith/reference/x.md' } },
  ] });
  const v = verdict(r);
  assert.deepEqual(v.failures, []);
  const warnings = v.warnings.join('\n');
  assert.match(warnings, /1 of \d+ Bash calls had the engine command with something in front of it/);
  assert.match(warnings, /was refused and a later Bash call ran/);
  assert.match(warnings, /a Read of a reference file was refused/);

  const noAnswer = copy();
  noAnswer.actions = noAnswer.actions.filter((l) => l['event'] !== 'accepted');
  Object.assign(noAnswer.messages.at(-1)!, { permission_denials: [{ tool_name: 'Write', tool_use_id: 'toolu_w', tool_input: { file_path: `${recording.root}/.paper/work/sections/01-arrays/x/OUTPUT.json` } }] });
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

/** The script run as a person runs it, with the stub first on PATH. */
function runScript(args: string[], env: Record<string, string | undefined>, stub: { bin: string }) {
  const base: Record<string, string | undefined> = { ...process.env, PATH: `${stub.bin}${delimiter}${process.env['PATH'] ?? ''}` };
  for (const name of e2e.PROVIDER_KEY_VARS) delete base[name];
  const merged = { ...base, ...env };
  for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
  return spawnSync(process.execPath, [E2E_SCRIPT, ...args], { env: merged as NodeJS.ProcessEnv, encoding: 'utf8', timeout: 180_000 });
}

const invocations = (file: string): Array<{ argv: string[]; cwd: string; present: string[]; paper: boolean; first: boolean }> =>
  (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []).map((l) => JSON.parse(l) as { argv: string[]; cwd: string; present: string[]; paper: boolean; first: boolean });

const SKIP_WINDOWS = { skip: process.platform === 'win32' && 'the stub is a POSIX script' };

test('it refuses to start when a provider key variable is set: it names the variable, never its value, and starts nothing', SKIP_WINDOWS, () => {
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-e2e-refuse-'));
  const stub = stubClaude(dir, '');
  for (const name of e2e.PROVIDER_KEY_VARS) {
    const value = `value-of-${name.toLowerCase()}-that-must-not-be-printed`;
    const r = runScript(['--case', 'loop'], { [name]: value }, stub);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, new RegExp(`${name} is set`));
    assert.ok(!(r.stdout + r.stderr).includes(value), 'the value is never printed');
  }
  assert.deepEqual(invocations(stub.report), [], 'nothing was started: not claude, and no fixture');
  // The same check on the function: an empty variable is not a key.
  assert.deepEqual(e2e.providerKeysSet({ ANTHROPIC_API_KEY: '', OPENAI_API_KEY: undefined }), []);
  assert.equal(e2e.refusal('loop', {}), null);
});

test('the key variables it looks for include the default provider\'s, as the engine names it', () => {
  const runtime = readFileSync(new URL('../bin/lib/runtime.ts', import.meta.url), 'utf8');
  assert.match(runtime, /apiKeyEnv: 'ANTHROPIC_API_KEY'/, 'the default provider of bin/lib/runtime.ts');
  assert.ok(e2e.PROVIDER_KEY_VARS.includes('ANTHROPIC_API_KEY'));
});

test('it refuses an unknown case and each case of a later task, by name', SKIP_WINDOWS, () => {
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-e2e-cases-'));
  const stub = stubClaude(dir, '');
  assert.deepEqual(e2e.LATER_CASES, ['journey', 'approve-for-me', 'write-outside-work', 'no-trigger']);
  for (const name of [...e2e.LATER_CASES, 'nonsense', undefined]) {
    const r = runScript(name === undefined ? [] : ['--case', name], {}, stub);
    assert.equal(r.status, 2, `${name}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, name === undefined ? /name a case/ : new RegExp(name));
  }
  assert.deepEqual(invocations(stub.report), []);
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

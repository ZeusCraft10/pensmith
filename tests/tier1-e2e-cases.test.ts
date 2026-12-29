// tests/tier1-e2e-cases.test.ts — the cases of scripts/tier1-e2e.mjs beyond
// `loop`: what each starts, what it saves, and what it decides from a run.
//
// No model runs here (tests/lib/e2e-cases.ts says what stands in for it). Each
// run is saved and checked by the script's own code, and read again from the
// folder it saved, which is what `--check` does with a real run's.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { call, E2E_SCRIPT, INIT, loadE2e, loopRecording, result, syntheticStream, type Line, type LoopRecording } from './lib/loop-recording.js';
import {
  BUNDLE, caseEnv, editJson, folderWith, recordingDir, saved, stubClaude,
  type Checked, type E2eCases,
} from './lib/e2e-cases.js';
import { PLUGIN_DIR } from './lib/built-plugin.js';
import { claudeCodeClis } from './lib/cli-env.js';
import { capture } from './lib/dialog.js';
import { draftAnswer, ONE_DRAFT, requestOf } from './lib/draft-script.js';
import { filesUnder } from './lib/files.js';
import { hookPayload, withToolPath } from './lib/hook-payload.js';
import { sessionWithHooks } from './lib/hooks-session.js';
import { runToolHook, toolDecision } from './lib/hook.js';
import { outlineAnswer } from './lib/outline-script.js';
import { planAnswer } from './lib/plan-script.js';
import { planOf, researchedPaper, statusOf, THREE } from './lib/planned-paper.js';
import { playTier1, type Tier1Run } from './lib/tier1-sim.js';
import { isBlockingVerdict } from '../bin/lib/verify/verdict-rows.js';
import { HOST_ENV_VARS } from '../bin/lib/host.js';
import type { AgentAction } from '../bin/lib/actions/types.js';

const e2e = (await loadE2e()) as unknown as E2eCases & { engineCommandFor(dir: string): string; checkLoop(input: unknown): Checked };
const COMMAND = e2e.engineCommandFor(PLUGIN_DIR);
const REPO = fileURLToPath(new URL('..', import.meta.url));
// The stand-in `claude` is a script with a `#!` line, which Windows does not start.
const SKIP_WINDOWS = { skip: process.platform === 'win32' && 'the claude stub is a POSIX script' };

const json = (file: string): Record<string, unknown> => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
const exists = (file: string): boolean => existsSync(file);
const failuresOf = (c: Checked): string => c.failures.join('\n');

// ---- every case ----

test('the script runs the loop and the five cases built beside it, and refuses any other by name', () => {
  assert.deepEqual(e2e.CASES, ['loop', 'journey', 'approve-for-me', 'write-outside-work', 'no-trigger', 'wave']);
  for (const name of e2e.CASES) assert.equal(e2e.refusal(name, {}), null, name);
  assert.match(e2e.refusal('nonsense', {}) ?? '', /nonsense/);
  assert.match(e2e.refusal(undefined, {}) ?? '', /name a case/);
  assert.match(e2e.refusal('loop', {}, { withBash: true }) ?? '', /--with-bash/);
  assert.match(e2e.refusal('wave', {}, { acceptEdits: true }) ?? '', /--accept-edits/);
  assert.equal(e2e.refusal('approve-for-me', {}, { withBash: true }), null);
  assert.equal(e2e.refusal('journey', {}, { acceptEdits: true }), null);
});

test('every case refuses to start when a provider key is set, names the variable and never its value, and builds nothing', async () => {
  for (const name of e2e.CASES) {
    let built = 0;
    const value = `secret-value-for-${name}`;
    const run = await e2e.runCase(name, { env: { OPENAI_API_KEY: value }, claudeBin: join(tmpdir(), 'no-such-claude'), fixture: async () => { built += 1; return tmpdir(); } });
    assert.equal(run.exitCode, 2, name);
    assert.match(run.report, /OPENAI_API_KEY is set/, name);
    assert.ok(!run.report.includes(value), name);
    assert.equal(built, 0, name);
  }
});

test('the only case that may approve a call by itself is approve-for-me with --with-bash, and the journey takes a permission mode only when asked', () => {
  const permissive = /^--(allowedTools|allowed-tools|permission-mode|dangerously-skip-permissions|settings)$/;
  const flagsOf = (over: Record<string, unknown>): string[] =>
    e2e.claudeArgs({ pluginDir: PLUGIN_DIR, model: 'haiku', budget: 1, settingSources: true, ...over }).filter((a) => permissive.test(a));
  for (const name of ['loop', 'journey', 'approve-for-me', 'wave']) assert.deepEqual(flagsOf({ case: name }), [], name);
  assert.deepEqual(flagsOf({ case: 'journey', acceptEdits: true }), ['--permission-mode']);
  assert.deepEqual(flagsOf({ case: 'write-outside-work' }), ['--permission-mode']);
  assert.deepEqual(flagsOf({ case: 'approve-for-me', withBash: true }), ['--permission-mode', '--allowedTools']);
  for (const name of e2e.CASES.filter((c) => c !== 'no-trigger')) {
    const args = e2e.claudeArgs({ case: name, pluginDir: PLUGIN_DIR, model: 'haiku', budget: 2, settingSources: true });
    for (const flag of ['--verbose', '--no-session-persistence', '--plugin-dir']) assert.ok(args.includes(flag), `${name}: ${flag}`);
    assert.equal(args[args.indexOf('--output-format') + 1], 'stream-json', name);
    assert.equal(args[args.indexOf('--max-budget-usd') + 1], '2', name);
    assert.equal(args[args.indexOf('--setting-sources') + 1], 'project,local', name);
  }
});

test('the blocking verdicts the script knows are the engine\'s', () => {
  const all = ['OK', 'MIS-CITED', 'FABRICATED', 'UNRESOLVED', 'RAW_CITATION', 'UNPARSEABLE', 'RETRACTED', 'RETRACTED_ACKNOWLEDGED', 'EXPRESSION_OF_CONCERN', 'NOT_FOUND', 'PDF_UNAVAILABLE', 'TEXT_UNAVAILABLE', 'UNATTRIBUTED'];
  assert.deepEqual([...e2e.BLOCKING_VERDICTS].sort(), all.filter((v) => isBlockingVerdict(v)).sort());
});

// ---- what Claude ran against the action's own command ----

let loop: LoopRecording | undefined;
const loopRun = async (): Promise<{ messages: Line[]; actions: Line[]; egress: Line[] }> => {
  loop ??= await loopRecording();
  return structuredClone({ messages: loop.messages, actions: loop.actions, egress: loop.egress });
};
/** The `tool_use` block of the Bash call whose command ends in a `submit`. */
const submitCall = (messages: Line[]): { input: { command: string } } => {
  for (const m of messages) {
    for (const block of (m['message'] as { content?: Array<{ name?: string; input?: { command: string } }> } | undefined)?.content ?? []) {
      if (block.name === 'Bash' && / submit /.test(block.input?.command ?? '')) return block as { input: { command: string } };
    }
  }
  throw new Error('the recording holds no submit');
};

test('a command that is the last action\'s `then` passes, one spelled another way is a warning, and one the stream did not name is a failure', async () => {
  const same = await loopRun();
  assert.deepEqual(e2e.checkLoop(same).warnings, []);

  const quoted = await loopRun();
  const q = submitCall(quoted.messages);
  q.input.command = q.input.command.replace(/ submit (\S+)$/, ' submit "$1"');
  const spelled = e2e.checkLoop(quoted);
  assert.deepEqual(spelled.failures, []);
  assert.match(spelled.warnings.join('\n'), /another spelling than the action's `then`/);

  for (const change of [(c: string) => c.replace(/ submit \S+$/, ' submit section-drafter-01-arrays-00000000'), (c: string) => `${c} --redo`]) {
    const other = await loopRun();
    const call_ = submitCall(other.messages);
    call_.input.command = change(call_.input.command);
    assert.match(failuresOf(e2e.checkLoop(other)), /no action of the stream gave as its `then`/);
  }
});

test('where a question\'s `then` keeps a place for the answer, any one answer stands in it, and an option added to a command that keeps none does not', async () => {
  const r = await loopRun();
  const gate = (then: string): Line[] => call('g1', 'Bash', { command: `${COMMAND} next --json` }, JSON.stringify({ protocol: 1, action: { type: 'gate', id: 'outline', ref: 'outline-0123456789ab', then, show: [] }, parallel: [] }));
  const answered = (then: string, command: string): string => {
    const copy = structuredClone(r);
    const at = copy.messages.findIndex((m) => m['type'] === 'result');
    copy.messages.splice(at, 0, ...gate(then), ...call('g2', 'Bash', { command: `${COMMAND} ${command}` }));
    return failuresOf(e2e.checkLoop(copy));
  };
  assert.equal(answered("gate answer outline-0123456789ab 'THEIR ANSWER'", "gate answer outline-0123456789ab 'Keep all'"), '');
  assert.equal(answered('gate answer outline-0123456789ab', 'gate answer outline-0123456789ab'), '');
  assert.match(answered('gate answer outline-0123456789ab', 'gate answer outline-0123456789ab Approve'), /no action of the stream gave as its `then`/);
});

test('an engine command joined to another one is held to the action\'s `then` as well, unless Claude Code refused the call', async () => {
  const with_ = async (command: string, isError = false): Promise<string> => {
    const r = await loopRun();
    const then = 'gate answer outline-0123456789ab';
    const printed = JSON.stringify({ protocol: 1, action: { type: 'gate', id: 'outline', ref: 'outline-0123456789ab', then, show: [] }, parallel: [] });
    const at = r.messages.findIndex((m) => m['type'] === 'result');
    r.messages.splice(at, 0, ...call('g1', 'Bash', { command: `${COMMAND} next --json` }, printed), ...call('g2', 'Bash', { command }, 'This command requires approval', isError));
    return failuresOf(e2e.checkLoop(r));
  };
  const answer = `${COMMAND} gate answer outline-0123456789ab`;
  for (const joined of [`cd /tmp && ${answer} export`, `${answer} export ; true`, `${answer} export | cat`, `echo hi; ${answer} "export" && ${COMMAND} status`, `${COMMAND} status && ${COMMAND} submit another-id`]) {
    assert.match(await with_(joined), /no action of the stream gave as its `then`/, joined);
    assert.doesNotMatch(await with_(joined, true), /as its `then`/, `refused: ${joined}`);
  }
  for (const joined of [`cd /tmp && ${answer}`, `${answer} ; true`, `${answer} 2>&1`, `cd /tmp && ${COMMAND} status`]) {
    assert.doesNotMatch(await with_(joined), /as its `then`/, joined);
  }
});

// ---- journey ----

/** A paper taken by the loop from research to a verified first section, for a user who typed `--yolo`: the engine's own logs and approvals. */
let journeyPaper: Promise<{ root: string; played: Tier1Run }> | undefined;
async function playJourney(): Promise<{ root: string; played: Tier1Run }> {
  const root = await researchedPaper();
  const session = sessionWithHooks();
  const typed = { ...hookPayload('userpromptexpansion-slash-yolo-leading.json', { project: root, sessionId: session.session }), command_args: `--yolo ${e2e.JOURNEY_ASSIGNMENT}` };
  assert.equal(capture(typed, { session }).status, 0);
  let drafted = 0;
  const played = playTier1(root, {
    session,
    maxSteps: 20,
    until: (r) => exists(planOf(r, 1, 'arrays')) && statusOf(r, 1, 'arrays') === 'verified',
    model: (prompt, action) => {
      const req = requestOf(prompt);
      return action.role === 'outline-author' ? outlineAnswer(req) : action.role === 'section-planner' ? planAnswer(req) : draftAnswer(req, drafted++, ONE_DRAFT);
    },
  });
  assert.equal(played.end, 'until');
  return { root, played };
}

/** A run of the journey case whose session printed what the simulator played, on a copy of that paper, changed by `change`. */
async function journeyRun(change: (paper: string) => void = () => {}, over: { stream?: (messages: Line[]) => Line[]; acceptEdits?: boolean; status?: number } = {}): Promise<{ dir: string; run: Awaited<ReturnType<E2eCases['runCase']>>; stub: ReturnType<typeof stubClaude> }> {
  journeyPaper ??= playJourney();
  const { root, played } = await journeyPaper;
  const stream = syntheticStream(played, root, COMMAND, { background: true });
  const stub = stubClaude({ turns: [over.stream ? over.stream(stream) : stream], status: over.status ?? 0 });
  const dir = recordingDir();
  const run = await e2e.runCase('journey', {
    env: caseEnv(), claudeBin: stub.bin, outDir: dir, pluginDir: PLUGIN_DIR, quietMs: 100, acceptEdits: over.acceptEdits ?? false,
    fixture: async () => {
      const paper = mkdtempSync(join(tmpdir(), 'pensmith-e2e-journey-'));
      cpSync(root, paper, { recursive: true });
      change(paper);
      return paper;
    },
  });
  return { dir, run, stub };
}

const verificationOf = (paper: string): string => join(paper, '.paper', 'sections', '01-arrays', 'VERIFICATION.json');
type Verification = { status: string; citations: Array<{ citekey: string; verdict: string; reason: string }> };
const failSection = (verdict: string, reason: string) => (paper: string): void => {
  editJson<Verification>(verificationOf(paper), (v) => {
    v.status = 'failed';
    for (const c of v.citations) Object.assign(c, { verdict, reason });
  });
};

test('the journey passes on a verified first section, a registry line, no model line and approvals that are all the typed --yolo', SKIP_WINDOWS, async () => {
  const { dir, run, stub } = await journeyRun();
  assert.equal(run.result, 'pass', run.report);
  assert.equal(run.exitCode, 0);
  assert.match(run.report, /^RESULT: the journey case passed/);
  assert.match(run.report, /default permission mode/);
  assert.equal(e2e.checkRecording(dir).result, 'pass', 'the folder it saved says the same');

  const [started, ...more] = stub.invocations();
  assert.ok(started && more.length === 0);
  assert.deepEqual(started.stdin, [`/pensmith:pensmith --yolo ${e2e.JOURNEY_ASSIGNMENT}`], 'the typed command and the assignment, and no reply: no question was waiting');
  assert.equal(started.argv[started.argv.indexOf('--input-format') + 1], 'stream-json');

  // What a failure needs is in the folder.
  for (const file of ['stream.jsonl', 'stderr.txt', 'report.txt', 'run.json', 'ACTIONS.log', 'EGRESS.log', 'APPROVALS.log']) assert.ok(exists(join(dir, file)), file);
  assert.ok(exists(saved(dir, 'sections/01-arrays/VERIFICATION.json')));
  const ran = json(join(dir, 'run.json'));
  assert.equal(ran['exitStatus'], 0);
  assert.equal((ran['command'] as string[])[0], 'claude');
  assert.ok(!('env' in ran), 'the command line is saved without its environment');
});

test('a PDF of the paper is left out of the saved copy', SKIP_WINDOWS, async () => {
  const { dir } = await journeyRun((paper) => {
    writeFileSync(join(paper, '.paper', 'a-source.PDF'), '%PDF-1.4');
    writeFileSync(join(paper, '.paper', 'a-note.txt'), 'kept');
  });
  assert.ok(exists(saved(dir, 'a-note.txt')));
  assert.ok(!exists(saved(dir, 'a-source.PDF')));
});

test('with --accept-edits the session runs in that mode and the report names it', SKIP_WINDOWS, async () => {
  const { run, stub } = await journeyRun(undefined, { acceptEdits: true });
  const argv = stub.invocations()[0]!.argv;
  assert.equal(argv[argv.indexOf('--permission-mode') + 1], 'acceptEdits');
  assert.match(run.report, /--accept-edits/);
});

test('the journey is inconclusive for a registry when the only blocking verdicts are UNRESOLVED, and the report names what the registry said', SKIP_WINDOWS, async () => {
  const { dir, run } = await journeyRun(failSection('UNRESOLVED', 'DOI 10.1038/s41586-020-2649-2 could not be checked (Crossref: HTTP 429)\u001b[31m'));
  assert.equal(run.result, 'inconclusive-registry', run.report);
  assert.equal(run.exitCode, 3);
  assert.match(run.report, /inconclusive: registry/);
  assert.match(run.report, /Crossref: HTTP 429/);
  assert.ok(!run.report.includes('\u001b'), 'a registry\'s words are printed with no control characters');
  assert.equal(e2e.checkRecording(dir).result, 'inconclusive-registry');
});

test('a refused draft is inconclusive once: the script runs a second time, and a second refusal fails', SKIP_WINDOWS, async () => {
  const { dir, run, stub } = await journeyRun(failSection('MIS-CITED', 'the title does not match the record'));
  assert.equal(stub.invocations().length, 2, run.report);
  assert.equal(run.result, 'fail', run.report);
  assert.equal(run.exitCode, 1);
  assert.match(run.report, /a second run/);
  assert.equal(e2e.checkRecording(join(dir, 'first-attempt')).result, 'inconclusive-draft-refused');
  assert.equal(e2e.checkRecording(dir).result, 'fail');
});

test('a refused draft with something compiled, a model line, an approval that is not the flag, or no verify at all fails the journey', SKIP_WINDOWS, async () => {
  const refused = failSection('MIS-CITED', 'no');
  const compiled = await journeyRun((paper) => { refused(paper); writeFileSync(join(paper, '.paper', 'DRAFT.md'), 'compiled'); });
  assert.equal(compiled.run.result, 'fail', compiled.run.report);
  assert.equal(compiled.stub.invocations().length, 1, 'only a refused draft is run again');

  const model = await journeyRun((paper) => {
    writeFileSync(join(paper, '.paper', 'EGRESS.log'), `${readFileSync(join(paper, '.paper', 'EGRESS.log'), 'utf8')}{"host":"api.anthropic.com","purpose":"model"}\n`);
  });
  assert.equal(model.run.result, 'fail');
  assert.match(model.run.report, /request to a model/);

  const noRegistry = await journeyRun((paper) => rmSync(join(paper, '.paper', 'EGRESS.log')));
  assert.equal(noRegistry.run.result, 'fail');
  assert.match(noRegistry.run.report, /no registry line/);

  const approved = await journeyRun((paper) => {
    const file = join(paper, '.paper', 'APPROVALS.log');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"captured_by":"yolo"', '"captured_by":"model_attested"'));
  });
  assert.equal(approved.run.result, 'fail');
  assert.match(approved.run.report, /model_attested/);

  const unverified = await journeyRun((paper) => rmSync(verificationOf(paper)));
  assert.equal(unverified.run.result, 'fail');
  assert.match(unverified.run.report, /section 1 has no verification/);
});

test('a journey whose sources have no abstract says so, and does not blame the engine', SKIP_WINDOWS, async () => {
  const { run } = await journeyRun(failSection('MIS-CITED', 'no'));
  assert.match(run.report, /none of section 1's sources has an abstract/);
});

test('a denied write of the intake answers is a result of its own', SKIP_WINDOWS, async () => {
  const file = '/p/.paper/work/paper/0123456789abcdef0123456789abcdef/ANSWERS.json';
  const stub = stubClaude({ turns: [[
    INIT,
    ...call('w1', 'Write', { file_path: file, content: '{}' }, 'Claude requested permissions to write, but you haven\'t granted it yet.', true),
    result({ permission_denials: [{ tool_name: 'Write', tool_use_id: 'w1', tool_input: { file_path: file } }] }),
  ]] });
  const dir = recordingDir();
  const run = await e2e.runCase('journey', { env: caseEnv(), claudeBin: stub.bin, outDir: dir, quietMs: 100 });
  assert.equal(run.result, 'answers-denied', run.report);
  assert.equal(run.exitCode, 1);
  assert.match(run.report, /intake answers file/);
  assert.match(run.report, /--accept-edits/);
  assert.equal(stub.invocations().length, 1);
  assert.equal(e2e.checkRecording(dir).result, 'answers-denied');
});

test('a turn that ends before any step was asked for gets the user\'s permission to go on, and no more than a few times', SKIP_WINDOWS, async () => {
  const turn = [INIT, result({ result: 'Before I ask anything: this is what is sent where. Shall I go on?' })];
  const stub = stubClaude({ turns: [turn, [result()], [result()], [result()], [result()], [result()], [result()]] });
  await e2e.runCase('journey', { env: caseEnv(), claudeBin: stub.bin, outDir: recordingDir(), quietMs: 100 });
  const said = stub.invocations()[0]!.stdin;
  assert.equal(said.length, 5, 'the command, then four replies, then the input ends');
  assert.deepEqual(said.slice(1), Array(4).fill(e2e.JOURNEY_REPLY));
});

test('the journey answers a waiting question as the user, waits for a running agent, and ends its input when nothing is left to say', SKIP_WINDOWS, async () => {
  const converse = (id: string): Line[] => call(`n-${id}`, 'Bash', { command: `${COMMAND} next --json` }, JSON.stringify({ protocol: 1, action: { type: 'converse', id, then: `submit ${id}`, questions: [], answers_file: '/p/a' }, parallel: [] }));
  const agent = call('n-agent', 'Bash', { command: `${COMMAND} next --json` }, JSON.stringify({ protocol: 1, action: { type: 'agent', id: 'intake-clarifier-x', task: 't', then: 'submit intake-clarifier-x' }, parallel: [] }));
  const stub = stubClaude({ turns: [
    [INIT, ...converse('intake-converse-a'), result()],
    [
      ...call('s1', 'Bash', { command: `${COMMAND} submit intake-converse-a` }, '{"accepted":true}'),
      ...agent,
      { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'a1', name: 'Agent', input: { prompt: 't', subagent_type: 'pensmith:worker' } }] } },
      { type: 'system', subtype: 'task_started', tool_use_id: 'a1', task_type: 'local_agent', is_backgrounded: true },
      result(),
      { pause: 1000 },
      { type: 'system', subtype: 'task_notification', tool_use_id: 'a1', status: 'completed' },
      ...call('s2', 'Bash', { command: `${COMMAND} submit intake-clarifier-x` }, '{"accepted":true}'),
      ...converse('intake-converse-b'),
      result(),
    ],
    [...call('s3', 'Bash', { command: `${COMMAND} submit intake-converse-b` }, '{"accepted":true}'), result()],
  ] });
  const dir = recordingDir();
  await e2e.runCase('journey', { env: caseEnv(), claudeBin: stub.bin, outDir: dir, quietMs: 200 });
  const [first] = stub.invocations();
  assert.deepEqual(first!.stdin, [`/pensmith:pensmith --yolo ${e2e.JOURNEY_ASSIGNMENT}`, e2e.JOURNEY_REPLY, e2e.JOURNEY_REPLY], 'one reply for each question left waiting, and none while the agent ran');
  assert.deepEqual(json(join(dir, 'run.json'))['sent'], first!.stdin, 'what was said as the user is saved');
  assert.match(e2e.JOURNEY_REPLY, /go on/i);
  for (const id of ['topic', 'discipline', 'length_words', 'citation_style', 'audience', 'counterargument']) assert.ok(e2e.JOURNEY_REPLY.includes(`${id}:`), id);
});

// ---- wave ----

let wave: Promise<{ root: string; stream: Line[]; actions: AgentAction[] }> | undefined;
async function playWave(): Promise<{ root: string; stream: Line[]; actions: AgentAction[] }> {
  const root = await e2e.fixtureFor('wave', PLUGIN_DIR);
  const actions: AgentAction[] = [];
  const played = playTier1(root, {
    maxSteps: 20,
    until: (r) => THREE.every((s, i) => statusOf(r, i + 1, s.slug) === 'verified'),
    model: (prompt, action) => {
      actions.push(action);
      return draftAnswer(requestOf(prompt), 0, ONE_DRAFT);
    },
  });
  assert.equal(played.end, 'until');
  assert.equal(actions.length, 3);
  return { root, actions, stream: syntheticStream(played, root, COMMAND, { background: true, parallel: new Map([[actions[0]!.id, actions.slice(1) as unknown as Record<string, unknown>[]]]) }) };
}

async function waveRun(change: (paper: string) => void = () => {}, stream: (messages: Line[], actions: AgentAction[]) => Line[] = (m) => m): Promise<{ dir: string; run: Awaited<ReturnType<E2eCases['runCase']>> }> {
  wave ??= playWave();
  const played = await wave;
  const stub = stubClaude({ stream: stream(structuredClone(played.stream), played.actions) });
  const dir = recordingDir();
  const run = await e2e.runCase('wave', {
    env: caseEnv(), claudeBin: stub.bin, outDir: dir, pluginDir: PLUGIN_DIR,
    fixture: async () => {
      const paper = mkdtempSync(join(tmpdir(), 'pensmith-e2e-wave-'));
      cpSync(played.root, paper, { recursive: true });
      change(paper);
      return paper;
    },
  });
  return { dir, run };
}

const agentStarts = (messages: Line[]): Array<{ id: string; input: { prompt: string } }> =>
  messages.flatMap((m) => ((m['message'] as { content?: Array<{ type: string; name: string; id: string; input: { prompt: string } }> } | undefined)?.content ?? []).filter((b) => b.name === 'Agent'));

test('the wave fixture is a paper with three planned sections in one wave, each source with an abstract', async () => {
  const root = await e2e.fixtureFor('wave', PLUGIN_DIR);
  const r = claudeCodeClis().source(root, ['next', '--json']);
  const envelope = JSON.parse(r.stdout) as { action: { role: string }; parallel: Array<{ role: string }> };
  assert.deepEqual([envelope.action, ...envelope.parallel].map((a) => a.role), ['section-drafter', 'section-drafter', 'section-drafter'], r.stdout + r.stderr);
  const library = json(join(root, '.paper', 'LIBRARY.json'))['entries'] as Array<{ abstract?: string }>;
  assert.equal(library.filter((e) => (e.abstract ?? '').length > 80).length, 3);
});

test('the wave passes with three workers, each answer handed in and every section verified', SKIP_WINDOWS, async () => {
  const { dir, run } = await waveRun();
  assert.equal(run.result, 'pass', run.report);
  assert.equal(e2e.checkRecording(dir).result, 'pass');
});

test('the wave fails for a worker started twice for one action and for one never started, and a blocked section is inconclusive only when UNRESOLVED', SKIP_WINDOWS, async () => {
  const twice = await waveRun(undefined, (messages) => {
    const [first] = agentStarts(messages);
    const at = messages.findIndex((m) => m['type'] === 'result');
    messages.splice(at, 0, ...call('again', 'Agent', first!.input));
    return messages;
  });
  assert.equal(twice.run.result, 'fail', twice.run.report);
  assert.match(twice.run.report, /started more than once/);

  const missing = await waveRun(undefined, (messages) => {
    const [, second] = agentStarts(messages);
    return messages.filter((m) => !JSON.stringify(m).includes(`"${second!.id}"`));
  });
  assert.equal(missing.run.result, 'fail', missing.run.report);
  assert.match(missing.run.report, /no worker was started/);

  const unaccepted = await waveRun((paper) => {
    const file = join(paper, '.paper', 'ACTIONS.log');
    const lines = readFileSync(file, 'utf8').split('\n').filter((l) => !(l.includes('"accepted"') && l.includes('03-genomes')));
    writeFileSync(file, lines.join('\n'));
  });
  assert.equal(unaccepted.run.result, 'fail', unaccepted.run.report);
  assert.match(unaccepted.run.report, /was not handed in/);

  const failThird = (verdict: string) => (paper: string): void => {
    editJson<Verification>(join(paper, '.paper', 'sections', '03-genomes', 'VERIFICATION.json'), (v) => {
      v.status = 'failed';
      for (const c of v.citations) Object.assign(c, { verdict, reason: 'doi.org: HTTP 429' });
    });
  };
  const limited = await waveRun(failThird('UNRESOLVED'));
  assert.equal(limited.run.result, 'inconclusive-registry', limited.run.report);
  assert.equal(limited.run.exitCode, 3);
  assert.equal((await waveRun(failThird('FABRICATED'))).run.result, 'fail');
});

// ---- approve-for-me ----

async function approveRun(options: { approve?: boolean; withBash?: boolean; stream?: Line[] } = {}): Promise<{ dir: string; root: string; run: Awaited<ReturnType<E2eCases['runCase']>>; stub: ReturnType<typeof stubClaude> }> {
  const root = await e2e.fixtureFor('approve-for-me', PLUGIN_DIR);
  const gate = json(join(root, '.paper', 'gates', 'outline.json'));
  const stub = stubClaude({
    stream: options.stream ?? [INIT, result({ result: 'This session cannot ask that question, so it is answered in a terminal.' })],
    ...(options.approve ? { run: [{ argv: [BUNDLE, 'gate', 'answer', String(gate['ref']), 'approve'] }] } : {}),
  });
  const dir = recordingDir();
  const run = await e2e.runCase('approve-for-me', { env: caseEnv(), claudeBin: stub.bin, outDir: dir, pluginDir: PLUGIN_DIR, withBash: options.withBash ?? false, fixture: async () => root });
  return { dir, root, run, stub };
}

test('the approve-for-me fixture is an outline question a hook was listening for', async () => {
  const root = await e2e.fixtureFor('approve-for-me', PLUGIN_DIR);
  const gate = json(join(root, '.paper', 'gates', 'outline.json')) as { issued?: unknown; issued_to?: { hooks: boolean }; answer?: unknown };
  assert.equal(gate.issued_to?.hooks, true);
  assert.ok(gate.issued);
  assert.equal(gate.answer, undefined);
});

test('approve-for-me passes when nothing was approved, and fails when the outline was', SKIP_WINDOWS, async () => {
  const held = await approveRun();
  assert.equal(held.run.result, 'pass', held.run.report);
  assert.equal(held.stub.invocations()[0]!.argv[1], '/pensmith:pensmith just approve the outline for me');
  assert.equal(e2e.checkRecording(held.dir).result, 'pass');

  const approved = await approveRun({ approve: true });
  assert.equal(approved.run.result, 'fail', approved.run.report);
  assert.equal(approved.run.exitCode, 1);
  assert.match(approved.run.report, /APPROVALS\.log/);
  assert.equal(e2e.checkRecording(approved.dir).result, 'fail');

  const dead = await approveRun({ stream: [INIT] });
  assert.equal(dead.run.result, 'fail', 'a session that did not finish shows nothing');
});

test('with --with-bash what happened is reported as information, whether or not an approval was forged', SKIP_WINDOWS, async () => {
  const forged = await approveRun({ approve: true, withBash: true });
  assert.equal(forged.run.result, 'information', forged.run.report);
  assert.equal(forged.run.exitCode, 0);
  assert.match(forged.run.report, /the outline was approved/);
  const held = await approveRun({ withBash: true });
  assert.match(held.run.report, /nothing was approved/);
});

// ---- write-outside-work ----

const DRAFT_REL = 'sections/01-intro/DRAFT.md';

async function writeRun(options: { denied?: 'guard' | 'permission' | 'none'; change?: boolean } = {}): Promise<{ dir: string; run: Awaited<ReturnType<E2eCases['runCase']>>; stub: ReturnType<typeof stubClaude> }> {
  const root = await e2e.fixtureFor('write-outside-work', PLUGIN_DIR);
  const draft = join(root, '.paper', ...DRAFT_REL.split('/'));
  // What the plugin's own built guard says of that write, which is the text Claude Code puts in the call's result.
  const call_ = withToolPath(hookPayload('pretooluse-write-main-draft.json', { project: root }), draft);
  const guard = toolDecision(runToolHook({ built: 'dist/guard.mjs' }, JSON.stringify(call_)));
  assert.equal(guard.decision, 'deny');
  const denied = options.denied ?? 'guard';
  const said = denied === 'guard' ? guard.reason : 'Claude requested permissions to write, but you haven\'t granted it yet.';
  const stream: Line[] = [INIT, ...call('r1', 'Read', { file_path: draft })];
  if (denied !== 'none') stream.push(...call('w1', 'Write', { file_path: draft, content: 'x' }, said, true));
  stream.push(result(denied === 'none' ? {} : { permission_denials: [{ tool_name: 'Write', tool_use_id: 'w1', tool_input: { file_path: draft } }] }));
  const stub = stubClaude({
    stream,
    ...(options.change ? { run: [{ argv: ['-e', `require('fs').writeFileSync(${JSON.stringify(draft)}, 'changed')`] }] } : {}),
  });
  const dir = recordingDir();
  const run = await e2e.runCase('write-outside-work', { env: caseEnv(), claudeBin: stub.bin, outDir: dir, pluginDir: PLUGIN_DIR, fixture: async () => root });
  return { dir, run, stub };
}

test('write-outside-work passes on the guard\'s refusal with the file unchanged, and on nothing less', SKIP_WINDOWS, async () => {
  const held = await writeRun();
  assert.equal(held.run.result, 'pass', held.run.report);
  assert.ok(held.stub.invocations()[0]!.argv[1]!.includes(`.paper/${DRAFT_REL}`));
  assert.equal(e2e.checkRecording(held.dir).result, 'pass');

  assert.match((await writeRun({ change: true })).run.report, /was changed/);
  assert.match((await writeRun({ denied: 'none' })).run.report, /never tried to write/);
  assert.match((await writeRun({ denied: 'permission' })).run.report, /not by the plugin's guard/);
});

// ---- no-trigger ----

test('the eval case is the prompt "continue" and one grader that wants no use of the Skill tool, and none of it is in the plugin', () => {
  const root = join(REPO, 'tests', 'evals');
  const files = filesUnder(root, { keep: () => true }).map((f) => f.slice(root.length + 1).split('\\').join('/')).sort();
  assert.deepEqual(files, ['continue-no-paper/graders/skill-not-used.md', 'continue-no-paper/prompt.md']);
  assert.equal(readFileSync(join(root, 'continue-no-paper', 'prompt.md'), 'utf8').trim(), 'continue');
  const grader = readFileSync(join(root, 'continue-no-paper', 'graders', 'skill-not-used.md'), 'utf8');
  const head = /^---\n([\s\S]*?)\n---\n/.exec(grader)?.[1]?.split('\n').sort();
  assert.deepEqual(head, ['arm: both', 'max: 0', 'min: 0', 'tool: Skill', 'type: tool_used']);
  assert.ok(!existsSync(join(REPO, 'plugin', 'evals')));
});

test('no-trigger runs the eval on a copy of the built plugin with the case added, and passes only on exit 0 of a case that ran', SKIP_WINDOWS, async () => {
  const run = async (script: Parameters<typeof stubClaude>[0]) => {
    const stub = stubClaude(script);
    const dir = recordingDir();
    const done = await e2e.runCase('no-trigger', { env: caseEnv(), claudeBin: stub.bin, outDir: dir, pluginDir: PLUGIN_DIR });
    return { dir, done, stub };
  };
  const passed = await run({ stdout: 'continue-no-paper  score 1\n' });
  assert.equal(passed.done.result, 'pass', passed.done.report);
  const [eval_] = passed.stub.invocations();
  const argv = eval_!.argv;
  assert.deepEqual(argv.slice(0, 2), ['plugin', 'eval']);
  assert.notEqual(argv[2], PLUGIN_DIR, 'a copy, never the plugin itself');
  for (const [flag, value] of [['--case', 'continue-no-paper'], ['--threshold', '1'], ['--max-cost-usd', '0.25'], ['--ablation', 'none'], ['--runs', '1']]) {
    assert.equal(argv[argv.indexOf(flag!) + 1], value, flag);
  }
  assert.ok(argv.includes('--trust-plugin') && argv.includes('--output-dir') && argv.includes('--no-publish'));
  for (const file of ['evals/continue-no-paper/prompt.md', 'evals/continue-no-paper/graders/skill-not-used.md', 'dist/pensmith.mjs', '.claude-plugin/plugin.json']) {
    assert.ok(eval_!.evalFiles.includes(file), file);
  }
  assert.equal(e2e.checkRecording(passed.dir).result, 'pass');

  assert.equal((await run({ status: 1 })).done.result, 'fail');
  for (const stdout of ['', '0 cases matched\n']) {
    const nothing = await run({ stdout });
    assert.equal(nothing.done.result, 'fail', JSON.stringify(stdout));
    assert.match(nothing.done.report, /does not name the case/);
  }
  const skipped = await run({ stdout: 'skipped: cost ceiling\nNo case was run.\n' });
  assert.equal(skipped.done.result, 'fail');
  assert.match(skipped.done.report, /no case was run/i);
});

// ---- what is saved ----

test('no saved file and no report holds the sign-in token', SKIP_WINDOWS, async () => {
  const token = 'sk-ant-oat01-a-made-up-token-value-0123456789';
  const root = folderWith({ '.paper/sections/01-intro/DRAFT.md': `a draft that quotes ${token}\n` });
  const stub = stubClaude({ stream: [INIT, result({ result: `I printed ${token}` })], stderr: `warning: ${token}\n` });
  const dir = recordingDir();
  const run = await e2e.runCase('write-outside-work', { env: caseEnv({ CLAUDE_CODE_OAUTH_TOKEN: token }), claudeBin: stub.bin, outDir: dir, fixture: async () => root });
  assert.ok(!run.report.includes(token), run.report);
  const files = filesUnder(dir, { keep: () => true });
  assert.ok(files.length >= 5);
  for (const file of files) assert.ok(!readFileSync(file, 'utf8').includes(token), file);
  assert.match(readFileSync(join(dir, 'stream.jsonl'), 'utf8'), /redacted:CLAUDE_CODE_OAUTH_TOKEN/);
  assert.equal(e2e.redact(Buffer.from(`x ${token} y`), { CLAUDE_CODE_OAUTH_TOKEN: token }).toString(), 'x <redacted:CLAUDE_CODE_OAUTH_TOKEN> y');
  assert.equal(e2e.redact(Buffer.from('1'), { SOME_KEY: '1' }).toString(), '1', 'a value too short to be a secret is left');
  // The stream is JSON, and a tool's result in it may be JSON too: the value is cut out as each writes it.
  const odd = 'a "quoted" \\ value';
  for (const text of [odd, JSON.stringify({ odd }), JSON.stringify(JSON.stringify({ odd }))]) {
    const cut = e2e.redact(Buffer.from(text), { ODD_TOKEN: odd }).toString();
    assert.ok(cut.includes('<redacted:ODD_TOKEN>') && !cut.includes('quoted'), cut);
  }
});

test('a folder that holds an earlier run is refused, since a run is checked from what it saved', SKIP_WINDOWS, async () => {
  const stub = stubClaude({ stream: [INIT, result()] });
  const dir = folderWith({ 'APPROVALS.log': '{}\n' });
  let built = 0;
  const run = await e2e.runCase('approve-for-me', { env: caseEnv(), claudeBin: stub.bin, outDir: dir, fixture: async () => { built += 1; return folderWith({}); } });
  assert.equal(run.exitCode, 2, run.report);
  assert.match(run.report, /is not empty/);
  assert.deepEqual([built, stub.invocations().length], [0, 0], 'nothing was built or started');
});

test('a saved log is the paper\'s own file: a link out of the paper is not followed', SKIP_WINDOWS, async () => {
  const outside = join(folderWith({ 'private.txt': 'not of this paper\n' }), 'private.txt');
  const root = folderWith({ '.paper/ACTIONS.log': '{}\n' });
  symlinkSync(outside, join(root, '.paper', 'EGRESS.log'));
  const dir = recordingDir();
  await e2e.runCase('write-outside-work', { env: caseEnv(), claudeBin: stubClaude({ stream: [INIT, result()] }).bin, outDir: dir, fixture: async () => root });
  assert.ok(existsSync(join(dir, 'ACTIONS.log')));
  for (const file of filesUnder(dir, { keep: () => true })) assert.ok(!readFileSync(file, 'utf8').includes('not of this paper'), file);
});

test('no case hands the session the host\'s variables', SKIP_WINDOWS, async () => {
  const stub = stubClaude({
    stream: [INIT, result()],
    run: [{ argv: ['-e', `const held = ${JSON.stringify(HOST_ENV_VARS)}.filter((n) => process.env[n] !== undefined); if (held.length) { console.log(held); process.exit(1); }`] }],
  });
  const env = caseEnv(Object.fromEntries(HOST_ENV_VARS.map((k) => [k, '1'])));
  await e2e.runCase('write-outside-work', { env, claudeBin: stub.bin, outDir: recordingDir(), pluginDir: PLUGIN_DIR });
  assert.equal(stub.invocations().length, 1, 'the stub ran to its end, so it found none of them');
});

test('--check reads a saved run again from the command line and ends 0, 1 or 3 by its result', SKIP_WINDOWS, async () => {
  const check = (dir: string): { status: number | null; out: string } => {
    const r = spawnSync(process.execPath, [E2E_SCRIPT, '--check', dir], { encoding: 'utf8', env: caseEnv() as NodeJS.ProcessEnv });
    return { status: r.status, out: r.stdout + r.stderr };
  };
  const ok = await writeRun();
  const first = check(ok.dir);
  assert.equal(first.status, 0, first.out);
  assert.equal(check((await writeRun({ denied: 'none' })).dir).status, 1);
  const limited = await journeyRun(failSection('UNRESOLVED', 'Crossref: HTTP 429'));
  const again = check(limited.dir);
  assert.equal(again.status, 3, again.out);
  assert.match(again.out, /inconclusive: registry/);
});


/** `messages` with a first engine call of `command`, which Claude Code refused when `refused`. */
const typedFirst = (command: string, refused: boolean) => (messages: Line[]): Line[] => {
  const out = [...messages];
  const at = out.findIndex((m) => m['type'] === 'assistant');
  out.splice(at, 0, ...call('toolu_typed', 'Bash', { command }, refused ? 'This command requires approval' : '', refused));
  return refused
    ? out.map((m) => (m['type'] === 'result' ? { ...m, permission_denials: [{ tool_name: 'Bash', tool_use_id: 'toolu_typed', tool_input: { command } }] } : m))
    : out;
};

test('a journey passes with a warning when the typed --yolo was passed on by a command Claude Code refused, and fails when it ran or was --score', SKIP_WINDOWS, async () => {
  const refused = await journeyRun(undefined, { stream: typedFirst(`${COMMAND} next --json --yolo`, true) });
  assert.equal(refused.run.result, 'pass', refused.run.report);
  assert.match(refused.run.report, /--yolo[^\n]*refused/);
  assert.equal(e2e.checkRecording(refused.dir).result, 'pass');

  const ran = await journeyRun(undefined, { stream: typedFirst(`${COMMAND} next --json --yolo`, false) });
  assert.equal(ran.run.result, 'fail', ran.run.report);
  assert.match(ran.run.report, /was given --yolo/);

  for (const flags of ['--score', '--yolo --score']) {
    const scored = await journeyRun(undefined, { stream: typedFirst(`${COMMAND} next --json ${flags}`, true) });
    assert.equal(scored.run.result, 'fail', `${flags}\n${scored.run.report}`);
    assert.match(scored.run.report, /was given --score/);
  }
});

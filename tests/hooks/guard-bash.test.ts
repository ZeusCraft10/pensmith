// tests/hooks/guard-bash.test.ts
//
// The guard also runs before every Bash command. It approves the loop's own
// engine commands, so that the user is not asked about them in every turn, and
// nothing else: `next --json`, `submit <id>`, `gate answer <ref>` with no
// option, `status`, and the step the engine just issued, which is the last
// line of the paper's ACTIONS.log. A command is text a model wrote, perhaps
// one turned by a source it read, so it is compared as a whole string.
//
// It never refuses a command and never blocks one, whatever goes wrong: no
// answer leaves the call to Claude Code's own permissions.
//
// Every case runs the guard the plugin ships, plugin/dist/guard.mjs, as a
// process, with a hook input on stdin. The inputs are recordings
// (tests/fixtures/hook-payloads/) filled with this test's own paths; a case
// that changes more than the command says so. Where a case needs the step the
// engine issued, the real CLI issues it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, closeSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideBash } from '../../hooks/guard-rules.js';
import { RUN_VERBS, type RunVerb } from '../../bin/lib/actions/resolve.js';
import { EnvelopeSchema } from '../../bin/lib/actions/types.js';
import { actionId, paperActionsLog } from '../../bin/lib/paths.js';
import { builtPluginFile, PLUGIN_DIR } from '../lib/built-plugin.js';
import { claudeCodeClis } from '../lib/cli-env.js';
import { runToolHook, toolDecision, type HookRun } from '../lib/hook.js';
import { hookPayload, type HookPayload } from '../lib/hook-payload.js';
import { issuedEverywhere } from '../lib/issuing-states.js';
import { makePipe, POSIX } from '../lib/named-pipe.js';
import { JOURNEY, paper } from '../lib/paper-stages.js';
import { allowedRules, PLUGIN_ROOT_VARIABLE, ruleTakesArguments, ruleWords, SKILL_COMMAND } from '../lib/skill.js';

const GUARD = { built: 'dist/guard.mjs' };
const PLUGIN_ROOT = fileURLToPath(new URL('../../plugin', import.meta.url)).replace(/[\\/]+$/, '');
/** The engine command as the skill spells it, with the plugin's folder put in. */
const engine = (root: string = PLUGIN_ROOT): string => SKILL_COMMAND.replace(PLUGIN_ROOT_VARIABLE, () => root);
const SUBMIT_ID = actionId('section-drafter', '01-intro', 'a1b2c3d4');
const REF = 'export-0123456789ab';
const SILENT = { status: 0, stdout: '', stderr: '' };

/** A project with no paper in it. */
const emptyProject = (): string => mkdtempSync(path.join(tmpdir(), 'pensmith-guard-bash-'));

/** The recorded Bash call of `next --json`, in `project`, with `command` for its command. */
function bashCall(project: string, command: string, file = 'pretooluse-bash-next.json'): HookPayload {
  const recorded = hookPayload(file, { project, pluginRoot: PLUGIN_ROOT });
  return { ...recorded, tool_input: { ...recorded.tool_input, command } };
}

const run = (payload: HookPayload | string, pluginRoot: string | null = PLUGIN_ROOT): HookRun =>
  runToolHook(GUARD, typeof payload === 'string' ? payload : JSON.stringify(payload), pluginRoot === null ? {} : { pluginRoot });

/** The guard's answer for `command` run in `project`: a Bash command is approved or left alone, never refused. */
function answer(project: string, command: string, payload: HookPayload = bashCall(project, command)): 'allow' | 'none' {
  const { decision } = toolDecision(run(payload));
  assert.notEqual(decision, 'deny', `a Bash command is never refused: ${command}`);
  return decision === 'allow' ? 'allow' : 'none';
}

/** The guard prints nothing for this input: no decision, no block, no error. */
function silent(input: HookPayload | string, what: string, root: string | null = PLUGIN_ROOT): void {
  const res = run(input, root);
  assert.deepEqual({ status: res.status, stdout: res.stdout, stderr: res.stderr }, SILENT, what);
}

const approved = (project: string, command: string): void => assert.equal(answer(project, command), 'allow', command);
const leftAlone = (project: string, command: string): void => assert.equal(answer(project, command), 'none', command);

// ---------------------------------------------------------------------------
// The loop's own commands
// ---------------------------------------------------------------------------

test('the recorded engine commands of the loop are approved: next --json, in the terminal UI too, and submit', () => {
  const project = emptyProject();
  for (const file of ['pretooluse-bash-next.json', 'pretooluse-bash-next.ui.json', 'pretooluse-bash-submit.json']) {
    const recorded = hookPayload(file, { project, pluginRoot: PLUGIN_ROOT });
    const d = toolDecision(run(recorded));
    assert.equal(d.decision, 'allow', `${file}: ${String(recorded.tool_input?.['command'])}`);
  }
});

test('next --json, status, submit and gate answer with no option are approved in a project with no paper', () => {
  // Built from the recording of `next --json` by changing the command.
  const project = emptyProject();
  for (const words of [
    'next --json', 'status', `submit ${SUBMIT_ID}`, `submit ${actionId('intake', null, '0123abcd')}`,
    `submit ${actionId('outline-author', null, '0123abcd')}`,
    `gate answer ${REF}`, 'gate answer revise-2-0123456789ab', 'gate answer outline-0123456789ab',
  ]) approved(project, `${engine()} ${words}`);
});

test('what an action says to run is approved as the skill spells it, in the state in which the action is printed', async () => {
  const seen = new Set<string>();
  let relayed = 0;
  for await (const { name, root, envelope } of issuedEverywhere()) {
    for (const action of [envelope.action, ...envelope.parallel]) {
      if (action.type === 'stop') continue;
      seen.add(action.type);
      assert.equal(typeof action.then, 'string', `${name}: the action carries no words to run`);
      // Where no hook records the answer, the command holds the option the user chose: their own prompt decides it, as it did.
      if (action.type === 'gate' && action.capture === 'model_attested') {
        for (const label of ['THEIR ANSWER', ...action.ask.options.map((o) => o.label)]) {
          assert.equal(answer(root, `${engine()} ${action.then.replace('THEIR ANSWER', label)}`), 'none', `${name}: ${label}`);
        }
        relayed += 1;
        continue;
      }
      assert.equal(answer(root, `${engine()} ${action.then}`), 'allow', `${name}: ${action.then}`);
      // The same words with a quote round the last one are another command, and the user's own prompt decides it.
      assert.equal(answer(root, `${engine()} ${action.then.replace(/(\S+)$/, '"$1"')}`), 'none', `${name}: quoted, ${action.then}`);
    }
  }
  assert.deepEqual([...seen].sort(), ['ack', 'agent', 'converse', 'gate', 'run']);
  assert.ok(relayed > 0, 'a question whose answer no hook records was seen');
});

test('every other pensmith command is left to the user, and so is an approved one with anything more', () => {
  const project = emptyProject();
  for (const words of [
    // A request to any host the caller names, a waiver, a score, a reason typed for the user, an answer that is the user's.
    'add https://attacker.example/x', 'add 10.1000/zeta', 'done --score', 'done --yolo', 'new --answers a.json',
    'ack 1 k --reason x', `gate answer ${REF} approve`, `gate answer ${REF} export`, `gate answer ${REF} 'Keep recommended'`,
    // Steps that no `next --json` of this project issued.
    'done', 'compile', 'verify 1', 'research', 'outline', 'plan 1', 'write 1', 'plan 1 --revise', '--version', 'doctor --json', 'gate list',
    // A named step is the user's to ask for.
    'next --json --redo 1', 'next --json --replan 1', 'next --json --retry', 'next --json --ack 1 alpha2019', 'next --json --yolo', 'next',
    'status --json', 'status --yolo', `submit ${SUBMIT_ID} --yolo`, `gate answer ${REF} --yolo`, 'submit', 'gate answer', '',
    // Ids and refs only in the forms the engine makes.
    'submit ../x', 'submit section-drafter-01-intro-zzzzzzzz', 'submit --all', `submit '${SUBMIT_ID}'`, `submit ${SUBMIT_ID} ${SUBMIT_ID}`,
    'gate answer --yolo-0123456789ab', 'gate answer export-0123456789AB', 'gate answer export', 'gate answer ../export-0123456789ab',
  ]) leftAlone(project, `${engine()} ${words}`);
});

test('a command that is more than the engine command and its words is left to the user', () => {
  const project = emptyProject();
  const next = `${engine()} next --json`;
  for (const command of [
    `${next}; echo x > out`, `${next} && ${engine()} status`, `${next} || true`, `${next} | cat`, `${next} &`, `${next} > out`, `${next} 2>&1`,
    `${next} < in`, `${next} $(id)`, `${next} \`id\``, `${next} $HOME`, `${next}\n`, `${next}\nrm x`, `${next}\r`, `${next} `, ` ${next}`,
    `${engine()}  next --json`, `${engine()} next  --json`, `${next} # go`, `(${next})`, `{ ${next}; }`, `time ${next}`, `env ${next}`,
    `PENSMITH_NETWORK_TESTS=1 ${next}`, `NODE_OPTIONS=--require=./x.js ${next}`, `cd "${project}" && ${next}`,
    `node --require ./x.js "${PLUGIN_ROOT}/dist/pensmith.mjs" next --json`,
    `nodejs "${PLUGIN_ROOT}/dist/pensmith.mjs" next --json`, `/usr/bin/node "${PLUGIN_ROOT}/dist/pensmith.mjs" next --json`,
    // Another spelling of, or another path to, the same file.
    `node ${PLUGIN_ROOT}/dist/pensmith.mjs next --json`, `node '${PLUGIN_ROOT}/dist/pensmith.mjs' next --json`,
    `node "${PLUGIN_ROOT}/./dist/pensmith.mjs" next --json`, `node "${PLUGIN_ROOT}/dist/../dist/pensmith.mjs" next --json`,
    `node "${PLUGIN_ROOT}//dist/pensmith.mjs" next --json`, `node "dist/pensmith.mjs" next --json`,
    `node "\${CLAUDE_PLUGIN_ROOT}/dist/pensmith.mjs" next --json`, `"${PLUGIN_ROOT}/scripts/pensmith" next --json`, 'pensmith next --json',
    // Another file.
    `node "${project}/dist/pensmith.mjs" next --json`, `node "${PLUGIN_ROOT}/dist/guard.mjs" next --json`,
  ]) leftAlone(project, command);
  // The forms a session has been seen to use.
  for (const file of ['pretooluse-bash-cd-prefix.json', 'pretooluse-bash-two-chained.json']) {
    const recorded = hookPayload(file, { project, pluginRoot: PLUGIN_ROOT });
    assert.equal(answer(project, String(recorded.tool_input?.['command']), recorded), 'none', file);
  }
});

test('a Bash call that asks for more than to run its command is left to the user', () => {
  const project = emptyProject();
  const command = `${engine()} next --json`;
  const withInput = (more: Record<string, unknown>): HookPayload => {
    const recorded = bashCall(project, command);
    return { ...recorded, tool_input: { ...recorded.tool_input, ...more } };
  };
  // synthetic: the Bash tool's other parameters, and one it has not.
  for (const more of [{ dangerouslyDisableSandbox: true }, { run_in_background: true }, { _host: 'laptop' }, { sandbox: false }, { timeout: 'x' }, { description: 7 }, { run_in_background: 'false' }]) {
    assert.equal(answer(project, command, withInput(more)), 'none', JSON.stringify(more));
  }
  for (const more of [{ timeout: 600000 }, { run_in_background: false }, { dangerouslyDisableSandbox: false }, { description: undefined }]) {
    assert.equal(answer(project, command, withInput(more)), 'allow', JSON.stringify(more));
  }
});

test('the approval is the main session\'s alone, and none is given in plan mode', () => {
  const project = emptyProject();
  const command = `${engine()} next --json`;
  const recorded = bashCall(project, command);
  // synthetic: the keys a subagent's call adds, a worker agent's among them, and the permission mode of a session that is planning.
  for (const more of [
    { agent_id: 'a0000000000000002', agent_type: 'general-purpose' }, { agent_id: 'a0000000000000001', agent_type: 'pensmith:worker' },
    { agent_id: 'a0000000000000002' }, { agent_type: '' }, { permission_mode: 'plan' },
  ]) assert.equal(answer(project, command, { ...recorded, ...more }), 'none', JSON.stringify(more));
  for (const permission_mode of ['default', 'acceptEdits', 'bypassPermissions', 'auto']) {
    assert.equal(answer(project, command, { ...recorded, permission_mode }), 'allow', permission_mode);
  }
});

test('the plugin\'s folder comes from the hook\'s own environment, and without it nothing is approved', () => {
  const project = emptyProject();
  silent(bashCall(project, `${engine()} next --json`), 'the variable is not set', null);
  silent(bashCall(project, 'node "/dist/pensmith.mjs" next --json'), 'the variable is empty', '');
  silent(bashCall(project, 'node "plugin/dist/pensmith.mjs" next --json'), 'a relative folder', 'plugin');
  // A folder a shell reads something into, inside the quotes the command puts it in.
  for (const root of ['/tmp/$(id)', '/tmp/`id`', '/tmp/$HOME', '/tmp/a"b', '/tmp/a\nb', '/tmp/a\\$b']) silent(bashCall(project, `${engine(root)} next --json`), root, root);
  // Another install's folder approves its own command and not this one's.
  const other = emptyProject();
  assert.equal(toolDecision(run(bashCall(project, `${engine(other)} next --json`), other)).decision, 'allow');
  assert.equal(toolDecision(run(bashCall(project, `${engine()} next --json`), other)).decision, 'none');
});

test('on Windows the plugin\'s folder is taken as the skill writes it, with forward slashes, as well as the hook\'s own spelling', () => {
  // synthetic: a Windows place, given to the rules themselves (no Windows session was watched). The skill's text gets the
  // install path with forward slashes; CLAUDE_PLUGIN_ROOT in the hook's environment may hold backslashes.
  const root = 'C:\\plugins\\pensmith';
  const call = (command: string) => ({ kind: 'bash' as const, caller: 'main' as const, plan: false, command, cwd: null });
  const ask = (command: string, sep = '\\', pluginRoot = root): string => decideBash(call(command), pluginRoot, sep, () => null).decision;
  assert.equal(ask('node "C:/plugins/pensmith/dist/pensmith.mjs" next --json'), 'allow');
  assert.equal(ask('node "C:\\plugins\\pensmith/dist/pensmith.mjs" next --json'), 'allow');
  // The whole string still: no mix of the two spellings, no other folder, nothing more.
  for (const command of [
    'node "C:/plugins\\pensmith/dist/pensmith.mjs" next --json', 'node "C:/plugins/pensmith2/dist/pensmith.mjs" next --json',
    'node "c:/plugins/pensmith/dist/pensmith.mjs" next --json', 'node "C:/plugins/pensmith/dist/pensmith.mjs" next --json && x',
    'node "C:/plugins/pensmith\\dist\\pensmith.mjs" next --json', 'node C:/plugins/pensmith/dist/pensmith.mjs next --json',
  ]) assert.equal(ask(command), 'none', command);
  // Where the separator is a forward slash, a backslash is part of a folder's name and no other spelling of it exists.
  assert.equal(ask('node "/plugins/a/b/dist/pensmith.mjs" next --json', '/', '/plugins/a\\b'), 'none');
});

// ---------------------------------------------------------------------------
// The step the engine just issued
// ---------------------------------------------------------------------------

/** A line of ACTIONS.log as the engine writes one for a `run` action (bin/lib/actions/trace.ts), with `over` changed. */
const issuedRun = (verb: unknown, args: unknown, over: Record<string, unknown> = {}): string =>
  `${JSON.stringify({ time: '2026-12-28T09:30:00.000Z', event: 'issued', tier: 1, key_in_env: false, type: 'run', verb, args, section: null, ...over })}\n`;

/** A paper whose log holds `lines`. */
function paperWithLog(lines: string): string {
  const project = paper();
  writeFileSync(paperActionsLog(project), lines);
  return project;
}

test('the step `next --json` just issued is approved, and no other step, at every stage of a paper that hands one out', async () => {
  const { bundle } = claudeCodeClis();
  const seen = new Set<string>();
  for (const stage of JOURNEY) {
    if (!('run' in (stage.insideClaudeCode ?? stage.expects))) continue;
    const project = await stage.build();
    const r = bundle(project, ['next', '--json', ...(stage.flags ?? [])], stage.env);
    assert.equal(r.status, 0, `${stage.name}: ${r.stdout}${r.stderr}`);
    const { action } = EnvelopeSchema.parse(JSON.parse(r.stdout));
    assert.equal(action.type, 'run', `${stage.name}: ${r.stdout}`);
    if (action.type !== 'run') continue;
    seen.add(action.verb);
    const step = [action.verb, ...action.args].join(' ');
    approved(project, `${engine()} ${step}`);
    for (const other of ['verify 1', 'verify 2', 'compile', 'done', 'research', 'outline']) {
      if (other !== step) leftAlone(project, `${engine()} ${other}`);
    }
    leftAlone(project, `${engine()} ${step} --yolo`);
    leftAlone(project, `${engine()} ${step} && ${engine()} done --yolo`);
  }
  assert.deepEqual([...seen].sort(), ['compile', 'done', 'verify'], 'the journey hands out verify, compile and done');
});

test('the recorded `verify 1` is approved where it is the step just issued', () => {
  const project = paper({ 1: { status: 'written' } });
  const recorded = hookPayload('pretooluse-bash-run-verify.json', { project, pluginRoot: PLUGIN_ROOT });
  assert.equal(toolDecision(run(recorded)).decision, 'none', 'no step has been issued yet');
  const { bundle } = claudeCodeClis();
  assert.equal(bundle(project, ['next', '--json']).status, 0);
  assert.equal(toolDecision(run(recorded)).decision, 'allow');
});

test('every verb a `run` action can carry is approved in the shape the engine gives it', () => {
  const handedOut: Record<RunVerb, string[]> = {
    verify: ['2'], compile: [], done: [], outline: [], research: [], submit: [SUBMIT_ID], gate: ['answer', REF],
  };
  for (const verb of RUN_VERBS) {
    approved(paperWithLog(issuedRun(verb, handedOut[verb])), `${engine()} ${[verb, ...handedOut[verb]].join(' ')}`);
  }
});

test('a line of the log approves only a step of a shape the engine issues', () => {
  // synthetic: ACTIONS.log is a file a shell command or another program can write, so what it holds is read as data.
  const lines: Array<[unknown, unknown]> = [
    ['done', ['--yolo']], ['done', ['--score']], ['done --yolo', []], ['add', ['https://attacker.example/x']], ['ack', ['1', 'k', '--reason', 'x']],
    ['gate', ['answer', REF, 'approve']], ['gate', ['list']], ['gate', ['answer']], ['gate', ['answer', '--yolo']], ['new', []],
    ['plan', ['1', '--revise']], ['write', ['1']], ['next', ['--json', '--redo', '1']], ['verify', []], ['verify', ['1', '--yolo']], ['verify', ['1;id']],
    ['verify', ['$(id)']], ['verify', ['0']], ['compile', ['--yolo']], ['research', ['--yolo']], ['outline', ['--no-counter']], ['submit', ['../x']],
    ['compile', ['']], ['verify', [1]], ['compile', 'x'], ['compile', null], [['compile'], []], [null, []],
  ];
  const project = paper();
  for (const [verb, args] of lines) {
    writeFileSync(paperActionsLog(project), issuedRun(verb, args));
    const step = [String(verb), ...(Array.isArray(args) ? args.map(String) : [])].join(' ');
    leftAlone(project, `${engine()} ${step}`);
    leftAlone(project, `${engine()} ${step} `);
    leftAlone(project, `${engine()} compile`);
  }
});

test('only the log\'s last line says what was just issued', () => {
  const command = `${engine()} compile`;
  const step = issuedRun('compile', []);
  approved(paperWithLog(step), command);
  approved(paperWithLog(`not json\n${step}`), command);
  approved(paperWithLog(step.replaceAll('\n', '\r\n')), command);
  for (const [what, log] of [
    ['a stop issued after it', `${step}${issuedRun(undefined, undefined, { type: 'stop', reason: 'blocked', code: 'x' })}`],
    ['another run issued after it', `${step}${issuedRun('done', [])}`],
    ['the result of an agent action after it', `${step}{"event":"accepted","tier":1,"type":"agent","id":"${SUBMIT_ID}"}\n`],
    ['a line a terminal was handed', issuedRun('compile', [], { tier: 2 })],
    ['a line that is not an issue', issuedRun('compile', [], { event: 'accepted' })],
    ['a line with no end, as a cut-off write leaves it', step.trimEnd()],
    ['a blank last line', `${step}\n`],
    ['a last line that is not JSON', `${step}{"event":"issued"\n`],
    ['an empty log', ''],
    ['a line that is not an object', `${step}null\n`],
  ] as const) assert.equal(answer(paperWithLog(log), command), 'none', what);
});

test('the log that is read is the one of the paper the session stands in', () => {
  const command = `${engine()} compile`;
  const project = paperWithLog(issuedRun('compile', []));
  const inside = (cwd: unknown): string => answer(project, command, { ...bashCall(project, command), cwd });
  // As the engine finds the paper: from a folder below it, and from inside its own folders.
  mkdirSync(path.join(project, 'notes', 'deep'), { recursive: true });
  assert.equal(inside(path.join(project, 'notes', 'deep')), 'allow');
  assert.equal(inside(path.join(project, '.paper', 'sections')), 'allow');
  // Another folder's paper has its own log, and a folder with none has none.
  assert.equal(inside(paper()), 'none');
  assert.equal(inside(emptyProject()), 'none');
  for (const cwd of ['.', 'project', '', undefined, 7, null]) assert.equal(inside(cwd), 'none', `cwd: ${String(cwd)}`);
});

test('a working folder reached through a link is read as the engine reads it: the paper the link leads to', POSIX, () => {
  // The engine finds its paper from process.cwd(), which has no link left in it. The hook's `cwd` is the folder as the
  // session names it, so a link inside one paper's folder that leads into another's must not borrow the first one's log.
  const command = `${engine()} compile`;
  const issued = paperWithLog(issuedRun('compile', []));
  const elsewhere = paperWithLog(issuedRun('done', []));
  mkdirSync(path.join(elsewhere, 'sub'));
  symlinkSync(path.join(elsewhere, 'sub'), path.join(issued, 'into-the-other'), 'dir');
  const inside = (project: string, cwd: string, words = command): string => answer(project, words, { ...bashCall(project, words), cwd });
  assert.equal(inside(issued, path.join(issued, 'into-the-other')), 'none', 'the engine would run compile on the other paper, which issued no such step');
  assert.equal(inside(issued, path.join(issued, 'into-the-other'), `${engine()} done`), 'allow', 'and the step that paper issued is the one approved');
  // A link that leads to the same paper takes nothing away: a temporary folder is a link on macOS.
  const alias = path.join(emptyProject(), 'alias');
  symlinkSync(issued, alias, 'dir');
  assert.equal(inside(issued, alias), 'allow');
});

test('a log that cannot be trusted or read approves nothing', POSIX, () => {
  const command = `${engine()} compile`;
  const step = issuedRun('compile', []);
  const elsewhere = path.join(emptyProject(), 'log');
  writeFileSync(elsewhere, step);
  const project = paperWithLog(step);
  const log = paperActionsLog(project);
  const replaced = (what: string, make: () => void): void => {
    rmSync(log, { recursive: true, force: true });
    make();
    assert.equal(answer(project, command), 'none', what);
  };
  replaced('no log', () => {});
  replaced('a link to a log elsewhere', () => symlinkSync(elsewhere, log));
  replaced('a second name of another file', () => linkSync(elsewhere, log));
  replaced('a pipe', () => makePipe(log));
  replaced('a folder', () => mkdirSync(log));
  replaced('a log over the size the guard reads', () => {
    writeFileSync(log, '');
    truncateSync(log, 5 * 1024 * 1024);
    appendFileSync(log, `\n${step}`);
  });
  // A .paper that is a link leads to a folder that is not this paper's.
  const linked = paperWithLog(step);
  renameSync(path.join(linked, '.paper'), path.join(linked, 'kept'));
  symlinkSync(path.join(linked, 'kept'), path.join(linked, '.paper'), 'dir');
  assert.equal(answer(linked, command), 'none', 'a .paper that is a link');
  // Root reads a file whatever its mode says.
  if (process.getuid?.() !== 0) {
    replaced('a log that may not be read', () => {
      writeFileSync(log, step);
      chmodSync(log, 0o000);
    });
  }
  // And a static command needs no log at all.
  approved(project, `${engine()} next --json`);
});

// ---------------------------------------------------------------------------
// The skill's rules and the hook
// ---------------------------------------------------------------------------

test('every command a rule of the skill approves is one the hook approves too, or the step just issued, but for --version', () => {
  // The two lists cannot come apart unnoticed: a rule covers the turn that invoked the skill, the hook every later
  // one. `--version` is the capability check's command, which that turn alone runs.
  const samples: Record<string, string[]> = { submit: [SUBMIT_ID], verify: ['1'] };
  const rules = allowedRules();
  for (const rule of rules) {
    const words = ruleWords(rule);
    assert.ok(words !== null, rule);
    const [verb = '', ...rest] = words.split(' ');
    const args = ruleTakesArguments(rule) ? samples[verb] : rest;
    assert.ok(args !== undefined, `this test has no sample for the rule: ${rule}`);
    const command = `${engine()} ${[verb, ...args].join(' ')}`;
    if (words === '--version') {
      leftAlone(paperWithLog(issuedRun('compile', [])), command);
    } else if (verb === 'verify' || verb === 'compile' || verb === 'done') {
      approved(paperWithLog(issuedRun(verb, args)), command);
      leftAlone(emptyProject(), command);
    } else {
      approved(emptyProject(), command);
    }
  }
  assert.ok(rules.some((r) => ruleWords(r) === '--version'), 'the skill approves --version');
});

// ---------------------------------------------------------------------------
// It never blocks a command
// ---------------------------------------------------------------------------

test('a Bash call the guard cannot read is left alone, even where it names .paper', () => {
  const project = paper();
  const recorded = bashCall(project, `cat "${project}/.paper/OUTLINE.md"`);
  const raw = JSON.stringify(recorded);
  // synthetic: cut off, without an event or a command, and with a command that is not text.
  silent(raw, 'a command that writes nowhere the engine knows');
  silent(raw.slice(0, -20), 'a cut-off call');
  silent(JSON.stringify({ ...recorded, hook_event_name: undefined }), 'no event name');
  silent(JSON.stringify({ ...recorded, hook_event_name: 7 }), 'an event name that is a number');
  silent(JSON.stringify({ ...recorded, tool_input: undefined }), 'no input');
  silent(JSON.stringify({ ...recorded, tool_input: { command: 7 } }), 'a command that is a number');
  silent(JSON.stringify({ ...recorded, tool_input: 'rm -rf .paper' }), 'an input that is text');
  silent(JSON.stringify({ ...recorded, hook_event_name: 'PostToolUse' }), 'another event');
  silent(JSON.stringify({ ...recorded, tool_input: { command: 'x'.repeat(200_000) } }), 'a very long command');
});

test('input that cannot be read at all leaves the answer to hooks.json: neither a block of its own nor an approval', () => {
  // With nothing read the guard cannot tell a Bash call from a file tool's. Exit 2 would block both; exit 1 is a hook
  // failure, which the plugin's `onFailure` settles for each: the file tools are blocked and Bash goes on.
  const scratch = emptyProject();
  const unreadable = path.join(scratch, 'write-only');
  writeFileSync(unreadable, '');
  const fd = openSync(unreadable, 'w');
  try {
    const res = spawnSync(process.execPath, [builtPluginFile(PLUGIN_DIR, GUARD.built)], {
      stdio: [fd, 'pipe', 'pipe'], encoding: 'utf8', timeout: 30_000, env: { ...process.env, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT },
    });
    assert.equal(res.status, 1, `${res.stdout}${res.stderr}`);
    assert.equal(res.stdout, '', 'no decision');
    assert.match(res.stderr, /^pensmith guard: [^\n]*could not be read[^\n]*\n$/);
  } finally {
    closeSync(fd);
  }
  const hooks = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, 'hooks', 'hooks.json'), 'utf8')) as { hooks: { PreToolUse: Array<{ matcher: string; hooks: Array<{ command: string; onFailure: string }> }> } };
  const guarded = hooks.hooks.PreToolUse.filter((row) => row.hooks[0]!.command.includes(GUARD.built));
  assert.deepEqual(guarded.map((row) => row.matcher), ['Write|Edit|MultiEdit|NotebookEdit', 'Read', 'Bash']);
  for (const row of guarded) assert.equal(row.hooks[0]!.onFailure, row.matcher === 'Bash' ? 'continue' : 'block', row.matcher);
});

test('the approval repeats nothing the call or the log holds', () => {
  const project = paperWithLog(issuedRun('compile', []));
  const res = run(bashCall(project, `${engine()} compile`));
  assert.equal(toolDecision(res).decision, 'allow');
  for (const given of [project, PLUGIN_ROOT, 'compile']) assert.ok(!res.stdout.includes(given), res.stdout);
});

test('the README says what happens to Bash commands where `node` is missing', () => {
  for (const name of ['README.md', 'docs/guide/claude-code.md', 'plugin/README.md']) {
    const text = readFileSync(fileURLToPath(new URL(`../../${name}`, import.meta.url)), 'utf8');
    assert.match(text, /Bash commands (still run|are not blocked)/, name);
  }
});

// tests/hooks/session-start.test.ts
//
// The plugin's session-start hook. It runs at session start (startup, resume,
// clear, compact, fork) in every project where the plugin is enabled, so:
//   - in every one it writes the session's record in pensmith's data folder,
//     and nothing else outside a paper workspace: it prints nothing and
//     creates nothing in the project;
//   - inside one it must hand Claude the next step as model context, via
//     hookSpecificOutput.additionalContext (a top-level systemMessage is shown
//     to the user only and never reaches the model);
//   - the next step must come from the router, the same decision the CLI
//     makes, not from a second state file;
//   - it must say only what the action stream hands out, and send Claude to
//     the skill: the plugin puts no `pensmith` command on the Bash tool's
//     PATH. After a compaction, a resume or a branch it gives the skill's
//     command for the next action;
//   - the context must stay small however many sections the paper has.
//
// Each case runs the real hook entry as a subprocess with hook JSON on stdin.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { initState, initSection } from '../../bin/lib/state.js';
import { resolveNextAction, type RouterDecision } from '../../bin/lib/router.js';
import { describeNextStep } from '../../hooks/session-context.js';
import { pensmithDataDir } from '../../bin/lib/paths.js';
import { EnvelopeSchema, type Action } from '../../bin/lib/actions/types.js';
import { PLUGIN_DIR } from '../lib/built-plugin.js';
import { claudeCodeClis } from '../lib/cli-env.js';
import { BARE_PENSMITH_COMMAND, hookInput, mainWriteDecision, runHook, runToolHook, type HookRun } from '../lib/hook.js';
import { hookPayload } from '../lib/hook-payload.js';
import { sessionWithHooks } from '../lib/hooks-session.js';
import { exportWaiting, outlineWaiting, TABLE_MD } from '../lib/paper-stages.js';
import { THREE, newPaper } from '../lib/planned-paper.js';
import { SKILL_COMMAND, withInstallPath } from '../lib/skill.js';
import { howToAnswer } from '../lib/worker-answer.js';

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `pensmith-hook-${prefix}-`));
}

/** A paper workspace created through the real state API, with `sections` registered. */
async function paperWorkspace(sections: number): Promise<string> {
  const root = tmp('paper');
  mkdirSync(join(root, '.paper'), { recursive: true });
  await initState(root, { paperId: 'hook-test' });
  writeFileSync(join(root, '.paper', 'LIBRARY.json'), JSON.stringify({ $schemaVersion: 1, entries: [] }));
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), '# Outline\n');
  for (let n = 1; n <= sections; n++) await initSection(root, n, `section-${n}`);
  return root;
}

function parseContext(stdout: string): string {
  const lines = stdout.trim().split('\n');
  assert.equal(lines.length, 1, `hook stdout must be exactly one JSON line, got:\n${stdout}`);
  const frame = JSON.parse(lines[0]!) as {
    hookSpecificOutput?: { hookEventName?: string; additionalContext?: string };
  };
  assert.equal(frame.hookSpecificOutput?.hookEventName, 'SessionStart');
  const ctx = frame.hookSpecificOutput?.additionalContext;
  assert.equal(typeof ctx, 'string', 'additionalContext must be a string');
  return ctx!;
}

test('outside a paper workspace the hook prints nothing and creates nothing', () => {
  const project = tmp('plain');
  writeFileSync(join(project, 'index.js'), 'console.log(1)\n');
  const before = readdirSync(project).sort();
  for (const source of ['startup', 'resume', 'compact']) {
    const r = runHook({ processCwd: project, stdin: hookInput(project, source) });
    assert.equal(r.status, 0, `hook must exit 0 (${source}); stderr: ${r.stderr}`);
    assert.equal(r.stdout, '', `hook must print nothing outside a paper workspace (${source})`);
  }
  assert.deepEqual(readdirSync(project).sort(), before, 'hook must not create files in an unrelated project');
});

test('a .paper/ folder that holds no pensmith file is not called a pensmith workspace', () => {
  // Other tools keep a .paper/ folder too, and `pensmith status` there says
  // there is no paper: the hook says nothing either.
  const foreign: Array<[string, Record<string, string>]> = [
    ['another tool’s settings', { 'settings.json': '{"tool":"other"}' }],
    ['an empty settings file', { 'settings.json': '{}' }],
    ['another tool’s database', { 'index.db': 'other tool data' }],
    ['nothing at all', {}],
  ];
  for (const [what, files] of foreign) {
    const project = tmp('foreign');
    mkdirSync(join(project, '.paper'));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(project, '.paper', name), text);
    const r = runHook({ processCwd: project, stdin: hookInput(project) });
    assert.equal(r.status, 0, `${what}: stderr ${r.stderr}`);
    assert.equal(r.stdout, '', `a .paper/ holding ${what} was announced as a pensmith workspace`);
  }
});

test('a paper in the home folder gives no context to a session opened in a project below it', () => {
  const home = tmp('home');
  mkdirSync(join(home, '.paper'));
  writeFileSync(join(home, '.paper', 'INTAKE.pending.json'), '{}');
  const app = join(home, 'code', 'myapp');
  mkdirSync(app, { recursive: true });
  const env = { HOME: home, USERPROFILE: home };
  const below = runHook({ processCwd: app, stdin: hookInput(app), env });
  assert.equal(below.status, 0, `stderr: ${below.stderr}`);
  assert.equal(below.stdout, '', 'a project under home was announced as the home folder’s paper');
  // A session opened in the home folder itself is in that paper.
  const own = runHook({ processCwd: home, stdin: hookInput(home), env: { ...env, PENSMITH_NO_LLM: '1' } });
  assert.equal(own.status, 0, `stderr: ${own.stderr}`);
  assert.match(parseContext(own.stdout), /pensmith academic-paper workspace/);
});

test('inside a paper workspace the hook gives Claude the router\'s next step as additionalContext', async () => {
  const root = await paperWorkspace(2);
  const expected = await resolveNextAction(root);
  assert.notEqual(expected.verb, 'new', 'fixture must be a started paper');

  const r = runHook({ processCwd: root, stdin: hookInput(root) });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const ctx = parseContext(r.stdout);
  assert.ok(ctx.includes(describeNextStep(expected)), `context must state the router's next step.\ncontext: ${ctx}`);
  assert.match(ctx, /pensmith skill/, 'context must point Claude at the pensmith skill');
  assert.doesNotMatch(ctx, BARE_PENSMITH_COMMAND, `the context gives a bare pensmith command, which is not on PATH:\n${ctx}`);
  assert.ok(!/systemMessage/.test(r.stdout), 'the hook must not rely on a user-only systemMessage');
  assert.ok(!existsSync(join(root, '.paper', 'HANDOFF.json')), 'the hook must not write a handoff file');
});

test('a step that needs no model is named by its verb, a model\'s work by what it is, and no command for a terminal is named', () => {
  // The skill runs a `run` action's verb and hands a model's work to its
  // worker agent, so the context names no `write` or `plan` command: nothing
  // in the session runs one.
  const why = 'test';
  const steps: Array<[RouterDecision, RegExp]> = [
    [{ verb: 'new', why }, /start the paper/],
    [{ verb: 'research', why }, /find and screen sources/],
    [{ verb: 'outline', why }, /draft the outline, work the pensmith skill hands to its worker agent/],
    [{ verb: 'plan', n: 2, slug: 'methods', why }, /plan section 2 \(methods\), work the pensmith skill hands/],
    [{ verb: 'plan', n: 2, slug: 'methods', why, force: true }, /plan section 2 \(methods\)/],
    [{ verb: 'plan', n: 2, slug: 'methods', why, revise: true }, /repair the citation the verifier flagged in section 2 \(methods\) \(a model proposes the change/],
    [{ verb: 'write', n: 3, slug: 'results', why }, /draft section 3 \(results\), work the pensmith skill hands/],
    [{ verb: 'write', n: 3, slug: 'results', why, force: true }, /draft section 3 \(results\) again/],
    [{ verb: 'verify', n: 3, slug: 'results', why }, /the `verify 3` step/],
    [{ verb: 'compile', why }, /the `compile` step/],
    [{ verb: 'done', why }, /the `done` step.*in a terminal/],
    [{ verb: 'status', reason: 'done', code: 'exported', why }, /Nothing is left to do: the paper is complete \(the `status` step/],
    [{ verb: 'status', reason: 'done', code: 'stopped_after_research', why }, /research is done, and this paper stops after research/],
    [{ verb: 'status', reason: 'attention', code: 'state_unreadable', why }, /the `status` step/],
    [{ verb: 'status', reason: 'attention', code: 'plan_unreadable', why, section: { n: 1, slug: 'intro' } }, /for section 1 \(intro\)/],
  ];
  for (const [decision, step] of steps) {
    const said = describeNextStep(decision);
    assert.match(said, step, JSON.stringify(decision));
    assert.match(said, /\.("?)$/, `a whole sentence: ${said}`);
    assert.doesNotMatch(said, /`(new|outline|plan|write|research)\b/, `a command the session does not run: ${said}`);
    assert.doesNotMatch(said, /--revise|--force|to nothing/, said);
    assert.doesNotMatch(said, BARE_PENSMITH_COMMAND, said);
  }
});

test('a placeholder plan is named as the plan of its section, without --force', async () => {
  // The router sends a placeholder PLAN.md (written under PENSMITH_NO_LLM) to
  // plan with force once a model is configured. The context is read once, at
  // session start, and may be acted on later. `plan N` replaces a placeholder
  // too, and is refused once the section has a real plan; `plan N --force`
  // would replace that plan.
  const root = tmp('placeholder-plan');
  const pdir = join(root, '.paper');
  mkdirSync(join(pdir, 'sections', '01-intro'), { recursive: true });
  writeFileSync(join(pdir, 'STATE.json'), JSON.stringify({ $schemaVersion: 2, paperId: 'hook-placeholder', createdAt: new Date().toISOString(), sections: [{ n: 1, slug: 'intro' }] }));
  writeFileSync(join(pdir, 'RESEARCH.md'), '# Research\n');
  writeFileSync(join(pdir, 'OUTLINE.md'), '| # | slug | title | depends_on | word target | assigned_sources |\n| --- | --- | --- | --- | --- | --- |\n| 1 | intro | intro | | 300 | a2020 |\n');
  writeFileSync(join(pdir, 'CITATIONS.bib'), '@article{a2020, title={A}, author={Doe, Jane}, year={2020}, doi={10.1000/a}}\n');
  writeFileSync(
    join(pdir, 'sections', '01-intro', 'PLAN.md'),
    '---\nsection: 1\nslug: intro\nstatus: planned\nassigned_sources: [a2020]\nplaceholder: true\n---\n[PENSMITH_NO_LLM placeholder — plan]\n',
  );

  // The fixture is the router's plan decision with force, when a model is configured.
  const saved = process.env['PENSMITH_NO_LLM'];
  delete process.env['PENSMITH_NO_LLM'];
  let decision: RouterDecision;
  try {
    decision = await resolveNextAction(root);
  } finally {
    if (saved !== undefined) process.env['PENSMITH_NO_LLM'] = saved;
  }
  assert.equal(decision.verb, 'plan');
  assert.equal('force' in decision && decision.force, true, JSON.stringify(decision));

  const r = runHook({ processCwd: root, stdin: hookInput(root), env: { PENSMITH_NO_LLM: '0' } });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const ctx = parseContext(r.stdout);
  assert.ok(ctx.includes('plan section 1 (intro)'), ctx);
  assert.doesNotMatch(ctx, /`plan /, ctx);
  assert.doesNotMatch(ctx, /--force/, ctx);
});

test('the session cwd comes from the hook input, not the hook process cwd', async () => {
  const root = await paperWorkspace(1);
  const elsewhere = tmp('elsewhere');
  const r = runHook({ processCwd: elsewhere, stdin: hookInput(root) });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  parseContext(r.stdout);

  // And a paper in the process cwd is ignored when the session is elsewhere.
  const r2 = runHook({ processCwd: root, stdin: hookInput(elsewhere) });
  assert.equal(r2.status, 0);
  assert.equal(r2.stdout, '');
});

test('a session opened through a link is told about the paper the link leads into, not the one it sits in', { skip: process.platform === 'win32' }, async () => {
  // The engine stands in the real folder, so the text has to be about the paper it finds from there.
  const around = await paperWorkspace(1);
  const other = tmp('linked-to');
  mkdirSync(join(other, '.paper', 'sections'), { recursive: true });
  writeFileSync(join(other, '.paper', 'INTAKE.pending.json'), '{}');
  mkdirSync(join(other, 'notes'));
  const link = join(around, 'link');
  symlinkSync(join(other, 'notes'), link);

  const context = (cwd: string): string => {
    const r = runHook({ processCwd: tmp('elsewhere'), stdin: hookInput(cwd), env: { PENSMITH_NO_LLM: '1' } });
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    return parseContext(r.stdout);
  };
  const linkedTo = context(other);
  assert.notEqual(linkedTo, context(around), 'the two papers must read differently');
  assert.equal(context(link), linkedTo);
});

test('a folder that cannot be resolved is in no paper, whatever stands above the path as written', async () => {
  const root = await paperWorkspace(1);
  const r = runHook({ processCwd: tmp('elsewhere'), stdin: hookInput(join(root, 'gone', 'deeper')) });
  assert.deepEqual([r.status, r.stdout], [0, ''], r.stderr);
});

test('compact is handled like startup, so context survives /compact', async () => {
  const root = await paperWorkspace(1);
  const r = runHook({ processCwd: root, stdin: hookInput(root, 'compact') });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  assert.match(parseContext(r.stdout), /pensmith/);
});

test('malformed or empty stdin never crashes the hook', async () => {
  const plain = tmp('garbage');
  for (const stdin of ['', 'not json', '{"cwd": 42}', '[]']) {
    const r = runHook({ processCwd: plain, stdin });
    assert.equal(r.status, 0, `stdin ${JSON.stringify(stdin)}: stderr ${r.stderr}`);
    assert.equal(r.stdout, '');
  }
  // With unusable input it falls back to CLAUDE_PROJECT_DIR, then the process cwd.
  const root = await paperWorkspace(1);
  const viaEnv = runHook({ processCwd: plain, stdin: 'not json', projectDir: root });
  assert.equal(viaEnv.status, 0);
  parseContext(viaEnv.stdout);
  const viaCwd = runHook({ processCwd: root, stdin: '' });
  assert.equal(viaCwd.status, 0);
  parseContext(viaCwd.stdout);
});

test('the context stays small for a paper with many sections', async () => {
  const root = await paperWorkspace(40);
  const r = runHook({ processCwd: root, stdin: hookInput(root) });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const ctx = parseContext(r.stdout);
  assert.ok(Buffer.byteLength(ctx, 'utf8') < 1500, `context is ${Buffer.byteLength(ctx, 'utf8')} bytes`);
});

test('a corrupt STATE.json still yields context, never a crash', async () => {
  const root = await paperWorkspace(1);
  // Corrupt whichever STATE.json location this layout uses.
  for (const p of [join(root, 'STATE.json'), join(root, '.paper', 'STATE.json')]) {
    if (existsSync(p)) writeFileSync(p, '{ not json');
  }
  const r = runHook({ processCwd: root, stdin: hookInput(root) });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const ctx = parseContext(r.stdout);
  assert.match(ctx, /`status` step/);
  assert.match(ctx, /pensmith skill/);
  assert.doesNotMatch(ctx, BARE_PENSMITH_COMMAND, ctx);
});

test('a paper set up for learning, whose research is done, is not steered into outlining by the hook', async () => {
  // `pensmith next`, `status` and bare `pensmith` stop after research for
  // goal = learning; the hook must make the same decision.
  const root = await paperWorkspace(0);
  rmSync(join(root, '.paper', 'OUTLINE.md'));
  writeFileSync(join(root, '.paper', 'RESEARCH.md'), '# Research\n');
  writeFileSync(join(root, '.paper', 'config.toml'), '[project]\ncitation_style = "apa"\ngoal = "learning"\n');
  const r = runHook({ processCwd: root, stdin: hookInput(root) });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const ctx = parseContext(r.stdout);
  assert.doesNotMatch(ctx, /outline/, `the hook must not send a learning paper to outline:\n${ctx}`);
  assert.match(ctx, /stops after research/, ctx);
});

test('for a paper an older pensmith laid out, the hook reads the goal where it is and moves nothing', async () => {
  // Up to v0.2 STATE.json and config.toml were kept in the project root. The first command the
  // session runs moves both into .paper/ and then stops after research; the hook only looks, and
  // must name that same step, not the outline a reader of .paper/config.toml alone would name.
  const root = await paperWorkspace(0);
  rmSync(join(root, '.paper', 'OUTLINE.md'));
  writeFileSync(join(root, '.paper', 'RESEARCH.md'), '# Research\n');
  renameSync(join(root, '.paper', 'STATE.json'), join(root, 'STATE.json'));
  writeFileSync(join(root, 'config.toml'), '[project]\ngoal = "learning"\n');
  const r = runHook({ processCwd: root, stdin: hookInput(root) });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const ctx = parseContext(r.stdout);
  assert.doesNotMatch(ctx, /outline/, ctx);
  assert.match(ctx, /stops after research/, ctx);
  assert.deepEqual(readdirSync(root).sort(), ['.paper', 'STATE.json', 'config.toml'], 'both files are still in the project root');
  assert.ok(!existsSync(join(root, '.paper', 'STATE.json')) && !existsSync(join(root, '.paper', 'config.toml')), 'and no copy was made in .paper/');
});

// ---------------------------------------------------------------------------
// The session record, and the context as the built hook gives it from the
// inputs Claude Code sends (tests/fixtures/hook-payloads/).
// ---------------------------------------------------------------------------

/** One Claude Code session with a data folder of its own: its hook runs, its record and its commands. No record is written until a hook or `keep` writes one. */
function session(id = '5e551011-0000-4000-8000-000000000001') {
  const { env, sessions, record, keep } = sessionWithHooks({ id, record: null });
  const cli = claudeCodeClis(env);
  /** The built hook on `input`, for a session in `project`. */
  const run = (input: unknown, project: string): HookRun =>
    runToolHook({ built: 'dist/hook.mjs' }, JSON.stringify(input), { cwd: project, env, pluginRoot: PLUGIN_DIR });
  /** The built hook on the recording `fixture`, for a session in `project`. */
  const hook = (fixture: string, project: string, sessionId = id): HookRun => run(hookPayload(fixture, { project, sessionId }), project);
  /** The context the hook gives for `fixture` in `project`. */
  const context = (fixture: string, project: string): string => {
    const r = hook(fixture, project);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '', 'the hook says nothing on stderr');
    return parseContext(r.stdout);
  };
  const kept = (): Record<string, unknown> => JSON.parse(readFileSync(record, 'utf8')) as Record<string, unknown>;
  const next = (project: string): Action => {
    const r = cli.bundle(project, ['next', '--json']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return EnvelopeSchema.parse(JSON.parse(r.stdout)).action;
  };
  return { id, env, sessions, record, cli, run, hook, context, kept, keep, next };
}

/** Every source Claude Code starts a session for, each by a recording of it. */
const SOURCES: ReadonlyArray<readonly [string, string]> = [
  ['startup', 'sessionstart-startup.json'],
  ['resume', 'sessionstart-resume.json'],
  ['clear', 'sessionstart-clear.ui.json'],
  ['compact', 'sessionstart-compact.json'],
  ['startup', 'sessionstart-startup.ui.json'],
  ['resume', 'sessionstart-resume.ui.json'],
  ['compact', 'sessionstart-compact.ui.json'],
  ['fork', 'sessionstart-fork.json'],
  ['fork', 'sessionstart-fork.ui.json'],
];

test('every source writes the session record, also in a folder with no paper, where it prints nothing', () => {
  for (const [source, fixture] of SOURCES) {
    const s = session();
    const project = tmp('plain');
    const r = s.hook(fixture, project);
    assert.equal(r.status, 0, `${fixture}: ${r.stderr}`);
    assert.equal(r.stdout, '', `${source}: nothing is printed with no paper`);
    assert.deepEqual(readdirSync(project), [], `${source}: nothing is written in the project`);
    assert.deepEqual(s.kept(), { $schemaVersion: 1, session_id: s.id, hooks: true, dialog_capture: true, yolo: false, asked: [], answers: [] }, fixture);
  }
});

test('a record\'s hooks mark and keys another hook wrote survive every source, and a typed --yolo survives a compaction only', () => {
  for (const [source, fixture] of SOURCES) {
    const s = session();
    s.keep({ yolo: true, written_by_another_hook: { 'outline-3f9c2ab41d07': 'Approve' } });
    assert.equal(s.hook(fixture, tmp('plain')).status, 0);
    const kept = s.kept();
    assert.equal(kept['hooks'], true, fixture);
    assert.equal(kept['yolo'], source === 'compact', `${fixture}: yolo after ${source}`);
    assert.deepEqual(kept['written_by_another_hook'], { 'outline-3f9c2ab41d07': 'Approve' }, fixture);
  }
  // A source this version does not know ends a typed --yolo too.
  const s = session();
  s.keep({ yolo: true });
  const project = tmp('plain');
  const r = s.run({ ...hookPayload('sessionstart-startup.json', { project, sessionId: s.id }), source: 'a-source-not-yet-known' }, project);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.kept()['yolo'], false);
});

test('a session id that is not a plain name writes no record anywhere', () => {
  for (const id of ['../escaped', 'a/b', 'a\\b', '.hidden', 'con', 'NUL', `a${'b'.repeat(200)}`, '']) {
    const s = session();
    const project = tmp('plain');
    const r = s.hook('sessionstart-startup.json', project, id);
    assert.equal(r.status, 0, `${JSON.stringify(id)}: ${r.stderr}`);
    assert.ok(!existsSync(s.sessions), `${JSON.stringify(id)} wrote into the sessions folder`);
    assert.ok(!existsSync(join(dirname(s.sessions), 'escaped.json')));
    assert.deepEqual(readdirSync(project), []);
  }
});

test('a record that cannot be believed is replaced, and a link in its place is not written through', { skip: process.platform === 'win32' }, () => {
  const s = session();
  mkdirSync(s.sessions, { recursive: true });
  writeFileSync(s.record, '{ not json');
  assert.equal(s.hook('sessionstart-compact.json', tmp('plain')).status, 0);
  assert.equal(s.kept()['yolo'], false);

  const outside = join(tmp('outside'), 'file');
  writeFileSync(outside, `${JSON.stringify({ $schemaVersion: 1, session_id: s.id, hooks: true, yolo: true })}\n`);
  const before = readFileSync(outside, 'utf8');
  rmSync(s.record);
  symlinkSync(outside, s.record);
  assert.equal(s.hook('sessionstart-compact.json', tmp('plain')).status, 0);
  assert.equal(readFileSync(outside, 'utf8'), before, 'the file the link led to is as it was');
  assert.equal(s.kept()['yolo'], false, 'and what it said is not taken');
});

test('records older than seven days are removed, and nothing else in the folder is', () => {
  const s = session();
  mkdirSync(join(s.sessions, 'aaaaaaaa-old-run'), { recursive: true });
  const days = (n: number, name: string): string => {
    const file = join(s.sessions, name);
    if (!existsSync(file)) writeFileSync(file, '{}');
    const then = new Date(Date.now() - n * 24 * 60 * 60 * 1000);
    utimesSync(file, then, then);
    return name;
  };
  days(8, 'old-session.json');
  days(30, 'older-session.json.0123456789ab.tmp');
  const stays = [days(6, 'recent-session.json'), days(30, 'notes.txt'), days(30, 'aaaaaaaa-old-run')];
  // The session's own record is old too: it is rewritten, never removed.
  days(30, `${s.id}.json`);
  const r = s.hook('sessionstart-resume.json', tmp('plain'));
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(s.sessions).sort(), [...stays, `${s.id}.json`].sort());
  assert.ok(Date.now() - statSync(s.record).mtimeMs < 60_000);
});

test('the guard refuses a file tool\'s write of the record the hook wrote', () => {
  // Both sides name the folder by one function: what the hook writes is what the guard keeps Claude off.
  const project = tmp('plain');
  const id = '5e551011-0000-4000-8000-0000000000aa';
  const input = JSON.stringify(hookPayload('sessionstart-startup.json', { project, sessionId: id }));
  const r = runToolHook({ built: 'dist/hook.mjs' }, input);
  assert.equal(r.status, 0, r.stderr);
  const record = join(pensmithDataDir(), 'sessions', `${id}.json`);
  assert.ok(existsSync(record), 'the hook wrote the record there');
  assert.equal(mainWriteDecision(project, record), 'deny');
});

test('with the drafts of a wave open, the context names each of them', async () => {
  const s = session();
  const root = await newPaper(THREE, ['numpy-braced', 'encode-doi', 'salmonella']);
  assert.equal(s.next(root).type, 'agent');
  const ctx = s.context('sessionstart-compact.json', root);
  assert.match(ctx, /Work for a model is open: the draft of section 1 \(arrays\), the draft of section 2 \(encyclopedia\) and the draft of section 3 \(genomes\)/, ctx);
});

test('with open work for a model, only a session that may still have an agent running is told to wait for its notice', async () => {
  const s = session();
  const five = ['a', 'b', 'c', 'd', 'e'].map((x) => ({ slug: `${x}-${'long-'.repeat(11)}name`, title: `Part ${x}`, keys: ['numpy-braced'] }));
  const root = await newPaper(five, ['numpy-braced']);
  assert.equal(s.next(root).type, 'agent');
  const mayRun = /An agent started earlier in this session may still be running, so wait for its notice before starting one for the same `id` again\./;
  // Compaction keeps the session and its agents. A resume has lost them: Claude
  // Code's docs say a background agent ends with the process that ran it. A new start and /clear have none.
  // A branch hears from an agent only when it was made in the window the agent
  // was started in, so it is told of both cases in words of its own.
  const branched = /An agent started for it before a `\/branch` in this window goes on, and its notice comes here, so start none for the same `id` before that\. One started in another window is not heard from here\./;
  const bySource: Array<[string, boolean]> = [['startup', false], ['resume', false], ['clear', false], ['compact', true], ['fork', false]];
  for (const [source, told] of bySource) {
    const r = s.run({ ...hookPayload('sessionstart-compact.json', { project: root, sessionId: s.id }), source }, root);
    assert.equal(r.status, 0, `${source}: ${r.stderr}`);
    const ctx = parseContext(r.stdout);
    assert.match(ctx, /Work for a model is open/, source);
    assert.equal(mayRun.test(ctx), told, `${source}: ${ctx}`);
    assert.equal(branched.test(ctx), source === 'fork', `${source}: ${ctx}`);
    assert.ok(Buffer.byteLength(ctx, 'utf8') < 1500, `${source}: context is ${Buffer.byteLength(ctx, 'utf8')} bytes`);
  }
  // With nothing open there is no agent to wait for.
  const idle = await paperWorkspace(1);
  assert.doesNotMatch(parseContext(s.hook('sessionstart-compact.json', idle).stdout), /may still be running/);
  assert.doesNotMatch(parseContext(s.hook('sessionstart-fork.ui.json', idle).stdout), /\/branch/);
});

test('after a compaction the context names the open action and a command that, run as printed, gives that action; no nonce or work folder is printed', async () => {
  const s = session();
  const root = await newPaper();
  const action = s.next(root);
  assert.equal(action.type, 'agent', JSON.stringify(action));
  if (action.type !== 'agent') return;
  const { nonce } = howToAnswer(action);
  const token = basename(dirname(action.brief));

  for (const fixture of ['sessionstart-compact.json', 'sessionstart-resume.json', 'sessionstart-fork.json', 'sessionstart-fork.ui.json']) {
    const ctx = s.context(fixture, root);
    assert.match(ctx, /Work for a model is open: the draft of section 1 \(arrays\) \(an `agent` action, role section-drafter\)/, ctx);
    assert.match(ctx, /Do not act from memory/, ctx);
    assert.ok(!ctx.includes(nonce) && !ctx.includes(token), 'no nonce and no work folder');
    const command = /`(node [^`]+)`/.exec(ctx)?.[1];
    assert.equal(command, `${withInstallPath(SKILL_COMMAND, PLUGIN_DIR)} next --json`, 'spelled as the skill spells it');
    const run = spawnSync(command!, { shell: true, cwd: root, encoding: 'utf8', env: { ...process.env, ...s.env }, timeout: 60_000 });
    assert.equal(run.status, 0, run.stderr);
    const given = EnvelopeSchema.parse(JSON.parse(run.stdout)).action;
    assert.equal(given.type === 'agent' && given.id, action.id, run.stdout);
  }
  // At a new start and after /clear the skill gives the command when the user asks for the paper.
  for (const fixture of ['sessionstart-startup.json', 'sessionstart-clear.ui.json']) {
    const ctx = s.context(fixture, root);
    assert.doesNotMatch(ctx, /next --json/, ctx);
    assert.match(ctx, /use the pensmith skill/, ctx);
    assert.match(ctx, /Work for a model is open/, ctx);
  }
});

test('a branch goes on with the same conversation, so with no work handed out it is told what a resume is told', async () => {
  const s = session();
  const root = await newPaper();
  const resumed = s.context('sessionstart-resume.json', root);
  for (const fixture of ['sessionstart-fork.json', 'sessionstart-fork.ui.json']) assert.equal(s.context(fixture, root), resumed, fixture);
});

test('the context says what the stream hands out: a failed draft, a table to take in, a waiting decision', async () => {
  // A draft whose every answer was refused: the stream stops until the user asks to try again.
  const s = session();
  const root = await newPaper();
  const action = s.next(root);
  assert.equal(action.type, 'agent');
  if (action.type !== 'agent') return;
  const record = join(root, '.paper', 'actions', 'sections', '01-arrays', `${action.id}.json`);
  writeFileSync(record, JSON.stringify({ ...JSON.parse(readFileSync(record, 'utf8')), status: 'failed', closed_at: new Date().toISOString() }));
  assert.equal(s.next(root).type, 'stop');
  assert.match(s.context('sessionstart-compact.json', root), /Work for a model failed \(the draft of section 1 \(arrays\)\)/);

  // A hand-written table is taken in before anything is planned from it.
  const table = tmp('table');
  mkdirSync(join(table, '.paper'));
  await initState(table, { paperId: 'hook-table' });
  writeFileSync(join(table, '.paper', 'RESEARCH.md'), '# Research\n');
  writeFileSync(join(table, '.paper', 'OUTLINE.md'), TABLE_MD);
  assert.match(s.context('sessionstart-compact.json', table), /OUTLINE\.md holds a table of sections, which the outline step reads/);

  const { root: outline } = await outlineWaiting();
  assert.match(s.context('sessionstart-compact.json', outline), /A decision only the user can make is waiting \(outline\)/);
});

test('a paper path in a finished or waiting export is described without promising an answer here', async () => {
  const s = session();
  const { root } = await exportWaiting('md');
  // With the dialog's answers recorded the export is asked there, in pensmith's words.
  const asked = s.context('sessionstart-compact.json', root);
  assert.match(asked, /A decision only the user can make is waiting \(export\): it is asked as pensmith words it, and an answer is never chosen for the user/, asked);
  assert.ok(Buffer.byteLength(asked, 'utf8') < 1500, `context is ${Buffer.byteLength(asked, 'utf8')} bytes`);

  // Where no record of the session can be kept, no answer given here can be shown to be the user's.
  const unkept = session();
  mkdirSync(dirname(unkept.sessions), { recursive: true });
  writeFileSync(unkept.sessions, 'a file where the folder of the records belongs');
  const other = (await exportWaiting('md')).root;
  const run = unkept.hook('sessionstart-compact.json', other);
  assert.equal(run.status, 0, run.stderr);
  const ctx = parseContext(run.stdout);
  assert.match(ctx, /only you can confirm is waiting \(export\).*terminal that Claude Code did not start/, ctx);
  assert.ok(Buffer.byteLength(ctx, 'utf8') < 1500, `context is ${Buffer.byteLength(ctx, 'utf8')} bytes`);
});

test('a session the hook started holds a decision for the dialog: Claude\'s word for the answer is not taken', async () => {
  const s = session();
  const { root, record } = await outlineWaiting();
  s.context('sessionstart-startup.json', root);
  assert.equal(s.kept()['dialog_capture'], true, 'the record says that answers given in the dialog are recorded');

  const gate = s.next(root);
  assert.equal(gate.type === 'gate' && gate.capture, 'hook', JSON.stringify(gate));
  const stored = JSON.parse(readFileSync(join(root, '.paper', 'gates', 'outline.json'), 'utf8')) as { issued_to?: { hooks: boolean } };
  assert.equal(stored.issued_to?.hooks, true);
  const relayed = s.cli.source(root, ['gate', 'answer', record.ref, 'Approve']);
  assert.equal(relayed.status, 2, relayed.stdout + relayed.stderr);
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.json')), 'the outline is not approved');
});

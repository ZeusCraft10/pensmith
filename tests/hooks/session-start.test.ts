// tests/hooks/session-start.test.ts
//
// The plugin's only hook. It runs at session start (startup, resume, compact)
// in every project where the plugin is enabled, so:
//   - outside a paper workspace it must print nothing and write nothing;
//   - inside one it must hand Claude the next step as model context, via
//     hookSpecificOutput.additionalContext (a top-level systemMessage is shown
//     to the user only and never reaches the model);
//   - the next step must come from the router, the same decision the CLI
//     makes, not from a second state file;
//   - it must name that step by its verb and send Claude to the skill for the
//     command: the plugin puts no `pensmith` command on the Bash tool's PATH;
//   - the context must stay small however many sections the paper has.
//
// Each case runs the real hook entry as a subprocess with hook JSON on stdin.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initState, initSection } from '../../bin/lib/state.js';
import { resolveNextAction, type RouterDecision } from '../../bin/lib/router.js';
import { describeNextStep } from '../../hooks/session-context.js';
import { BARE_PENSMITH_COMMAND, hookInput, runHook } from '../lib/hook.js';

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

test('every next step is named by its verb and arguments, never as a bare pensmith command', () => {
  // The skill spells the command that runs a step (the bundled CLI, by its
  // path); the hook only says which step, in the words the skill's table uses.
  const why = 'test';
  const steps: Array<[RouterDecision, string]> = [
    [{ verb: 'new', why }, '`new`'],
    [{ verb: 'research', why }, '`research`'],
    [{ verb: 'outline', why }, '`outline`'],
    [{ verb: 'plan', n: 2, slug: 'methods', why }, '`plan 2`'],
    [{ verb: 'plan', n: 2, slug: 'methods', why, revise: true }, '`plan 2 --revise`'],
    // A placeholder plan: the router decides plan with force, and the step is
    // still named `plan 2` (see the placeholder test below).
    [{ verb: 'plan', n: 2, slug: 'methods', why, force: true }, '`plan 2`'],
    [{ verb: 'plan', n: 2, slug: 'methods', why, revise: true, force: true }, '`plan 2 --revise`'],
    [{ verb: 'write', n: 3, slug: 'results', why }, '`write 3`'],
    [{ verb: 'write', n: 3, slug: 'results', why, force: true }, '`write 3 --force`'],
    [{ verb: 'verify', n: 3, slug: 'results', why }, '`verify 3`'],
    [{ verb: 'compile', why }, '`compile`'],
    [{ verb: 'done', why }, '`done`'],
    [{ verb: 'status', reason: 'done', code: 'exported', why }, '`status`'],
    [{ verb: 'status', reason: 'done', code: 'stopped_after_research', why }, '`status`'],
    [{ verb: 'status', reason: 'attention', code: 'state_unreadable', why }, '`status`'],
    [{ verb: 'status', reason: 'attention', code: 'plan_unreadable', why, section: { n: 1, slug: 'intro' } }, '`status`'],
  ];
  for (const [decision, step] of steps) {
    const said = describeNextStep(decision);
    assert.ok(said.includes(step), `${JSON.stringify(decision)} must name the step ${step}: ${said}`);
    assert.doesNotMatch(said, BARE_PENSMITH_COMMAND, said);
  }
});

test('a placeholder plan is named as the `plan N` step, without --force', async () => {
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
  assert.ok(ctx.includes('plan section 1 (intro) (the `plan 1` step)'), ctx);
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

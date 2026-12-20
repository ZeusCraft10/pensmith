// tests/write-cut-short.test.ts — a first draft whose saving was cut short is
// picked up by the terminal's own steps.
//
// A draft is saved in three writes: DRAFT.md, GAPS.md and the section's
// status. When the second cannot be made (a folder stands where GAPS.md
// belongs) DRAFT.md is saved, the section stays `writing`, and the drafter's
// action stays open with its answer written. That draft is the action's own,
// not one the author wrote: `pensmith submit` takes the answer, and so must
// `write <n>` in a terminal, a wave `write`, and a bare `pensmith`, each of
// which ends with the section written, its gaps saved and one issued line and
// one accepted line in ACTIONS.log. A draft the author wrote, with no action
// open for it, is the router's to verify and write's to refuse, as ever.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { actionWorkDir, workOutputName } from '../bin/lib/paths.js';
import { INSIDE_CLAUDE_CODE, scriptedCli } from './lib/cli-env.js';
import { actionLines } from './lib/files.js';
import { asAgent, asStop, callsFile, nextAction, recordOf } from './lib/next-action.js';
import { newPaper, planOf, sectionDir, statusOf } from './lib/planned-paper.js';
import { loggedCalls } from './lib/scripted-model.js';

const GENERATOR = fileURLToPath(new URL('./lib/draft-generator.ts', import.meta.url));

/** The real CLI in a terminal, with the scripted drafter. */
const cli = scriptedCli(GENERATOR, { PENSMITH_DRY_RUN: undefined });
const next = nextAction(cli, { movedLine: true });

const FOLDER = '01-arrays';
const section = (root: string): string => sectionDir(root, 1, 'arrays');
const events = (root: string): unknown[] => actionLines(root).map((l) => l['event']);

/** The id of the one action the paper holds a record of. */
function openActionId(root: string): string {
  const ids = readdirSync(join(root, '.paper', 'actions', 'sections', FOLDER)).map((f) => f.replace(/\.json$/, ''));
  assert.equal(ids.length, 1, 'one action was issued');
  return ids[0]!;
}

/**
 * A planned one-section paper whose first draft was cut short: `write 1` in a
 * terminal saved DRAFT.md and then could not save GAPS.md, so the section is
 * `writing`, the drafter's action is open and its answer is written. The
 * obstacle is then removed. Returns the paper, the file the scripted model
 * logs its requests to, and the draft as it was saved.
 */
async function cutShort(): Promise<{ root: string; calls: string; draft: string }> {
  const root = await newPaper();
  const calls = callsFile('cut-short');
  mkdirSync(join(section(root), 'GAPS.md'));
  const cut = cli(root, ['write', '1'], { PENSMITH_TEST_CALLS: calls });
  assert.equal(cut.status, 1, cut.stdout + cut.stderr);
  assert.equal(loggedCalls(calls).length, 1, 'the model was asked once');

  const draft = readFileSync(join(section(root), 'DRAFT.md'), 'utf8');
  assert.match(draft, /\[@numpy-braced\]/, 'the draft was saved before the failure');
  assert.equal(statusOf(root, 1, 'arrays'), 'writing');
  const record = recordOf(root, FOLDER, openActionId(root));
  assert.equal(record['status'], 'open', 'a save that did not finish does not close the action');
  const output = join(actionWorkDir(String(record['token']), FOLDER, root), workOutputName(Number(record['attempt'])));
  assert.ok(statSync(output).size > 0, 'its answer is written');
  assert.deepEqual(events(root), ['issued']);

  rmSync(join(section(root), 'GAPS.md'), { recursive: true });
  return { root, calls, draft };
}

/** What a picked-up draft leaves: the same draft, saved with its gaps, and one issued line and one accepted line. */
function assertPickedUp(root: string, calls: string, draft: string): void {
  assert.equal(statusOf(root, 1, 'arrays'), 'written');
  assert.ok(statSync(join(section(root), 'GAPS.md')).isFile(), 'the gaps are saved');
  assert.equal(readFileSync(join(section(root), 'DRAFT.md'), 'utf8'), draft, 'the draft that was saved is the draft that stands');
  assert.ok(!existsSync(join(section(root), 'DRAFT.md.bak')), 'the draft was not kept beside itself');
  assert.deepEqual(events(root), ['issued', 'accepted']);
  assert.equal(loggedCalls(calls).length, 1, 'the model was not asked again');
}

test('`write 1` in a terminal takes the answer of a first draft whose saving was cut short', async () => {
  const { root, calls, draft } = await cutShort();
  const r = cli(root, ['write', '1'], { PENSMITH_TEST_CALLS: calls });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^pensmith write: wrote DRAFT\.md to .*01-arrays[\\/]DRAFT\.md$/m);
  assertPickedUp(root, calls, draft);
});

test('a wave `write` takes the answer of a first draft whose saving was cut short', async () => {
  const { root, calls, draft } = await cutShort();
  const r = cli(root, ['write'], { PENSMITH_TEST_CALLS: calls });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /"event":"section_done"/);
  assert.doesNotMatch(r.stdout + r.stderr, /skipped|already/, 'the section is not skipped as drafted');
  assertPickedUp(root, calls, draft);
});

test('a bare `pensmith` in a terminal takes the answer of a first draft whose saving was cut short', async () => {
  const { root, calls, draft } = await cutShort();
  const r = cli(root, [], { PENSMITH_TEST_CALLS: calls });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stderr, /→ pensmith write 1 /, 'the router leads to the step that takes the answer');
  assertPickedUp(root, calls, draft);
});

test('`status`, `--dry-run` and `next --json` lead to the work that takes the answer of a first draft whose saving was cut short, in both tiers', async () => {
  const { root } = await cutShort();
  const id = openActionId(root);
  const status = cli(root, ['status']);
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /next: write §1\n  why: section 1 \(arrays\)'s draft did not finish\n/, 'the draft is not called one written before the plan');
  for (const env of [{}, INSIDE_CLAUDE_CODE]) {
    const dry = cli(root, ['--dry-run'], env);
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, new RegExp(`the next step is \`pensmith submit ${id}\``));
    const action = next(root, [], env);
    assert.equal(action.type, 'run');
    assert.deepEqual([(action as { verb: string }).verb, (action as { args: string[] }).args], ['submit', [id]]);
  }
});

// ---- the controls: what is the author's stays the author's ----

const AUTHORS = 'My own words: arrays are the common ground of scientific Python [@numpy-braced].\n';

/** A planned one-section paper whose section is `writing`, with the author's own draft in it and no action open. */
async function authorsDraft(): Promise<string> {
  const root = await newPaper();
  writeFileSync(join(section(root), 'DRAFT.md'), AUTHORS);
  writeFileSync(planOf(root, 1, 'arrays'), readFileSync(planOf(root, 1, 'arrays'), 'utf8').replace(/^status: planned$/m, 'status: writing'));
  assert.equal(statusOf(root, 1, 'arrays'), 'writing');
  return root;
}

test('a `writing` section with a draft the author wrote and no action open is verified by a bare `pensmith`, and not drafted again', async () => {
  const root = await authorsDraft();
  const calls = callsFile('authors');
  const r = cli(root, [], { PENSMITH_TEST_CALLS: calls });
  assert.match(r.stderr, /→ pensmith verify 1 /, r.stdout + r.stderr);
  assert.equal(readFileSync(join(section(root), 'DRAFT.md'), 'utf8'), AUTHORS);
  assert.ok(!existsSync(join(section(root), 'DRAFT.md.bak')));
  assert.equal(existsSync(calls) ? loggedCalls(calls).length : 0, 0, 'no model was asked');
  assert.deepEqual(events(root), [], 'no action was issued');
});

test('`write 1` without --force still refuses a `writing` section whose draft the author wrote, and a wave `write` skips it', async () => {
  const root = await authorsDraft();
  const calls = callsFile('authors-write');
  const one = cli(root, ['write', '1'], { PENSMITH_TEST_CALLS: calls });
  assert.equal(one.status, 2, one.stdout + one.stderr);
  assert.match(one.stderr, /REFUSED — not drafted: it already has a draft/);
  const wave = cli(root, ['write'], { PENSMITH_TEST_CALLS: calls });
  assert.match(wave.stdout + wave.stderr, /not drafted, because it already has a draft/);
  assert.equal(readFileSync(join(section(root), 'DRAFT.md'), 'utf8'), AUTHORS);
  assert.ok(!existsSync(join(section(root), 'DRAFT.md.bak')));
  assert.equal(statusOf(root, 1, 'arrays'), 'writing');
  assert.equal(existsSync(calls) ? loggedCalls(calls).length : 0, 0, 'no model was asked');
  assert.deepEqual(events(root), [], 'no action was issued');
});

/** A planned one-section paper whose drafter's action is open with no answer written, and in which the author then wrote the section by hand. */
async function authorsDraftBesideOpenAction(): Promise<{ root: string; id: string }> {
  const root = await newPaper();
  const action = asAgent(next(root, [], INSIDE_CLAUDE_CODE));
  assert.equal(statusOf(root, 1, 'arrays'), 'writing');
  assert.ok(!existsSync(action.output), 'no answer is written');
  writeFileSync(join(section(root), 'DRAFT.md'), AUTHORS);
  return { root, id: action.id };
}

test('a draft the author wrote beside an open drafter action with no answer written is verified by a bare `pensmith`, and not drafted over', async () => {
  const { root } = await authorsDraftBesideOpenAction();
  const calls = callsFile('authors-open');
  const r = cli(root, [], { PENSMITH_TEST_CALLS: calls });
  assert.match(r.stderr, /→ pensmith verify 1 /, r.stdout + r.stderr);
  assert.equal(readFileSync(join(section(root), 'DRAFT.md'), 'utf8'), AUTHORS);
  assert.ok(!existsSync(join(section(root), 'DRAFT.md.bak')));
  assert.equal(existsSync(calls) ? loggedCalls(calls).length : 0, 0, 'no model was asked');
});

test('`write 1` refuses a draft the author wrote beside an open drafter action with no answer written, asks no model, and closes the action', async () => {
  const { root, id } = await authorsDraftBesideOpenAction();
  const calls = callsFile('authors-open-write');
  const r = cli(root, ['write', '1'], { PENSMITH_TEST_CALLS: calls });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /REFUSED — not drafted: it already has a draft/);
  assert.equal(readFileSync(join(section(root), 'DRAFT.md'), 'utf8'), AUTHORS);
  assert.ok(!existsSync(join(section(root), 'DRAFT.md.bak')));
  assert.equal(existsSync(calls) ? loggedCalls(calls).length : 0, 0, 'no model was asked');
  assert.equal(recordOf(root, FOLDER, id)['status'], 'superseded', 'the action is closed, so no step is left waiting for an answer');
});

for (const [tier, env] of [['a terminal', {}], ['Claude Code', INSIDE_CLAUDE_CODE]] as const) {
  test(`in ${tier}, \`next --json\` does not hand out again an open drafter action with no answer written once the author has written the section: it stops, and closes the action`, async () => {
    const { root, id } = await authorsDraftBesideOpenAction();
    assert.equal(asStop(next(root, [], env)).code, 'already_drafted');
    assert.equal(recordOf(root, FOLDER, id)['status'], 'superseded');
    // The next call goes on to the step that checks the draft; the action stays closed.
    const after = next(root, [], env) as { type: string; verb: string; args: string[] };
    assert.deepEqual([after.type, after.verb, after.args], ['run', 'verify', ['1']]);
    assert.equal(readFileSync(join(section(root), 'DRAFT.md'), 'utf8'), AUTHORS);
  });
}

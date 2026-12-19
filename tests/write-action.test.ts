// tests/write-action.test.ts — drafting a section is an agent action, in both tiers.
//
// A draft is asked for as an agent action (bin/lib/actions/): the engine
// writes a brief and a record, a model writes its answer to a file, and
// `submit` decides whether the answer becomes DRAFT.md. Inside Claude Code
// the user's own session does the model's part, through `next --json`, the
// worker agent and `submit`. In a terminal `pensmith write <n>` issues the
// same action, sends its prompt to the provider, writes the answer and hands
// it in through the same `submit`. A section can be drafted again on request
// (`next --json --redo <n>`), and an action whose answers were all refused
// stops the paper until the user asks to try again (`--retry`).
//
// Every test runs the real CLI in a temporary paper. In a terminal the model
// is the scripted one in tests/lib/draft-generator.ts; inside Claude Code no
// model is called, and the test writes the answer a worker would write.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ActionRecordSchema } from '../bin/lib/actions/store.js';
import { EnvelopeSchema, type Action, type AgentAction, type StopAction } from '../bin/lib/actions/types.js';
import { parseFrontmatter } from '../bin/lib/frontmatter.js';
import { importBibliography, updateLibrary } from '../bin/lib/library.js';
import { lastCheckedOutline } from '../bin/lib/outline-read.js';
import { numberOutline, writeOutline } from '../bin/lib/outline-store.js';
import { actionRecordFile } from '../bin/lib/paths.js';
import { renderPlan, sectionEntry } from '../bin/lib/plan-store.js';
import { INSIDE_CLAUDE_CODE, scriptedCli } from './lib/cli-env.js';
import { actionLines, fileHashes } from './lib/files.js';
import { workerGuardDecision } from './lib/hook.js';
import { GUARD_REFUSED_LAYOUTS, PAPER_LAYOUTS } from './lib/paper-layouts.js';
import { corpusEntries } from './lib/verify-cli.js';
import { answer as writeAnswer, howToAnswer, printed } from './lib/worker-answer.js';

const GENERATOR = fileURLToPath(new URL('./lib/draft-generator.ts', import.meta.url));

// ---- the CLI ----

/** The real CLI in `cwd`, in a terminal unless `env` says otherwise, with the scripted drafter. */
const cli = scriptedCli(GENERATOR, { PENSMITH_DRY_RUN: undefined });

/** The action `next --json` hands out in `cwd`. */
function next(cwd: string, flags: readonly string[] = [], env: Record<string, string> = INSIDE_CLAUDE_CODE): Action {
  const r = cli(cwd, ['next', '--json', ...flags], env);
  assert.equal(r.status, 0, `next --json ${flags.join(' ')}\n${r.stdout}${r.stderr}`);
  // Nothing on stderr, but the one line of the dispatcher's own: a paper an older pensmith laid out has its files moved into .paper/.
  assert.equal(r.stderr.replace(/^pensmith: moved .+ into \.paper\/, where pensmith now keeps (it|them)\.\n/m, ''), '', 'next --json says nothing on stderr');
  return EnvelopeSchema.parse(JSON.parse(r.stdout)).action;
}

function asAgent(action: Action): AgentAction {
  assert.equal(action.type, 'agent', JSON.stringify(action));
  return action as AgentAction;
}

function asStop(action: Action): StopAction {
  assert.equal(action.type, 'stop', JSON.stringify(action));
  return action as StopAction;
}

// ---- a paper ----

interface SectionSpec {
  slug: string;
  title: string;
  /** The sources the outline gives the section. */
  keys: string[];
  /** The sources its plan assigns; the outline's by default. Null: the section is not planned. */
  assigned?: string[] | null;
}

const ONE = [{ slug: 'arrays', title: 'Array Computing', keys: ['numpy-braced'] }];
const THREE: SectionSpec[] = [
  { slug: 'arrays', title: 'Array Computing', keys: ['numpy-braced'] },
  { slug: 'encyclopedia', title: 'The DNA Encyclopedia', keys: ['encode-doi'] },
  { slug: 'genomes', title: 'Comparing Genomes', keys: ['salmonella'] },
];

/**
 * A researched, outlined paper in `root`: the outline and the library written
 * by their own stores, each planned section's PLAN.md by the planner's own
 * renderer, and no section drafted.
 */
async function paperIn(root: string, sections: readonly SectionSpec[], library: readonly string[]): Promise<string> {
  const paper = join(root, '.paper');
  mkdirSync(paper, { recursive: true });
  writeFileSync(join(paper, 'STATE.json'), JSON.stringify({
    $schemaVersion: 2, paperId: 'write-action', createdAt: new Date().toISOString(),
    sections: sections.map((s, i) => ({ n: i + 1, slug: s.slug })),
  }));
  writeFileSync(join(paper, 'RESEARCH.md'), '# Research\n');
  await writeOutline(root, numberOutline({
    title: 'Recorded Works',
    thesis: 'Each section draws on its own sources.',
    sections: sections.map((s, i) => ({
      slug: s.slug, title: s.title, purpose: `Section ${i + 1}.`, depends_on: [], word_target: 300, assigned_sources: s.keys, counterargument: false,
    })),
  }));
  await updateLibrary(root, (lib, at) => importBibliography(lib, corpusEntries(library), at, 'refs.bib'));
  for (const [i, s] of sections.entries()) {
    const assigned = s.assigned === undefined ? s.keys : s.assigned;
    if (assigned === null) continue;
    writeFileSync(planOf(root, i + 1, s.slug), renderPlan(sectionEntry(lastCheckedOutline(root), i + 1, s.slug), {
      assigned_sources: assigned,
      claims: [{ claim: 'What the cited work reports.', sources: assigned.slice(0, 1) }],
      brief: `The section sets out what its sources report about ${s.title.toLowerCase()}.`,
      voice: 'plain and exact',
    }));
  }
  return root;
}

const newPaper = (sections: readonly SectionSpec[] = ONE, library: readonly string[] = ['numpy-braced']): Promise<string> =>
  paperIn(mkdtempSync(join(tmpdir(), 'pensmith-write-action-')), sections, library);

const folderOf = (n: number, slug: string): string => `${String(n).padStart(2, '0')}-${slug}`;
const sectionDir = (root: string, n: number, slug: string): string => join(root, '.paper', 'sections', folderOf(n, slug));
const planOf = (root: string, n: number, slug: string): string => join(sectionDir(root, n, slug), 'PLAN.md');
const statusOf = (root: string, n: number, slug: string): unknown => parseFrontmatter(readFileSync(planOf(root, n, slug), 'utf8')).frontmatter['status'];

/** The engine's record of the action `id`, under section `folder`. */
function recordOf(root: string, folder: string, id: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(root, '.paper', 'actions', 'sections', folder, `${id}.json`), 'utf8')) as Record<string, unknown>;
}

// ---- records written by hand ----

/** A paper at its start: its STATE.json and nothing else, so nothing has read an outline yet. */
function barePaper(): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-write-action-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  writeFileSync(join(root, '.paper', 'STATE.json'), JSON.stringify({
    $schemaVersion: 2, paperId: 'write-action', createdAt: new Date().toISOString(), sections: [{ n: 1, slug: 'intro' }],
  }));
  return root;
}

/** The paper's `name` (OUTLINE.json or OUTLINE.md) made a link to a file outside its .paper/ folder. */
function linkOutOfPaper(root: string, name: string): void {
  const theirs = join(mkdtempSync(join(tmpdir(), 'pensmith-write-action-theirs-')), name);
  writeFileSync(theirs, name.endsWith('.json') ? '{}\n' : '# Outline\n');
  symlinkSync(theirs, join(root, '.paper', name));
}

/** What a record says that no test here looks at: placeholders in the shapes the schema asks for. */
const SOMEONES_RECORD = {
  $schemaVersion: 1,
  type: 'agent',
  token: '0'.repeat(32),
  attempt: 1,
  max_attempts: 2,
  nonce_sha256: '1'.repeat(64),
  brief_sha256: '2'.repeat(64),
  prompt_sha256: '3'.repeat(64),
  prompt: { system_chars: null, user_chars: 0 },
  binding: {},
  inputs: [],
  force: false,
  restore: null,
  refused: [],
  output_sha256: null,
};

/** Write the record of an action as the engine keeps it, with what `over` says of it, checked against the schema. */
function writeRecord(root: string, over: { id: string; role: string; section: { n: number; slug: string; folder: string } | null; status: 'open' | 'failed'; issued_at: string; attempt?: number }): void {
  const record = ActionRecordSchema.parse({ ...SOMEONES_RECORD, closed_at: over.status === 'open' ? null : over.issued_at, ...over });
  const file = actionRecordFile(record.id, record.section?.folder ?? null, root);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(record));
}

// ---- the worker's part ----

/** Write the answer a worker would write for the current attempt of `action`, once its brief is seen to name the output the action names. */
function answer(action: AgentAction, result: unknown): void {
  assert.equal(howToAnswer(action).output, action.output, 'the brief names the output the action names');
  writeAnswer(action, result);
}

const NOT_A_DRAFT = { draft: 'Array programming underlies scientific Python [@numpy-braced].', gaps: 'none' };
const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

// ---- in a terminal: write <n> ----

test('`write 1` in a terminal leaves one issued and one accepted line in ACTIONS.log, and the same DRAFT.md the scripted model gave', async () => {
  const root = await newPaper();
  const drafts = [{ draft: 'Array programming is the common ground of scientific Python [@{key}].\n\n', gaps: [{ claim: 'NumPy is the fastest library.', reason: 'No assigned source compares speeds.' }] }];
  const r = cli(root, ['write', '1'], { PENSMITH_TEST_DRAFTS: JSON.stringify(drafts) });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^pensmith write: wrote DRAFT\.md to .*01-arrays[\\/]DRAFT\.md$/m);
  // The terminal still says which claims the drafter left out, on its own stderr.
  assert.match(r.stderr, /1 claim the plan asks for has no supporting source[\s\S]*NumPy is the fastest library\. \(No assigned source compares speeds\.\)/);

  assert.equal(readFileSync(join(sectionDir(root, 1, 'arrays'), 'DRAFT.md'), 'utf8'), 'Array programming is the common ground of scientific Python [@numpy-braced].\n');
  assert.equal(statusOf(root, 1, 'arrays'), 'written');
  const lines = actionLines(root);
  assert.deepEqual(lines.map((l) => [l['event'], l['tier'], l['type'], l['role'], l['attempt'], l['section']]), [
    ['issued', 2, 'agent', 'section-drafter', 1, '01-arrays'],
    ['accepted', 2, 'agent', 'section-drafter', 1, '01-arrays'],
  ]);
  assert.equal(lines[0]!['id'], lines[1]!['id'], 'the line of the answer names the action that was issued');
  // The work folder goes once its answer is taken.
  assert.deepEqual(readdirSync(join(root, '.paper', 'work', 'sections', '01-arrays')), []);
});

test('the record\'s prompt_sha256 equals the hash of the system and user text the scripted generator received, and the brief prints those two texts under its two headings', async () => {
  const root = await newPaper();
  const calls = join(mkdtempSync(join(tmpdir(), 'pensmith-write-calls-')), 'calls.jsonl');
  // The action the terminal's loop would hand out, issued before the run, so its brief can be read.
  const action = asAgent(next(root, [], {}));
  const brief = readFileSync(action.brief, 'utf8');

  const r = cli(root, ['write', '1'], { PENSMITH_TEST_CALLS: calls });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const sent = drafterCalls(calls);
  assert.equal(sent.length, 1, 'one call');
  const [{ system, messages }] = sent as [typeof sent[number]];
  assert.deepEqual(messages.map((m) => m.role), ['user'], 'one user turn and nothing else');
  const user = messages[0]!.content;

  // write ran the action that was open: the same id, its prompt hashed as the model was sent it.
  const record = recordOf(root, '01-arrays', action.id);
  assert.equal(record['status'], 'accepted');
  assert.equal(record['prompt_sha256'], sha256(JSON.stringify([system, user])));
  assert.equal(actionLines(root).at(-1)!['prompt_sha256'], record['prompt_sha256']);
  // The brief the worker would have read holds the same two texts, under its two headings.
  assert.ok(brief.startsWith(`# System\n${system}\n\n# Request\n${user}\n\n# How to answer\n`), brief.slice(0, 400));
});

test('in a terminal a refused draft is sent back once as a request of its own, and a second refusal saves nothing: exit 2 with the problems on stderr', async () => {
  const root = await newPaper();
  const calls = join(mkdtempSync(join(tmpdir(), 'pensmith-write-calls-')), 'calls.jsonl');
  const bad = { draft: 'Array programming underlies scientific Python [@invented2024].', gaps: [] };
  const r = cli(root, ['write', '1'], { PENSMITH_TEST_CALLS: calls, PENSMITH_TEST_DRAFTS: JSON.stringify([bad]) });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  // A problem is matched by its opening words: the rest of its wording is the drafter checks' own.
  assert.match(r.stderr, /not drafted, and nothing was saved: the draft still cannot be used after one repair:\n {2}- it cites /);
  assert.ok(!existsSync(join(sectionDir(root, 1, 'arrays'), 'DRAFT.md')), 'no draft was saved');
  assert.equal(statusOf(root, 1, 'arrays'), 'planned', 'the section is back where it was');

  const sent = drafterCalls(calls);
  assert.equal(sent.length, 2, 'sent back once');
  // The second request is a fresh one: the first prompt, the refused answer as data, and the repair sentence.
  assert.deepEqual(sent[1]!.messages.map((m) => m.role), ['user']);
  assert.equal(sent[1]!.system, sent[0]!.system);
  assert.ok(sent[1]!.messages[0]!.content.startsWith(sent[0]!.messages[0]!.content), 'the first request opens the second');
  assert.match(sent[1]!.messages[0]!.content, /This draft cannot be used:\n- it cites [\s\S]*Return the corrected draft\.$/);
  assert.deepEqual(actionLines(root).map((l) => [l['event'], l['attempt']]), [['issued', 1], ['refused', 1], ['issued', 2], ['failed', 2]]);
});

/** The drafter requests the scripted generator logged to `calls`; none when it was never asked. */
function drafterCalls(calls: string): Array<{ system: string; messages: Array<{ role: string; content: string }> }> {
  return existsSync(calls) ? readFileSync(calls, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { system: string; messages: Array<{ role: string; content: string }> }) : [];
}

test('`write 1` in a terminal hands in the answer a worker already wrote for the open action, and asks the model nothing', async () => {
  const root = await newPaper();
  const calls = join(mkdtempSync(join(tmpdir(), 'pensmith-write-calls-')), 'calls.jsonl');
  // Issued inside Claude Code, answered by the worker, and not handed in there.
  const action = asAgent(next(root));
  answer(action, { draft: 'Array programming underlies scientific Python, as the worker wrote it [@numpy-braced].', gaps: [] });

  const r = cli(root, ['write', '1'], { PENSMITH_TEST_CALLS: calls });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(drafterCalls(calls), [], 'the model was not asked');
  assert.equal(readFileSync(join(sectionDir(root, 1, 'arrays'), 'DRAFT.md'), 'utf8'), 'Array programming underlies scientific Python, as the worker wrote it [@numpy-braced].\n');
  assert.equal(statusOf(root, 1, 'arrays'), 'written');
  // Handed out once, inside Claude Code, and its first attempt accepted from the terminal.
  assert.deepEqual(actionLines(root).map((l) => [l['event'], l['tier'], l['id'], l['attempt']]), [
    ['issued', 1, action.id, 1],
    ['accepted', 2, action.id, 1],
  ]);
});

test('a worker\'s answer that is refused is sent to the model from the terminal once, as the repair', async () => {
  const root = await newPaper();
  const calls = join(mkdtempSync(join(tmpdir(), 'pensmith-write-calls-')), 'calls.jsonl');
  const action = asAgent(next(root));
  answer(action, NOT_A_DRAFT);

  const r = cli(root, ['write', '1'], { PENSMITH_TEST_CALLS: calls });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const sent = drafterCalls(calls);
  assert.equal(sent.length, 1, 'one call, for the repair');
  assert.match(sent[0]!.messages[0]!.content, /This draft cannot be used:\n- [\s\S]*Return the corrected draft\.$/);
  assert.equal(statusOf(root, 1, 'arrays'), 'written');
  assert.deepEqual(actionLines(root).map((l) => [l['event'], l['tier'], l['id'], l['attempt']]), [
    ['issued', 1, action.id, 1],
    ['refused', 2, action.id, 1],
    ['issued', 2, action.id, 2],
    ['accepted', 2, action.id, 2],
  ]);
});

// ---- the action stream: the drafter ----

test('a planned section gives the drafter action from `next --json`, and the same action again while it is open', async () => {
  for (const env of [INSIDE_CLAUDE_CODE, {}]) {
    const root = await newPaper();
    const first = asAgent(next(root, [], env));
    assert.deepEqual(
      [first.role, first.agent, first.section, first.attempt, first.max_attempts],
      ['section-drafter', 'pensmith:worker', { n: 1, folder: '01-arrays' }, 1, 2],
    );
    // The brief is on disk, a regular file, before the action is printed: a worker started at once can read it.
    assert.ok(lstatSync(first.brief).isFile());
    assert.equal(dirname(first.output), dirname(first.brief));
    assert.ok(!existsSync(first.output), 'no answer yet');
    assert.ok(first.inputs.includes('.paper/sections/01-arrays/PLAN.md'), first.inputs.join(', '));
    assert.equal(statusOf(root, 1, 'arrays'), 'writing', 'the section is being written');

    const again = next(root, [], env);
    assert.deepEqual(again, first, 'the same action: same id, same paths');
    const issued = actionLines(root).filter((l) => l['event'] === 'issued');
    assert.deepEqual(issued.map((l) => [l['type'], l['id'], l['section']]), [['agent', first.id, '01-arrays'], ['agent', first.id, '01-arrays']]);

    // Once the answer is written, the next step is to hand it in.
    answer(first, { draft: 'Array programming underlies scientific Python [@numpy-braced].', gaps: [] });
    const handIn = next(root, [], env);
    assert.deepEqual(handIn.type === 'run' ? [handIn.verb, handIn.args] : handIn, ['submit', [first.id]]);
    const r = cli(root, ['submit', first.id], env);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(printed(r), { accepted: true, gaps: 0 });
    // And then the router's next step: the draft is verified.
    const after = next(root, [], env);
    assert.deepEqual(after.type === 'run' ? [after.verb, after.args] : after, ['verify', ['1']]);
  }
});

test('issuing the drafter changes only that section\'s plan status, its work and action folders, the paper\'s logs, and .gitignore once', async () => {
  const root = await newPaper(THREE, ['numpy-braced', 'encode-doi', 'salmonella']);
  const paper = join(root, '.paper');
  const changedSince = (before: Map<string, string>): string[] =>
    [...fileHashes(paper)].filter(([p, h]) => before.get(p) !== h).map(([p]) => p.split(sep).join('/')).sort();
  const plan = planOf(root, 1, 'arrays');
  const planBefore = readFileSync(plan, 'utf8');
  const gitignoreBefore = existsSync(join(paper, '.gitignore')) ? readFileSync(join(paper, '.gitignore'), 'utf8') : '';
  const before = fileHashes(paper);

  const action = asAgent(next(root));
  const brief = relative(paper, action.brief).split(sep).join('/');
  assert.match(brief, /^work\/sections\/01-arrays\/[0-9a-f]{32}\/BRIEF\.md$/);
  assert.deepEqual(changedSince(before), ['.gitignore', 'ACTIONS.log', 'SESSION.log', `actions/sections/01-arrays/${action.id}.json`, brief, 'sections/01-arrays/PLAN.md'].sort());
  // Of the plan only its status line changed, and .gitignore gained what keeps work folders out of git.
  assert.equal(readFileSync(plan, 'utf8'), planBefore.replace(/^status: planned$/m, 'status: writing'));
  assert.ok(readFileSync(join(paper, '.gitignore'), 'utf8').startsWith(gitignoreBefore));

  // Handed out again, only the logs grow.
  const second = fileHashes(paper);
  assert.deepEqual(next(root), action);
  assert.deepEqual(changedSince(second), ['ACTIONS.log', 'SESSION.log']);
});

/** Take every work out of the paper's library. */
function emptyLibrary(root: string): void {
  const library = join(root, '.paper', 'LIBRARY.json');
  writeFileSync(library, JSON.stringify({ ...(JSON.parse(readFileSync(library, 'utf8')) as object), entries: [] }));
}

test('an open drafter action whose work is refused once the paper changed is closed by `next --json`: the section is planned again, and status lists no open work', async () => {
  // The library loses the section's one source while its draft is asked for.
  const root = await newPaper();
  const action = asAgent(next(root));
  assert.equal(statusOf(root, 1, 'arrays'), 'writing');
  emptyLibrary(root);

  for (let i = 0; i < 2; i++) assert.equal(asStop(next(root)).code, 'no_source_in_library');
  assert.equal(recordOf(root, '01-arrays', action.id)['status'], 'superseded');
  assert.ok(!existsSync(action.brief), 'its work folder went with it');
  assert.equal(statusOf(root, 1, 'arrays'), 'planned', 'the section is back where it was');
  for (const env of [INSIDE_CLAUDE_CODE, {}]) {
    const r = cli(root, ['status'], env);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /open work|section-drafter|writing/, r.stdout);
  }

  // The plan deleted while the draft is asked for: closed the same way, and the router's own step, planning the section, comes next.
  const gone = await newPaper();
  const open = asAgent(next(gone));
  rmSync(planOf(gone, 1, 'arrays'));
  assert.equal(asStop(next(gone)).code, 'no_plan');
  assert.equal(recordOf(gone, '01-arrays', open.id)['status'], 'superseded');
  const plan = asStop(next(gone));
  assert.equal(plan.code, 'role_not_migrated');
  assert.ok(plan.user_can.some((c) => c.where === 'terminal' && c.verb === 'plan' && c.args.join(' ') === '1'), JSON.stringify(plan.user_can));

  // In a terminal `write 1` meets the same refusal, and closes the action the same way.
  const terminal = await newPaper();
  const stale = asAgent(next(terminal));
  emptyLibrary(terminal);
  const refused = cli(terminal, ['write', '1']);
  assert.equal(refused.status, 2, refused.stdout + refused.stderr);
  assert.match(refused.stderr, /not drafted: none of the sources its plan assigns/);
  assert.equal(recordOf(terminal, '01-arrays', stale.id)['status'], 'superseded');
  assert.equal(statusOf(terminal, 1, 'arrays'), 'planned');

  // A forced redo left open is other work: a plain `write 1`, refused because the section is drafted, leaves it open.
  const drafted = await newPaper();
  assert.equal(cli(drafted, ['write', '1']).status, 0);
  const redo = asAgent(next(drafted, ['--redo', '1']));
  const plain = cli(drafted, ['write', '1']);
  assert.equal(plain.status, 2, plain.stdout + plain.stderr);
  assert.match(plain.stderr, /not drafted: it is already drafted/);
  assert.equal(recordOf(drafted, '01-arrays', redo.id)['status'], 'open');
  assert.deepEqual(next(drafted, ['--redo', '1']), redo);
});

test('`next --json --redo 3` on a verified section issues the drafter with force, and the accepted draft keeps the old one as .bak', async () => {
  const root = await newPaper(THREE, ['numpy-braced', 'encode-doi', 'salmonella']);
  for (const args of [['write', '3'], ['verify', '3']]) {
    const r = cli(root, args);
    assert.equal(r.status, 0, `${args.join(' ')}\n${r.stdout}${r.stderr}`);
  }
  assert.equal(statusOf(root, 3, 'genomes'), 'verified');
  const draft = join(sectionDir(root, 3, 'genomes'), 'DRAFT.md');
  const old = readFileSync(draft, 'utf8');

  const action = asAgent(next(root, ['--redo', '3']));
  assert.deepEqual([action.role, action.section, action.attempt], ['section-drafter', { n: 3, folder: '03-genomes' }, 1]);
  assert.equal(recordOf(root, '03-genomes', action.id)['force'], true, 'issued with force');
  // A section drafted again keeps its status until the new draft is saved.
  assert.equal(statusOf(root, 3, 'genomes'), 'verified');
  const line = actionLines(root).at(-1)!;
  assert.deepEqual([line['type'], line['id'], line['section']], ['agent', action.id, '03-genomes'], 'the trace names the section\'s folder');
  // Asked again, the same action comes back.
  assert.deepEqual(next(root, ['--redo', '3']), action);

  answer(action, { draft: 'Comparing genomes is the work of the cited study [@salmonella].', gaps: [] });
  const r = cli(root, ['submit', action.id]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(printed(r), { accepted: true, gaps: 0 });
  assert.equal(readFileSync(draft, 'utf8'), 'Comparing genomes is the work of the cited study [@salmonella].\n');
  assert.equal(readFileSync(`${draft}.bak`, 'utf8'), old, 'the earlier draft is kept beside it');
  assert.equal(statusOf(root, 3, 'genomes'), 'written', 'and the new draft goes to verify');
});

test('the open action of a redo is picked up by `write <n> --force` in a terminal, and a plain `write <n>` is refused as already drafted and leaves it open', async () => {
  // The skill sends the user from an agent action to a terminal. For a section that already has a draft,
  // which is every redo, the command to type there is the forced one; the refusal of the plain one says so.
  const root = await newPaper();
  for (const args of [['write', '1'], ['verify', '1']]) {
    const r = cli(root, args);
    assert.equal(r.status, 0, `${args.join(' ')}\n${r.stdout}${r.stderr}`);
  }
  assert.equal(statusOf(root, 1, 'arrays'), 'verified');
  const action = asAgent(next(root, ['--redo', '1']));
  const linesBefore = actionLines(root).length;

  const plain = cli(root, ['write', '1']);
  assert.equal(plain.status, 2, plain.stdout + plain.stderr);
  assert.match(plain.stderr, /already drafted[^\n]*write 1 --force/, 'the refusal names the forced command');
  assert.equal(actionLines(root).length, linesBefore, 'a refusal leaves no line in the trace');
  assert.deepEqual(next(root, ['--redo', '1']), action, 'the action is still open, and the same');

  const handedOut = actionLines(root).length;
  const forced = cli(root, ['write', '1', '--force']);
  assert.equal(forced.status, 0, forced.stdout + forced.stderr);
  assert.deepEqual(actionLines(root).slice(handedOut).map((l) => [l['event'], l['id']]), [['issued', action.id], ['accepted', action.id]], 'it picked up the open action, and had it accepted');
  assert.equal(statusOf(root, 1, 'arrays'), 'written');
});

test('`--redo` of a section with no usable plan is refused with a stop, and nothing is issued', async () => {
  const root = await newPaper([...ONE, { slug: 'encyclopedia', title: 'The DNA Encyclopedia', keys: ['encode-doi'], assigned: null }], ['numpy-braced', 'encode-doi']);
  const stop = asStop(next(root, ['--redo', '2']));
  assert.equal(stop.reason, 'blocked');
  assert.equal(stop.code, 'no_plan');
  assert.doesNotMatch(stop.message, /pensmith|`/, 'names no command');
  assert.ok(!existsSync(join(root, '.paper', 'work')), 'no work folder is made');
  assert.ok(!existsSync(join(root, '.paper', 'actions')), 'no record is made');
  assert.equal(actionLines(root).at(-1)!['section'], '02-encyclopedia');
});

test('`--redo` or `--retry` with a number the outline does not have gives a stop that names no terminal step, and nothing to retry is said so', async () => {
  const root = await newPaper();
  const missing = asStop(next(root, ['--redo', '9']));
  assert.equal(missing.code, 'section_not_in_outline');
  assert.ok(missing.user_can.every((c) => c.where === 'here'), JSON.stringify(missing.user_can));
  assert.doesNotMatch(missing.message, /pensmith|`/);
  assert.equal(actionLines(root).at(-1)!['section'], null, 'a section the outline lacks has no folder to name');

  const nothing = asStop(next(root, ['--retry']));
  assert.equal(nothing.code, 'nothing_to_retry');
  assert.ok(nothing.user_can.every((c) => c.where === 'here'), JSON.stringify(nothing.user_can));
  assert.ok(!existsSync(join(root, '.paper', 'work')), 'no work folder is made');
});

test('`--retry` before the paper has an outline says there is nothing to retry, though its outline is a link that leads out of .paper/', () => {
  // Nothing has failed, so nothing reads the outline: the link is not followed, and not refused either.
  for (const name of ['OUTLINE.json', 'OUTLINE.md']) {
    const root = barePaper();
    linkOutOfPaper(root, name);
    const nothing = asStop(next(root, ['--retry']));
    assert.equal(nothing.code, 'nothing_to_retry', name);
    assert.deepEqual(Object.fromEntries(['type', 'code'].map((k) => [k, actionLines(root).at(-1)![k]])), { type: 'stop', code: 'nothing_to_retry' }, name);
  }
});

test('`--retry` reads the outline for a failed record of a section, and refuses a link out of .paper/; for a role this version does not have it reads nothing', () => {
  const failed = { status: 'failed', issued_at: '2026-12-19T01:00:00.000Z', section: { n: 1, slug: 'intro', folder: '01-intro' } } as const;

  // The work of a section is looked at against the outline, so a link in its place is refused, not followed.
  const mine = barePaper();
  linkOutOfPaper(mine, 'OUTLINE.json');
  writeRecord(mine, { ...failed, id: 'section-drafter-01-intro-aaaaaaaa', role: 'section-drafter' });
  const refused = cli(mine, ['next', '--json', '--retry'], INSIDE_CLAUDE_CODE);
  assert.equal(refused.status, 2, refused.stdout + refused.stderr);
  assert.equal(refused.stdout, '');
  assert.match(refused.stderr, /symbolic link that leads out of \.paper\//);

  // A record of a role a later or an earlier pensmith had is not work this one can hand on, whatever the outline is.
  const theirs = barePaper();
  linkOutOfPaper(theirs, 'OUTLINE.json');
  writeRecord(theirs, { ...failed, id: 'section-editor-01-intro-aaaaaaaa', role: 'section-editor' });
  assert.equal(asStop(next(theirs, ['--retry'])).code, 'nothing_to_retry');
});

test('`next --json` reads the outline for an open record of a section, and for one of a role this version does not have it reads nothing', () => {
  const open = { status: 'open', issued_at: '2026-12-19T01:00:00.000Z', section: { n: 1, slug: 'intro', folder: '01-intro' } } as const;

  const mine = barePaper();
  linkOutOfPaper(mine, 'OUTLINE.json');
  writeRecord(mine, { ...open, id: 'section-drafter-01-intro-aaaaaaaa', role: 'section-drafter' });
  const refused = cli(mine, ['next', '--json'], INSIDE_CLAUDE_CODE);
  assert.equal(refused.status, 2, refused.stdout + refused.stderr);
  assert.equal(refused.stdout, '');
  assert.match(refused.stderr, /symbolic link that leads out of \.paper\//);

  // Work of a role it does not have is not handed out, and is not a reason to read the outline.
  const theirs = barePaper();
  linkOutOfPaper(theirs, 'OUTLINE.json');
  writeRecord(theirs, { ...open, id: 'section-editor-01-intro-aaaaaaaa', role: 'section-editor' });
  assert.notEqual(next(theirs).type, 'agent');
});

test('an action that used up its attempts gives `stop` `failed` until `--retry`', async () => {
  const root = await newPaper();
  const action = asAgent(next(root));
  answer(action, NOT_A_DRAFT);
  const first = cli(root, ['submit', action.id], INSIDE_CLAUDE_CODE);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.deepEqual(printed(first), { accepted: false, problems: 1, next: 'repair' });

  const second = asAgent(next(root));
  assert.deepEqual([second.id, second.attempt], [action.id, 2], 'attempt 2 of the same action');
  answer(second, NOT_A_DRAFT);
  const last = cli(root, ['submit', action.id], INSIDE_CLAUDE_CODE);
  assert.equal(last.status, 1, last.stdout + last.stderr);
  const report = printed(last)['report'];
  assert.equal(typeof report, 'string');
  assert.equal(statusOf(root, 1, 'arrays'), 'planned');

  // The paper stops on the failed action, in both tiers, however often it is asked.
  for (const env of [INSIDE_CLAUDE_CODE, {}, INSIDE_CLAUDE_CODE]) {
    const stop = asStop(next(root, [], env));
    assert.deepEqual([stop.reason, stop.code, stop.report], ['failed', 'action_failed', report]);
    assert.match(stop.message, /section 1 \(arrays\)/);
    assert.doesNotMatch(stop.message, /pensmith|`/, 'names no command');
    assert.ok(stop.user_can.some((c) => c.verb === 'next' && c.where === 'here' && c.args.join(' ') === '--json --retry'), JSON.stringify(stop.user_can));
    assert.deepEqual(Object.fromEntries(['type', 'code', 'section'].map((k) => [k, actionLines(root).at(-1)![k]])), { type: 'stop', code: 'action_failed', section: '01-arrays' });
  }
  assert.ok(!existsSync(join(root, '.paper', 'work', 'sections', '01-arrays')) || readdirSync(join(root, '.paper', 'work', 'sections', '01-arrays')).length === 0, 'nothing new was issued');
  // A dry run says the same in both tiers, in the stop's own words: the router's reason (a section planned and not drafted) is not why nothing runs.
  for (const env of [{}, INSIDE_CLAUDE_CODE]) {
    const dry = cli(root, ['--dry-run'], env);
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.match(dry.stdout, /^pensmith --dry-run: nothing to run\. Drafting section 1 \(arrays\) failed: every answer the model gave was refused, and nothing was saved\. /, dry.stdout);
    assert.doesNotMatch(dry.stdout, /planned and not drafted|needs attention/, dry.stdout);
  }

  // Asked to try again: a new action, from attempt 1, handed out again while it is open.
  const retried = asAgent(next(root, ['--retry']));
  assert.notEqual(retried.id, action.id);
  assert.deepEqual([retried.role, retried.section, retried.attempt], ['section-drafter', { n: 1, folder: '01-arrays' }, 1]);
  assert.equal(actionLines(root).at(-1)!['section'], '01-arrays');
  assert.deepEqual(next(root), retried);
});

test('one assigned key missing from the library: the terminal run warns as today and both tiers refuse a draft that cites it', async () => {
  const sections = [{ slug: 'arrays', title: 'Array Computing', keys: ['numpy-braced', 'missing2099'] }];
  const citesMissing = { draft: 'Array programming underlies scientific Python [@numpy-braced], as a later survey agrees [@missing2099].', gaps: [] };

  // In a terminal.
  const terminal = await newPaper(sections);
  const r = cli(terminal, ['write', '1'], { PENSMITH_TEST_DRAFTS: JSON.stringify([citesMissing]) });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /WARN — section 1 \(arrays\): missing2099 is assigned but not in \.paper\/LIBRARY\.json, so the drafter is not shown it/);
  assert.match(r.stderr, /not drafted, and nothing was saved: the draft still cannot be used after one repair:\n {2}- it cites /);
  assert.ok(!existsSync(join(sectionDir(terminal, 1, 'arrays'), 'DRAFT.md')));

  // Inside Claude Code: the brief does not show the missing work, and an answer citing it is refused at both attempts.
  const inside = await newPaper(sections);
  const action = asAgent(next(inside));
  assert.doesNotMatch(readFileSync(action.brief, 'utf8'), /"citekey": "missing2099"/);
  answer(action, citesMissing);
  assert.deepEqual(printed(cli(inside, ['submit', action.id], INSIDE_CLAUDE_CODE)), { accepted: false, problems: 1, next: 'repair' });
  answer(asAgent(next(inside)), citesMissing);
  const failed = cli(inside, ['submit', action.id], INSIDE_CLAUDE_CODE);
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.ok(!existsSync(join(sectionDir(inside, 1, 'arrays'), 'DRAFT.md')));
});

// ---- status ----

test('`status` names the open drafter action, its section and its attempt, in both tiers, and none once its answer is accepted', async () => {
  const root = await newPaper();
  const action = asAgent(next(root));
  for (const env of [INSIDE_CLAUDE_CODE, {}]) {
    const r = cli(root, ['status'], env);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^ {2}open work:\n {4}section-drafter for section 1 \(arrays\), attempt 1 of 2$/m, r.stdout);
  }
  answer(action, { draft: 'Array programming underlies scientific Python [@numpy-braced].', gaps: [] });
  assert.equal(cli(root, ['submit', action.id], INSIDE_CLAUDE_CODE).status, 0);
  for (const env of [INSIDE_CLAUDE_CODE, {}]) {
    const r = cli(root, ['status'], env);
    assert.doesNotMatch(r.stdout, /open work|section-drafter/, r.stdout);
  }
});

test('`status` lists work issued in the same moment in the order it is found, not by id', () => {
  const root = barePaper();
  const issued_at = '2026-12-19T01:00:00.000Z';
  // Section folders are found in their own order; the ids, which `next --json` breaks a tie by, sort the other way.
  const body = { id: 'section-drafter-02-body-aaaaaaaa', role: 'section-drafter', section: { n: 3, slug: 'body', folder: '02-body' }, status: 'open', issued_at, attempt: 1 } as const;
  const bodyTwo = { id: 'section-drafter-02-body-2-bbbbbbbb', role: 'section-drafter', section: { n: 2, slug: 'body-2', folder: '02-body-2' }, status: 'open', issued_at, attempt: 2 } as const;
  writeRecord(root, bodyTwo);
  writeRecord(root, body);
  assert.deepEqual(readdirSync(join(root, '.paper', 'actions', 'sections')), ['02-body', '02-body-2'], 'found in this order');
  assert.deepEqual([body.id, bodyTwo.id].sort((a, b) => a.localeCompare(b)), [bodyTwo.id, body.id], 'and by id in the other');

  for (const env of [INSIDE_CLAUDE_CODE, {}]) {
    const r = cli(root, ['status'], env);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(
      r.stdout,
      /^ {2}open work:\n {4}section-drafter for section 3 \(body\), attempt 1 of 2\n {4}section-drafter for section 2 \(body-2\), attempt 2 of 2$/m,
      r.stdout,
    );
  }
});

// ---- where the worker may write ----

/** A planned one-section paper made in `root`, as a layout's `fill`. */
const plannedIn = (root: string): Promise<unknown> => paperIn(root, ONE, ['numpy-braced']);

/**
 * What the guard answers a write at the path a drafter action of section 1
 * would answer in, with the brief beside it as the engine writes it. The
 * folder is made for the question and taken away after.
 */
function guardOnWouldBeOutput(root: string): string {
  const dir = join(root, '.paper', 'work', 'sections', '01-arrays', '0123456789abcdef0123456789abcdef');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'BRIEF.md'), '# System\n');
  try {
    return workerGuardDecision(root, 'write', join(dir, 'OUTPUT.json'));
  } finally {
    rmSync(join(root, '.paper', 'work'), { recursive: true, force: true });
  }
}

test('inside Claude Code a paper whose folder the guard will not let the worker write in gives a stop of its own: no agent action, no work folder, nothing changed', async () => {
  for (const layout of GUARD_REFUSED_LAYOUTS) {
    const { root, cwd } = await layout.build(plannedIn);
    const before = fileHashes(join(root, '.paper'));
    const stop = asStop(next(cwd));
    assert.deepEqual([stop.reason, stop.code], ['needs_terminal', 'work_folder_refused'], layout.name);
    assert.match(stop.message, /guard/, layout.name);
    assert.match(stop.message, /move the paper/i, layout.name);
    assert.match(stop.message, /terminal/, layout.name);
    assert.doesNotMatch(stop.message, /pensmith [a-z]|`|[\\/]/, `${layout.name}: names no command and no path`);
    assert.ok(stop.user_can.some((c) => c.where === 'terminal' && c.verb === 'write' && c.args.join(' ') === '1'), `${layout.name}: ${JSON.stringify(stop.user_can)}`);
    assert.ok(!existsSync(join(root, '.paper', 'work')), `${layout.name}: no work folder`);
    assert.ok(!existsSync(join(root, '.paper', 'actions')), `${layout.name}: no record`);
    assert.equal(statusOf(root, 1, 'arrays'), 'planned', layout.name);
    const changed = [...fileHashes(join(root, '.paper'))].filter(([p, h]) => before.get(p) !== h).map(([p]) => p);
    assert.deepEqual(changed, ['ACTIONS.log', 'SESSION.log'], `${layout.name}: only the paper's own logs changed`);
    // The engine says so because the guard as it ships would refuse the worker there.
    assert.equal(guardOnWouldBeOutput(root), 'deny', layout.name);

    // In a terminal no guard runs, and the drafter is issued as anywhere else.
    assert.equal(next(cwd, [], {}).type, 'agent', `${layout.name}, in a terminal`);
  }
});

test('for every layout the paper search supports, the output of an issued drafter action is one the guard lets the worker write', async () => {
  let issued = 0;
  let refused = 0;
  for (const layout of PAPER_LAYOUTS) {
    const { root, cwd } = await layout.build(plannedIn);
    const action = next(cwd, [], { ...INSIDE_CLAUDE_CODE, ...layout.env?.(root) });
    if (action.type === 'agent') {
      issued++;
      assert.equal(workerGuardDecision(root, 'write', action.output), 'allow', `${layout.name}: the worker may write its answer`);
      assert.equal(workerGuardDecision(root, 'read', action.brief), 'none', `${layout.name}: and read its brief`);
      continue;
    }
    // Where the engine will not hand the work out, the guard would have refused it.
    assert.equal(asStop(action).code, 'work_folder_refused', layout.name);
    assert.equal(guardOnWouldBeOutput(root), 'deny', layout.name);
    refused++;
  }
  assert.ok(issued >= 6 && refused >= 2, `issued in ${issued} layouts, refused in ${refused}`);
});

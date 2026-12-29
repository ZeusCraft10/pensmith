// tests/terminal-loop-words.test.ts — the terminal's loop means what a step's
// words mean on a command line.
//
// The loop dispatches a step the stream named with arguments it reads from the
// step's words. It read them with a table of its own, which turned
// `--no-counter` into an argument `outline` does not look at: a `pensmith
// outline --no-counter` cut short while the model worked was gone on with by a
// bare `pensmith` that had dropped the user's waiver.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stepArguments } from '../bin/cli/loop.js';
import { pendingDecision, scriptedCli } from './lib/cli-env.js';
import { pathWithoutPandoc } from './lib/export-fixture.js';
import { actionLines } from './lib/files.js';
import type { Ux02Verb } from '../bin/lib/verbs.js';

const GENERATOR = fileURLToPath(new URL('./lib/journey-generator.ts', import.meta.url));

/** A generator that is the journey's, except that the process dies where the outline is asked for, when told to. */
function dyingGenerator(): string {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'pensmith-dying-')), 'generator.mjs');
  writeFileSync(file, [
    `import { answer } from ${JSON.stringify(pathToFileURL(GENERATOR).href)};`,
    `import { installScriptedModel } from ${JSON.stringify(pathToFileURL(fileURLToPath(new URL('./lib/scripted-model.ts', import.meta.url))).href)};`,
    'installScriptedModel((req, step) => {',
    "  if (step === 'outline' && process.env.PENSMITH_TEST_DIE_AT_OUTLINE === '1') process.kill(process.pid, 'SIGKILL');",
    '  return answer(req, step);',
    '});',
  ].join('\n'));
  return file;
}

test('a `--no-counter` outline cut short is gone on with under the waiver by a bare run', { skip: process.platform === 'win32' ? 'no SIGKILL' : false }, () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pensmith-loop-'));
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, 'assignment.txt'), 'A 1,500-word review of visible islands in planar point sets, in APA style.\n');
  const log = path.join(mkdtempSync(path.join(tmpdir(), 'pensmith-loop-log-')), 'model-calls.jsonl');
  const cli = scriptedCli(dyingGenerator(), { PENSMITH_JOURNEY_LOG: log, PATH: pathWithoutPandoc() });
  const first = cli(root, []);
  assert.equal(first.status, 3, first.stdout + first.stderr);
  const answers = Object.fromEntries((pendingDecision(first)['questions'] as Array<{ id: string; suggested: string }>).map((q) => [q.id, q.suggested]));
  const taken = cli(root, ['new', '--answers', JSON.stringify(answers)]);
  assert.equal(taken.status, 0, taken.stdout + taken.stderr);
  const researched = cli(root, []);
  assert.equal(pendingDecision(researched)['pending'], 'research-candidates', researched.stderr);
  const kept = cli(root, ['gate', 'answer', String(pendingDecision(researched)['ref']), 'all']);
  assert.equal(kept.status, 0, kept.stdout + kept.stderr);

  const cut = cli(root, ['outline', '--no-counter'], { PENSMITH_TEST_DIE_AT_OUTLINE: '1' });
  assert.notEqual(cut.status, 0, cut.stdout + cut.stderr);
  assert.ok(actionLines(root).some((l) => l['event'] === 'issued' && l['role'] === 'outline-author'), 'the work was handed out before the run died');

  const again = cli(root, []);
  assert.equal(pendingDecision(again)['pending'], 'outline-approval', again.stdout + again.stderr);
  const gate = JSON.parse(readFileSync(path.join(root, '.paper', 'gates', 'outline.json'), 'utf8')) as { args: Record<string, unknown> };
  assert.equal(gate.args['no-counter'], true, `the proposal the user is asked about was made without the waiver\n${again.stderr}`);
});

/** Every shape of step the stream hands out (resolve.ts, router.ts, roles.ts and gates.ts). */
const STEPS: Array<[Ux02Verb, string[]]> = [
  ['new', []],
  ['research', []],
  ['research', ['--queries', '2']],
  ['outline', []],
  ['outline', ['--force']],
  ['outline', ['--no-counter']],
  ['outline', ['--force', '--no-counter']],
  ['plan', ['2']],
  ['plan', ['2', '--force']],
  ['plan', ['2', '--revise']],
  ['write', ['2']],
  ['write', ['2', '--force']],
  ['verify', ['2']],
  ['compile', []],
  ['done', []],
  ['done', ['--format', 'md']],
  ['done', ['--format', 'md', '--raw']],
  ['ack', ['2', 'alpha2019']],
  ['status', []],
];

test('a step\'s words are read by its verb\'s own declaration, and a default it declares changes no step', async () => {
  const read = new Map<string, Record<string, unknown>>();
  for (const [verb, words] of STEPS) {
    const args = await stepArguments(verb, words);
    // What the step's own words say, and nothing a verb reads otherwise than it reads an absent argument:
    // every declared default is `false`, `undefined`, or `counter: true`, and each is what the verbs take absence for.
    const said = Object.fromEntries(Object.entries(args).filter(([k, v]) => k !== '_' && v !== false && v !== undefined && !(k === 'counter' && v === true)));
    read.set([verb, ...words].join(' '), said);
  }
  assert.deepEqual(Object.fromEntries(read), {
    new: {},
    research: {},
    'research --queries 2': { queries: '2' },
    outline: {},
    'outline --force': { force: true },
    // `counter: false` is what `outline` reads the typed `--no-counter` as.
    'outline --no-counter': {},
    'outline --force --no-counter': { force: true },
    'plan 2': { n: '2' },
    'plan 2 --force': { n: '2', force: true },
    'plan 2 --revise': { n: '2', revise: true },
    'write 2': { n: '2' },
    'write 2 --force': { n: '2', force: true },
    'verify 2': { n: '2' },
    compile: {},
    done: {},
    'done --format md': { format: 'md' },
    'done --format md --raw': { format: 'md', raw: true },
    'ack 2 alpha2019': { n: '2', citekey: 'alpha2019' },
    status: {},
  });
  assert.equal((await stepArguments('outline', ['--no-counter']))['counter'], false);
  assert.equal((await stepArguments('outline', []))['counter'], true);
});

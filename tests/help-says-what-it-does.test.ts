// tests/help-says-what-it-does.test.ts — an option does what its help says.
//
// `write --max-parallel`'s help said "Tier 2 forces 1 with a WARN"; the CLI
// ran five sections at once by default and printed "--max-parallel ignored"
// only when the user asked for 1, which it then honoured. `--show-prompts`
// promised to echo every model prompt to stderr, and echoed nothing: no code
// ever logged a prompt, so a user checking what leaves the machine saw an
// empty stderr while the assignment went to the provider.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scriptedCli } from './lib/cli-env.js';
import { runCli } from './lib/export-fixture.js';

test('write --max-parallel: the help states the default the CLI uses, and an honoured value is never called ignored', async () => {
  const help = runCli(['write', '--help'], mkdtempSync(join(tmpdir(), 'pensmith-help-')));
  assert.doesNotMatch(help.stdout + help.stderr, /forces 1/);
  assert.match(help.stdout + help.stderr, /max-parallel[\s\S]*default 5/);

  const { writeOutline } = await import('../bin/lib/outline-store.js');
  const { initState } = await import('../bin/lib/state.js');
  const root = mkdtempSync(join(tmpdir(), 'pensmith-maxpar-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  await initState(root);
  await writeOutline(root, {
    title: 'T', thesis: '', sections: [{ n: 1, slug: 'a', title: 'A', purpose: '', depends_on: [], word_target: 300, assigned_sources: [], counterargument: false }],
  });
  const r = runCli(['write', '--max-parallel', '1'], root);
  assert.doesNotMatch(r.stderr, /--max-parallel ignored/);
});

test('--show-prompts echoes the prompt sent to the model on stderr', () => {
  const generator = new URL('./lib/journey-generator.ts', import.meta.url).href;
  const run = scriptedCli(generator, { PENSMITH_JOURNEY_LOG: join(mkdtempSync(join(tmpdir(), 'pensmith-show-log-')), 'journey.log') });
  const cwd = mkdtempSync(join(tmpdir(), 'pensmith-show-prompts-'));
  writeFileSync(join(cwd, 'assignment.txt'), 'Write a short paper on visible islands in planar point sets.\n');
  const r = run(cwd, ['new', '--show-prompts']);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stderr, /\[prompt\b/, `a prompt marker on stderr:\n${r.stderr}`);
  assert.match(r.stderr, /visible islands in planar point sets/, 'the text sent is shown');
});

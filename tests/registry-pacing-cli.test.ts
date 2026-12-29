// tests/registry-pacing-cli.test.ts — what a command does when a registry asks
// for a long wait.
//
// The real CLI, live network mode, answered by the simulated registries
// (tests/lib/registry-sim.ts). Crossref answers 429 with a Retry-After of ten
// minutes: the command must not wait, must not ask Crossref again, and must
// say when it will answer. The citations stay UNRESOLVED and block, as for any
// registry that gives no answer.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scriptedCli } from './lib/cli-env.js';
import { simRequests, SIM_WORKS } from './lib/registry-sim.js';
import { writtenSection } from './lib/verify-cli.js';

const PRELOAD = fileURLToPath(new URL('./lib/registry-sim-preload.ts', import.meta.url));

test('verify does not wait out a ten-minute Retry-After: it asks once and says when Crossref answers again', () => {
  const [a, b] = SIM_WORKS;
  const entry = (key: string, w: (typeof SIM_WORKS)[number]): string =>
    `@article{${key}, title = {${w.title}}, author = {${w.family}, ${w.given}}, year = {${w.year}}, journal = {${w.journal}}, doi = {${w.doi}}}\n`;
  const { root, section } = writtenSection(
    'Long records show a slow change [@one]. A second record agrees [@two].\n',
    entry('one', a!) + entry('two', b!),
  );
  const log = join(root, 'requests.log');
  // No model key: the advisory judges are skipped, so the registries are all verify reaches.
  const run = scriptedCli(PRELOAD, { PENSMITH_TEST_CASSETTES: undefined, PENSMITH_DRY_RUN: undefined, ANTHROPIC_API_KEY: undefined });
  const r = run(root, ['verify', '1'], { PENSMITH_SIM_LOG: log, PENSMITH_SIM_LIMITED: 'api.crossref.org=600' });

  assert.equal(r.status, 2, r.stdout + r.stderr);
  const asked = existsSync(log) ? simRequests(log).filter((x) => new URL(x.url).hostname === 'api.crossref.org') : [];
  assert.equal(asked.length, 1, asked.map((x) => x.url).join('\n'));
  const record = readFileSync(join(section, 'VERIFICATION.md'), 'utf8');
  for (const key of ['one', 'two']) {
    const row = record.split('\n').find((l) => l.startsWith(`- ${key}: **UNRESOLVED**`));
    assert.ok(row, `no UNRESOLVED row for ${key}:\n${record}`);
    assert.match(row, /Crossref: it asks for a longer wait and will answer again in about 10 minutes/);
  }
});

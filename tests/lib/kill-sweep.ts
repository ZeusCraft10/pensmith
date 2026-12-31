// tests/lib/kill-sweep.ts — run one command of the real CLI and kill it after
// each change it makes to the paper, on a fresh paper every time.
//
// Not a test file (the runner collects only *.test.ts).

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runCli, type CliRun } from './export-fixture.js';

const KILL = pathToFileURL(join(import.meta.dirname, 'kill-nth.ts')).href;

/** A paper made ready, and the command that is to be killed in it. */
export interface Killable {
  root: string;
  args: string[];
  env?: Record<string, string>;
}

/** `pensmith <args>` in `root` with the kill loaded, in the settings of `env`. */
function killed(k: Killable, extra: Record<string, string>): CliRun {
  return runCli(k.args, k.root, { ...k.env, NODE_OPTIONS: `--import=${import.meta.resolve('tsx')} --import=${KILL}`, ...extra });
}

/**
 * For each change `build`'s command makes to its paper: build the paper again,
 * kill the command right after that change, and hand what is left to `check`,
 * which recovers and asserts. `label` says where the kill was, and `run` is what
 * the killed command had printed.
 */
export async function killAfterEachChange<K extends Killable>(build: () => K | Promise<K>, check: (left: K, label: string, run: CliRun) => void | Promise<void>): Promise<number> {
  const whole = await build();
  const seenFile = join(mkdtempSync(join(tmpdir(), 'pensmith-kill-seen-')), 'seen.json');
  const run = killed(whole, { PENSMITH_TEST_KILL_SEEN: seenFile });
  assert.equal(run.status, 0, `the whole run: ${run.stdout}${run.stderr}`);
  const changes = JSON.parse(readFileSync(seenFile, 'utf8')) as string[];
  for (const [at, file] of changes.entries()) {
    const left = await build();
    const r = killed(left, { PENSMITH_TEST_KILL_NTH: String(at + 1) });
    const label = `killed after change ${at + 1} (${file})`;
    assert.equal(r.signal, 'SIGKILL', `${label}: ${r.stdout}${r.stderr}`);
    await check(left, label, r);
  }
  return changes.length;
}

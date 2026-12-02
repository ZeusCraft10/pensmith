// tests/pandoc-run.test.ts — how a Pandoc run that gives no output is reported.
//
// The export and the verifier's cross-check both spawn Pandoc through
// bin/lib/pandoc.ts, and each maps its failure to a message: a Pandoc that
// writes more than the output cap failed, it did not time out.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakePandocPath } from './lib/export-fixture.js';
import { PandocError, runPandoc } from '../bin/lib/pandoc.js';

const POSIX = process.platform !== 'win32';

/** Run `pandoc` with the fake `body` first on PATH; the error it gives. */
async function failureOf(body: string, opts: { maxBuffer?: number; timeoutMs?: number }): Promise<PandocError> {
  const saved = process.env['PATH'];
  process.env['PATH'] = fakePandocPath(body, { readsJson: false });
  try {
    await runPandoc(['--to', 'json'], { cwd: process.cwd(), input: 'text', ...opts });
  } catch (err) {
    assert.ok(err instanceof PandocError, String(err));
    return err;
  } finally {
    process.env['PATH'] = saved;
  }
  assert.fail('Pandoc gave output');
}

test('runPandoc: a Pandoc that writes more than the output cap failed, and did not time out', { skip: !POSIX }, async () => {
  const err = await failureOf('head -c 4096 /dev/zero', { maxBuffer: 1024 });
  assert.equal(err.kind, 'failed');
  assert.doesNotMatch(err.message, /in time|ERR_/);
  assert.match(err.stderr, /more output than/);
});

test('runPandoc: a Pandoc that runs past its time limit timed out', { skip: !POSIX }, async () => {
  const err = await failureOf('sleep 5', { timeoutMs: 200 });
  assert.equal(err.kind, 'timeout');
});

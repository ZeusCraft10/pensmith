// tests/lib/approvals-log.test.ts — the approvals a test reads from a paper leave no line out.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { approvalTuples } from './approvals-log.js';

/** A paper whose APPROVALS.log holds `lines`, one to a line. */
function paperWithLog(lines: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-approvals-log-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  writeFileSync(join(root, '.paper', 'APPROVALS.log'), lines.join('\n') + '\n');
  return root;
}

const line = (fields: Record<string, unknown>): string =>
  JSON.stringify({ time: '2026-12-20T00:00:00.000Z', gate: 'outline', id: 'outline', ref: null, options: ['approve'], captured_by: 'yolo', ...fields });

test('a line the engine would not accept is in the list, so a test that compares the list notices it', () => {
  const root = paperWithLog([
    line({}),
    line({ gate: 'bogus-gate' }),
    line({ captured_by: 'made-up' }),
    line({ extra: 'key' }),
  ]);
  assert.deepEqual(approvalTuples(root), [
    ['outline', ['approve'], 'yolo'],
    ['bogus-gate', ['approve'], 'yolo'],
    ['outline', ['approve'], 'made-up'],
    ['outline', ['approve'], 'yolo'],
  ]);
});

test('a line that is no JSON breaks the read, and does not vanish from it', () => {
  const root = paperWithLog([line({}), 'this is not json']);
  assert.throws(() => approvalTuples(root), SyntaxError);
});

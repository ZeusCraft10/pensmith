// tests/intake-pii-ordering.test.ts — what PII redaction keeps and stores at intake.
//
// With redaction on, the assignment and the free-text answers are stored
// redacted and the raw text is kept only in .paper/INTAKE.raw.local; with it off,
// they are stored as written and no raw file is made. What a model is sent is
// held by tests/intake-pii-egress.test.ts, which reads it where it leaves.
//
// Contracts:
//   (a) INTAKE.raw.local write: with PII opt-in ON, PROJECT.md, INTAKE.md and
//       INTAKE.json are redacted AND .paper/INTAKE.raw.local holds the raw text.
//   (b) opt-out: with PII opt-in OFF, PROJECT.md keeps the assignment as written
//       and NO INTAKE.raw.local is written.

import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { INTAKE_ANSWERS } from './lib/intake-answers.js';

function mkProjectRoot(): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pensmith-pii-ordering-'));
  process.env.LOCALAPPDATA = tmp;
  process.env.XDG_DATA_HOME = tmp;
  process.env.HOME = tmp;
  process.env.PENSMITH_NO_LLM = '1';
  return tmp;
}

/** Run the intake verb inside `cwd` with the given args. */
async function runIntake(cwd: string, args: Record<string, unknown>): Promise<void> {
  const prevCwd = process.cwd();
  process.chdir(cwd);
  try {
    const { intakeCommand } = await import('../bin/cli/intake.js');
    const run = (intakeCommand as { run: (ctx: { args: Record<string, unknown> }) => Promise<unknown> }).run;
    await run({ args });
  } finally {
    process.chdir(prevCwd);
  }
}

/** Write a --from seed file containing an email PII sentinel. */
function seedFrom(root: string, body: string): string {
  const p = path.join(root, 'assignment.txt');
  fs.writeFileSync(p, body);
  return p;
}

const RAW_EMAIL = 'student.contact@example.test';

test('INTAKE.raw.local: PII opt-in ON redacts the kept assignment and answers, and writes the raw text to INTAKE.raw.local', async () => {
  const root = mkProjectRoot();
  const from = seedFrom(root, `Email me at ${RAW_EMAIL} about the assignment.`);
  // The exact opt-in arg/env name is the 09-03 wiring's to define; this test
  // pins the BEHAVIOR. We pass both a plausible flag and env so 09-03 can read
  // either.
  process.env.PENSMITH_PII_REDACT = '1';
  const answers = JSON.stringify({ ...INTAKE_ANSWERS, audience: `my tutor, ${RAW_EMAIL}` });
  await runIntake(root, { from, redactPii: true, yolo: true, answers });
  delete process.env.PENSMITH_PII_REDACT;

  // The assignment is kept in PROJECT.md, and the answers in INTAKE.json/.md.
  for (const name of ['PROJECT.md', 'INTAKE.md', 'INTAKE.json']) {
    const text = fs.readFileSync(path.join(root, '.paper', name), 'utf8');
    assert.ok(!text.includes(RAW_EMAIL), `${name} must be redacted (raw email absent)`);
  }
  assert.match(fs.readFileSync(path.join(root, '.paper', 'PROJECT.md'), 'utf8'), /\[REDACTED:EMAIL\]/);

  const rawLocalPath = path.join(root, '.paper', 'INTAKE.raw.local');
  assert.ok(fs.existsSync(rawLocalPath), 'PII opt-in must write .paper/INTAKE.raw.local');
  const rawLocal = fs.readFileSync(rawLocalPath, 'utf8');
  assert.ok(rawLocal.includes(RAW_EMAIL), 'INTAKE.raw.local must hold the raw (unredacted) answers');
});

test('opt-out: PII opt-in OFF keeps the assignment as written and writes NO INTAKE.raw.local', async () => {
  const root = mkProjectRoot();
  const from = seedFrom(root, `Email me at ${RAW_EMAIL} about the assignment.`);
  await runIntake(root, { from, yolo: true, answers: JSON.stringify(INTAKE_ANSWERS) });

  const rawLocalPath = path.join(root, '.paper', 'INTAKE.raw.local');
  assert.ok(!fs.existsSync(rawLocalPath), 'opt-out must NOT write INTAKE.raw.local');
  assert.ok(fs.readFileSync(path.join(root, '.paper', 'PROJECT.md'), 'utf8').includes(RAW_EMAIL), 'opt-out keeps the assignment as written');
});

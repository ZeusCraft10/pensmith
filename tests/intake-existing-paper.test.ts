// tests/intake-existing-paper.test.ts — `pensmith new` never silently replaces a paper.
//
// A second `pensmith new` in a folder holding a paper rewrote PROJECT.md,
// INTAKE.raw.local, INTAKE.json and the citation style with no guard and no
// backup: a pasted assignment was gone, and the old outline, sections and
// library went on under the new intake to export. With --pii-redact, intake
// printed every raw value it redacted to stdout, which in Claude Code goes
// straight to the model the user asked to keep them from. And an image-only
// assignment.pdf printed "using the assignment in assignment.pdf", then "put
// an assignment.txt, .md or .pdf in this folder".
//
// Now intake on a finished paper refuses (exit 2) a run that would change
// its assignment or an answer, unless `--force` starts over (the old intake
// is kept in .paper/intake-replaced/); a thesis edit or a rerun that changes
// nothing still works. Redaction is reported by kind and count only. A PDF
// with no readable text is named as such.

import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAssignment } from '../bin/lib/intake-record.js';
import { runCli } from './lib/export-fixture.js';

const A1 = { topic: 'visible islands', discipline: 'other', length_words: '1500', citation_style: 'apa', audience: 'undergrads', counterargument: 'none' };
const A2 = { topic: '1848 revolutions', discipline: 'history', length_words: '2000', citation_style: 'mla', audience: 'seminar', counterargument: 'none' };

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'pensmith-intake-existing-'));
}

const intakeJson = (dir: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(dir, '.paper', 'INTAKE.json'), 'utf8')) as Record<string, unknown>;

/** A finished intake for MATH 340, the assignment given on the command line. */
function finished(): string {
  const dir = tmp();
  const r = runCli(['new', '--answers', JSON.stringify({ assignment: 'MATH 340 pasted assignment on visible islands.', ...A1 })], dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return dir;
}

test('a second new with another assignment and answers refuses (exit 2) and changes nothing', () => {
  const dir = finished();
  const before = {
    project: readFileSync(join(dir, '.paper', 'PROJECT.md'), 'utf8'),
    intake: readFileSync(join(dir, '.paper', 'INTAKE.json'), 'utf8'),
    config: readFileSync(join(dir, '.paper', 'config.toml'), 'utf8'),
  };
  const r = runCli(['new', '--answers', JSON.stringify({ assignment: 'HIST 210 other assignment on 1848.', ...A2 })], dir);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /already/i, 'it says a paper is already here');
  assert.match(r.stderr, /--force/, 'and how to start over');
  assert.equal(readFileSync(join(dir, '.paper', 'PROJECT.md'), 'utf8'), before.project, 'the assignment is kept');
  assert.equal(readFileSync(join(dir, '.paper', 'INTAKE.json'), 'utf8'), before.intake, 'the answers are kept');
  assert.equal(readFileSync(join(dir, '.paper', 'config.toml'), 'utf8'), before.config, 'the citation style is kept');
});

test('a second new that changes only the citation style refuses too, and says where the style is set', () => {
  const dir = finished();
  const r = runCli(['new', '--citation-style', 'chicago'], dir);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /citation_style/);
  assert.match(r.stderr, /config\.toml/);
  assert.equal(intakeJson(dir)['citation_style'], 'apa');
});

test('an assignment.txt that differs from the kept assignment is not taken in silently', () => {
  const dir = finished();
  writeFileSync(join(dir, 'assignment.txt'), 'HIST 210 other assignment on 1848.\n');
  const r = runCli(['new'], dir);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(readAssignment(dir) ?? '', /MATH 340/);
});

test('new --force starts over: the old intake is kept in .paper/intake-replaced/, then the new one is taken', () => {
  const dir = finished();
  const r = runCli(['new', '--force', '--answers', JSON.stringify({ assignment: 'HIST 210 other assignment on 1848.', ...A2 })], dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(readAssignment(dir) ?? '', /HIST 210/);
  assert.equal(intakeJson(dir)['citation_style'], 'mla');
  const kept = join(dir, '.paper', 'intake-replaced');
  const runs = readdirSync(kept);
  assert.equal(runs.length, 1);
  assert.match(readFileSync(join(kept, runs[0]!, 'PROJECT.md'), 'utf8'), /MATH 340/, 'the old assignment is kept');
  assert.equal((JSON.parse(readFileSync(join(kept, runs[0]!, 'INTAKE.json'), 'utf8')) as { citation_style: string }).citation_style, 'apa');
  assert.match(r.stdout + r.stderr, /outline/, 'it says the outline and sections were made for the old assignment');
});

test('rerunning new with what the paper already has, or with only a new thesis, still works', () => {
  const dir = finished();
  const same = runCli(['new', '--answers', JSON.stringify(A1)], dir);
  assert.equal(same.status, 0, same.stdout + same.stderr);
  const plain = runCli(['new'], dir);
  assert.equal(plain.status, 0, `the stored answers are the paper's; nothing is asked again\n${plain.stdout}${plain.stderr}`);
  const thesis = runCli(['new', '--thesis', 'Islands are rare.'], dir);
  assert.equal(thesis.status, 0, thesis.stdout + thesis.stderr);
  assert.match(readAssignment(dir) ?? '', /MATH 340[\s\S]*Thesis: Islands are rare\./);
  assert.equal(intakeJson(dir)['topic'], A1.topic);
});

test('--pii-redact reports what it redacted by kind and count, never the values', () => {
  const dir = tmp();
  writeFileSync(join(dir, 'assignment.txt'), 'Student: Jane Doe, jane.doe@example.edu, phone 555-123-4567.\nWrite a 1500-word essay on deep learning.\n');
  const first = runCli(['new', '--pii-redact'], dir);
  assert.equal(first.status, 3, first.stdout + first.stderr);
  const second = runCli(['new', '--answers', JSON.stringify(A1)], dir);
  assert.equal(second.status, 0, second.stdout + second.stderr);
  for (const out of [first.stdout + first.stderr, second.stdout + second.stderr]) {
    assert.doesNotMatch(out, /jane\.doe@example\.edu/);
    assert.doesNotMatch(out, /555-123-4567/);
  }
  assert.match(first.stdout, /redacted/i);
  assert.match(first.stdout, /EMAIL/);
  assert.match(first.stdout, /INTAKE\.raw\.local/);
  assert.match(readFileSync(join(dir, '.paper', 'INTAKE.raw.local'), 'utf8'), /jane\.doe@example\.edu/, 'the raw text stays local');
});

test('an image-only assignment.pdf is named as having no readable text, not as missing', () => {
  const dir = tmp();
  copyFileSync(fileURLToPath(new URL('./fixtures/sample-zero-trace.pdf', import.meta.url)), join(dir, 'assignment.pdf'));
  const r = runCli(['new'], dir, { PENSMITH_PYTHON: '/nonexistent' });
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /using the assignment in assignment\.pdf/);
  assert.doesNotMatch(r.stderr, /put an assignment\.txt, \.md or \.pdf in this folder/);
  assert.match(r.stderr, /assignment\.pdf has no readable text/);
  assert.doesNotMatch(r.stderr, /UNVERIFIABLE/, 'no quote-verification warning about an assignment');
  const pending = JSON.parse(r.stdout.trim().split('\n').at(-1)!) as { summary: string };
  assert.match(pending.summary, /no readable text/);
  assert.equal(existsSync(join(dir, '.paper', 'INTAKE.json')), false);
});

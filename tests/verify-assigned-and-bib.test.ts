// tests/verify-assigned-and-bib.test.ts — verify fails what it cannot vouch
// for, and says why, through the real `pensmith verify`.
//
// - A draft that cites none of the sources its plan assigns rests on none of
//   them (PRD §7.6), even when it cites some other work. verify used to fail
//   only a draft that cited nothing at all, so a section citing another
//   section's source came out verified.
// - A CITATIONS.bib that cannot be parsed crashed verify with a stack trace
//   and exit 1, and left the earlier "verified" record and PLAN.md status in
//   place. It is now a refusal (exit 2) that marks the section unverifiable.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from './lib/export-fixture.js';
import { outlineTable } from './lib/outline-fixture.js';
import { VISIBLE_ISLANDS_BIB, verifySection } from './lib/verify-cli.js';
import type { VerificationRecord } from '../bin/lib/verify/verification-record.js';

const KEY = 'islands';
const OTHER = '@article{lecun2015,\n  title = {Deep learning},\n  author = {LeCun, Yann and Bengio, Yoshua and Hinton, Geoffrey},\n  journal = {Nature},\n  year = {2015},\n  doi = {10.1038/nature14539}\n}\n';

test('verify: a draft that cites none of its assigned sources fails, though it cites another work', () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-verify-assigned-'));
  const sec = join(root, '.paper', 'sections', '01-intro');
  mkdirSync(sec, { recursive: true });
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), outlineTable([{ n: 1, slug: 'intro', title: 'Introduction', sources: ['lecun2015'] }], 'Paper'));
  writeFileSync(join(root, '.paper', 'CITATIONS.bib'), VISIBLE_ISLANDS_BIB(KEY) + OTHER);
  writeFileSync(join(sec, 'PLAN.md'), '---\nsection: 1\nslug: intro\ntitle: Introduction\nstatus: written\nassigned_sources: [lecun2015]\n---\n# Introduction\n');
  writeFileSync(join(sec, 'DRAFT.md'), `Every point set holds a visible island [@${KEY}].\n`);
  const r = runCli(['verify', '1'], root);
  const record = JSON.parse(readFileSync(join(sec, 'VERIFICATION.json'), 'utf8')) as VerificationRecord;
  assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
  assert.equal(record.status, 'failed');
  assert.match(record.reason ?? '', /none of its assigned sources \(lecun2015\)/);
  assert.match(record.reason ?? '', /islands/, 'the reason names the work it cites instead');
  assert.match(readFileSync(join(sec, 'PLAN.md'), 'utf8'), /status: failed/);
});

test('verify: an unparseable CITATIONS.bib is a refusal (exit 2) that ends the earlier verified mark', () => {
  const v = verifySection(`Every point set holds a visible island [@${KEY}].\n`, VISIBLE_ISLANDS_BIB(KEY));
  assert.equal(v.status, 0, v.out);
  assert.equal(v.record.status, 'verified');
  const sec = join(v.root, '.paper', 'sections', '01-intro');
  assert.match(readFileSync(join(sec, 'PLAN.md'), 'utf8'), /status: verified/);

  appendFileSync(join(v.root, '.paper', 'CITATIONS.bib'), '@article{broken,\n  title = {Unclosed,\n');
  const r = runCli(['verify', '1'], v.root);
  assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout + r.stderr, /CITATIONS\.bib could not be read/);
  assert.doesNotMatch(r.stdout + r.stderr, /\n\s+at /, 'no stack trace');
  const record = JSON.parse(readFileSync(join(sec, 'VERIFICATION.json'), 'utf8')) as VerificationRecord;
  assert.equal(record.status, 'unverifiable');
  assert.equal(record.checked, false);
  const plan = readFileSync(join(sec, 'PLAN.md'), 'utf8');
  assert.match(plan, /status: unverifiable/);
  assert.match(plan, /verified_against_draft_hash: null/);
});

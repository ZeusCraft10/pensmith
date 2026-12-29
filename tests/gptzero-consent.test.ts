// tests/gptzero-consent.test.ts — the paper goes to GPTZero only with a key
// and the user's consent, asked once, defaulting to no.
//
// done called the scorer with no options: --yolo never reached it, consent
// was asked before and again after humanizing, the question defaulted to yes
// (Enter sent the whole paper to a third party), and with no terminal it
// declined silently while the report blamed a missing API key. Now consent is
// decided once per run and kept for the paper (.paper/config.toml [honesty]
// gptzero_consent): asked once at a terminal with "no" as the default,
// given with `done --score`, never by --yolo; `--no-score` skips the score;
// and the report says which of no key, no consent, declined, offline,
// --no-score or a backend error kept the score away.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeDraftHash } from '../bin/lib/draft-hash.js';
import { writeCompileManifestFixture, writeVerificationFixture } from './lib/verification-fixture.js';
import { isolatedCliEnv } from './lib/cli-env.js';

const PENSMITH_TS = fileURLToPath(new URL('../bin/pensmith.ts', import.meta.url));
const TSX_LOADER = import.meta.resolve('tsx');
const FAKE_TERMINAL = 'data:text/javascript,process.stdin.isTTY=true;process.stderr.isTTY=true;process.stdout.isTTY=true;';
const CONSENT_QUESTION = /Send paper text to GPTZero/g;

async function compiledPaper(): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-gptzero-consent-'));
  const pdir = join(root, '.paper');
  const sdir = join(pdir, 'sections', '01-intro');
  mkdirSync(sdir, { recursive: true });
  writeFileSync(join(pdir, 'STATE.json'), JSON.stringify({ $schemaVersion: 2, paperId: 'gptzero', createdAt: new Date().toISOString(), sections: [{ n: 1, slug: 'intro' }] }));
  writeFileSync(join(pdir, 'OUTLINE.md'), '| # | slug | title | depends_on | word target | assigned_sources |\n| --- | --- | --- | --- | --- | --- |\n| 1 | intro | Intro | | 300 | |\n');
  writeFileSync(join(pdir, 'CITATIONS.bib'), '');
  const draft = 'Tidal barrages change estuary sediment over decades.\n';
  writeFileSync(join(sdir, 'DRAFT.md'), draft);
  writeFileSync(join(sdir, 'PLAN.md'), `---\nsection: 1\nslug: intro\nstatus: verified\nassigned_sources: []\nverified_against_draft_hash: ${computeDraftHash(Buffer.from(draft), [])}\n---\n`);
  writeVerificationFixture(sdir, { n: 1, slug: 'intro', draft });
  writeFileSync(join(pdir, 'DRAFT.md'), `# Intro\n\n${draft}`);
  await writeCompileManifestFixture(root, [{ n: 1, slug: 'intro' }]);
  return root;
}

function done(root: string, args: string[], opts: { terminal?: boolean; input?: string; key?: boolean } = {}): { status: number | null; out: string } {
  const env = isolatedCliEnv({
    PENSMITH_NO_LLM: '1',
    PENSMITH_OFFLINE: undefined,
    ANTHROPIC_API_KEY: undefined,
    GPTZERO_API_KEY: opts.key === false ? undefined : 'gptzero-test-key-not-sent',
    PENSMITH_PROMPT_MODE: opts.terminal ? 'numbered' : undefined,
    PENSMITH_COST_CAP_USD: '100',
  });
  const r = spawnSync(process.execPath, [...(opts.terminal ? ['--import', FAKE_TERMINAL] : []), '--import', TSX_LOADER, PENSMITH_TS, 'done', '--format', 'md', ...args], {
    cwd: root, env, encoding: 'utf8', input: opts.input ?? '', timeout: 60_000,
  });
  return { status: r.status, out: `${r.stdout ?? ''}\n${r.stderr ?? ''}` };
}

const report = (root: string): string => readFileSync(join(root, '.paper', 'VERIFICATION.md'), 'utf8');
const config = (root: string): string => (existsSync(join(root, '.paper', 'config.toml')) ? readFileSync(join(root, '.paper', 'config.toml'), 'utf8') : '');

test('without a terminal and without consent, nothing goes to GPTZero, and the report says consent is required, not that the key is missing', async () => {
  const root = await compiledPaper();
  const r = done(root, ['--yolo']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /GPTZero.*consent/i);
  assert.match(r.out, /asks for it when you finish the paper at a terminal/, 'how consent is given, with no command named');
  assert.doesNotMatch(r.out, /--score/);
  assert.doesNotMatch(report(root), /no GPTZero API key/, 'the key is set; the reason is consent');
  assert.match(report(root), /consent/i);
  assert.doesNotMatch(report(root), /% AI-generated/, 'no score: nothing was sent');
});

test('--yolo is not consent: it skips the export confirmation, never the GPTZero question', async () => {
  const root = await compiledPaper();
  const r = done(root, ['--yolo'], { terminal: true, input: '\n' });
  assert.equal(r.status, 0, r.out);
  assert.equal((r.out.match(CONSENT_QUESTION) ?? []).length, 1, 'consent is still asked');
});

test('at a terminal, consent is asked once, defaults to no, and the answer is kept for the paper', async () => {
  const root = await compiledPaper();
  const first = done(root, ['--yolo'], { terminal: true, input: '\n' });
  assert.equal(first.status, 0, first.out);
  assert.equal((first.out.match(CONSENT_QUESTION) ?? []).length, 1, 'asked once');
  assert.doesNotMatch(report(root), /% AI-generated/, 'Enter means no: nothing was sent');
  assert.match(config(root), /gptzero_consent = false/);
  const second = done(root, ['--yolo'], { terminal: true, input: 'y\n' });
  assert.equal(second.status, 0, second.out);
  assert.equal((second.out.match(CONSENT_QUESTION) ?? []).length, 0, 'not asked again');
  assert.match(report(root), /declined/i);
});

test('--score gives consent, kept for the paper; the score is the backend\'s', async () => {
  const root = await compiledPaper();
  const r = done(root, ['--yolo', '--score']);
  assert.equal(r.status, 0, r.out);
  assert.match(report(root), /reads as 82% AI-generated \(gptzero\)/);
  assert.match(config(root), /gptzero_consent = true/);
  const again = done(root, ['--yolo']);
  assert.equal(again.status, 0, again.out);
  assert.match(report(root), /reads as 82% AI-generated/, 'the kept consent applies to the next run');
});

test('--no-score skips the score and says so', async () => {
  const root = await compiledPaper();
  const r = done(root, ['--yolo', '--no-score', '--score']);
  assert.equal(r.status, 0, r.out);
  assert.match(report(root), /--no-score/);
  assert.doesNotMatch(report(root), /% AI-generated/);
});

test('with no key the report says the key is missing', async () => {
  const root = await compiledPaper();
  const r = done(root, ['--yolo'], { key: false });
  assert.equal(r.status, 0, r.out);
  assert.match(report(root), /no GPTZERO_API_KEY/);
});

function gateAnswer(root: string, ref: string, option: string): { status: number | null; out: string } {
  const env = isolatedCliEnv({
    PENSMITH_NO_LLM: '1', PENSMITH_OFFLINE: undefined, ANTHROPIC_API_KEY: undefined,
    GPTZERO_API_KEY: 'gptzero-test-key-not-sent', PENSMITH_COST_CAP_USD: '100',
  });
  const r = spawnSync(process.execPath, ['--import', TSX_LOADER, PENSMITH_TS, 'gate', 'answer', ref, option], {
    cwd: root, env, encoding: 'utf8', input: '', timeout: 60_000,
  });
  return { status: r.status, out: `${r.stdout ?? ''}\n${r.stderr ?? ''}` };
}

function pendingRef(out: string): string {
  const line = out.split('\n').filter((l) => l.startsWith('{')).pop();
  assert.ok(line, `no pending JSON line:\n${out}`);
  return String((JSON.parse(line) as { ref?: unknown }).ref);
}

test('without a terminal, `done --score` while the export confirmation is kept gives consent, and the exported paper is scored', async () => {
  const root = await compiledPaper();
  const first = done(root, []);
  assert.equal(first.status, 3, first.out);
  assert.match(first.out, /asks for it when you finish the paper at a terminal/, 'done says how consent is given, with no command named');
  assert.doesNotMatch(first.out, /% AI-generated/);

  const consented = done(root, ['--score']);
  assert.equal(consented.status, 3, consented.out);
  assert.match(config(root), /gptzero_consent = true/, 'the consent is kept');

  const a = gateAnswer(root, pendingRef(consented.out), 'export');
  assert.equal(a.status, 0, a.out);
  assert.match(report(root), /reads as 82% AI-generated \(gptzero\)/, 'the export that followed the consent has the score');
  assert.doesNotMatch(report(root), /needs your consent/);
});

test('at a terminal, the GPTZero disclosure is shown once in a run, with the question, not again before the score', async () => {
  const root = await compiledPaper();
  const r = done(root, ['--yolo'], { terminal: true, input: 'y\n' });
  assert.equal(r.status, 0, r.out);
  assert.match(report(root), /reads as 82% AI-generated/, 'consent was given and the paper was scored');
  assert.equal((r.out.match(/the honesty check sends your full paper text to GPTZero/g) ?? []).length, 1, r.out);
});

test('with consent kept, the disclosure is shown once, before the score', async () => {
  const root = await compiledPaper();
  assert.equal(done(root, ['--yolo', '--score']).status, 0);
  const r = done(root, ['--yolo']);
  assert.equal(r.status, 0, r.out);
  assert.equal((r.out.match(/the honesty check sends your full paper text to GPTZero/g) ?? []).length, 1, r.out);
});

test('an export confirmation kept by an earlier build, with no honestySkip, is reused, and --score still runs the audit again', async () => {
  // The kept audit's honestySkip was required, so a record written before
  // the field existed failed the strict parse: done said it was "for another
  // draft, bibliography or format" and audited again.
  const root = await compiledPaper();
  const first = done(root, []);
  assert.equal(first.status, 3, first.out);
  const gateFile = join(root, '.paper', 'gates', 'export.json');
  const record = JSON.parse(readFileSync(gateFile, 'utf8')) as { payload: Record<string, unknown> };
  assert.ok('honestySkip' in record.payload, 'this build keeps the reason');
  delete record.payload['honestySkip'];
  writeFileSync(gateFile, JSON.stringify(record, null, 2));

  const again = done(root, []);
  assert.equal(again.status, 3, again.out);
  assert.doesNotMatch(again.out, /another draft, bibliography or format/, again.out);
  assert.doesNotMatch(again.out, /audit runs again/, again.out);

  // Whether that audit had consent is unknown, so --score audits again with it.
  const scored = done(root, ['--score']);
  assert.equal(scored.status, 3, scored.out);
  assert.match(scored.out, /--score gives the consent/, scored.out);
  assert.match(config(root), /gptzero_consent = true/);
});

test('an export confirmation pensmith cannot read is reported as such, not as one for another draft', async () => {
  const root = await compiledPaper();
  const first = done(root, []);
  assert.equal(first.status, 3, first.out);
  const gateFile = join(root, '.paper', 'gates', 'export.json');
  const record = JSON.parse(readFileSync(gateFile, 'utf8')) as { payload: Record<string, unknown> };
  record.payload['humanized'] = 'perhaps';
  writeFileSync(gateFile, JSON.stringify(record, null, 2));
  const again = done(root, []);
  assert.equal(again.status, 3, again.out);
  assert.doesNotMatch(again.out, /another draft, bibliography or format/, again.out);
  assert.match(again.out, /cannot be read/, again.out);
});

test('a kept export audit whose orphan-claim entry has no claims is not used: done audits again, and an answer given to it exports nothing', async () => {
  // pensmith writes `claims` in every entry of the orphan-claim audit, so an
  // entry without it is one it did not write. The report done writes after an
  // export reads `claims`: with the answer "export" recorded for such an audit,
  // done exported the paper's files and then stopped on a TypeError, with no
  // FINAL.md and no record of the export.
  type Record4 = { ref: string; answer?: unknown; payload: { pass4Results: Array<Record<string, unknown>> } };
  const waiting = async (): Promise<{ root: string; gateFile: string; ref: string }> => {
    const root = await compiledPaper();
    const first = done(root, []);
    assert.equal(first.status, 3, first.out);
    const gateFile = join(root, '.paper', 'gates', 'export.json');
    const record = JSON.parse(readFileSync(gateFile, 'utf8')) as Record4;
    assert.ok(record.payload.pass4Results.length > 0, 'the audit has an entry for the paragraph');
    assert.ok(record.payload.pass4Results.every((r) => Array.isArray(r['claims'])), 'this build writes claims in every entry');
    for (const r of record.payload.pass4Results) delete r['claims'];
    writeFileSync(gateFile, JSON.stringify(record, null, 2));
    return { root, gateFile, ref: record.ref };
  };
  const auditedAgain = (r: { status: number | null; out: string }, at: { root: string; gateFile: string; ref: string }): void => {
    assert.doesNotMatch(r.out, /TypeError|Cannot read properties|\n\s+at .*:\d+:\d+/, `no crash:\n${r.out}`);
    assert.equal(r.status, 3, r.out);
    assert.match(r.out, /cannot be read by this version of pensmith; the audit runs again/, r.out);
    const fresh = JSON.parse(readFileSync(at.gateFile, 'utf8')) as Record4;
    assert.notEqual(fresh.ref, at.ref, 'the confirmation now waiting is a new one');
    assert.equal(fresh.answer, undefined, 'and nobody has answered it');
    assert.ok(fresh.payload.pass4Results.length > 0 && fresh.payload.pass4Results.every((p) => Array.isArray(p['claims'])), 'its audit is one this build made');
    assert.ok(!existsSync(join(at.root, '.paper', 'export')), 'nothing was exported');
    assert.ok(!existsSync(join(at.root, '.paper', 'FINAL.md')), 'the paper is not marked final');
  };

  // Asked again with no answer: the audit is made again, not shown again.
  const asked = await waiting();
  auditedAgain(done(asked.root, []), asked);

  // The user's answer arrives for it: it was given to an audit that is dropped, so the paper is not exported on it.
  const answered = await waiting();
  auditedAgain(gateAnswer(answered.root, answered.ref, 'export'), answered);
});

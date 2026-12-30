// tests/doctor-honest.test.ts — what `pensmith doctor` says is what the code does.
//
// The doctor reported a probe that checked nothing (http-crossref-ping, a
// hard-coded SKIP that claimed to exercise test cassettes), let
// PENSMITH_PAPER_ROOT turn the sync-folder warning into a PASS while the
// paper stayed in OneDrive (and advised setting it, which only hid the
// warning), said a missing key meant "offline mode", and named plan phases.
// These cases run the real CLI and read its JSON.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from './lib/export-fixture.js';
import { pensmithDataDir } from '../bin/lib/paths.js';

interface Probe { id: string; severity: string; summary: string; detail?: string; fix?: string }

function doctor(cwd: string, env: Record<string, string> = {}): Record<string, Probe> {
  const r = runCli(['doctor', '--json'], cwd, env);
  assert.ok(r.status === 0 || r.status === 1, r.stdout + r.stderr);
  return (JSON.parse(r.stdout) as { probes: Record<string, Probe> }).probes;
}

/** A paper inside a folder named OneDrive, and a subfolder of it. */
function syncedPaper(): { root: string; sub: string } {
  const root = join(mkdtempSync(join(tmpdir(), 'pensmith-doctor-')), 'OneDrive', 'paper');
  mkdirSync(join(root, '.paper'), { recursive: true });
  writeFileSync(join(root, '.paper', 'STATE.json'), JSON.stringify({ $schemaVersion: 2, paperId: 'p', createdAt: '2026-01-01T00:00:00.000Z' }));
  const sub = join(root, 'notes');
  mkdirSync(sub);
  return { root, sub };
}

test('a paper in a sync folder is warned about, whatever PENSMITH_PAPER_ROOT says', () => {
  const { root, sub } = syncedPaper();
  const unsynced = mkdtempSync(join(tmpdir(), 'pensmith-doctor-unsynced-'));
  for (const cwd of [root, sub]) {
    const probe = doctor(cwd, { PENSMITH_PAPER_ROOT: unsynced })['sync-folder-detection'];
    assert.ok(probe, 'no sync-folder probe');
    assert.equal(probe.severity, 'WARN', `from ${cwd}: ${probe.summary}`);
    assert.ok(probe.summary.includes(join(root, '.paper')), `the warning names the paper's folder: ${probe.summary}`);
    assert.doesNotMatch(`${probe.summary} ${probe.fix ?? ''}`, /PENSMITH_PAPER_ROOT|paperDir\(\)/);
    // The files it says the sync client can touch are ones kept in .paper/
    // (lock files are kept in pensmith's data folder, not here).
    const listed = /\(([^)]*)\)/.exec(probe.summary)?.[1]?.split(/,\s*/) ?? [];
    assert.ok(listed.length > 0, `the warning lists the files at risk: ${probe.summary}`);
    for (const item of listed) {
      assert.ok(['STATE.json', 'config.toml', 'LIBRARY.json', 'OUTLINE.json', 'drafts', 'sources'].includes(item), `"${item}" is not kept in .paper/: ${probe.summary}`);
    }
  }
});

test('the doctor runs no probe that checks nothing, and names no plan phase or decision', () => {
  const { root } = syncedPaper();
  const probes = doctor(root);
  assert.equal(probes['http-crossref-ping'], undefined, 'the cassette "probe" was a hard-coded SKIP');
  for (const p of Object.values(probes)) {
    const text = `${p.summary} ${p.detail ?? ''} ${p.fix ?? ''}`;
    assert.doesNotMatch(text, /\bPhase \d|\b(D|DOCT|ARCH|RSCH|GATE)-\d|cassette/i, `${p.id}: ${text}`);
  }
});

test('with no model key, the doctor says which steps stop, not that pensmith runs "offline"', () => {
  const { root } = syncedPaper();
  const probe = doctor(root)['runtime-config-presence'];
  assert.ok(probe);
  assert.equal(probe.severity, 'WARN');
  assert.doesNotMatch(probe.summary, /offline/i);
  assert.match(probe.summary, /outline/);
  assert.match(probe.fix ?? '', /ANTHROPIC_API_KEY/);
});

test('inside Claude Code the doctor asks for no model key, with one set or not', () => {
  const { root } = syncedPaper();
  for (const key of [{}, { ANTHROPIC_API_KEY: 'sk-ant-test-not-sent' }]) {
    const probe = doctor(root, { CLAUDECODE: '1', ...key })['runtime-config-presence'];
    assert.ok(probe);
    assert.equal(probe.severity, 'PASS', probe.summary);
    assert.match(probe.summary, /no model provider key is needed inside Claude Code/i);
    assert.match(probe.summary, /only in a terminal/i);
    assert.equal(probe.fix, undefined);
  }
});

test('a runtime.json that cannot be read is a failure in a terminal and inside Claude Code', () => {
  const { root } = syncedPaper();
  const data = mkdtempSync(join(tmpdir(), 'pensmith-doctor-data-'));
  const home = { HOME: data, XDG_DATA_HOME: data, LOCALAPPDATA: data };
  const dir = pensmithDataDir(process.platform, home);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'runtime.json'), '{ not json');
  for (const tier of [{}, { CLAUDECODE: '1' }]) {
    const probe = doctor(root, { ...home, ...tier })['runtime-config-presence'];
    assert.ok(probe);
    assert.equal(probe.severity, 'FAIL', probe.summary);
  }
});

test('without Pandoc, the doctor says what that costs today', () => {
  const { root } = syncedPaper();
  const emptyPath = mkdtempSync(join(tmpdir(), 'pensmith-doctor-path-'));
  const probe = doctor(root, { PATH: emptyPath })['pandoc-presence'];
  assert.ok(probe);
  assert.equal(probe.severity, 'WARN');
  assert.match(probe.summary, /Markdown/);
  assert.doesNotMatch(probe.summary, /Phase|`export` verb/);
});

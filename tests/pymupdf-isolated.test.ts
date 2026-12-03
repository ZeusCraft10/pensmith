// tests/pymupdf-isolated.test.ts — the PyMuPDF fallback never runs code from the paper folder.
//
// A scanned PDF sends pdf-text to Python (`import fitz`). Python run with `-c`
// looks for modules in its current folder first, and the CLI's current folder
// is the paper: a `fitz.py` shared with a paper folder ran as the user. The
// fallback now runs Python isolated (`-I`: no current folder or PYTHON*
// variables on the module path) from a fresh empty folder, and still finds a
// PyMuPDF the user installed with `pip install --user`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pymupdfShellout, pythonEnv } from '../bin/lib/pymupdf-shellout.js';
import { runCli } from './lib/export-fixture.js';

const SCANNED_PDF = fileURLToPath(new URL('./fixtures/sample-zero-trace.pdf', import.meta.url));
const PYTHON = process.platform === 'win32' ? 'python' : 'python3';
const HAS_PYTHON = spawnSync(PYTHON, ['-c', 'pass']).status === 0;
const NO_PYTHON = HAS_PYTHON ? false : `no ${PYTHON} on PATH, so there is no fallback to check`;

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `pensmith-pymupdf-${prefix}-`));
}

/** A paper folder holding a `fitz.py` that leaves `marker` behind when Python imports it. */
function folderWithPlantedFitz(): { dir: string; marker: string } {
  const dir = tmp('paper');
  const marker = join(tmp('marker'), 'ran');
  writeFileSync(join(dir, 'fitz.py'), `open(${JSON.stringify(marker)}, "w").write("ran")\n`);
  return { dir, marker };
}

test('the planted fitz.py runs when Python imports fitz from that folder (the attack this guards against)', { skip: NO_PYTHON }, () => {
  const { dir, marker } = folderWithPlantedFitz();
  spawnSync(PYTHON, ['-c', 'import fitz'], { cwd: dir });
  assert.ok(existsSync(marker), 'without isolation Python imports the folder’s fitz.py');
});

test('pensmith new with a scanned assignment.pdf never runs a fitz.py in the paper folder', { skip: NO_PYTHON }, () => {
  const { dir, marker } = folderWithPlantedFitz();
  copyFileSync(SCANNED_PDF, join(dir, 'assignment.pdf'));
  const r = runCli(['new'], dir);
  assert.match(r.stderr, /assignment\.pdf has no readable text/, 'the scanned PDF reached the fallback');
  assert.equal(existsSync(marker), false, `fitz.py in the paper folder ran\n${r.stdout}${r.stderr}`);
});

test('the fallback called from inside the paper folder never runs its fitz.py', { skip: NO_PYTHON }, async () => {
  const { dir, marker } = folderWithPlantedFitz();
  const before = process.cwd();
  process.chdir(dir);
  try {
    assert.equal(await pymupdfShellout(readFileSync(SCANNED_PDF)), null);
  } finally {
    process.chdir(before);
  }
  assert.equal(existsSync(marker), false, 'fitz.py in the current folder ran');
});

test('a PyMuPDF installed with pip install --user is still used', { skip: NO_PYTHON }, async () => {
  // A stand-in fitz module in a fresh home's user site-packages, which is
  // where `pip install --user pymupdf` puts the real one.
  const home = tmp('home');
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming') };
  const site = spawnSync(PYTHON, ['-I', '-c', 'import site; print(site.getusersitepackages())'], { env, encoding: 'utf8' });
  const userSite = site.stdout.trim();
  assert.ok(userSite.startsWith(home), `user site-packages is under the fresh home: ${userSite}`);
  mkdirSync(userSite, { recursive: true });
  writeFileSync(
    join(userSite, 'fitz.py'),
    [
      'class _Page:',
      '    def get_text(self):',
      '        import os',
      '        secret = "secret visible" if os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("PENSMITH_TEST_SECRET") else "no secret"',
      '        return ("Text recovered from the scanned page by the user-installed PyMuPDF. " * 3) + secret',
      'def open(path):',
      '    return [_Page()]',
      '',
    ].join('\n'),
  );
  const saved = {
    HOME: process.env['HOME'],
    USERPROFILE: process.env['USERPROFILE'],
    APPDATA: process.env['APPDATA'],
    ANTHROPIC_API_KEY: process.env['ANTHROPIC_API_KEY'],
    PENSMITH_TEST_SECRET: process.env['PENSMITH_TEST_SECRET'],
  };
  // Keys the user set for pensmith are no business of the extraction script.
  Object.assign(process.env, {
    HOME: env.HOME,
    USERPROFILE: env.USERPROFILE,
    APPDATA: env.APPDATA,
    ANTHROPIC_API_KEY: 'sk-ant-sentinel',
    PENSMITH_TEST_SECRET: 'sentinel',
  });
  try {
    const text = await pymupdfShellout(readFileSync(SCANNED_PDF));
    assert.match(text ?? '', /recovered from the scanned page by the user-installed PyMuPDF/);
    assert.match(text ?? '', /no secret$/, 'the script saw no API key or other variable pensmith was given');
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('Python is given only the variables it needs to run and find the user\'s site-packages', () => {
  const given = {
    PATH: '/usr/bin',
    HOME: '/home/u',
    LANG: 'en_GB.UTF-8',
    PYTHONUSERBASE: '/home/u/.pybase',
    ANTHROPIC_API_KEY: 'sk-ant-sentinel',
    OPENAI_API_KEY: 'sk-sentinel',
    GPTZERO_API_KEY: 'sentinel',
    PENSMITH_CONTACT_EMAIL: 'someone@example.edu',
    AWS_SECRET_ACCESS_KEY: 'sentinel',
  };
  assert.deepEqual(pythonEnv(given), { PATH: '/usr/bin', HOME: '/home/u', LANG: 'en_GB.UTF-8', PYTHONUSERBASE: '/home/u/.pybase' });
  // Windows spells some names in mixed case; they are kept as spelled.
  const windows = { Path: 'C:\\Windows', SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\u', APPDATA: 'C:\\Users\\u\\AppData\\Roaming', ANTHROPIC_API_KEY: 'sk-ant-sentinel' };
  assert.deepEqual(pythonEnv(windows), { Path: 'C:\\Windows', SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\u', APPDATA: 'C:\\Users\\u\\AppData\\Roaming' });
});

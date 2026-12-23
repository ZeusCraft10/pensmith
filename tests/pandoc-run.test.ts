// tests/pandoc-run.test.ts — how a Pandoc run that gives no output is reported.
//
// The export and the verifier's cross-check both spawn Pandoc through
// bin/lib/pandoc.ts, and each maps its failure to a message: a Pandoc that
// writes more than the output cap failed, it did not time out.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakePandocPath } from './lib/export-fixture.js';
import { formatUnavailable } from '../bin/lib/exporter.js';
import { PandocError, runPandoc, TEX_UNSET_CHARACTER, texTempRoot } from '../bin/lib/pandoc.js';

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

// The two readers of a PDF run's failure: the character pdflatex cannot set,
// and the folder TeX may open its input in.

test('TEX_UNSET_CHARACTER reads the character and its code point from pdflatex\'s wrapped error', () => {
  const wrapped = [
    'Error producing PDF.',
    '! LaTeX Error: Unicode character ≤ (U+2264)',
    '               not set up for use with LaTeX.',
  ].join('\n');
  const m = TEX_UNSET_CHARACTER.exec(wrapped);
  assert.deepEqual([m?.[1], m?.[2]], ['≤', '2264']);
  // Greek capital Pi, and a code point above U+FFFF (two UTF-16 units).
  assert.deepEqual(TEX_UNSET_CHARACTER.exec('! LaTeX Error: Unicode character Π (U+03A0)\n   not set up for use with LaTeX.')?.slice(1, 3), ['Π', '03A0']);
  assert.deepEqual(TEX_UNSET_CHARACTER.exec('! LaTeX Error: Unicode character 𝛼 (U+1D6FC)\n   not set up for use with LaTeX.')?.slice(1, 3), ['𝛼', '1D6FC']);
  // An older LaTeX words it as an inputenc error, with the package's tag on the second line.
  assert.deepEqual(
    TEX_UNSET_CHARACTER.exec('! Package inputenc Error: Unicode character ≤ (U+2264)\n(inputenc)                not set up for use with LaTeX.')?.slice(1, 3),
    ['≤', '2264'],
  );
  assert.equal(TEX_UNSET_CHARACTER.exec('! Undefined control sequence.'), null);
});

/** A folder `parent/name` that exists, made under a fresh temporary folder. */
function folder(...parts: string[]): string {
  const dir = join(mkdtempSync(join(tmpdir(), 'pensmith-tex-root-')), ...parts);
  mkdirSync(dir, { recursive: true });
  return dir;
}

test('texTempRoot: the first writable folder whose real path has no part that starts with a dot', () => {
  const dotted = folder('home', '.cache', 'tmp');
  const plain = folder('tmp');
  const real = realpathSync(plain);
  assert.equal(texTempRoot([dotted, plain]), real, 'a folder under a dot folder is skipped');
  assert.equal(texTempRoot([plain, dotted]), real);
  assert.equal(texTempRoot([dotted]), null, 'with none it is null');
  assert.equal(texTempRoot([]), null);
  // A candidate that is not a folder, or does not exist, is no root either.
  const file = join(plain, 'a-file');
  writeFileSync(file, 'x');
  assert.equal(texTempRoot([file, join(plain, 'missing'), plain]), real);
});

test('texTempRoot: a link into a dot folder is skipped, and the real path decides', { skip: !POSIX }, () => {
  const dotted = folder('home', '.cache', 'tmp');
  const plain = folder('tmp');
  const link = join(mkdtempSync(join(tmpdir(), 'pensmith-tex-link-')), 'looks-fine');
  symlinkSync(dotted, link);
  assert.equal(texTempRoot([link, plain]), realpathSync(plain), 'the link looks plain but TeX is given the folder it leads to');
  assert.equal(texTempRoot([link]), null);
  // The other way round: a link that is spelled with a dot folder leads to a plain one, and the plain real path is what TeX gets.
  const hidden = join(mkdtempSync(join(tmpdir(), 'pensmith-tex-link-')), '.hidden-link');
  symlinkSync(plain, hidden);
  assert.equal(texTempRoot([hidden]), realpathSync(plain));
});

test('formatUnavailable: a pdf with no folder TeX may open its input in is refused, naming TMPDIR and the formats that need no TeX', () => {
  const none = formatUnavailable('pdf', true, mkdtempSync(join(tmpdir(), 'pensmith-paper-')), () => true, () => null);
  assert.ok(none, 'refused');
  assert.match(none.reason, /temporary folder/);
  assert.ok(none.reason.includes(tmpdir()), `the reason names the folder in use: ${none.reason}`);
  assert.match(none.remedy, /TMPDIR/);
  assert.match(none.remedy, /--format docx/);
  // The same call with a folder, and any other format, is not refused.
  assert.equal(formatUnavailable('pdf', true, tmpdir(), () => true, () => tmpdir()), null);
  assert.equal(formatUnavailable('docx', true, tmpdir(), () => true, () => null), null, 'only a pdf runs TeX');
});

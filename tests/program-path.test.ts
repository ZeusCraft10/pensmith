// tests/program-path.test.ts — pensmith runs Pandoc and the PDF engine only from an absolute PATH folder.
//
// The presence checks already look only in absolute PATH folders
// (tests/tool-presence-cwd.test.ts), but the runs themselves did not: the
// verifier's Pandoc cross-check and the export spawned `pandoc` by name, and
// Pandoc looked `pdflatex` up by name. With an empty or relative PATH entry
// (`.`, `bin`, `../tools`) the system resolves that name against the folder
// the program runs in (a temporary folder, the paper's export stage), so a
// `pandoc` or `pdflatex` someone put in a shared paper ran as the user. Now
// the program the presence check finds is the one that runs, by its absolute
// path, with a PATH of absolute folders only, and PATH offering a program
// only through a relative entry is refused (exit 2).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { runPandoc } from '../bin/lib/pandoc.js';
import { compiledPaper, runCli } from './lib/export-fixture.js';

const POSIX = process.platform !== 'win32';
const DRAFT = 'Attention lets a model weigh every token of its input.\n';

function tmp(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), `pensmith-program-path-${prefix}-`)));
}

/** A POSIX shell script `name` in `dir` running `body`. */
function script(dir: string, name: string, body: string): void {
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

/**
 * A paper and the programs around it:
 *   - `<root>/plant/` holds a `pandoc` and a `pdflatex` that only log that they ran;
 *   - `abs/` (an absolute folder) holds the installed ones: a fake `pandoc`
 *     that answers the presence check and the verifier's reading, logs its
 *     arguments and PATH, and runs the PDF engine the way Pandoc does (the
 *     one --pdf-engine names, else `pdflatex` looked up on PATH), and a fake
 *     `pdflatex` that logs that it ran.
 * The relative entry `../../plant` names `<root>/plant` both from the export's
 * stage folder (`<root>/.paper/.export-…`) and from the temporary folder the
 * verifier reads in (TMPDIR is `<root>/a/b`).
 */
async function plantedPaper(): Promise<{ root: string; abs: string; log: string; env: Record<string, string> }> {
  const root = realpathSync(await compiledPaper({ sections: [{ slug: 'intro', title: 'Introduction', draft: DRAFT }], bib: '' }));
  const log = join(tmp('log'), 'ran.log');
  const plant = join(root, 'plant');
  mkdirSync(plant);
  for (const name of ['pandoc', 'pdflatex']) script(plant, name, `echo "PLANTED ${name}" >> ${JSON.stringify(log)}\nexit 1`);
  const abs = tmp('abs');
  script(abs, 'pandoc', [
    `echo "ABSOLUTE pandoc PATH=$PATH ARGS=$*" >> ${JSON.stringify(log)}`,
    'if [ "$1" = "--version" ]; then echo "pandoc 3.1.3"; exit 0; fi',
    `case " $* " in *" --to json "*) echo '{"pandoc-api-version":[1,23,1],"meta":{},"blocks":[]}'; exit 0;; esac`,
    'engine=pdflatex',
    'for a in "$@"; do case "$a" in --pdf-engine=*) engine="${a#--pdf-engine=}";; esac; done',
    'case " $* " in *" --to pdf "*) "$engine" --version >/dev/null 2>&1;; esac',
    'exit 1',
  ].join('\n'));
  script(abs, 'pdflatex', `if [ "$1" = "--version" ]; then echo "pdfTeX 3.14"; fi\necho "ABSOLUTE pdflatex" >> ${JSON.stringify(log)}\nexit 0`);
  mkdirSync(join(root, 'a', 'b'), { recursive: true });
  return { root, abs, log, env: { PATH: ['../../plant', abs].join(delimiter), TMPDIR: join(root, 'a', 'b') } };
}

const logOf = (log: string): string => (existsSync(log) ? readFileSync(log, 'utf8') : '');

test('verify runs the installed Pandoc for its cross-check, never one a relative PATH entry finds', { skip: !POSIX }, async () => {
  const { root, abs, log, env } = await plantedPaper();
  const r = runCli(['verify', '1'], root, { ...env, PENSMITH_OFFLINE: '1' });
  const ran = logOf(log);
  assert.doesNotMatch(ran, /PLANTED/, `a planted program ran:\n${ran}\n${r.stdout}${r.stderr}`);
  assert.match(ran, /ABSOLUTE pandoc .*--to json/, `the installed Pandoc read the draft:\n${ran}\n${r.stdout}${r.stderr}`);
  for (const line of ran.split('\n').filter((l) => l.includes('ABSOLUTE pandoc'))) {
    const path = /PATH=(\S*)/.exec(line)![1]!;
    assert.deepEqual(path.split(delimiter).filter((e) => !isAbsolute(e)), [], `Pandoc was given a relative PATH entry: ${path}`);
  }
  assert.ok(ran.includes(`PATH=${abs}`), ran);
});

test('done --format pdf runs the installed Pandoc and names the installed pdflatex; the planted ones never run', { skip: !POSIX }, async () => {
  const { root, abs, log, env } = await plantedPaper();
  const r = runCli(['done', '--yolo', '--raw', '--format', 'pdf'], root, env);
  const ran = logOf(log);
  assert.doesNotMatch(ran, /PLANTED/, `a planted program ran:\n${ran}\n${r.stdout}${r.stderr}`);
  assert.match(ran, new RegExp(`ABSOLUTE pandoc .*--pdf-engine=${join(abs, 'pdflatex').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), ran);
  assert.match(ran, /ABSOLUTE pdflatex/, `the installed PDF engine ran:\n${ran}`);
});

test('verify refuses (exit 2) when PATH offers Pandoc only through a relative entry, and runs nothing', { skip: !POSIX }, async () => {
  const { root, log, env } = await plantedPaper();
  const r = runCli(['verify', '1'], root, { ...env, PATH: ['../../plant', tmp('empty')].join(delimiter), PENSMITH_OFFLINE: '1' });
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 2, out);
  assert.match(r.stderr, /REFUSED/, out);
  assert.match(r.stderr, /pandoc/i, out);
  assert.match(r.stderr, /relative PATH entry "\.\.\/\.\.\/plant"/, out);
  assert.doesNotMatch(r.stderr, /\n\s+at /, 'a refusal, not a stack trace');
  assert.equal(logOf(log), '', 'nothing ran');
});

test('done --format docx refuses (exit 2) when PATH offers Pandoc only through a relative entry, and names it', { skip: !POSIX }, async () => {
  const { root, log, env } = await plantedPaper();
  const r = runCli(['done', '--yolo', '--raw', '--format', 'docx'], root, { ...env, PATH: ['plant', tmp('empty')].join(delimiter) });
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 2, out);
  assert.match(out, /relative PATH entry "plant"/, out);
  assert.equal(logOf(log), '', 'nothing ran');
  assert.ok(!existsSync(join(root, '.paper', 'FINAL.md')), 'the paper is not marked done');
});

test('done --format pdf refuses (exit 2) when PATH offers pdflatex only through a relative entry, before anything runs', { skip: !POSIX }, async () => {
  const { root, abs, log, env } = await plantedPaper();
  const pandocOnly = tmp('pandoc-only');
  copyFileSync(join(abs, 'pandoc'), join(pandocOnly, 'pandoc'));
  chmodSync(join(pandocOnly, 'pandoc'), 0o755);
  const r = runCli(['done', '--yolo', '--raw', '--format', 'pdf'], root, { ...env, PATH: ['plant', pandocOnly].join(delimiter) });
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 2, out);
  assert.match(out, /pdflatex is found only through the relative PATH entry "plant"/, out);
  assert.doesNotMatch(out, /No PDF engine is installed/, 'not told to install what is there');
  const ran = logOf(log);
  assert.doesNotMatch(ran, /PLANTED/, ran);
  assert.doesNotMatch(ran, /--to pdf/, `Pandoc was not asked for a PDF:\n${ran}`);
  assert.ok(!existsSync(join(root, '.paper', 'FINAL.md')), 'the paper is not marked done');
});

/**
 * A program `name` in `dir` that prints the path of the file that ran: on
 * POSIX a script echoing its own name, on Windows a copy of node.exe (run as
 * `<name> -p process.execPath`).
 */
function selfReporting(dir: string, name: string): string {
  if (!POSIX) {
    const target = join(dir, `${name}.exe`);
    try {
      linkSync(process.execPath, target);
    } catch {
      copyFileSync(process.execPath, target);
    }
    return target;
  }
  const target = join(dir, name);
  writeFileSync(target, `#!/bin/sh\necho "${target}"\n`);
  chmodSync(target, 0o755);
  return target;
}

test('runPandoc runs the pandoc of the first absolute PATH folder, never one in the folder it runs in', async () => {
  const cwd = tmp('cwd');
  const abs = tmp('abs-bin');
  selfReporting(cwd, 'pandoc');
  const installed = selfReporting(abs, 'pandoc');
  const before = process.env['PATH'];
  try {
    for (const entry of ['.', '', './']) {
      process.env['PATH'] = [entry, abs].join(delimiter);
      const { stdout } = await runPandoc(['-p', 'process.execPath'], { cwd });
      assert.equal(stdout.trim(), installed, `PATH=${process.env['PATH']}: the pandoc in the folder it runs in ran`);
    }
  } finally {
    if (before === undefined) delete process.env['PATH'];
    else process.env['PATH'] = before;
  }
});

test('done --format pdf names a relative PATH entry that offers pdflatex only from the export’s staging folder', { skip: !POSIX }, async () => {
  // `../../plant` names <root>/plant from the staging folder in .paper/, where
  // the export runs Pandoc and the PDF engine, but nothing from the paper's
  // own folder. The check made before the export must look where the run will.
  const { root, abs, log, env } = await plantedPaper();
  const pandocOnly = tmp('pandoc-only');
  copyFileSync(join(abs, 'pandoc'), join(pandocOnly, 'pandoc'));
  chmodSync(join(pandocOnly, 'pandoc'), 0o755);
  const r = runCli(['done', '--yolo', '--raw', '--format', 'pdf'], root, { ...env, PATH: ['../../plant', pandocOnly].join(delimiter) });
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 2, out);
  assert.match(out, /pdflatex is found only through the relative PATH entry "\.\.\/\.\.\/plant"/, out);
  assert.doesNotMatch(out, /No PDF engine is installed/, 'not told to install what is there');
  const ran = logOf(log);
  assert.doesNotMatch(ran, /PLANTED/, ran);
  assert.doesNotMatch(ran, /--to pdf/, `Pandoc was not asked for a PDF:\n${ran}`);
  assert.ok(!existsSync(join(root, '.paper', 'FINAL.md')), 'the paper is not marked done');
});

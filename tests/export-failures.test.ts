// tests/export-failures.test.ts — an export that fails says why and ships nothing.
//
// The exporter used to catch every Pandoc or scrub failure, report it as
// "Pandoc/PDF engine not available", write a Markdown file instead and exit
// 0: `--format pdf` "succeeded" with a .md, a Pandoc error was hidden, and a
// docx whose scrub failed stayed in the export folder unscrubbed. Old
// DRAFT.docx/.pdf files from earlier runs also stayed next to the new export.
//
// These cases drive the real CLI with a PATH that has no Pandoc, or a fake
// Pandoc that fails in a chosen way.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { ExportError, exportProblem, runExportPandoc, TexUnsetCharacterError } from '../bin/lib/exporter.js';
import { compiledPaper, fakePandocPath, pathWithoutPandoc, runCli, stagingFolders } from './lib/export-fixture.js';

const BIB = '@article{zeta2020, author = {Zeta, Zed}, title = {Tidal Sediment Transport}, journal = {J}, year = {2020}, doi = {10.1000/zeta}}\n';

async function paper(draft = 'Barrages trap sediment [@zeta2020].\n', title = 'Introduction'): Promise<string> {
  return compiledPaper({
    title: 'Tidal Barrages',
    bib: BIB,
    sections: [{ slug: 'intro', title, draft, sources: ['zeta2020'] }],
  });
}

function exportDir(root: string): string[] {
  const d = join(root, '.paper', 'export');
  return existsSync(d) ? readdirSync(d).sort() : [];
}

const POSIX = process.platform !== 'win32';

for (const format of ['docx', 'pdf'] as const) {
  test(`done --format ${format} without Pandoc refuses (exit 2), names Pandoc, and writes no Markdown stand-in`, async () => {
    const root = await paper();
    const r = runCli(['done', '--yolo', '--raw', '--format', format], root, { PATH: pathWithoutPandoc() });
    assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
    assert.match(r.stdout + r.stderr, /Pandoc is not installed/);
    assert.match(r.stdout + r.stderr, /--format md/, 'the message says how to export without Pandoc');
    assert.deepEqual(exportDir(root), [], 'nothing is exported');
    assert.ok(!existsSync(join(root, '.paper', 'FINAL.md')), 'the paper is not marked done');
  });
}

test('done with no --format and no Pandoc exports Markdown and says so', async () => {
  const root = await paper();
  const r = runCli(['done', '--yolo', '--raw'], root, { PATH: pathWithoutPandoc() });
  assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stdout + r.stderr, /Pandoc is not installed, so the paper was exported as Markdown/);
  assert.ok(exportDir(root).includes('DRAFT.md'), exportDir(root).join(', '));
});

test('done --format docx: a Pandoc error is reported with its own message and exits 1', { skip: !POSIX }, async () => {
  const root = await paper();
  const PATH = fakePandocPath('echo "pandoc: Could not parse CSL style: unexpected element" >&2; exit 64');
  const r = runCli(['done', '--yolo', '--raw', '--format', 'docx'], root, { PATH });
  assert.equal(r.status, 1, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stdout + r.stderr, /Could not parse CSL style/);
  assert.doesNotMatch(r.stdout + r.stderr, /not available|markdown-only fallback/i);
  assert.deepEqual(exportDir(root), []);
  assert.ok(!existsSync(join(root, '.paper', 'FINAL.md')));
});

test('done --format pdf: a missing TeX engine is a refusal that says so (exit 2)', { skip: !POSIX }, async () => {
  const root = await paper();
  const PATH = fakePandocPath('echo "pdflatex not found. Please select a different --pdf-engine or install pdflatex" >&2; exit 47');
  const r = runCli(['done', '--yolo', '--raw', '--format', 'pdf'], root, { PATH });
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stdout + r.stderr, /PDF engine/);
  assert.deepEqual(exportDir(root), []);
});

test('done --format docx: a file the scrub cannot clean is never left in the export folder', { skip: !POSIX }, async () => {
  const root = await paper();
  // Pandoc "succeeds" but writes something that is not a docx: the metadata
  // scrub cannot run, so the file must not ship.
  const PATH = fakePandocPath(
    'out=""; while [ $# -gt 0 ]; do if [ "$1" = "--output" ]; then out="$2"; fi; shift; done; echo "not a zip, $HOME" > "$out"; exit 0',
  );
  const r = runCli(['done', '--yolo', '--raw', '--format', 'docx'], root, { PATH });
  assert.notEqual(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.deepEqual(exportDir(root), [], 'the unscrubbed file must not ship');
  assert.deepEqual(stagingFolders(root), [], 'no staging folder is left');
});

test('done: files from an earlier export do not stay next to the new one', async () => {
  const root = await paper();
  const dir = join(root, '.paper', 'export');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'DRAFT.pdf'), 'stale pdf from yesterday');
  writeFileSync(join(dir, 'DRAFT.docx'), 'stale docx from yesterday');
  writeFileSync(join(dir, 'CITATIONS.ris'), 'TY  - JOUR\nID  - stale\nER  - \n');
  const r = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
  assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.deepEqual(exportDir(root), ['CITATIONS.bib', 'CITATIONS.ris', 'DRAFT.md']);
});

test('done --format pdf with Pandoc but no TeX engine is refused before the audit, with nothing kept or sent', { skip: !POSIX }, async () => {
  const root = await paper();
  // Only a (fake) Pandoc on PATH: no pdflatex.
  const PATH = fakePandocPath('exit 0').split(delimiter)[0]!;
  // No terminal and no --yolo: past the format check, done would audit and keep a pending confirmation (exit 3).
  const r = runCli(['done', '--raw', '--format', 'pdf'], root, { PATH });
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stdout + r.stderr, /No PDF engine is installed/);
  assert.match(r.stdout + r.stderr, /pdflatex|TeX/);
  assert.ok(!existsSync(join(root, '.paper', 'gates', 'export.json')), 'no audit ran and none is kept');
  assert.deepEqual(exportDir(root), []);
});

test('done --format pdf: a TeX engine gone by the time of the export is refused with what to install, and Pandoc is not run', { skip: !POSIX }, async () => {
  const root = await paper();
  // A fake Pandoc that notes being asked for the pdf, and a pdflatex that
  // answers done's first check and is then gone (uninstalled, or PATH changed,
  // while the audit ran).
  const asked = join(mkdtempSync(join(tmpdir(), 'pensmith-pdf-asked-')), 'asked');
  const dir = fakePandocPath(
    `: > '${asked}'; echo "pdflatex not found. Please select a different --pdf-engine or install pdflatex" >&2; exit 47`,
  ).split(delimiter)[0]!;
  const engine = join(dir, 'pdflatex');
  writeFileSync(engine, `#!/bin/sh\n/bin/rm -f '${engine}'\necho "pdfTeX 3.141592653-2.6-1.40.25"\n`);
  chmodSync(engine, 0o755);
  const r = runCli(['done', '--yolo', '--raw', '--format', 'pdf'], root, { PATH: dir });
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.ok(!existsSync(engine), 'done asked pdflatex before the audit');
  assert.match(r.stdout, /export failed — No PDF engine is installed/, 'the engine was there when done started');
  assert.match(r.stdout, /Install a TeX distribution with pdflatex/, 'the refusal says what to install');
  assert.ok(!existsSync(asked), 'Pandoc is not asked for a pdf with no engine to make it');
  assert.deepEqual(exportDir(root), []);
  assert.ok(!existsSync(join(root, '.paper', 'FINAL.md')));
});

/**
 * A PATH with a fake Pandoc and a fake pdflatex that answers `--version`.
 * Pandoc answers the readings done makes (`--to json`) and runs `onPdf` only
 * for the run that names a PDF engine.
 */
function fakePdfPath(onPdf: string): string {
  const path = fakePandocPath(`case " $* " in *" --pdf-engine="*)\n${onPdf}\n;; esac\nexit 0`);
  const engine = join(path.split(delimiter)[0]!, 'pdflatex');
  writeFileSync(engine, '#!/bin/sh\necho "pdfTeX 3.141592653-2.6-1.40.25"\n');
  chmodSync(engine, 0o755);
  return path;
}

// pdflatex's own wording and line wrap, as the re-check of the paper recorded it.
const UNSET_LEQ = [
  "cat >&2 <<'END'",
  'Error producing PDF.',
  '! LaTeX Error: Unicode character ≤ (U+2264)',
  '               not set up for use with LaTeX.',
  'END',
  'exit 43',
].join('\n');

const SYMBOL_DRAFT = 'Barrages trap sediment [@zeta2020]. The result held at p ≤ 0.05.\n';

/** `done --yolo --raw --format pdf` in `root`, with a fake Pandoc whose run for the PDF is `onPdf` (see fakePdfPath). */
function pdfDone(root: string, onPdf: string): ReturnType<typeof runCli> {
  return runCli(['done', '--yolo', '--raw', '--format', 'pdf'], root, { PATH: fakePdfPath(onPdf) });
}

test('done --format pdf: a character pdflatex cannot set is a refusal (exit 2) that names it, not a crash', { skip: !POSIX }, async () => {
  const root = await paper(SYMBOL_DRAFT);
  const r = pdfDone(root, UNSET_LEQ);
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stdout, /≤ \(U\+2264\)/);
  assert.match(r.stdout, /section "Introduction" of \.paper\/DRAFT\.md, line 5\b/);
  assert.doesNotMatch(r.stdout, /Pandoc failed \(exit/);
  assert.deepEqual(exportDir(root), []);
  assert.deepEqual(stagingFolders(root), [], 'no staging folder is left');
});

// The section a refusal names is the one compile and Pandoc read the line in:
// a `##` line in a code block is no heading, a line over `-----` is one, and
// a `#` that is part of the title (`C#`) stays in it. A `##` with no title
// names nothing, so the section before it is named.
const SECTION_CASES: ReadonlyArray<readonly [form: string, title: string, draft: string, named: string]> = [
  ['a `##` line in a code block is no section', 'Introduction', 'Barrages trap sediment [@zeta2020].\n\n```text\n## fake\n```\n\nThe result held at p ≤ 0.05.\n', 'Introduction'],
  ['a line over dashes is a section', 'Introduction', 'Barrages trap sediment [@zeta2020].\n\nMethods\n-------\n\nThe result held at p ≤ 0.05.\n', 'Methods'],
  ['a `##` with no title names no section', 'Introduction', 'Barrages trap sediment [@zeta2020].\n\n##\n\nThe result held at p ≤ 0.05.\n', 'Introduction'],
  ['a # that is part of the title stays in it', 'C#', SYMBOL_DRAFT, 'C#'],
  ['a long title is named whole', 'Alpha '.repeat(23).trim(), SYMBOL_DRAFT, 'Alpha '.repeat(23).trim()],
  ['a title keeps its own spacing', 'Two  spaces', SYMBOL_DRAFT, 'Two  spaces'],
];

for (const [form, title, draft, named] of SECTION_CASES) {
  test(`done --format pdf: the section an unset character stands in is named as compile reads it: ${form}`, { skip: !POSIX }, async () => {
    const root = await paper(draft, title);
    const r = pdfDone(root, UNSET_LEQ);
    assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
    assert.ok(r.stdout.includes(`It stands in section "${named}" of .paper/DRAFT.md, line `), r.stdout);
    assert.match(r.stdout, /≤ \(U\+2264\)/);
  });
}

test('done --format pdf: a refusal prints no control or format character of the paper, in the line it shows or in the section it names', { skip: !POSIX }, async () => {
  // An escape, a bidirectional override, a joiner and a soft hyphen: none may reach the terminal as typed.
  const root = await paper('Barrages trap sediment [@zeta2020].\n\nThe result held\u200d at p ≤\u00ad0.05 \u202e and \u001b[31m red.\n', 'Tide\u202eEffects');
  const r = pdfDone(root, UNSET_LEQ);
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.doesNotMatch(r.stdout.replaceAll('\n', ''), /[\p{Cc}\p{Cf}]/u, 'every control and format character of the paper is shown as a space');
  assert.match(r.stdout, /section "Tide Effects" of \.paper\/DRAFT\.md, line 7\b/);
  assert.match(r.stdout, /line 7: The result held at p ≤ 0\.05 and \[31m red\./);
});

test('runExportPandoc: a character pdflatex cannot set is an error that holds it and its code point, in pdflatex\'s sentence', { skip: !POSIX }, async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'pensmith-unset-run-'));
  const path = process.env['PATH'];
  process.env['PATH'] = fakePdfPath(UNSET_LEQ);
  try {
    await assert.rejects(runExportPandoc(['in.md', '-o', 'out.pdf'], cwd, 'pdf'), (err: unknown) => {
      assert.ok(err instanceof TexUnsetCharacterError, String(err));
      assert.equal(err.kind, 'invalid-input');
      assert.equal(err.char, '≤');
      assert.equal(err.codePoint, 0x2264);
      assert.equal(err.message, 'pdflatex cannot set the character ≤ (U+2264).');
      return true;
    });
  } finally {
    if (path === undefined) delete process.env['PATH'];
    else process.env['PATH'] = path;
  }
});

test('done --format pdf: a symbol typed inside a formula is refused as well, and the refusal does not call it outside math', { skip: !POSIX }, async () => {
  const root = await paper('Barrages trap sediment [@zeta2020]. The result held at $p ≤ 0.05$.\n');
  const r = pdfDone(root, UNSET_LEQ);
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stdout, /≤ \(U\+2264\)/);
  assert.match(r.stdout, /line 5\b/);
  assert.doesNotMatch(r.stdout, /outside (TeX )?math/i, 'pdflatex stops on the character in a formula too');
  assert.match(r.stdout, /\\le inside a formula/, 'the command itself is what a formula needs');
});

test('done --format pdf: a character found neither in the text nor in a cited entry is named, with where it may come from', { skip: !POSIX }, async () => {
  const root = await paper(SYMBOL_DRAFT);
  const snowman = UNSET_LEQ.replace('≤ (U+2264)', '☃ (U+2603)');
  const r = pdfDone(root, snowman);
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stdout, /☃ \(U\+2603\)/);
  assert.match(r.stdout, /text the export adds/);
  assert.match(r.stdout, /character reference/, 'a character typed as a reference is in no line of the manuscript as written');
  assert.doesNotMatch(r.stdout, /section "|\[@/, 'it names no place that does not hold it');
});

test('done --format pdf with no terminal: the same refusal, with no audit run and no answer kept', { skip: !POSIX }, async () => {
  const root = await paper(SYMBOL_DRAFT);
  const r = runCli(['done', '--raw', '--format', 'pdf'], root, { PATH: fakePdfPath(UNSET_LEQ) });
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stdout, /≤ \(U\+2264\)/);
  assert.doesNotMatch(r.stdout, /\{"pending":/);
  assert.ok(!existsSync(join(root, '.paper', 'gates', 'export.json')), 'no audit ran and none is kept');
  assert.deepEqual(exportDir(root), []);
});

test("done --format pdf: TeX refusing its own input file under TMPDIR is pensmith's fault (exit 1), named as such, and not a command in TeX math", { skip: !POSIX }, async () => {
  const root = await paper();
  // The fake prints what kpathsea prints for a path with a dot folder in it, using the TMPDIR it was given.
  const PATH = fakePdfPath(
    'echo "/usr/bin/pdflatex: Not reading from $TMPDIR/tex2pdf.-1a2b/input.tex (openin_any = p)." >&2\nexit 43',
  );
  const r = runCli(['done', '--yolo', '--raw', '--format', 'pdf'], root, { PATH });
  assert.equal(r.status, 1, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stdout, /TMPDIR/);
  assert.match(r.stdout, /dot/i);
  assert.match(r.stdout, /tex2pdf\./, 'it names the file TeX could not read');
  assert.doesNotMatch(r.stdout, /TeX math|Remove the command/);
  assert.deepEqual(exportDir(root), []);
});

test('done --format pdf: a refusal before the audit leaves a confirmation kept by an earlier run as it was', { skip: !POSIX }, async () => {
  const root = await paper(SYMBOL_DRAFT);
  // Without a terminal the first run audits, keeps the question and stops (exit 3).
  const asked = runCli(['done', '--raw', '--no-score', '--format', 'md'], root);
  assert.equal(asked.status, 3, `stdout=${asked.stdout}\nstderr=${asked.stderr}`);
  const gate = join(root, '.paper', 'gates', 'export.json');
  const kept = readFileSync(gate, 'utf8');
  const r = runCli(['done', '--raw', '--no-score', '--format', 'pdf'], root, { PATH: fakePdfPath(UNSET_LEQ) });
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.equal(readFileSync(gate, 'utf8'), kept, 'the answer still waited for is not closed by a refusal that comes first');
});

test('done --format md is not held up by what only a PDF cannot hold, and its trial leaves no staging folder', { skip: !POSIX }, async () => {
  const root = await paper(SYMBOL_DRAFT);
  const r = runCli(['done', '--yolo', '--raw', '--format', 'md'], root, { PATH: fakePdfPath(UNSET_LEQ) });
  assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.deepEqual(stagingFolders(root), []);
});

test('done: every format is tried before the audit, so a refusal that came only after the answer comes first and keeps no answer', async () => {
  // The cited work's title names a path on someone's machine, which the finished file's trace scan refuses.
  // It is found only once the file is made: with no terminal that was after the audit, and the answer was lost.
  const bib =
    '@article{bob2020, author = {Bob, Bo}, title = {Notes kept in /home/bob/tide_notes/x.txt}, journal = {K}, year = {2020}, doi = {10.0000/export-fixture-bob2020}}\n';
  const root = await compiledPaper({
    bib,
    sections: [{ slug: 'intro', title: 'Introduction', draft: 'Barrages change estuaries [@bob2020].\n', sources: ['bob2020'] }],
  });
  const r = runCli(['done', '--raw', '--no-score', '--format', 'md'], root);
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stdout, /absolute local path: \/home\/bob\/tide_notes/);
  assert.doesNotMatch(r.stdout, /\{"pending":/);
  assert.ok(!existsSync(join(root, '.paper', 'gates', 'export.json')), 'no audit ran and none is kept');
  assert.deepEqual(exportDir(root), []);
  assert.deepEqual(stagingFolders(root), []);
});

test('exportProblem gives the refusal exportDraft would give, as a value, and never touches the export folder or its holding folders', async () => {
  const root = await paper(SYMBOL_DRAFT);
  const inputPath = join(root, '.paper', 'DRAFT.md');
  const dir = join(root, '.paper', 'export');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'DRAFT.md'), 'an earlier export');
  const untouched = (): void => {
    assert.deepEqual(readdirSync(dir), ['DRAFT.md']);
    assert.equal(readFileSync(join(dir, 'DRAFT.md'), 'utf8'), 'an earlier export');
    assert.deepEqual(stagingFolders(root), [], 'no staging or holding folder is left');
  };
  assert.equal(await exportProblem({ inputPath, format: 'md', paperRoot: root }), null, 'an export that would be made has no problem');
  untouched();
  const refused = await exportProblem({ inputPath, format: 'docx', paperRoot: root, pandocPresent: false });
  assert.ok(refused instanceof ExportError && refused.kind === 'missing-tool', String(refused));
  untouched();
  // Something that is not a refusal is not made into one.
  await assert.rejects(exportProblem({ inputPath: join(root, '.paper', 'missing.md'), format: 'md', paperRoot: root }), (err: unknown) => !(err instanceof ExportError));
  untouched();
});

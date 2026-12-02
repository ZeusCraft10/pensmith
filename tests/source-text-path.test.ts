// tests/source-text-path.test.ts — a citekey never names a file outside .paper/sources/.
//
// `pensmith add <pdf>` keeps the PDF's text under .paper/sources/ for the
// quotation check, in a file named after the work's citekey. A citekey can come
// from a .bib file the user was sent, and BibTeX takes almost any text as a key:
// `@article{../../assignment, ...}` imported, then the PDF of that work added,
// wrote the PDF's text over the project's assignment.txt. A key with a slash
// (DBLP's `DBLP:journals/cse/WaltCV11`) made folders under sources/, and its
// colon is not a valid file name on Windows. Each case runs the real CLI on the
// recorded registry answers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { cli } from './lib/export-fixture.js';
import { paperSourceText } from '../bin/lib/paths.js';

const TITLE = 'The NumPy Array: A Structure for Efficient Numerical Computation';
const BYLINE = 'Stefan van der Walt, S. Chris Colbert and Gael Varoquaux';

/** A .bib entry for the NumPy paper under `key`. */
function numpyEntry(key: string): string {
  return `@article{${key},\n  title = {${TITLE}},\n  author = {van der Walt, Stefan and Colbert, S. Chris and Varoquaux, Gael},\n` +
    '  journal = {Computing in Science \\& Engineering},\n  volume = {13},\n  number = {2},\n  pages = {22--30},\n' +
    '  year = {2011},\n  doi = {10.1109/MCSE.2011.37}\n}\n';
}

/** The NumPy paper's first page as a PDF in `dir`. */
async function numpyPdf(dir: string): Promise<string> {
  const doc = await PDFDocument.create();
  doc.setCreationDate(new Date(0));
  doc.setModificationDate(new Date(0));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  const lines = [TITLE, BYLINE, 'doi:10.1109/MCSE.2011.37', 'Abstract In the Python world, NumPy arrays are the standard representation for numerical data.'];
  lines.forEach((ln, i) => page.drawText(ln, { x: 56, y: 740 - 18 * i, size: 11, font }));
  const file = join(dir, 'numpy.pdf');
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  return file;
}

/** Every file under `dir`, as paths relative to it. */
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string, rel: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name), join(rel, e.name));
      else out.push(join(rel, e.name));
    }
  };
  walk(dir, '');
  return out.sort();
}

interface LibraryJson { entries: Array<{ id: string; custom: { local_text?: string } }> }

for (const [what, key] of [
  ['climbs out of the project', '../../assignment'],
  ['climbs out of .paper', '../notes'],
  ['names folders (DBLP)', 'DBLP:journals/cse/WaltCV11'],
  ['holds a backslash', '..\\..\\assignment'],
] as const) {
  test(`a .bib key that ${what} keeps the PDF's text inside .paper/sources/`, async () => {
    const outer = mkdtempSync(join(tmpdir(), 'pensmith-source-path-'));
    const root = join(outer, 'proj');
    mkdirSync(join(root, '.paper'), { recursive: true });
    writeFileSync(join(root, 'assignment.txt'), 'MY ASSIGNMENT: original content\n');
    writeFileSync(join(outer, 'refs.bib'), numpyEntry(key));

    const imported = cli(root, ['add', '../refs.bib', '--yolo']);
    assert.equal(imported.status, 0, imported.out);
    const added = cli(root, ['add', await numpyPdf(outer), '--yolo']);
    assert.equal(added.status, 0, added.out);
    assert.match(added.out, /already in the library/, added.out);

    assert.equal(readFileSync(join(root, 'assignment.txt'), 'utf8'), 'MY ASSIGNMENT: original content\n', 'the assignment is untouched');
    assert.deepEqual(filesUnder(outer).filter((f) => f.endsWith('.txt') && !f.startsWith(`proj${sep}.paper${sep}sources${sep}`)), [`proj${sep}assignment.txt`]);

    const sources = join(root, '.paper', 'sources');
    const lib = JSON.parse(readFileSync(join(root, '.paper', 'LIBRARY.json'), 'utf8')) as LibraryJson;
    const rel = lib.entries.find((e) => e.id === key)?.custom.local_text;
    assert.ok(rel, JSON.stringify(lib.entries));
    const file = resolve(root, '.paper', rel);
    assert.equal(dirname(file), sources, `${rel} is a file directly in .paper/sources/`);
    assert.match(readFileSync(file, 'utf8'), /NumPy arrays are the standard representation/);
    assert.equal(filesUnder(sources).length, 1, filesUnder(sources).join(', '));
  });
}

test('a plain citekey names its own text file; any other key a safe one of its own', () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-source-path-unit-'));
  const sources = join(root, '.paper', 'sources');
  assert.deepEqual(paperSourceText('vaswani2017', root), { rel: 'sources/vaswani2017.txt', abs: join(sources, 'vaswani2017.txt') });
  const seen = new Set<string>();
  for (const key of ['../../x', 'a/b', 'a:b', 'a b', 'a\\b', '..', '.', 'con', 'aux', 'NUL', 'x'.repeat(300), 'é', '滑川2016', 'a-b']) {
    const { rel, abs } = paperSourceText(key, root);
    assert.equal(dirname(abs), sources, key);
    assert.equal(rel, `sources/${abs.slice(sources.length + 1)}`, key);
    assert.match(rel, /^sources\/[A-Za-z0-9_@-]{1,90}\.txt$/, key);
    assert.ok(!seen.has(rel), `${key} shares ${rel} with another key`);
    seen.add(rel);
  }
  // Two keys that spell alike once made safe keep files of their own.
  assert.notEqual(paperSourceText('a:b', root).rel, paperSourceText('a/b', root).rel);
  assert.equal(existsSync(sources), false, 'naming a file writes nothing');
});

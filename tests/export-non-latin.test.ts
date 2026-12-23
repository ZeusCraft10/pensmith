// tests/export-non-latin.test.ts — works with non-Latin names and titles keep
// them in every export.
//
// The exported CITATIONS.bib is written by citation-js, whose BibTeX writer
// defaults to ASCII-only output: it dropped Chinese, Cyrillic and Arabic
// letters and turned Greek into math-mode commands. Pandoc reads that file for
// docx, pdf and latex, so those exports cited "(, 2019)" and listed empty
// titles, and the .bib that goes to the user's reference manager was
// corrupted. Markdown and RIS were unaffected: they render from the parsed
// entries.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { exportDraft } from '../bin/lib/exporter.js';
import { readBibEntries, type CslEntry } from '../bin/lib/export-bib.js';
import { compiledPaper, needsTool, nothingExported, runCli } from './lib/export-fixture.js';

const BIB = [
  '@book{zh2019, author = {张, 伟}, title = {潮汐 Barrages}, publisher = {Press}, year = {2019}, doi = {10.0000/export-fixture-zh2019}}',
  '@article{ru2018, author = {Иванов, Иван}, title = {Приливы и отливы в России}, journal = {Вестник}, year = {2018}, doi = {10.0000/export-fixture-ru2018}}',
  '@article{gr2017, author = {Παπαδόπουλος, Γιώργος}, title = {Παλίρροιες της Ελλάδας}, journal = {J}, year = {2017}, doi = {10.0000/export-fixture-gr2017}}',
  '@article{ar2016, author = {علي, أحمد}, title = {المد والجزر}, journal = {J}, year = {2016}, doi = {10.0000/export-fixture-ar2016}}',
  // Latin letters with diacritics and LaTeX's special characters must survive too.
  '@article{pl2015, author = {Łukasz, Żółć and {World Health Organization}}, title = {Pływy w Łodzi \\& Tides: 100\\% of \\#1 \\_data \\$5}, journal = {A \\& B}, year = {2015}, doi = {10.1000/a_b}, url = {https://example.org/a_b%20c}}',
  // A word whose first capital is not A-Z but which also has A-Z capitals.
  '@article{fr2014, author = {Dupont, Marie}, title = {Les Grandes ÉCOLE et ÖVP}, journal = {Revue}, year = {2014}, doi = {10.0000/export-fixture-fr2014}}',
  '',
].join('\n');

const DRAFT = 'Tides shape coasts [@zh2019; @ru2018; @gr2017; @ar2016; @pl2015; @fr2014].\n';

async function paper(): Promise<string> {
  return compiledPaper({
    title: 'Tides',
    bib: BIB,
    sections: [{ slug: 'intro', title: 'Introduction', draft: DRAFT, sources: ['zh2019', 'ru2018', 'gr2017', 'ar2016', 'pl2015', 'fr2014'] }],
  });
}

function names(e: CslEntry): string {
  return JSON.stringify(e['author'] ?? null);
}

test('the exported CITATIONS.bib keeps non-Latin names and titles and LaTeX special characters', async () => {
  const root = await paper();
  const res = await exportDraft({ inputPath: join(root, '.paper', 'DRAFT.md'), format: 'md', paperRoot: root, pandocPresent: false });
  assert.ok(res.bibPath, 'a bibliography was exported');
  const exportedText = readFileSync(res.bibPath, 'utf8');
  const exported = new Map((await readBibEntries(exportedText)).map((e) => [e.id, e]));
  const source = await readBibEntries(BIB);
  assert.equal(exported.size, source.length, exportedText);
  for (const want of source) {
    const got = exported.get(want.id);
    assert.ok(got, `${want.id} is missing:\n${exportedText}`);
    assert.equal(names(got), names(want), `${want.id}: authors changed:\n${exportedText}`);
    for (const field of ['title', 'container-title', 'publisher', 'DOI', 'URL']) {
      assert.equal(got[field], want[field], `${want.id}: ${field} changed:\n${exportedText}`);
    }
  }
  // The non-Latin text is stored as text, not as LaTeX math or empty braces.
  for (const s of ['张', '潮汐', 'Иванов', 'Приливы', 'России', 'Παπαδόπουλος', 'Παλίρροιες', 'Ελλάδας', 'علي', 'المد والجزر', 'Łukasz', 'Łodzi']) {
    assert.ok(exportedText.includes(s), `${s} is not in the exported .bib:\n${exportedText}`);
  }
  assert.doesNotMatch(exportedText, /\$\\[A-Za-z]+\$/, 'no math-mode letters');
});

test('done --format docx with real Pandoc cites and lists non-Latin works in full', needsTool('pandoc'), async () => {
  const root = await paper();
  const r = runCli(['done', '--yolo', '--raw', '--format', 'docx'], root);
  assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  const plain = spawnSync('pandoc', [join(root, '.paper', 'export', 'DRAFT.docx'), '-t', 'plain', '--wrap=none'], { encoding: 'utf8' });
  assert.equal(plain.status, 0, plain.stderr);
  const text = plain.stdout;
  const cite = /Tides shape coasts \(([^)]*)\)/.exec(text)?.[1] ?? '';
  for (const family of ['张', 'Иванов', 'Παπαδόπουλος', 'علي', 'Łukasz']) {
    assert.ok(cite.includes(family), `the citation does not name ${family}: (${cite})\n${text}`);
  }
  // Capitals inside a title stay capitals in a sentence-case style (APA), in any script.
  for (const title of ['潮汐', 'Приливы и отливы в России', 'Παλίρροιες της Ελλάδας', 'المد والجزر', 'Pływy w Łodzi & Tides: 100% of #1 _data $5', 'Les Grandes ÉCOLE et ÖVP']) {
    assert.ok(text.includes(title), `the reference list does not show ${title}:\n${text}`);
  }
});

// A PDF is typeset by pdflatex, which cannot set a character it has no
// definition for, in the text or inside a formula (≤, −, α, β, any Greek,
// Cyrillic or CJK letter). That is known before the audit, so `done` tries the PDF first and
// refuses, naming the character, rather than failing after the user has
// answered the export question and losing the answer.

const ALPHA = '@article{alpha2019, author = {Alpha, Al}, title = {Barrage Effects}, journal = {K}, year = {2019}, doi = {10.1000/alpha}}\n';
const GR2017 = '@article{gr2017, author = {Παπαδόπουλος, Γιώργος}, title = {Παλίρροιες της Ελλάδας}, journal = {J}, year = {2017}, doi = {10.0000/export-fixture-gr2017}}\n';

async function paperWith(draft: string, bib: string, key: string): Promise<string> {
  return compiledPaper({
    title: 'Tides',
    bib,
    sections: [{ slug: 'intro', title: 'Introduction', draft, sources: [key] }],
  });
}

/** No folder of the export, and no staging folder, is left in the paper's .paper/. */
function leftNothing(root: string): void {
  nothingExported(root);
  assert.deepEqual(readdirSync(join(root, '.paper')).filter((n) => n.startsWith('.export-')), [], 'no staging folder is left');
}

const SYMBOLS = 'Barrages change tides [@alpha2019]. The result held at p ≤ 0.05 for TGF-β and α-synuclein, at −20 °C.\n';

test('done --format pdf names the character pdflatex cannot set, where it stands and what to do, and exports nothing', needsTool('pdflatex'), async () => {
  const root = await paperWith(SYMBOLS, ALPHA, 'alpha2019');
  const r = runCli(['done', '--yolo', '--raw', '--no-score', '--format', 'pdf'], root);
  assert.equal(r.status, 2, `a refusal, not a crash\nstdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stdout, /≤/);
  assert.match(r.stdout, /U\+2264/);
  assert.match(r.stdout, /section "Introduction" of \.paper\/DRAFT\.md, line 5\b/, 'where it stands');
  assert.match(r.stdout, /--format docx/);
  assert.match(r.stdout, /\$\\le\$/, 'a symbol with a math form says it');
  assert.match(r.stdout, /other characters may follow/, 'pdflatex stops at the first one, so more may follow');
  assert.doesNotMatch(r.stdout, /Pandoc failed \(exit/);
  assert.doesNotMatch(r.stdout + r.stderr, /LaTeX Error/, 'no raw LaTeX log');
  leftNothing(root);
});

test('done --format pdf with no terminal refuses before the audit: nothing is kept to answer, so no answer is lost', needsTool('pdflatex'), async () => {
  const root = await paperWith(SYMBOLS, ALPHA, 'alpha2019');
  const r = runCli(['done', '--no-score', '--format', 'pdf'], root);
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stdout, /U\+2264/);
  assert.doesNotMatch(r.stdout, /\{"pending":/, 'no decision is put to the user');
  assert.ok(!existsSync(join(root, '.paper', 'gates', 'export.json')), 'no audit ran and none waits for an answer');
  leftNothing(root);
});

test('done --format pdf refuses a symbol typed inside a formula too, naming it and its command', needsTool('pdflatex'), async () => {
  const root = await paperWith('Barrages change tides [@alpha2019]. The result held at $p ≤ 0.05$ in every trial.\n', ALPHA, 'alpha2019');
  const r = runCli(['done', '--yolo', '--raw', '--no-score', '--format', 'pdf'], root);
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stdout, /≤ \(U\+2264\)/);
  assert.match(r.stdout, /section "Introduction" of \.paper\/DRAFT\.md, line 5\b/);
  assert.match(r.stdout, /\\le inside a formula/);
  assert.doesNotMatch(r.stdout, /outside (TeX )?math/i);
  leftNothing(root);
});

test('done --format pdf names a Cyrillic letter in the text', needsTool('pdflatex'), async () => {
  const root = await paperWith('Barrages change tides [@alpha2019]. The Russian term for machine learning (машинное обучение) entered common use much later.\n', ALPHA, 'alpha2019');
  const r = runCli(['done', '--yolo', '--raw', '--no-score', '--format', 'pdf'], root);
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stdout, /м/);
  assert.match(r.stdout, /U\+043C/);
  assert.match(r.stdout, /section "Introduction"/);
  assert.doesNotMatch(r.stdout, /\$\\/, 'a Cyrillic letter has no math form to suggest');
  leftNothing(root);
});

test('done --format pdf says a character of a cited work is in its entry, and does not offer math', needsTool('pdflatex'), async () => {
  const root = await paperWith('Tides in Greece were measured [@gr2017].\n', GR2017, 'gr2017');
  const r = runCli(['done', '--yolo', '--raw', '--no-score', '--format', 'pdf'], root);
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stdout, /Π/);
  assert.match(r.stdout, /U\+03A0/);
  assert.match(r.stdout, /\[@gr2017\]/, 'the entry that holds it');
  assert.doesNotMatch(r.stdout, /section "Introduction"/, 'it is not in the text');
  assert.match(r.stdout, /--format docx/);
  assert.match(r.stdout, /--format latex/);
  assert.doesNotMatch(r.stdout, /math/i, 'a registered title cannot be changed, so no remedy rewrites it');
  leftNothing(root);
});

test('done --format pdf names the minus sign in the text (U+2212) before the audit', needsTool('pdflatex'), async () => {
  const root = await paperWith('Samples were stored at −20 °C until use [@alpha2019].\n', ALPHA, 'alpha2019');
  const r = runCli(['done', '--no-score', '--format', 'pdf'], root);
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stdout, /−/);
  assert.match(r.stdout, /U\+2212/);
  assert.ok(!existsSync(join(root, '.paper', 'gates', 'export.json')), 'no audit ran');
  leftNothing(root);
});

// tests/export-bibliography.test.ts — the exported CITATIONS.bib and .ris list
// exactly the works the exported paper cites.
//
// research writes .paper/CITATIONS.ris with every candidate it found: uncited,
// pruned, retracted and never checked by the verifier. The exporter used to
// copy that file into the deliverable, so the user's reference manager got
// works the paper never cites, fabricated records included, while works added
// later with `add` were missing. The exported .bib also carried pensmith's own
// fields (the verification timestamp, the RETRACTED note) and free-text notes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli, compiledPaper, needsTool, runCli } from './lib/export-fixture.js';
import { toBibtex, toRis } from '../bin/lib/export-bib.js';

// Two cited works, one uncited candidate, one fabricated candidate.
const BIB = [
  '@article{zeta2020,',
  '  author = {Zeta, Zed},',
  '  title = {Tidal Sediment Transport},',
  '  journal = {Estuarine Science},',
  '  year = {2020},',
  '  doi = {10.1000/zeta.2020},',
  '  note = {RETRACTED},',
  '  last_verified = {2026-11-25T00:00:00Z},',
  '  abstract = {Long abstract text.}',
  '}',
  '@book{alpha2019,',
  '  author = {Alpha, Al},',
  '  title = {Barrage Effects on Estuaries},',
  '  publisher = {Coastal Press},',
  '  year = {2019},',
  '  isbn = {978-0-306-40615-7},',
  '  note = {Found via the search step}',
  '}',
  '@article{uncited2018,',
  '  author = {Never, Cited},',
  '  title = {An Uncited Candidate},',
  '  journal = {J},',
  '  year = {2018},',
  '  doi = {10.1000/uncited}',
  '}',
  '',
].join('\n');

const RESEARCH_RIS = [
  'TY  - JOUR', 'ID  - fabricated2024', 'TI  - A Paper That Does Not Exist', 'DO  - 10.9999/fake', 'ER  - ',
  'TY  - JOUR', 'ID  - uncited2018', 'TI  - An Uncited Candidate', 'ER  - ',
  '',
].join('\n');

function keysInBib(bib: string): string[] {
  return [...bib.matchAll(/^@\w+\{([^,]+),/gm)].map((m) => m[1]!).sort();
}

function keysInRis(ris: string): string[] {
  return [...ris.matchAll(/^ID {2}- (.+)$/gm)].map((m) => m[1]!.trim()).sort();
}

test('done: the exported .bib and .ris hold exactly the cited works, with no pensmith fields', async () => {
  const root = await compiledPaper({
    bib: BIB,
    ris: RESEARCH_RIS,
    // zeta2020 is recorded as retracted, so each section citing it acknowledges it.
    sections: [
      { slug: 'intro', title: 'Introduction', draft: 'Barrages trap sediment [@zeta2020, p. 5].\n', sources: ['zeta2020'], acknowledge: ['zeta2020'] },
      { slug: 'effects', title: 'Effects', draft: 'Beds change [see @alpha2019; @zeta2020].\n', sources: ['alpha2019', 'zeta2020'], acknowledge: ['zeta2020'] },
    ],
  });
  const r = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
  assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);

  const bib = readFileSync(join(root, '.paper', 'export', 'CITATIONS.bib'), 'utf8');
  const ris = readFileSync(join(root, '.paper', 'export', 'CITATIONS.ris'), 'utf8');
  assert.deepEqual(keysInBib(bib), ['alpha2019', 'zeta2020'], bib);
  assert.deepEqual(keysInRis(ris), keysInBib(bib), `the RIS and BibTeX key sets must match:\n${ris}`);
  for (const [name, text] of [['CITATIONS.bib', bib], ['CITATIONS.ris', ris]] as const) {
    assert.doesNotMatch(text, /fabricated2024|uncited2018|10\.9999\/fake/, `${name} must not carry uncited candidates`);
    assert.doesNotMatch(text, /RETRACTED|last_verified|Found via the search step|Long abstract/i, `${name} must not carry pensmith or free-text fields`);
  }
  // The identifiers a reader needs survive.
  assert.match(bib, /10\.1000\/zeta\.2020/);
  assert.match(bib, /978-0-306-40615-7/);
  assert.match(ris, /^DO {2}- 10\.1000\/zeta\.2020$/m);
});

test('done: a source added after research (only in CITATIONS.bib) is in the exported .ris too', async () => {
  // `add` rewrites CITATIONS.bib but not the research-time .ris.
  const root = await compiledPaper({
    bib: BIB,
    ris: RESEARCH_RIS,
    sections: [{ slug: 'intro', title: 'Introduction', draft: 'A book on barrages [@alpha2019].\n', sources: ['alpha2019'] }],
  });
  const r = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
  assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  const ris = readFileSync(join(root, '.paper', 'export', 'CITATIONS.ris'), 'utf8');
  assert.deepEqual(keysInRis(ris), ['alpha2019']);
});

test('done: a citation with no bibliography entry refuses the export (exit 2)', async () => {
  const root = await compiledPaper({
    bib: BIB,
    sections: [{ slug: 'intro', title: 'Introduction', draft: 'A claim [@ghost2022].\n', sources: [] }],
  });
  const r = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stdout + r.stderr, /ghost2022/);
});

// Works with no publisher (a dataset, a web page, an article whose record has
// none) whose URLs hold the characters LaTeX treats as commands: `_` `%` `&`
// `#` `~`. Percent-encoding, query strings and fragments are common in URLs.
// Each carries an ISBN (recorded in the Open Library cassettes) so done can
// check it; a DOI would be listed in place of the URL.
const MISC_URL = 'https://ex.org/a_b%20c?x=1&y=2#f';
const ARTICLE_URL = 'https://ex.org/~p/q_r%20s?x=1&y=2#g';
const URL_BIB = [
  `@misc{gauge2021, author = {Doe, Jane}, title = {Tide gauge dataset}, year = {2021}, isbn = {9780000000019}, url = {${MISC_URL}}}`,
  `@article{tides2020, author = {Roe, Rick}, title = {Tides}, journal = {Coastal Letters}, year = {2020}, isbn = {9780000000026}, url = {${ARTICLE_URL}}}`,
  '',
].join('\n');

async function urlPaper(style = 'apa'): Promise<string> {
  return compiledPaper({
    title: 'Tides',
    bib: URL_BIB,
    configToml: `[project]\ncitation_style = "${style}"\n`,
    sections: [
      { slug: 'intro', title: 'Introduction', draft: 'Gauges record tides [@gauge2021; @tides2020].\n', sources: ['gauge2021', 'tides2020'] },
    ],
  });
}

async function exportedUrlBib(): Promise<string> {
  const root = await urlPaper();
  const r = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
  assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  return readFileSync(join(root, '.paper', 'export', 'CITATIONS.bib'), 'utf8');
}

test('done: the exported .bib writes no LaTeX special character unescaped outside url and doi', async () => {
  const bib = await exportedUrlBib();
  const fields = [...bib.matchAll(/^\s*([a-z]+) = \{(.*)\},?$/gm)].map((m) => ({ name: m[1]!, value: m[2]! }));
  assert.ok(fields.length > 0, bib);
  for (const { name, value } of fields) {
    if (name === 'url' || name === 'doi') continue;
    assert.doesNotMatch(value, /(?<!\\)[_%&#~^$]/, `${name} = {${value}} would break BibTeX/LaTeX and Pandoc:\n${bib}`);
  }
  // The URL itself is kept exactly, once per work.
  for (const url of [MISC_URL, ARTICLE_URL]) {
    assert.equal(bib.split(url).length - 1, 1, `${url} must appear once:\n${bib}`);
    assert.ok(bib.includes(`url = {${url}}`), `url = {${url}} is missing:\n${bib}`);
  }
});

test('done: the exported .bib typesets with BibTeX', needsTool('pdflatex'), async () => {
  const bib = await exportedUrlBib();
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-bibtex-'));
  writeFileSync(join(dir, 'CITATIONS.bib'), bib);
  writeFileSync(
    join(dir, 'main.tex'),
    '\\documentclass{article}\n\\usepackage[T1]{fontenc}\n\\begin{document}\n\\nocite{*}\n\\bibliographystyle{plain}\n\\bibliography{CITATIONS}\n\\end{document}\n',
  );
  const run = (cmd: string, args: string[]): void => {
    const r = spawnSync(cmd, args, { cwd: dir, encoding: 'utf8', timeout: 120_000 });
    assert.equal(r.status, 0, `${cmd} ${args.join(' ')} failed:\n${r.stdout}\n${r.stderr}\n${bib}`);
  };
  run('pdflatex', ['-halt-on-error', '-interaction=nonstopmode', 'main.tex']);
  run('bibtex', ['main']);
  run('pdflatex', ['-halt-on-error', '-interaction=nonstopmode', 'main.tex']);
  const bbl = readFileSync(join(dir, 'main.bbl'), 'utf8');
  assert.match(bbl, /Tide gauge dataset/);
  assert.match(bbl, /Coastal Letters/);
});

for (const style of ['apa', 'mla']) {
  for (const format of ['docx', 'latex'] as const) {
    test(`done --format ${format} (${style}) with real Pandoc lists each work's URL once and in full`, needsTool('pandoc'), async () => {
      const root = await urlPaper(style);
      const r = runCli(['done', '--yolo', '--raw', '--format', format], root);
      assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
      const file = join(root, '.paper', 'export', format === 'docx' ? 'DRAFT.docx' : 'DRAFT.tex');
      const copy = join(mkdtempSync(join(tmpdir(), 'pensmith-read-')), format === 'docx' ? 'in.docx' : 'in.tex');
      copyFileSync(file, copy);
      const plain = spawnSync('pandoc', [copy, '-f', format, '-t', 'plain', '--wrap=none'], { encoding: 'utf8' });
      assert.equal(plain.status, 0, plain.stderr);
      const text = plain.stdout;
      for (const url of [MISC_URL, ARTICLE_URL]) {
        assert.equal(text.split(url).length - 1, 1, `${url} must be listed once and in full:\n${text}`);
      }
      // No cut-off copy of either URL (Pandoc reads an unescaped % as a comment).
      assert.doesNotMatch(text, /https:\/\/ex\.org\/a_b(?!%20c\?x=1&y=2#f)/, text);
      assert.doesNotMatch(text, /https:\/\/ex\.org\/~p\/q_r(?!%20s\?x=1&y=2#g)/, text);
    });
  }
}

// Keys as reference managers write them: Paperpile's hyphen, DBLP's colon and
// slashes, a dotted key and a plus. Pandoc cites each as written, so the
// export's bibliography must list each work under the same key: a renamed
// entry leaves the paper citing a work its own bibliography does not hold.
const MANAGER_KEYS = ['Zeta2020-ab', 'DBLP:journals/es/Alpha19', 'doe.2020', 'gauge+2021'];
const MANAGER_KEYS_BIB = [
  '@article{Zeta2020-ab, author = {Zeta, Zed}, title = {Tidal Sediment Transport}, journal = {Estuarine Science}, year = {2020}, doi = {10.1000/zeta}}',
  '@article{DBLP:journals/es/Alpha19, author = {Alpha, Al}, title = {Barrage Effects}, journal = {Coastal Engineering}, year = {2019}, doi = {10.1000/alpha}}',
  '@article{doe.2020, author = {Doe, Jane}, title = {Real}, journal = {Letters}, year = {2020}, doi = {10.1000/real}}',
  '@misc{gauge+2021, author = {Doe, Jane}, title = {Tide gauge dataset}, year = {2021}, isbn = {9780000000019}}',
  '',
].join('\n');

function managerKeysPaper(): Promise<string> {
  return compiledPaper({
    title: 'Keys',
    bib: MANAGER_KEYS_BIB,
    sections: [{
      slug: 'intro',
      title: 'Introduction',
      draft: 'Sediment moves with the tide [@Zeta2020-ab, p. 4]. Barrages slow it [@DBLP:journals/es/Alpha19; @doe.2020], as gauges show [@gauge+2021].\n',
      sources: MANAGER_KEYS,
    }],
  });
}

test('done --format md: the exported .bib and .ris list each work under the key the paper cites it by', async () => {
  const root = await managerKeysPaper();
  const r = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
  assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  const bib = readFileSync(join(root, '.paper', 'export', 'CITATIONS.bib'), 'utf8');
  const ris = readFileSync(join(root, '.paper', 'export', 'CITATIONS.ris'), 'utf8');
  assert.deepEqual(keysInBib(bib), [...MANAGER_KEYS].sort(), bib);
  assert.deepEqual(keysInRis(ris), [...MANAGER_KEYS].sort(), ris);
  // Each record keeps its own fields under its own key: the DOI of a record type citation-js leaves it out of.
  const zeta = ris.split(/^ER {2}- ?$/m).find((rec) => /^ID {2}- Zeta2020-ab$/m.test(rec)) ?? '';
  assert.match(zeta, /^DO {2}- 10\.1000\/zeta$/m, ris);
});

test('done --format docx with real Pandoc: a paper citing a hyphen, a colon, a dot and a plus key exports with every work listed', needsTool('pandoc'), async () => {
  const root = await managerKeysPaper();
  const r = runCli(['done', '--yolo', '--raw', '--format', 'docx'], root);
  assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  const bib = readFileSync(join(root, '.paper', 'export', 'CITATIONS.bib'), 'utf8');
  assert.deepEqual(keysInBib(bib), [...MANAGER_KEYS].sort(), bib);
  const copy = join(mkdtempSync(join(tmpdir(), 'pensmith-read-')), 'in.docx');
  copyFileSync(join(root, '.paper', 'export', 'DRAFT.docx'), copy);
  const plain = spawnSync('pandoc', [copy, '-f', 'docx', '-t', 'plain', '--wrap=none'], { encoding: 'utf8' });
  assert.equal(plain.status, 0, plain.stderr);
  // No citation is printed as its key, and the reference list holds all four works.
  assert.doesNotMatch(plain.stdout, /@|Zeta2020-ab|DBLP|doe\.2020|gauge\+2021/, plain.stdout);
  for (const title of ['Tidal Sediment Transport', 'Barrage Effects', 'Real', 'Tide gauge dataset']) {
    assert.match(plain.stdout, new RegExp(`\\(20\\d\\d\\)\\. ${title}`), `${title} is missing from the reference list:\n${plain.stdout}`);
  }
});

test('toBibtex and toRis: an entry keeps its key, and the identifier fields kept for that key, whatever characters the key holds', () => {
  const keys = ['devlin-etal-2019-bert', 'Maldacena:1997re', 'DBLP:journals/nature/LeCunBH15', '2016ApJ...826...56R', 'lecun.2015', 'smith+jones2020', 'lecun_deep_2015', 'müller2019'];
  const entries = keys.map((id) => ({
    id, type: 'article-journal', title: 'Deep learning', author: [{ family: 'LeCun', given: 'Yann' }], issued: { 'date-parts': [[2015]] }, DOI: `10.1000/${keys.indexOf(id)}`,
  }));
  const bib = toBibtex(entries, new Map(keys.map((k) => [k, { eprint: `eprint-of-${keys.indexOf(k)}` }])));
  assert.deepEqual([...bib.matchAll(/^@\w+\{([^,]+),/gm)].map((m) => m[1]), keys, bib);
  const blocks = bib.split(/^(?=@)/m);
  keys.forEach((k, i) => assert.ok(blocks[i]!.includes(`eprint = {eprint-of-${i}}`) && blocks[i]!.includes(`doi = {10.1000/${i}}`), `${k} lost its own fields:\n${blocks[i]}`));
  const ris = toRis(entries);
  assert.deepEqual(keysInRis(ris).sort(), [...keys].sort(), ris);
});

// A work that `pensmith add` took from Crossref is exported as the library
// stored it: its journal name and title as text (not "&amp;", which a reference
// list printed as "&Amp;"), and in RIS, which has no markup, without the
// italics a title carries. The records are recordings of the real Crossref
// (crossref/html-entities-journals.json, html-entities-title.json,
// markup-subtitle-planck.json).

/** The CITATIONS.bib that `pensmith add <doi>` writes in a new paper, and the key it files the work under. */
function addedWork(doi: string): { bib: string; key: string } {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-added-work-'));
  mkdirSync(join(root, '.paper'));
  const added = cli(root, ['add', doi]);
  assert.equal(added.status, 0, added.out);
  const bib = readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8');
  return { bib, key: /^@\w+\{([^,]+),/m.exec(bib)![1]! };
}

test('done: the exported .ris of works added from Crossref holds their journals and titles as text, with no markup', async () => {
  const works = ['10.1016/j.socscimed.2005.03.019', '10.3386/w7484', '10.1051/0004-6361/201833910'].map(addedWork);
  const keys = works.map((w) => w.key);
  const root = await compiledPaper({
    bib: works.map((w) => w.bib).join('\n'),
    sections: [{ slug: 'intro', title: 'Introduction', draft: `Each of these works bears on the question [@${keys.join('; @')}].\n`, sources: keys }],
  });
  const r = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
  assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  const ris = readFileSync(join(root, '.paper', 'export', 'CITATIONS.ris'), 'utf8');
  assert.deepEqual(keysInRis(ris), [...keys].sort(), ris);
  assert.doesNotMatch(ris, /&amp;|&Amp;|<\/?i>/, ris);
  assert.match(ris, /^T2 {2}- Social Science & Medicine$/m, ris);
  assert.match(ris, /^TI {2}- Endogenous R&D Spillovers and Industrial Research Productivity$/m, ris);
  assert.match(ris, /^T2 {2}- Astronomy & Astrophysics$/m, ris);
  assert.match(ris, /^TI {2}- Planck 2018 results: VI\. Cosmological parameters$/m, ris);
  // The exported BibTeX keeps the title's italics, as the library writes them.
  const bib = readFileSync(join(root, '.paper', 'export', 'CITATIONS.bib'), 'utf8');
  assert.match(bib, /\\textit\{\{?Planck\}?\} 2018 results: VI\. \{?Cosmological\}? parameters/, bib);
  assert.doesNotMatch(bib, /&amp;|&Amp;/, bib);
});

test('done --format docx with real Pandoc: a journal Crossref names "Computers &amp; Education" is listed as "Computers & Education"', needsTool('pandoc'), async () => {
  const work = addedWork('10.1016/j.compedu.2019.103778');
  const root = await compiledPaper({
    bib: work.bib,
    sections: [{ slug: 'intro', title: 'Introduction', draft: `Immersive virtual reality has been reviewed for higher education [@${work.key}].\n`, sources: [work.key] }],
  });
  const r = runCli(['done', '--yolo', '--raw', '--format', 'docx'], root);
  assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  const copy = join(mkdtempSync(join(tmpdir(), 'pensmith-read-')), 'in.docx');
  copyFileSync(join(root, '.paper', 'export', 'DRAFT.docx'), copy);
  const plain = spawnSync('pandoc', [copy, '-f', 'docx', '-t', 'plain', '--wrap=none'], { encoding: 'utf8' });
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /Computers & Education/, plain.stdout);
  assert.doesNotMatch(plain.stdout, /&Amp;|&amp;/i, plain.stdout);
});

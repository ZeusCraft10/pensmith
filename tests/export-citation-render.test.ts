// tests/export-citation-render.test.ts — Markdown and offline LaTeX exports
// render citations the way the chosen style says.
//
// The offline renderer used to format each work on its own, so in IEEE (the
// computer-science default), Vancouver and AMA every citation read [1] while
// the reference list numbered works by citekey; `[@key, p. 5]` came out as
// `[@key,]`, prefixes were dropped and Chicago notes were inlined. Every
// `--format md` export took that path. These cases export real manuscripts
// and read the result.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { exportDraft, ExportError } from '../bin/lib/exporter.js';
import { compiledPaper, needsTool, nothingExported, pathWithoutPandoc, refusedDone, runCli } from './lib/export-fixture.js';
import { writtenSection } from './lib/verify-cli.js';

// zeta2020 sorts after alpha2019 by key and by author, but the text cites it first.
const BIB = [
  '@article{zeta2020, author = {Zeta, Zed}, title = {Tidal Sediment Transport}, journal = {Estuarine Science}, year = {2020}, doi = {10.1000/zeta}}',
  '@article{alpha2019, author = {Alpha, Al}, title = {Barrage Effects on Estuaries}, journal = {Coastal Engineering}, year = {2019}, doi = {10.1000/alpha}}',
  '',
].join('\n');

const MANUSCRIPT = [
  '# Tidal Barrages',
  '',
  '## Introduction',
  '',
  'Barrages trap sediment [@zeta2020, p. 5]. Estuary beds change [see @alpha2019; @zeta2020].',
  '',
  'As @alpha2019 notes, the effect is slow [-@zeta2020]. Write to me@example.com.',
  '',
].join('\n');

async function exportMd(style: string, format: 'md' | 'latex' = 'md'): Promise<string> {
  const root = await compiledPaper({ bib: BIB, compiled: MANUSCRIPT, sections: [{ slug: 'intro', title: 'Introduction', draft: 'x\n' }] });
  const res = await exportDraft({ inputPath: join(root, '.paper', 'DRAFT.md'), format, paperRoot: root, pandocPresent: false, style });
  return readFileSync(res.outputPath, 'utf8');
}

function referencesOf(md: string): string {
  const i = md.search(/^## (References|Bibliography|Works Cited)$/m);
  assert.ok(i >= 0, `no reference list:\n${md}`);
  return md.slice(i);
}

test('IEEE: works are numbered by first appearance and the list follows that order', async () => {
  const md = await exportMd('ieee');
  assert.match(md, /trap sediment \[1, p\. 5\]\./, md);
  assert.match(md, /beds change \[1\], see \[2\]\./, md);
  assert.match(md, /As \[2\] notes, the effect is slow \[1\]\./, md);
  const refs = referencesOf(md);
  assert.ok(refs.indexOf('[1] Z. Zeta') >= 0 && refs.indexOf('[2] A. Alpha') > refs.indexOf('[1] Z. Zeta'), refs);
  assert.doesNotMatch(md, /\[@|@zeta|@alpha/, 'no raw citation survives');
  assert.match(md, /me@example\.com/, 'an email address is not a citation');
});

test('Vancouver and AMA number by first appearance too', async () => {
  const van = await exportMd('vancouver');
  assert.match(van, /trap sediment \(1\)/, van);
  assert.match(referencesOf(van), /^1\.\s+Zeta Z\./m);
  assert.match(referencesOf(van), /^2\.\s+Alpha A\./m);
  const ama = await exportMd('ama');
  assert.match(ama, /trap sediment<sup>1\(p5\)<\/sup>/, ama);
});

test('APA: locator, prefix, narrative and suppress-author forms, references by author, italics kept', async () => {
  const md = await exportMd('apa');
  assert.match(md, /trap sediment \(Zeta, 2020, p\. 5\)\./, md);
  assert.match(md, /\(see Alpha, 2019; Zeta, 2020\)/, md);
  assert.match(md, /As Alpha \(2019\) notes, the effect is slow \(2020\)\./, md);
  const refs = referencesOf(md);
  assert.ok(refs.indexOf('Alpha, A.') < refs.indexOf('Zeta, Z.'), refs);
  assert.match(refs, /\*Estuarine Science\*/, 'journal titles are italic');
  assert.doesNotMatch(md, /\[@/);
});

test('Chicago notes: citations become footnotes and the list is a Bibliography', async () => {
  const md = await exportMd('chicago-notes-bib');
  assert.match(md, /trap sediment\.\[\^1\]/, `the note follows the punctuation:\n${md}`);
  assert.match(md, /^\[\^1\]: Zed Zeta, “Tidal Sediment Transport,” \*Estuarine Science\*, 2020, 5/m, md);
  assert.match(md, /^\[\^2\]: See Al Alpha/m, 'a note starts with a capital');
  assert.match(md, /^## Bibliography$/m);
  assert.doesNotMatch(md, /\[@/);
});

test('Chicago notes: citation notes never take a label the author\'s own footnotes use', async () => {
  const manuscript = '# T\n\n## Intro\n\nA claim.[^1] Another [@zeta2020].\n\nA third [@alpha2019].[^2]\n\n[^1]: My own aside.\n\n[^2]: A second aside.\n';
  const root = await compiledPaper({ bib: BIB, compiled: manuscript, sections: [{ slug: 'intro', title: 'Intro', draft: 'x\n' }] });
  const res = await exportDraft({ inputPath: join(root, '.paper', 'DRAFT.md'), format: 'md', paperRoot: root, pandocPresent: false, style: 'chicago-notes-bib' });
  const md = readFileSync(res.outputPath, 'utf8');
  const defined = [...md.matchAll(/^\[\^([^\]]+)\]:/gm)].map((m) => m[1]!);
  assert.equal(new Set(defined).size, defined.length, `a footnote label is defined twice:\n${md}`);
  const used = [...md.matchAll(/\[\^([^\]]+)\](?!:)/g)].map((m) => m[1]!);
  assert.equal(new Set(used).size, used.length, `a footnote label is used twice:\n${md}`);
  for (const label of used) assert.ok(defined.includes(label), `[^${label}] has no note:\n${md}`);
  assert.equal(defined.length, 4, md);
  assert.match(md, /^\[\^1\]: My own aside\.$/m, 'the author\'s note keeps its label and text');
  assert.match(md, /^\[\^2\]: A second aside\.$/m);
  const zeta = /Another\.\[\^([^\]]+)\]/.exec(md)?.[1];
  assert.ok(zeta && zeta !== '1' && zeta !== '2', md);
  assert.match(md, new RegExp(`^\\[\\^${zeta}\\]: Zed Zeta`, 'm'), md);
});

test('MLA: the list is Works Cited', async () => {
  const md = await exportMd('mla');
  assert.match(md, /^## Works Cited$/m, md);
  assert.match(md, /\(Zeta 5\)/, md);
});

test('offline LaTeX: numbered citations, a reference section, footnotes for notes, and it compiles', async (t) => {
  const tex = await exportMd('ieee', 'latex');
  assert.match(tex, /\\title\{Tidal Barrages\}/);
  assert.match(tex, /\\section\{Introduction\}/);
  assert.match(tex, /\[1, p\. 5\]/);
  assert.match(tex, /\\section\{References\}/);
  assert.match(tex, /\[2\] A\. Alpha, “Barrage Effects on Estuaries,” \\emph\{Coastal Engineering\}/, tex);
  const notes = await exportMd('chicago-notes-bib', 'latex');
  assert.match(notes, /\\footnote\{Zed Zeta/, notes);

  const pdflatex = needsTool('pdflatex');
  if (pdflatex.skip) {
    t.diagnostic(pdflatex.skip);
    return;
  }
  for (const [name, body] of [['ieee.tex', tex], ['notes.tex', notes]] as const) {
    const dir = mkdtempSync(join(tmpdir(), 'pensmith-offline-tex-'));
    writeFileSync(join(dir, name), body);
    const c = spawnSync('pdflatex', ['-interaction=nonstopmode', '-halt-on-error', name], { cwd: dir, encoding: 'utf8', timeout: 120_000 });
    assert.equal(c.status, 0, `${name} does not compile:\n${c.stdout.slice(-2000)}`);
  }
});

// A second key inside one citation's brackets. Pandoc reads a citation within
// the citation there; the verifier's grammar read the first one's suffix. So
// the work was checked from Pandoc's reading and the section verified and
// compiled, and then a docx export failed for want of the work's entry while
// a Markdown export printed the raw `@key`. Verify must read such a bracket
// the way the export will, or refuse it.
// Both works as the recorded registry answers give them, so each checks out.
const CHECKED_BIB = [
  '@article{zeta2020, author = {Zeta, Zed}, title = {Tidal Sediment Transport}, journal = {Estuarine Science}, year = {2020}, doi = {10.1000/zeta}}',
  '@article{alpha2019, author = {Alpha, Al}, title = {Barrage Effects}, journal = {Coastal Engineering}, year = {2019}, doi = {10.1000/alpha}}',
  '',
].join('\n');
const INNER = '[@zeta2020, @alpha2019]';
const INNER_DRAFT = `# Introduction\n\nBarrages trap sediment ${INNER}.\n`;
const BOTH_CITED = '# Introduction\n\nBarrages trap sediment [@zeta2020; @alpha2019].\n';
const INNER_ROW = /\[@zeta2020, @alpha2019\]\S* is UNPARSEABLE — a second key, @alpha2019,[^\n]*\[@a; @b\]/;

/** A one-section paper, verified and compiled, that cites both works; `draft` is its section's text. */
const paperCitingBoth = (draft: string): Promise<string> =>
  compiledPaper({ title: 'Tidal Barrages', bib: CHECKED_BIB, sections: [{ slug: 'intro', title: 'Introduction', draft, sources: ['zeta2020', 'alpha2019'] }] });

for (const [label, env] of [['with Pandoc', {}], ['without Pandoc', { PATH: pathWithoutPandoc() }]] as const) {
  test(`verify ${label}: a second key inside a citation's brackets fails the section (exit 2), and the row says how to write the two`, label === 'with Pandoc' ? needsTool('pandoc') : {}, () => {
    // Both works are assigned to the section; the draft then holds the bracket.
    const { root, section } = writtenSection(BOTH_CITED, CHECKED_BIB);
    writeFileSync(join(section, 'DRAFT.md'), INNER_DRAFT);
    const r = runCli(['verify', '1'], root, env);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    const record = JSON.parse(readFileSync(join(section, 'VERIFICATION.json'), 'utf8')) as { status: string; citations: Array<{ citekey: string; verdict: string; reason: string }> };
    assert.equal(record.status, 'failed');
    const row = record.citations.find((c) => c.verdict === 'UNPARSEABLE');
    assert.equal(row?.citekey, INNER, JSON.stringify(record.citations, null, 1));
    assert.match(row.reason, /@alpha2019/, 'the reason names the key inside');
    assert.match(row.reason, /\[@a; @b\]/, 'and how to cite two works in one bracket');
  });
}

test("compile: a verified section edited to hold a second key inside a citation's brackets is refused by the re-check (exit 2)", needsTool('pandoc'), async () => {
  const root = await paperCitingBoth(BOTH_CITED);
  writeFileSync(join(root, '.paper', 'sections', '01-intro', 'DRAFT.md'), INNER_DRAFT);
  const r = runCli(['compile', '--yolo'], root);
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 2, out);
  assert.match(out, INNER_ROW);
  assert.match(out, /No DRAFT\.md written/);
});

for (const format of ['md', 'docx'] as const) {
  test(`done --format ${format}: a compiled draft with a second key inside a citation's brackets is refused for that, and nothing is exported`, needsTool('pandoc'), async () => {
    const root = await paperCitingBoth(INNER_DRAFT);
    const out = refusedDone(root, format);
    assert.match(out, INNER_ROW, 'the refusal is the verifier\'s row, not a citation Pandoc could not resolve');
    assert.doesNotMatch(out, /no bibliography entry/);
    nothingExported(root);
  });
}

test("export: the exporter itself refuses a manuscript with a second key inside a citation's brackets, in a prefix too", async () => {
  for (const cluster of [INNER, '[see @alpha2019 and @zeta2020, p. 3]', '[@zeta2020; cf. @alpha2019 and @zeta2020]']) {
    const root = await compiledPaper({ bib: BIB, compiled: `# Tidal Barrages\n\nBarrages trap sediment ${cluster}.\n`, sections: [{ slug: 'intro', title: 'Introduction', draft: 'x\n' }] });
    await assert.rejects(
      exportDraft({ inputPath: join(root, '.paper', 'DRAFT.md'), format: 'md', paperRoot: root, pandocPresent: false, style: 'apa' }),
      (err: unknown) => {
        assert.ok(err instanceof ExportError, String(err));
        assert.equal(err.kind, 'invalid-input', cluster);
        assert.deepEqual(err.details, [cluster]);
        assert.match(err.message, /\[@a; @b\]/);
        return true;
      },
    );
    nothingExported(root, cluster);
  }
});

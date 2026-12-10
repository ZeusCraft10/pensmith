// tests/metadata-block.test.ts — a YAML metadata block in a draft never
// reaches an export.
//
// Pandoc reads a `---` … `---` block anywhere in its markdown as document
// metadata, inside a block quote, a list item, a note or a div too. Citeproc
// lets `references:` there replace or add to the --bibliography file, and
// `nocite`, `suppress-bibliography` or `link-citations` change the reference
// list. Pass 1, compile and done checked only CITATIONS.bib, so a draft that
// cited a real work and redefined it in such a block verified OK and exported
// a made-up reference. A paragraph between two `---` lines was dropped from
// the export as metadata.
//
// Now the verifier finds such a block wherever Pandoc would read one and
// blocks the section (verify, compile's re-check, done's re-check), and the
// export reads markdown with Pandoc's yaml_metadata_block extension off, so no
// block it missed can set metadata either. The tests that run the real Pandoc
// run in the export CI lane (PENSMITH_REQUIRE_EXPORT_TOOLS=1).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { findMetadataBlocks } from '../bin/lib/metadata-block.js';
import { findRefsContainers } from '../bin/lib/refs-container.js';
import { readWithPandoc } from '../bin/lib/verify/pandoc-reading.js';
import { draftProblems } from '../bin/lib/drafter-input.js';
import { exportDraft, ExportError } from '../bin/lib/exporter.js';
import { VISIBLE_ISLANDS_BIB, verifySection, writtenSection } from './lib/verify-cli.js';
import { compiledPaper, needsTool, nothingExported, runCli } from './lib/export-fixture.js';

const KEY = 'islands';
const BIB = VISIBLE_ISLANDS_BIB(KEY);

const FAKE_REFERENCE = [
  '---',
  'references:',
  `- id: ${KEY}`,
  '  author: [{family: Invented, given: Nobody}]',
  '  title: A Work That Does Not Exist',
  '  container-title: Journal of Nothing',
  '  issued: 1999',
  "nocite: '@*'",
  '---',
].join('\n');

// Each draft holds a block Pandoc reads as metadata: its keys, and the line of its opening ---.
const BLOCKS: ReadonlyArray<readonly [string, string, string[], number]> = [
  ['mid-draft, after a blank line', `Visible islands exist [@${KEY}].\n\n${FAKE_REFERENCE}\n\nMore text.\n`, ['references', 'nocite'], 3],
  ['at the very start', `---\ntitle: Overridden\n---\n\nText [@${KEY}].\n`, ['title'], 1],
  ['a paragraph between two --- lines', `Text [@${KEY}].\n\n---\nKey finding: the effect is robust.\n---\n`, ['Key finding'], 3],
  ['closed by ...', `Text [@${KEY}].\n\n---\nlink-citations: true\n...\n`, ['link-citations'], 3],
  ['with a blank line inside', `Text [@${KEY}].\n\n---\nfoo: bar\n\nsuppress-bibliography: true\n---\n`, ['foo', 'suppress-bibliography'], 3],
  ['in a block quote', `Text [@${KEY}].\n\n> Quoted.\n>\n> ---\n> nocite: '@*'\n> ---\n`, ['nocite'], 5],
  ['in a list item', `Text [@${KEY}].\n\n- item\n\n  ---\n  link-citations: true\n  ---\n`, ['link-citations'], 5],
  ['in a note', `Text[^1] [@${KEY}].\n\n[^1]: Note.\n\n    ---\n    nocite: '@*'\n    ---\n`, ['nocite'], 5],
  ['in a div', `Text [@${KEY}].\n\n::: aside\n---\nnocite: '@*'\n---\n:::\n`, ['nocite'], 4],
  ['right after a fenced code block', `Text [@${KEY}].\n\n\`\`\`\ncode\n\`\`\`\n---\nfoo: bar\n---\n`, ['foo'], 6],
  ['after a rule', `Text [@${KEY}].\n\n---\n\n---\nfoo: bar\n---\n`, ['foo'], 5],
  ['with trailing spaces on its lines', `Text [@${KEY}].\n\n---  \nfoo: bar\n---  \n`, ['foo'], 3],
  ['only comments', `Text [@${KEY}].\n\n---\n# a comment\n---\n`, [], 3],
  ['with CRLF line ends', `Text [@${KEY}].\r\n\r\n---\r\nfoo: bar\r\n---\r\n`, ['foo'], 3],
  ['right after an HTML block', `Text [@${KEY}].\n\n<div>\nx\n</div>\n---\nfoo: bar\n---\n`, ['foo'], 6],
  ['right after an HTML block in a list item', `Text [@${KEY}].\n\n- item\n\n  <div>\n  x\n  </div>\n  ---\n  foo: bar\n  ---\n`, ['foo'], 8],
  ['right after a pipe table', `Text [@${KEY}].\n\n| a | b |\n|---|---|\n| 1 | 2 |\n---\nfoo: bar\n---\n`, ['foo'], 6],
  ['right after a pipe table with no outer pipes', `Text [@${KEY}].\n\na | b\n--|--\n1 | 2\n---\nfoo: bar\n---\n`, ['foo'], 6],
  ['right after a pipe table in a block quote', `Text [@${KEY}].\n\n> | a | b |\n> |---|---|\n> | 1 | 2 |\n> ---\n> foo: bar\n> ---\n`, ['foo'], 6],
  ['right after a grid table', `Text [@${KEY}].\n\n+---+---+\n| a | b |\n+===+===+\n| 1 | 2 |\n+---+---+\n---\nfoo: bar\n---\n`, ['foo'], 8],
  ['right after a table closed by a dashed line', `Text [@${KEY}].\n\n---------\n  a   b\n---  ---\n  1   2\n---------\n---\nfoo: bar\n---\n`, ['foo'], 8],
  ['right under a setext heading', `Text [@${KEY}].\n\nResults\n=======\n---\nfoo: bar\n---\n`, ['foo'], 5],
  ['right under a setext heading underlined with dashes', `Text [@${KEY}].\n\nResults\n-------\n---\nfoo: bar\n---\n`, ['foo'], 5],
];

// None of these is metadata to Pandoc.
const NOT_BLOCKS: ReadonlyArray<readonly [string, string]> = [
  ['a rule with a blank line after it', `Text [@${KEY}].\n\n---\n\nMore text.\n\n---\n\nEnd.\n`],
  ['a setext heading underline', `Text [@${KEY}].\n\nBackground\n---\nfoo: bar\n---\n`],
  ['after a list item line', `- item\n---\nfoo: bar\n---\n`],
  ['after a heading', `# Results\n---\nfoo: bar\n---\n`],
  ['after a block quote line', `> Quoted.\n---\nfoo: bar\n---\n`],
  ['a scalar between the lines', `Text [@${KEY}].\n\n---\nJust a line.\n---\n`],
  ['a sequence between the lines', `Text [@${KEY}].\n\n---\n- a\n- b\n---\n`],
  ['four or five dashes', `Text [@${KEY}].\n\n----\nfoo: bar\n----\n\n-----\nfoo: bar\n-----\n`],
  ['inside a fenced code block', `Text [@${KEY}].\n\n\`\`\`yaml\n---\nfoo: bar\n---\n\`\`\`\n`],
  ['inside an indented code block', `Text [@${KEY}].\n\n    ---\n    foo: bar\n    ---\n`],
  ['no closing line', `Text [@${KEY}].\n\n---\nfoo: bar\n\nMore text.\n`],
];

test('metadata block: found wherever Pandoc reads one, with its keys and line', () => {
  for (const [form, md, keys, line] of BLOCKS) {
    const found = findMetadataBlocks(md);
    assert.equal(found.length, 1, `${form}: ${JSON.stringify(found)}`);
    assert.deepEqual(found[0]!.keys, keys, form);
    assert.equal(found[0]!.line, line, `${form}: the line of its opening ---`);
  }
});

test('metadata block: a rule, a setext heading, a scalar or code is not one', () => {
  for (const [form, md] of NOT_BLOCKS) {
    assert.deepEqual(findMetadataBlocks(md), [], form);
  }
});

test('metadata block: YAML Pandoc cannot read is reported, not passed', () => {
  const found = findMetadataBlocks(`Text.\n\n---\nfoo: [unclosed\n---\n`);
  assert.equal(found.length, 1);
  assert.equal(found[0]!.keys, null);
});

/** Pandoc's AST of `md` as JSON, read with the markdown reader `from`; null when it cannot read it. */
function pandocJson(md: string, from: string): { meta: object; blocks: unknown } | null {
  const r = spawnSync('pandoc', ['--from', from, '--to', 'json'], { input: md, encoding: 'utf8' });
  return r.status === 0 ? JSON.parse(r.stdout) as { meta: object; blocks: unknown } : null;
}

test('metadata block: the verifier finds a block exactly where Pandoc reads metadata', needsTool('pandoc'), () => {
  for (const [form, md] of [...BLOCKS.map(([f, m]) => [f, m] as const), ...NOT_BLOCKS]) {
    // With the extension on (Pandoc's default), a block is metadata when
    // Pandoc fails on it, takes keys from it, or reads the text otherwise
    // than with the extension off (a block of comments only is dropped).
    const on = pandocJson(md, 'markdown');
    const off = pandocJson(md, 'markdown-yaml_metadata_block');
    const pandocReads = on === null || Object.keys(on.meta).length > 0 || JSON.stringify(on.blocks) !== JSON.stringify(off?.blocks);
    assert.equal(findMetadataBlocks(md).length > 0, pandocReads, `${form}: Pandoc ${pandocReads ? 'reads' : 'does not read'} metadata`);
  }
});

test('drafter: a draft holding a metadata block is sent back', () => {
  const problems = draftProblems({ draft: `Visible islands exist [@${KEY}].\n\n${FAKE_REFERENCE}\n`, gaps: [] }, [KEY]);
  assert.ok(problems.some((p) => /metadata block/i.test(p)), problems.join('\n'));
});

test('verify: a section whose draft redefines its cited work in a metadata block fails (exit 2), the block reported', () => {
  for (const [form, md] of BLOCKS.slice(0, 3)) {
    const v = verifySection(md, BIB);
    assert.equal(v.status, 2, `${form}\n${v.out}`);
    assert.equal(v.record.status, 'failed', form);
    const row = v.record.citations.find((c) => c.verdict === 'UNPARSEABLE' && /metadata block/i.test(c.citekey));
    assert.ok(row, `${form}: ${JSON.stringify(v.record.citations, null, 1)}`);
    assert.match(row.reason, /line \d+/, `${form}: the reason gives its line`);
    assert.match(row.reason, /references|metadata/i, form);
  }
});

test('verify: a draft with rules and no metadata block verifies as before', () => {
  const v = verifySection(`Visible islands exist [@${KEY}].\n\n---\n\nMore text.\n`, BIB);
  assert.equal(v.status, 0, v.out);
  assert.ok(!v.record.citations.some((c) => /metadata block/i.test(c.citekey)), JSON.stringify(v.record.citations));
});

test('done: a compiled paper holding a metadata block is refused (exit 2) and nothing is exported', async () => {
  const draft = `Visible islands exist [@${KEY}, p. 1].\n\n${FAKE_REFERENCE}\n\nMore text.\n`;
  const root = await compiledPaper({
    title: 'Islands', bib: BIB,
    sections: [{ slug: 'intro', title: 'Introduction', draft, sources: [KEY] }],
  });
  const r = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stdout + r.stderr, /metadata block/i);
  assert.ok(!existsSync(join(root, '.paper', 'export')) || readdirSync(join(root, '.paper', 'export')).length === 0);
  assert.ok(!existsSync(join(root, '.paper', 'FINAL.md')));
});

test('done --format docx: a compiled paper holding a metadata block is refused through real Pandoc', needsTool('pandoc'), async () => {
  const draft = `Visible islands exist [@${KEY}, p. 1].\n\n${FAKE_REFERENCE}\n\nMore text.\n`;
  const root = await compiledPaper({
    title: 'Islands', bib: BIB,
    sections: [{ slug: 'intro', title: 'Introduction', draft, sources: [KEY] }],
  });
  const r = runCli(['done', '--yolo', '--raw', '--format', 'docx'], root);
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stdout + r.stderr, /metadata block/i);
  assert.ok(!existsSync(join(root, '.paper', 'export', 'DRAFT.docx')));
});

test('export: Pandoc never takes metadata from the manuscript, so a block that reached it adds no reference and hides no text', needsTool('pandoc'), async () => {
  // exportDraft on its own, past every gate: the reader itself must refuse metadata.
  const root = mkdtempSync(join(tmpdir(), 'pensmith-metadata-export-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  const inputPath = join(root, '.paper', 'DRAFT.md');
  const md = `# Islands\n\n## Introduction\n\nVisible islands exist [@${KEY}, p. 1].\n\n${FAKE_REFERENCE}\n\n---\nKey finding: the effect is robust.\n---\n`;
  writeFileSync(inputPath, md);
  writeFileSync(join(root, '.paper', 'CITATIONS.bib'), BIB);
  const res = await exportDraft({ inputPath, markdown: md, bibText: BIB, format: 'docx', paperRoot: root });
  const zip = await JSZip.loadAsync(readFileSync(res.outputPath));
  const xml = (await zip.file('word/document.xml')!.async('string')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  // The block prints as text (a table), so its words are in the body; what
  // matters is that no citation or reference is built from it.
  const refs = xml.slice(xml.lastIndexOf('References'));
  assert.match(xml, /\(Leuchtner et al\., 2022, p\. 1\)/, 'the citation is rendered from CITATIONS.bib');
  assert.doesNotMatch(xml, /\(Invented/, 'no citation is rendered from the block');
  assert.match(refs, /Leuchtner, S\./, 'the reference list is built from CITATIONS.bib');
  assert.doesNotMatch(refs, /Invented|Journal of Nothing|Does Not Exist/, 'the made-up reference is not in the reference list');
  assert.match(xml, /Key finding: the effect is robust/, 'the text between --- lines is printed, not dropped');
});

// ---------------------------------------------------------------------------
// A reference-list container in a draft
// ---------------------------------------------------------------------------
//
// Pandoc's citeproc puts the reference list into every div whose id is
// `refs`, and its writers give such a div (in LaTeX, one of the class
// `csl-bib-body` too) the bibliography's style. A section holding one passed
// verify, compile and done: the text typed in it was printed as a reference,
// styled like the real ones and next to them, and the real list was printed
// again under References, where the export puts its own container.

const TYPED_ENTRY = 'Ghost, Gary, and Paula Phantom. *A Decisive Break with Earlier Island Results*. Imaginary Press.';

// Each draft holds a container Pandoc fills or styles as the reference list, on the line given.
const REFS_CONTAINERS: ReadonlyArray<readonly [string, string, number]> = [
  ['a fenced div', `Text [@${KEY}].\n\n::: {#refs}\n${TYPED_ENTRY}\n:::\n`, 3],
  ['an empty fenced div', `Text [@${KEY}].\n\n::: {#refs}\n:::\n`, 3],
  ['a fenced div with no space, and closing colons', `Text [@${KEY}].\n\n:::{#refs} :::\n${TYPED_ENTRY}\n:::\n`, 3],
  ['a longer fence with a class and a key', `Text [@${KEY}].\n\n::::: {.note #refs k=v}\n${TYPED_ENTRY}\n:::::\n`, 3],
  ['the id given as a key', `Text [@${KEY}].\n\n::: {id="refs"}\n${TYPED_ENTRY}\n:::\n`, 3],
  ['attributes over two lines', `Text [@${KEY}].\n\n::: {#refs\n.note}\n${TYPED_ENTRY}\n:::\n`, 3],
  ['in a block quote', `Text [@${KEY}].\n\n> ::: {#refs}\n> ${TYPED_ENTRY}\n> :::\n`, 3],
  ['in a list item', `Text [@${KEY}].\n\n- item\n\n  ::: {#refs}\n  ${TYPED_ENTRY}\n  :::\n`, 5],
  ['in a note', `Text[^1] [@${KEY}].\n\n[^1]: Note.\n\n    ::: {#refs}\n    ${TYPED_ENTRY}\n    :::\n`, 5],
  ['an HTML div', `Text [@${KEY}].\n\n<div id="refs">\n${TYPED_ENTRY}\n</div>\n`, 3],
  ['an empty HTML div', `Text [@${KEY}].\n\n<div id="refs"></div>\n`, 3],
  ['an HTML div, single quotes', `Text [@${KEY}].\n\n<div id='refs'>\n${TYPED_ENTRY}\n</div>\n`, 3],
  ['an HTML div, no quotes, capitals', `Text [@${KEY}].\n\n<DIV ID=refs>\n${TYPED_ENTRY}\n</DIV>\n`, 3],
  ['an HTML div with other attributes over two lines', `Text [@${KEY}].\n\n<div class="x"\n  id = "refs">\n${TYPED_ENTRY}\n</div>\n`, 3],
  ['an HTML div whose id is spelled with a character reference', `Text [@${KEY}].\n\n<div id="&#114;efs">\n${TYPED_ENTRY}\n</div>\n`, 3],
  ['an HTML div inside a paragraph', `Text [@${KEY}] <div id="refs">${TYPED_ENTRY}</div> more.\n`, 1],
  ['an HTML div inside other HTML', `Text [@${KEY}].\n\n<table><tr><td>\n<div id="refs">\n${TYPED_ENTRY}\n</div>\n</td></tr></table>\n`, 4],
  ['a div of the class the LaTeX writer styles as the list', `Text [@${KEY}].\n\n::: {.csl-bib-body}\n${TYPED_ENTRY}\n:::\n`, 3],
  ['that class as a bare word', `Text [@${KEY}].\n\n::: csl-bib-body\n${TYPED_ENTRY}\n:::\n`, 3],
  ['that class on an HTML div', `Text [@${KEY}].\n\n<div class="a csl-bib-body">\n${TYPED_ENTRY}\n</div>\n`, 3],
];

// None of these is a container to Pandoc.
const NOT_REFS_CONTAINERS: ReadonlyArray<readonly [string, string]> = [
  ['a div with another id', `Text [@${KEY}].\n\n::: {#notes}\nAn aside.\n:::\n`],
  ['a div of the class refs', `Text [@${KEY}].\n\n::: refs\nAn aside.\n:::\n`],
  ['a heading with the id', `Text [@${KEY}].\n\n## Sources {#refs}\n\nMore.\n`],
  ['a span with the id', `Text [@${KEY}] and [a phrase]{#refs}.\n`],
  ['an HTML section with the id', `Text [@${KEY}].\n\n<section id="refs">\nAn aside.\n</section>\n`],
  ['inside a fenced code block', `Text [@${KEY}].\n\n\`\`\`\n::: {#refs}\nx\n:::\n\`\`\`\n`],
  ['inside a code span', `Text [@${KEY}] is written \`<div id="refs">\` in HTML.\n`],
  ['the word in prose', `Text [@${KEY}]. The refs are listed below, and #refs is a tag.\n`],
];

test('reference-list container: found where Pandoc reads one, with its line', () => {
  for (const [form, md, line] of REFS_CONTAINERS) {
    const found = findRefsContainers(md);
    assert.equal(found.length, 1, `${form}: ${JSON.stringify(found)}`);
    assert.equal(found[0]!.line, line, `${form}: the line it opens on`);
  }
  for (const [form, md] of NOT_REFS_CONTAINERS) assert.deepEqual(findRefsContainers(md), [], form);
});

test('reference-list container: every one Pandoc reads is found, and none where Pandoc reads none', needsTool('pandoc'), async () => {
  for (const [form, md] of [...REFS_CONTAINERS.map(([f, m]) => [f, m] as const), ...NOT_REFS_CONTAINERS]) {
    const reading = await readWithPandoc(md);
    assert.equal(reading.status, 'read', form);
    if (reading.status !== 'read') continue;
    assert.equal(findRefsContainers(md).length > 0, reading.refsContainers > 0, `${form}: Pandoc reads ${reading.refsContainers}`);
  }
});

test('drafter: a draft holding a reference-list container is sent back', () => {
  const problems = draftProblems({ draft: REFS_CONTAINERS[0]![1], gaps: [] }, [KEY]);
  assert.ok(problems.some((p) => /line 3\b.*reference list/i.test(p)), problems.join('\n'));
});

test('verify: a section holding a reference-list container fails (exit 2), the container reported with its line', () => {
  for (const [form, md, line] of [REFS_CONTAINERS[0]!, REFS_CONTAINERS[1]!, REFS_CONTAINERS[9]!]) {
    const v = verifySection(md, BIB);
    assert.equal(v.status, 2, `${form}\n${v.out}`);
    assert.equal(v.record.status, 'failed', form);
    const row = v.record.citations.find((c) => c.verdict === 'UNPARSEABLE' && /reference-list container/i.test(c.citekey));
    assert.ok(row, `${form}: ${JSON.stringify(v.record.citations, null, 1)}`);
    assert.match(row.reason, new RegExp(`line ${line}\\b`), `${form}: the reason gives its line`);
  }
});

test('compile: a verified section edited to hold a reference-list container is refused by the re-check (exit 2)', () => {
  const { root, section } = writtenSection(`Visible islands exist [@${KEY}].\n`, BIB);
  assert.equal(runCli(['verify', '1'], root).status, 0);
  writeFileSync(join(section, 'DRAFT.md'), REFS_CONTAINERS[0]![1]);
  const c = runCli(['compile'], root);
  assert.equal(c.status, 2, c.stdout + c.stderr);
  assert.match(c.stdout + c.stderr, /reference-list container/i);
  assert.ok(!existsSync(join(root, '.paper', 'DRAFT.md')), 'no manuscript is written');
});

for (const format of ['md', 'docx'] as const) {
  test(`done --format ${format}: a compiled paper holding a reference-list container is refused (exit 2) and nothing is exported`, format === 'md' ? {} : needsTool('pandoc'), async () => {
    for (const [form, draft] of [REFS_CONTAINERS[0]!, REFS_CONTAINERS[9]!]) {
      const root = await compiledPaper({
        title: 'Islands', bib: BIB,
        sections: [{ slug: 'intro', title: 'Introduction', draft, sources: [KEY] }],
      });
      const r = runCli(['done', '--yolo', '--raw', '--format', format], root);
      assert.equal(r.status, 2, `${form}\nstdout=${r.stdout}\nstderr=${r.stderr}`);
      assert.match(r.stdout + r.stderr, /reference-list container/i, form);
      nothingExported(root, form);
    }
  });
}

test('export: a manuscript with a reference-list container of its own is refused by the exporter itself', needsTool('pandoc'), async () => {
  // exportDraft on its own, past every gate: only the container the export adds may be filled.
  for (const [form, body] of [REFS_CONTAINERS[0]!, REFS_CONTAINERS[9]!, ['with no citation', `Plain text.\n\n::: {#refs}\n${TYPED_ENTRY}\n:::\n`] as const]) {
    const root = mkdtempSync(join(tmpdir(), 'pensmith-refs-export-'));
    mkdirSync(join(root, '.paper'), { recursive: true });
    const inputPath = join(root, '.paper', 'DRAFT.md');
    const md = `# Islands\n\n## Introduction\n\n${body}`;
    writeFileSync(inputPath, md);
    writeFileSync(join(root, '.paper', 'CITATIONS.bib'), BIB);
    await assert.rejects(
      exportDraft({ inputPath, markdown: md, bibText: BIB, format: 'docx', paperRoot: root }),
      (err: unknown) => err instanceof ExportError && err.kind === 'invalid-input' && /reference list/i.test(err.message),
      form,
    );
    assert.ok(!existsSync(join(root, '.paper', 'export')), `${form}: nothing is exported`);
  }
});

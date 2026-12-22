// tests/compile-headings.test.ts — the compiled manuscript has a title and headings.
//
// The drafter is told not to start a section with a title (the outline owns
// it), and write saves the text as returned, so section drafts are bare
// paragraphs. compile used to concatenate them as they were: every exported
// paper was one run of paragraphs with no title and no section headings.
// The old compile-order fixture passed only because its drafts had headings.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCompile } from '../bin/lib/compile.js';
import { exportDraft } from '../bin/lib/exporter.js';
import { computeDraftHash } from '../bin/lib/draft-hash.js';
import { writeVerificationFixture } from './lib/verification-fixture.js';
import { compiledPaper, needsTool, runCli } from './lib/export-fixture.js';

function seed(title: string, sections: Array<{ slug: string; title: string; draft: string }>): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-compile-headings-'));
  const pdir = join(root, '.paper');
  mkdirSync(pdir, { recursive: true });
  writeFileSync(
    join(pdir, 'OUTLINE.md'),
    [
      ...(title ? [`# ${title}`, ''] : []),
      '| # | slug | title | depends_on | word target | assigned_sources |',
      '| --- | --- | --- | --- | --- | --- |',
      ...sections.map((s, i) => `| ${i + 1} | ${s.slug} | ${s.title} | | 300 | |`),
      '',
    ].join('\n'),
  );
  writeFileSync(join(pdir, 'CITATIONS.bib'), '');
  sections.forEach((s, i) => {
    const dir = join(pdir, 'sections', `${String(i + 1).padStart(2, '0')}-${s.slug}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'DRAFT.md'), s.draft);
    writeFileSync(
      join(dir, 'PLAN.md'),
      `---\nsection: ${i + 1}\nslug: ${s.slug}\nstatus: verified\nassigned_sources: []\nverified_against_draft_hash: '${computeDraftHash(Buffer.from(s.draft), [])}'\n---\n`,
    );
    writeVerificationFixture(dir, { n: i + 1, slug: s.slug, draft: s.draft });
  });
  return root;
}

async function compiled(root: string): Promise<string> {
  const r = await runCompile({ paperRoot: root, onWarn: () => {} });
  assert.equal(r.refused, false, JSON.stringify(r.refuseReasons));
  return readFileSync(join(root, '.paper', 'DRAFT.md'), 'utf8');
}

test('compile: the paper title leads the draft and each section starts with its outline title', async () => {
  const root = seed('Tidal Barrages and Estuary Sediment', [
    { slug: 'intro', title: 'Introduction', draft: 'Barrages change how sediment moves.\n' },
    { slug: 'methods', title: 'Methods', draft: 'We compare three estuaries.\n\nA second paragraph.\n' },
  ]);
  const draft = await compiled(root);
  assert.equal(
    draft,
    '# Tidal Barrages and Estuary Sediment\n\n## Introduction\n\nBarrages change how sediment moves.\n\n' +
      '## Methods\n\nWe compare three estuaries.\n\nA second paragraph.\n',
  );
});

test('compile: a section that already starts with a heading is not given a second one', async () => {
  const root = seed('Paper', [
    { slug: 'intro', title: 'Introduction', draft: '## Introduction\n\nBody one.\n' },
    // A draft that used a top-level heading is moved under the paper title.
    { slug: 'results', title: 'Results', draft: '# Results\n\nBody two.\n\n## Detail\n\nMore.\n' },
  ]);
  const draft = await compiled(root);
  assert.equal(draft, '# Paper\n\n## Introduction\n\nBody one.\n\n## Results\n\nBody two.\n\n### Detail\n\nMore.\n');
});

test('compile: a "# " line inside a fenced code block is code, not a heading to move', async () => {
  const draft = '# Results\n\nRun:\n\n```sh\n# a shell comment\nmake\n```\n\n~~~\n## not a heading\n~~~\n\n## Detail\n\nMore.\n';
  const root = seed('Paper', [{ slug: 'results', title: 'Results', draft }]);
  assert.equal(
    await compiled(root),
    '# Paper\n\n## Results\n\nRun:\n\n```sh\n# a shell comment\nmake\n```\n\n~~~\n## not a heading\n~~~\n\n### Detail\n\nMore.\n',
  );
});

test('compile: with no paper title in the outline, sections still get headings', async () => {
  const root = seed('', [{ slug: 'intro', title: 'Introduction', draft: 'Body.\n' }]);
  assert.equal(await compiled(root), '## Introduction\n\nBody.\n');
});

test('compile: a draft that opens with a subheading keeps its section title, and its headings nest under it', async () => {
  const root = seed('Paper', [
    { slug: 'intro', title: 'Introduction', draft: 'Intro body.\n' },
    { slug: 'methods', title: 'Methods', draft: '### Data sources\n\nWe used X.\n\n### Analysis\n\nWe did Y.\n' },
    // A level-2 heading that is not the section's title is a subheading of it.
    { slug: 'results', title: 'Results', draft: '## Background\n\nB.\n\n### Detail\n\nD.\n' },
    // So is a top-level one.
    { slug: 'discussion', title: 'Discussion', draft: '# Limits\n\nL.\n' },
  ]);
  assert.equal(
    await compiled(root),
    '# Paper\n\n## Introduction\n\nIntro body.\n\n' +
      '## Methods\n\n### Data sources\n\nWe used X.\n\n### Analysis\n\nWe did Y.\n\n' +
      '## Results\n\n### Background\n\nB.\n\n#### Detail\n\nD.\n\n' +
      '## Discussion\n\n### Limits\n\nL.\n',
  );
});

// Pandoc reads a heading in two forms: `#`s before the text, or a line of `=`
// (level 1) or `-` (level 2) under one line of text. compile moved only the
// first, so a draft that used the second kept a setext title as a second
// heading, left its other headings as they were, and the export's shift down
// printed the level-1 ones as body text and set the level-2 ones beside the
// section.

const lines = (md: string, mark: RegExp): string[] => md.split('\n').filter((l) => mark.test(l));
const titleLines = (md: string): string[] => lines(md, /^# /);

test('compile: a draft that opens with a setext title is not given a second one, and its setext subheadings are headings', async () => {
  const draft = 'Background\n==========\n\nText.\n\nMethods\n-------\n\nMore.\n';
  const root = seed('Paper', [{ slug: 'background', title: 'Background', draft }]);
  const out = await compiled(root);
  assert.equal(out, '# Paper\n\n## Background\n\nText.\n\n### Methods\n\nMore.\n');
  assert.deepEqual(titleLines(out), ['# Paper']);
  assert.deepEqual(lines(out, /^[=-]+$/), [], 'no underline is left');
});

test('compile: a later "# " heading under a "## " title is moved below it', async () => {
  const root = seed('Paper', [{ slug: 'background', title: 'Background', draft: '## Background\n\nText.\n\n# Later part\n\nMore.\n' }]);
  const out = await compiled(root);
  assert.equal(out, '# Paper\n\n## Background\n\nText.\n\n### Later part\n\nMore.\n');
  assert.deepEqual(titleLines(out), ['# Paper']);
});

test('compile: a title typed with emphasis is the section title, not a heading under a second one', async () => {
  for (const [typed, shown] of [['**Background**', '**Background**'], ['_Background_', '_Background_'], ['*Back*ground', '*Back*ground']] as const) {
    const root = seed('Paper', [{ slug: 'background', title: 'Background', draft: `## ${typed}\n\nText.\n` }]);
    const out = await compiled(root);
    assert.equal(out, `# Paper\n\n## ${shown}\n\nText.\n`, typed);
    assert.deepEqual(titleLines(out), ['# Paper'], typed);
  }
  // A different title is still a heading of its own, under the section's.
  const other = seed('Paper', [{ slug: 'background', title: 'Background', draft: '## **Methods**\n\nText.\n' }]);
  assert.equal(await compiled(other), '# Paper\n\n## Background\n\n### **Methods**\n\nText.\n');
});

test('compile: a title typed in setext form with emphasis, a heading that is not the title, and one under it nest the same way', async () => {
  const same = seed('Paper', [{ slug: 'background', title: 'Background', draft: '**Background**\n---\n\nText.\n\n### Detail\n\nMore.\n' }]);
  assert.equal(await compiled(same), '# Paper\n\n## **Background**\n\nText.\n\n### Detail\n\nMore.\n');
  // Another title is a subheading, whatever its form, and the shallowest of them is level 3.
  const other = seed('Paper', [{ slug: 'results', title: 'Results', draft: 'Background\n===\n\nB.\n\nDetail\n---\n\nD.\n' }]);
  assert.equal(await compiled(other), '# Paper\n\n## Results\n\n### Background\n\nB.\n\n#### Detail\n\nD.\n');
});

test('compile: a "## " title keeps the other "## " headings below it, and deeper ones keep their depth below those', async () => {
  const root = seed('Paper', [{ slug: 'results', title: 'Results', draft: '## Results\n\nR.\n\n## Detail\n\nD.\n\n#### Fine\n\nF.\n' }]);
  assert.equal(await compiled(root), '# Paper\n\n## Results\n\nR.\n\n### Detail\n\nD.\n\n##### Fine\n\nF.\n');
});

// Pandoc reads a heading's text on one line, so a line of `=` or `-` under a
// longer paragraph, in a list item or a quote, in code, or beside a column
// rule, is not a heading, and compile must leave the text as it is.
test('compile: an underline that Pandoc does not read as a heading ends is left as it is', async () => {
  const draft = [
    'A paragraph of two lines',
    'that ends in an underline',
    '=========',
    '',

    '- an item',
    '------',
    '',
    '> a quoted line',
    '> ==============',
    '',
    '```',
    'Code',
    '====',
    '```',
    '',
    'Col  Two',
    '---  ---',
    'x    y',
    '',
    'A rule follows:',
    '',
    '----',
    '',
    'Done.',
    '',
  ].join('\n');
  const root = seed('Paper', [{ slug: 'results', title: 'Results', draft }]);
  assert.equal(await compiled(root), `# Paper\n\n## Results\n\n${draft}`);
});

// Pandoc reads a `#` line under a line of paragraph text as text, and the
// offline writer, which reads each line alone, as a heading. compile moves it
// like a heading, so no line but the paper's title is left at level 1, and the
// offline export, which has no Pandoc, makes it a subsection.
test('compile: a "#" line that continues a paragraph is moved with the headings, and the offline LaTeX export makes it a subsection', async () => {
  const root = seed('Paper', [{ slug: 'results', title: 'Results', draft: 'Text.\n# Later part\n\nMore.\n' }]);
  const out = await compiled(root);
  assert.equal(out, '# Paper\n\n## Results\n\nText.\n### Later part\n\nMore.\n');
  assert.deepEqual(titleLines(out), ['# Paper']);
  const res = await exportDraft({ inputPath: join(root, '.paper', 'DRAFT.md'), format: 'latex', paperRoot: root, pandocPresent: false, style: 'apa' });
  const tex = readFileSync(res.outputPath, 'utf8');
  assert.equal(tex.match(/\\title\{/g)?.length, 1, tex);
  assert.match(tex, /\\section\{Results\}/, tex);
  assert.match(tex, /\\subsection\{Later part\}/, tex);
});

test('compile: a setext heading is read in a draft with Windows line ends', async () => {
  const root = seed('Paper', [{ slug: 'results', title: 'Results', draft: 'Setting\r\n-------\r\n\r\nText.\r\n' }]);
  assert.equal(await compiled(root), '# Paper\n\n## Results\n\n### Setting\r\n\r\nText.\r\n');
});

test('compile: a setext heading that ends in "#" keeps the mark, which an ATX heading would take for its closing one', async () => {
  const root = seed('Paper', [{ slug: 'results', title: 'Results', draft: 'Learning C#\n===\n\nText.\n\nEscaped \\#\n---\n\nMore.\n' }]);
  assert.equal(await compiled(root), '# Paper\n\n## Results\n\n### Learning C\\#\n\nText.\n\n#### Escaped \\#\n\nMore.\n');
});

// In a section called "Introduction", a setext subheading was printed as a
// plain paragraph (a line of `=`) or as a sibling of the section (`-`).
const INTRO_BIB = [
  '@article{alpha2019, author = {Alpha, Al}, title = {Barrage Effects}, journal = {Coastal Engineering}, year = {2019}, doi = {10.1000/alpha}}',
  '',
].join('\n');
const UNDERLINES = [['=', 'level one'], ['-', 'level two']] as const;

/** A verified paper whose one section, "Introduction", holds a setext subheading underlined with `mark`; compiled by the real CLI. */
async function compiledIntro(mark: string): Promise<string> {
  const draft = `Barrages change estuaries [@alpha2019].\n\nRepresentation learning\n${mark.repeat(23)}\n\nOne more sentence follows here.\n`;
  const root = await compiledPaper({
    title: 'Tidal Barrages', bib: INTRO_BIB, sections: [{ slug: 'intro', title: 'Introduction', draft, sources: ['alpha2019'] }],
  });
  const c = runCli(['compile', '--yolo'], root);
  assert.equal(c.status, 0, c.stdout + c.stderr);
  return root;
}

for (const [mark, shown] of UNDERLINES) {
  test(`compile: a setext subheading of ${shown} (a line of "${mark}") in "Introduction" is a heading of level 3`, async () => {
    const root = await compiledIntro(mark);
    const out = readFileSync(join(root, '.paper', 'DRAFT.md'), 'utf8');
    assert.equal(out, '# Tidal Barrages\n\n## Introduction\n\nBarrages change estuaries [@alpha2019].\n\n### Representation learning\n\nOne more sentence follows here.\n');
    assert.deepEqual(titleLines(out), ['# Tidal Barrages'], out);
  });

  test(`done --format docx: a setext subheading of ${shown} (a line of "${mark}") is a subheading of "Introduction"`, needsTool('pandoc'), async () => {
    const root = await compiledIntro(mark);
    const d = runCli(['done', '--yolo', '--raw', '--format', 'docx'], root);
    assert.equal(d.status, 0, d.stdout + d.stderr);
    const md = spawnSync(
      'pandoc', [join(root, '.paper', 'export', 'DRAFT.docx'), '-t', 'markdown', '--markdown-headings=atx', '--wrap=none'], { encoding: 'utf8' },
    );
    assert.equal(md.status, 0, md.stderr);
    assert.deepEqual(lines(md.stdout, /^#{1,6} /).slice(0, 2), ['# Introduction', '## Representation learning'], md.stdout);
    assert.equal(lines(md.stdout, /^Representation learning/).length, 0, 'not a paragraph');
  });
}

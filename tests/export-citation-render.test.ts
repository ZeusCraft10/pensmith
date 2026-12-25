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
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { escapeRe } from '../bin/lib/citation-grammar.js';
import { exportDraft, ExportError } from '../bin/lib/exporter.js';
import { compiledPaper, needsTool, nothingExported, pathWithoutPandoc, refusedDone, runCli } from './lib/export-fixture.js';
import { verifyWritten, writtenSection, type VerifiedSection } from './lib/verify-cli.js';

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

// A citation that stands in a note the author wrote. In a note style every
// citation of the body is a note, and one inside a note used to be a note of
// its own: `[^1]` written inside the author's `[^a]:` definition, which Pandoc
// reads back as the text `[^1]` and no note at all, so the work's text was
// gone; or a definition numbered before the note that holds it was referred
// to, and an empty one. The docx of the same paper puts the citation in the
// note, in parentheses, and numbers it where the note is referred to.
const NOTE_BIB = '@article{alpha2019, author = {Alpha, Al}, title = {Barrage Effects}, journal = {K}, year = {2019}, doi = {10.1000/alpha}}\n';
const ALPHA_NOTE = '“Barrage Effects,” *K*, 2019, https://doi.org/10.1000/alpha';
const ALPHA_NOTE_RE = escapeRe(ALPHA_NOTE);
const NOTE_DRAFTS = {
  footnote: 'Barrages change estuaries in measurable ways.[^a]\n\n[^a]: The standard review is by Alpha [@alpha2019].\n',
  inline: 'Barrages change estuaries in measurable ways.^[The standard review is by Alpha [@alpha2019].]\n',
  order: 'Barrages change estuaries.[^a] Tides rise [@alpha2019].\n\n[^a]: See also @alpha2019 for the review.\n',
  // A note that is only a citation, with the full stop after it or without, is the citation's own note.
  alone: 'Barrages change estuaries.[^a]\n\n[^a]: [@alpha2019, p. 3].\n',
  aloneUnstopped: 'Barrages change estuaries.[^a]\n\n[^a]: [see @alpha2019, p. 3]\n',
  aloneInline: 'Barrages change estuaries.^[[@alpha2019, p. 3].]\n',
  aloneNarrative: 'Barrages change estuaries.[^a]\n\n[^a]: @alpha2019 [p. 3].\n',
  // A citation in a note with text after it is a remark in parentheses.
  alonePlusText: 'Barrages change estuaries.[^a]\n\n[^a]: [@alpha2019, p. 3] and more.\n\n    A second paragraph.\n',
  // A definition in a block quote is a note too.
  quoted: '> Barrages change estuaries.[^a]\n>\n> [^a]: The standard review is by Alpha [@alpha2019].\n\nTides rise [@alpha2019].\n',
};

/** The exported file of a one-section Chicago-notes paper whose section reads `draft`, from the library entry point. */
async function exportNoteDraft(draft: string, format: 'md' | 'latex' | 'docx', bib = NOTE_BIB, style = 'chicago-notes-bib'): Promise<string> {
  const root = await compiledPaper({ bib, compiled: `# T\n\n## Intro\n\n${draft}`, sections: [{ slug: 'intro', title: 'Intro', draft: 'x\n' }] });
  const res = await exportDraft({ inputPath: join(root, '.paper', 'DRAFT.md'), format, paperRoot: root, pandocPresent: format === 'docx', style });
  return res.outputPath;
}

/** The notes of the Markdown `md`: label to text, in the order they are written. */
function definedNotes(md: string): Array<[string, string]> {
  return [...md.matchAll(/^\[\^([^\]\s]+)\]:[ \t]*(.*)$/gm)].map((m) => [m[1]!, m[2]!]);
}

/** Every label the export refers to, and every label it defines: each defined note is referred to once and no mark lacks its note. */
function assertNotesPair(md: string): void {
  const defined = definedNotes(md).map(([label]) => label);
  const referred = [...md.matchAll(/\[\^([^\]\s]+)\](?!:)/g)].map((m) => m[1]!);
  assert.deepEqual([...referred].sort(), [...defined].sort(), `a note is unused or has no definition:\n${md}`);
}

test('Chicago notes: a citation in a footnote the author wrote is written into that note, in parentheses, with no note of its own', async () => {
  const md = readFileSync(await exportNoteDraft(NOTE_DRAFTS.footnote, 'md'), 'utf8');
  assert.match(md, new RegExp(`^\\[\\^a\\]: The standard review is by Alpha \\(Al Alpha, ${ALPHA_NOTE_RE}\\)\\.$`, 'm'), md);
  const notes = definedNotes(md);
  assert.deepEqual(notes.map(([label]) => label), ['a'], `the citation made a note of its own:\n${md}`);
  for (const [label, text] of notes) {
    assert.doesNotMatch(text, /\[\^/, `the note [^${label}] holds a note mark:\n${md}`);
    assert.notEqual(text, '', `the note [^${label}] is empty:\n${md}`);
  }
  assertNotesPair(md);
});

test('Chicago notes: a citation in an inline note is written into it, in parentheses', async () => {
  const md = readFileSync(await exportNoteDraft(NOTE_DRAFTS.inline, 'md'), 'utf8');
  assert.match(md, /ways\.\^\[The standard review is by Alpha \(Al Alpha, “Barrage Effects,” \*K\*, 2019, https:\/\/doi\.org\/10\.1000\/alpha\)\.\]/, md);
  assert.deepEqual(definedNotes(md), [], `an inline note became a footnote:\n${md}`);
  assert.doesNotMatch(md, /\[\^/, md);
});

test('Chicago notes: a citation in a note counts where the note is referred to, so the body citation after it is the short form', async () => {
  const md = readFileSync(await exportNoteDraft(NOTE_DRAFTS.order, 'md'), 'utf8');
  assert.match(md, /^\[\^a\]: See also Al Alpha, “Barrage Effects,” \*K\*, 2019, https:\/\/doi\.org\/10\.1000\/alpha for the review\.$/m, md);
  assert.match(md, /Tides rise\.\[\^1\]/, `the body citation is a note after the author's:\n${md}`);
  assert.match(md, /^\[\^1\]: Alpha\.$/m, `the body citation is the short form, as the docx prints it:\n${md}`);
  for (const [label, text] of definedNotes(md)) assert.notEqual(text, '', `the note [^${label}] is empty:\n${md}`);
  assertNotesPair(md);
});

test('Chicago notes: a note that is only a citation is that citation\'s note, as Pandoc writes it: no parentheses, and one full stop', async () => {
  const stopped = readFileSync(await exportNoteDraft(NOTE_DRAFTS.alone, 'md'), 'utf8');
  assert.match(stopped, /^\[\^a\]: Al Alpha, “Barrage Effects,” \*K\*, 2019, 3, https:\/\/doi\.org\/10\.1000\/alpha\.$/m, stopped);
  const bare = readFileSync(await exportNoteDraft(NOTE_DRAFTS.aloneUnstopped, 'md'), 'utf8');
  assert.match(bare, /^\[\^a\]: see Al Alpha, “Barrage Effects,” \*K\*, 2019, 3, https:\/\/doi\.org\/10\.1000\/alpha\.$/m, bare);
  const inline = readFileSync(await exportNoteDraft(NOTE_DRAFTS.aloneInline, 'md'), 'utf8');
  assert.match(inline, /estuaries\.\^\[Al Alpha, “Barrage Effects,” \*K\*, 2019, 3, https:\/\/doi\.org\/10\.1000\/alpha\.\]/, inline);
  for (const md of [stopped, bare, inline]) assertNotesPair(md);
});

test('Chicago notes: a citation in a note that is written in a block quote is written into that note', async () => {
  const md = readFileSync(await exportNoteDraft(NOTE_DRAFTS.quoted, 'md'), 'utf8');
  assert.match(md, /^> \[\^a\]: The standard review is by Alpha \(Al Alpha, “Barrage Effects,” \*K\*, 2019, https:\/\/doi\.org\/10\.1000\/alpha\)\.$/m, md);
  assert.deepEqual(definedNotes(md.replace(/^> /gm, '')).map(([label]) => label), ['a', '1'], `the citation of the body is the only note of its own:\n${md}`);
  assert.match(md, /^\[\^1\]: Alpha\.$/m, md);
});

test('offline LaTeX, Chicago notes: a citation in a note the author wrote is written in the note, and only the body\'s citation is a \\footnote', async () => {
  const tex = readFileSync(await exportNoteDraft(NOTE_DRAFTS.order, 'latex'), 'utf8');
  assert.equal((tex.match(/\\footnote\{/g) ?? []).length, 1, tex);
  assert.match(tex, /Tides rise\.\\footnote\{Alpha\.\}/, tex);
  assert.match(tex, /See also Al Alpha, “Barrage Effects,” \\emph\{K\}, 2019, https:\/\/doi\.org\/10\.1000\/alpha for the review/, tex);
});

/** The notes Pandoc prints for the exported file `path` in plain text, whitespace collapsed. */
function printedNotes(path: string): string[] {
  const out = readBack(path, 'plain');
  const at = out.search(/^\[1\] /m);
  assert.ok(at >= 0, `no note in:\n${out}`);
  return out.slice(at).split(/^\[\d+\] /m).slice(1).map((n) => n.replace(/\s+/g, ' ').trim());
}

/** The notes Pandoc prints for the Markdown export of `draft`, which must be those it prints for the docx export; the docx's. */
async function notesAsDocx(draft: string, bib?: string): Promise<string[]> {
  const fromMd = printedNotes(await exportNoteDraft(draft, 'md', bib));
  const fromDocx = printedNotes(await exportNoteDraft(draft, 'docx', bib));
  assert.deepEqual(fromMd, fromDocx);
  return fromDocx;
}

for (const [name, draft] of Object.entries(NOTE_DRAFTS)) {
  test(`Chicago notes (${name}): the Markdown export's notes read the way the docx's notes of the same paper read`, needsTool('pandoc'), async () => {
    const notes = await notesAsDocx(draft);
    assert.ok(notes.every((n) => n !== '' && !n.includes('[^')), notes.join('\n'));
  });
}

// Two works, and a note written each way a note can run on: a narrative citation and a bracketed one in
// a definition, a line that is indented, a second paragraph, a line that is not (it runs on from the
// paragraph above it), an inline note with two citations, a note with none, and the body's own.
const MULTI_BIB = `${NOTE_BIB}@article{zeta2020, author = {Zeta, Zed}, title = {Tidal Sediment Transport}, journal = {Estuarine Science}, year = {2020}, doi = {10.1000/zeta}}\n`;
const MULTI_DRAFT = [
  'First.[^a] Second [@zeta2020]. Third.[^b] Fourth.^[See [@alpha2019, p. 3] and [@alpha2019, p. 5].] Fifth.[^c]',
  '',
  '[^a]: A narrative @zeta2020 and a bracketed [@alpha2019].',
  '    The same note, on a continued line, cites [@zeta2020, p. 9].',
  '',
  '    A second paragraph of the same note: see [@alpha2019].',
  '',
  '[^b]: A note whose text runs on',
  'without an indent, citing [@zeta2020] on its second line.',
  '',
  '[^c]: Nothing is cited here.',
  '',
  'A last body citation [@alpha2019].',
  '',
].join('\n');

test('Chicago notes: every citation of a note the author wrote is in that note, however the note is written', async () => {
  const md = readFileSync(await exportNoteDraft(MULTI_DRAFT, 'md', MULTI_BIB), 'utf8');
  assert.doesNotMatch(md, /\[@|@zeta|@alpha/, `a citation is left as typed:\n${md}`);
  const notes = definedNotes(md);
  // The author's three notes and one for each of the two citations in the body.
  assert.deepEqual(notes.map(([label]) => label).slice(0, 3), ['a', 'b', 'c'], md);
  assert.equal(notes.length, 5, md);
  for (const [label, text] of notes) assert.ok(!text.includes('[^'), `[^${label}] holds a note mark:\n${md}`);
  // The note that holds four citations holds the text of each.
  const a = md.slice(md.indexOf('[^a]:'), md.indexOf('[^b]:'));
  assert.match(a, /narrative Zed Zeta, “Tidal Sediment Transport,” \*Estuarine Science\*, 2020, https:\/\/doi\.org\/10\.1000\/zeta and a bracketed \(Al Alpha, “Barrage Effects,” \*K\*/, a);
  assert.match(a, /on a continued line, cites \(Zeta, “Tidal Sediment Transport,” 9\)\./, a);
  assert.match(a, /see \(Alpha, “Barrage Effects”\)\./, a);
  assert.match(md, /^without an indent, citing \(Zeta\) on its second line\.$/m, 'a line that runs on is in the note');
  assert.match(md, /Fourth\.\^\[See \(Alpha, “Barrage Effects,” 3\) and \(Alpha, 5\)\.\] Fifth\./, md);
  assert.match(md, /^\[\^c\]: Nothing is cited here\.$/m);
  assertNotesPair(md);
});

test('Chicago notes (every form of a note): the Markdown export\'s notes read the way the docx\'s notes of the same paper read', needsTool('pandoc'), async () => {
  assert.equal((await notesAsDocx(MULTI_DRAFT, MULTI_BIB)).length, 6);
});

// Two works: a `[^a]:` line under a paragraph's text is text, so the citation in it is the body's, and numbered after
// the body citation above it; and a note that cites two works is one note, so the body citation after it is not
// read as a repeat of the note's last work.
const TWO_WORK_DRAFTS = {
  runsOn: 'A.[^a] B [@zeta2020].\n[^a]: See [@alpha2019].\n',
  twoInNote: 'A.[^a] B [@zeta2020].\n\n[^a]: See [@alpha2019].\n    Continued [@zeta2020].\n',
  // A note inside a note is a note of its own, and the work the outer one cites after it is cited in the outer one.
  nested: 'A.^[In ^[deep [@alpha2019]] and [@zeta2020].] C [@zeta2020].\n',
};

// A `[^a]:` line with no blank line above it is a note where the block above it ends with its last line.
const DEFINITION_AFTER_BLOCK = {
  pipeTable: 'A.[^a] B [@zeta2020].\n\na | b\n--|--\n1 | 2\n[^a]: See [@alpha2019].\n',
  div: 'A.[^a] B [@zeta2020].\n\n::: note\nx\n:::\n[^a]: See [@alpha2019].\n',
  html: 'A.[^a] B [@zeta2020].\n\n<p>x</p>\n[^a]: See [@alpha2019].\n',
  title: 'A.[^a] B [@zeta2020].\n\n[j]: http://example.org\n  "A title"\n[^a]: See [@alpha2019].\n',
  emptyItem: 'A.[^a] B [@zeta2020].\n\n-\n[^a]: See [@alpha2019].\n',
  numberHeading: 'A.[^a] B [@zeta2020].\n\ni.\n===\n[^a]: See [@alpha2019].\n',
};

// A `[^a]:` line with no blank line above it that is text: its citation is a note of its own, after the body's.
const DEFINITION_AS_TEXT = {
  itemText: 'A.[^a] B [@zeta2020].\n\n-\n    text\n[^a]: See [@alpha2019].\n',
  itemCode: 'A.[^a] B [@zeta2020].\n\n-\n    code\n[^a]: See [@alpha2019].\n',
  indentedFence: 'A.[^a] B [@zeta2020].\n\n::: note\nx\n  :::\n[^a]: See [@alpha2019].\n',
  tagUnderLabel: 'A.[^a] B [@zeta2020].\n\n[j]:\n<b>x</b>\n[^a]: See [@alpha2019].\n',
};

for (const [name, draft] of Object.entries({ ...TWO_WORK_DRAFTS, ...DEFINITION_AFTER_BLOCK, ...DEFINITION_AS_TEXT })) {
  test(`Chicago notes (${name}): the Markdown export's notes read the way the docx's notes of the same paper read`, needsTool('pandoc'), async () => {
    await notesAsDocx(draft, MULTI_BIB);
  });
}

for (const [title, draft] of [
  ['under a paragraph\'s text is text, and its citation is a note of the body', TWO_WORK_DRAFTS.runsOn],
  ['under an item\'s indented text is text, and its citation is not written into it', DEFINITION_AS_TEXT.itemCode],
] as const) {
  test(`Chicago notes: a \`[^a]:\` line ${title}`, async () => {
    const md = readFileSync(await exportNoteDraft(draft, 'md', MULTI_BIB), 'utf8');
    assert.match(md, /^\[\^a\]: See\.\[\^2\]$/m, md);
    assert.match(md, /^\[\^1\]: Zed Zeta, “Tidal Sediment Transport,” \*Estuarine Science\*, 2020, https:\/\/doi\.org\/10\.1000\/zeta\.$/m, md);
    assert.match(md, /^\[\^2\]: Al Alpha, “Barrage Effects,” \*K\*, 2019, https:\/\/doi\.org\/10\.1000\/alpha\.$/m, md);
  });
}

test('Chicago notes: a `[^a]:` line right under a block that ends with its last line is a note, and its citation is written in it', async () => {
  for (const [name, draft] of Object.entries(DEFINITION_AFTER_BLOCK)) {
    const md = readFileSync(await exportNoteDraft(draft, 'md', MULTI_BIB), 'utf8');
    assert.match(md, /^\[\^a\]: See \(Al Alpha, “Barrage Effects,” \*K\*, 2019, https:\/\/doi\.org\/10\.1000\/alpha\)\.$/m, `${name}:\n${md}`);
    assert.doesNotMatch(md, /\[\^a\]: See\.\[\^/, `${name} made a note of its own for the citation:\n${md}`);
  }
});

test('Chicago notes: the body citation after a note that holds two citations is the short form with the title', async () => {
  const md = readFileSync(await exportNoteDraft(TWO_WORK_DRAFTS.twoInNote, 'md', MULTI_BIB), 'utf8');
  assert.match(md, /^\[\^1\]: Zeta, “Tidal Sediment Transport\.”$/m, md);
});

// In a style that makes no notes of its own, a note the author wrote that is only a citation keeps the full
// stop the author put after it: the citation is not the note's text, as a Chicago note's is.
const STOPPED_NOTES = {
  footnote: NOTE_DRAFTS.alone,
  inline: 'Barrages change estuaries.^[[@alpha2019].] Tides rise.\n',
};

test('IEEE, APA and AMA: a note that is only a citation keeps the author\'s full stop', async () => {
  const ieee = readFileSync(await exportNoteDraft(STOPPED_NOTES.footnote, 'md', NOTE_BIB, 'ieee'), 'utf8');
  assert.match(ieee, /^\[\^a\]: \[1, p\. 3\]\.$/m, ieee);
  const apa = readFileSync(await exportNoteDraft(STOPPED_NOTES.inline, 'md', NOTE_BIB, 'apa'), 'utf8');
  assert.match(apa, /estuaries\.\^\[\(Alpha, 2019\)\.\] Tides rise\./, apa);
  const ama = readFileSync(await exportNoteDraft(STOPPED_NOTES.footnote, 'md', NOTE_BIB, 'ama'), 'utf8');
  assert.match(ama, /^\[\^a\]:\s*<sup>[^<]*<\/sup>\.$/m, ama);
});

test('offline LaTeX, IEEE and APA: a note that is only a citation keeps the author\'s full stop', async () => {
  const ieee = readFileSync(await exportNoteDraft(STOPPED_NOTES.footnote, 'latex', NOTE_BIB, 'ieee'), 'utf8');
  assert.match(ieee, /: \[1, p\. 3\]\.$/m, ieee);
  const apa = readFileSync(await exportNoteDraft(STOPPED_NOTES.inline, 'latex', NOTE_BIB, 'apa'), 'utf8');
  assert.match(apa, /\[\(Alpha, 2019\)\.\] Tides rise\./, apa);
});

/**
 * What Pandoc prints for the exported file `path` in plain text, from the first section on, whitespace
 * collapsed and a table's rules, which Pandoc draws on more lines for a table read from the docx than for one read
 * from Markdown, left out.
 */
function printedBody(path: string): string {
  const out = readBack(path, 'plain');
  return out.slice(out.search(/^Intro$/m)).replace(/-{3,}/g, '').replace(/\s+/g, ' ').trim();
}

// The notes the author wrote that are only a citation, a `[^a]:` line that is text, and one under a block that
// ends with its last line, in the numbered and the author-date style. An empty list item is left out: the
// Markdown prints its bullet and the docx does not.
const { pipeTable, div, html, title, numberHeading } = DEFINITION_AFTER_BLOCK;
const { itemText, indentedFence, tagUnderLabel } = DEFINITION_AS_TEXT;
const NUMBERED_DRAFTS = {
  ...STOPPED_NOTES, runsOn: TWO_WORK_DRAFTS.runsOn, pipeTable, div, html, title, numberHeading, itemText, indentedFence, tagUnderLabel,
};
for (const style of ['ieee', 'apa']) {
  for (const [name, draft] of Object.entries(NUMBERED_DRAFTS)) {
    test(`${style} (${name}): the Markdown export reads the way the docx of the same paper reads`, needsTool('pandoc'), async () => {
      const fromMd = printedBody(await exportNoteDraft(draft, 'md', MULTI_BIB, style));
      const fromDocx = printedBody(await exportNoteDraft(draft, 'docx', MULTI_BIB, style));
      assert.equal(fromMd, fromDocx);
    });
  }
}

test('done --format md, Chicago notes: a footnote the author wrote holds its citation in the exported file', async () => {
  const root = await compiledPaper({
    title: 'Tidal Barrages', bib: NOTE_BIB, configToml: '[project]\ncitation_style = "chicago-notes-bib"\n',
    sections: [{ slug: 'intro', title: 'Intro', draft: NOTE_DRAFTS.footnote, sources: ['alpha2019'] }],
  });
  const md = readFileSync(exported(root, 'md'), 'utf8');
  assert.match(md, new RegExp(`^\\[\\^a\\]: The standard review is by Alpha \\(Al Alpha, ${ALPHA_NOTE_RE}\\)\\.$`, 'm'), md);
  assert.deepEqual(definedNotes(md).map(([label]) => label), ['a'], md);
});

test('IEEE: a work cited in a note the author wrote is numbered where the note is referred to', async () => {
  const md = readFileSync(await exportNoteDraft('A.[^a] B [@zeta2020]. C [@alpha2019].\n\n[^a]: See [@alpha2019].\n', 'md', MULTI_BIB, 'ieee'), 'utf8');
  assert.match(md, /A\.\[\^a\] B \[2\]\. C \[1\]\./, md);
  assert.match(md, /^\[\^a\]: See \[1\]\.$/m, md);
  assert.match(referencesOf(md), /\[1\] A\. Alpha[\s\S]*\[2\] Z\. Zeta/, md);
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

/** A section both works are assigned to, whose draft is then `draft`, run through `pensmith verify 1`. */
function verifyWithBothAssigned(draft: string, env: Record<string, string> = {}): VerifiedSection {
  const written = writtenSection(BOTH_CITED, CHECKED_BIB);
  writeFileSync(join(written.section, 'DRAFT.md'), draft);
  return verifyWritten(written, env);
}

/** A one-section paper, verified and compiled, that cites both works; `draft` is its section's text. */
const paperCitingBoth = (draft: string): Promise<string> =>
  compiledPaper({ title: 'Tidal Barrages', bib: CHECKED_BIB, sections: [{ slug: 'intro', title: 'Introduction', draft, sources: ['zeta2020', 'alpha2019'] }] });

for (const [label, env] of [['with Pandoc', {}], ['without Pandoc', { PATH: pathWithoutPandoc() }]] as const) {
  test(`verify ${label}: a second key inside a citation's brackets fails the section (exit 2), and the row says how to write the two`, label === 'with Pandoc' ? needsTool('pandoc') : {}, () => {
    // Both works are assigned to the section; the draft then holds the bracket.
    const { status, out, record } = verifyWithBothAssigned(INNER_DRAFT, env);
    assert.equal(status, 2, out);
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
  for (const cluster of [INNER, '[see @alpha2019 and @zeta2020, p. 3]', '[@zeta2020; cf. @alpha2019 and @zeta2020]', '[@alpha2019, p. 3 [emphasis added], and @zeta2020]', '[@alpha2019, see [the note] and @zeta2020]']) {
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

// The same when the citation's brackets hold other brackets. The grammar
// read two citations side by side there (`@alpha2019 ... and @zeta2020`), so
// both works were checked and the Markdown export printed both, while Pandoc
// read the second inside the first and a docx printed the second alone: the
// first work's citation and its page were gone from the claim, with every
// step exiting 0.
const NESTED = '[@alpha2019, p. 3 [emphasis added], and @zeta2020]';
const NESTED_DRAFT = `# Introduction\n\nBarrages trap sediment ${NESTED}.\n`;
const NESTED_ROW = /\[@alpha2019, p\. 3 \[emphasis added\], and @zeta2020\]\S* is UNPARSEABLE — a second key, @zeta2020,[^\n]*\[@a; @b\]/;
// A bracket in which only Pandoc reads a citation within a citation: the
// inner bracket closes the prefix of a citation of its own, `[sic]@alpha2019]`.
const ONLY_PANDOC = '[@zeta2020, [sic]@alpha2019] upstream]';
const ONLY_PANDOC_DRAFT = `# Introduction\n\nBarrages trap sediment ${ONLY_PANDOC}.\n`;

for (const [label, env] of [['with Pandoc', {}], ['without Pandoc', { PATH: pathWithoutPandoc() }]] as const) {
  test(`verify ${label}: a second key after a bracket inside a citation's brackets fails the section (exit 2), in one row`, label === 'with Pandoc' ? needsTool('pandoc') : {}, () => {
    const { status, out, record } = verifyWithBothAssigned(NESTED_DRAFT, env);
    assert.equal(status, 2, out);
    assert.equal(record.status, 'failed');
    const rows = record.citations.filter((c) => c.verdict === 'UNPARSEABLE');
    assert.deepEqual(rows.map((c) => c.citekey), [NESTED], JSON.stringify(record.citations, null, 1));
    assert.match(rows[0]!.reason, /@zeta2020/, 'the reason names the key inside');
    assert.match(rows[0]!.reason, /\[@a; @b\]/, 'and how to cite two works in one bracket');
  });
}

test("verify with Pandoc: a citation only Pandoc reads inside another fails the section (exit 2), by Pandoc's reading", needsTool('pandoc'), () => {
  const { status, out, record } = verifyWithBothAssigned(ONLY_PANDOC_DRAFT);
  assert.equal(status, 2, out);
  assert.equal(record.status, 'failed');
  const rows = record.citations.filter((c) => c.verdict === 'UNPARSEABLE');
  assert.deepEqual(rows.map((c) => c.citekey), ['@alpha2019 inside the citation of @zeta2020'], JSON.stringify(record.citations, null, 1));
  assert.match(rows[0]!.reason, /Pandoc reads the citation of @alpha2019 inside the citation of @zeta2020/);
  assert.match(rows[0]!.reason, /\[@a; @b\]/);
});

test("compile: a verified section edited to hold a second key after a bracket inside a citation's brackets is refused by the re-check (exit 2)", needsTool('pandoc'), async () => {
  const root = await paperCitingBoth(BOTH_CITED);
  writeFileSync(join(root, '.paper', 'sections', '01-intro', 'DRAFT.md'), NESTED_DRAFT);
  const r = runCli(['compile', '--yolo'], root);
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 2, out);
  assert.match(out, NESTED_ROW);
  assert.match(out, /No DRAFT\.md written/);
});

for (const format of ['md', 'docx'] as const) {
  test(`done --format ${format}: a compiled draft with a second key after a bracket inside a citation's brackets is refused for that, and nothing is exported`, needsTool('pandoc'), async () => {
    const root = await paperCitingBoth(NESTED_DRAFT);
    const out = refusedDone(root, format);
    assert.match(out, NESTED_ROW);
    nothingExported(root);
  });
}

test('done --format docx: a compiled draft with a citation only Pandoc reads inside another is refused, and nothing is exported', needsTool('pandoc'), async () => {
  const root = await paperCitingBoth(ONLY_PANDOC_DRAFT);
  const out = refusedDone(root, 'docx');
  assert.match(out, /@alpha2019 inside the citation of @zeta2020\S* is UNPARSEABLE/);
  nothingExported(root);
});

test('export: the exporter itself refuses a manuscript in which Pandoc reads a citation inside another', needsTool('pandoc'), async () => {
  const root = await compiledPaper({ bib: BIB, compiled: `# Tidal Barrages\n\nBarrages trap sediment ${ONLY_PANDOC}.\n`, sections: [{ slug: 'intro', title: 'Introduction', draft: 'x\n' }] });
  await assert.rejects(
    exportDraft({ inputPath: join(root, '.paper', 'DRAFT.md'), format: 'docx', paperRoot: root, style: 'apa' }),
    (err: unknown) => {
      assert.ok(err instanceof ExportError, String(err));
      assert.equal(err.kind, 'invalid-input');
      assert.deepEqual(err.details, ['@alpha2019 inside the citation of @zeta2020']);
      assert.match(err.message, /\[@a; @b\]/);
      return true;
    },
  );
  nothingExported(root);
});

// An inline note holds running text, and Pandoc reads the keys in it as
// citations side by side. The verifier took the note's brackets for one
// citation's and refused the section for a second key that is none there;
// before that, with no Pandoc, the second work of such a note went unchecked.
const NOTE_DRAFT = '# Introduction\n\nBarrages trap sediment.^[Compare @zeta2020 [p. 5] with @alpha2019 [p. 12].] The bed rises.\n';
const NOTE_WITH_UNKNOWN_WORK = '# Introduction\n\nBarrages trap sediment.^[See @zeta2020 and @ghost2021 for reviews.] The bed rises.\n';

for (const [label, env] of [['with Pandoc', {}], ['without Pandoc', { PATH: pathWithoutPandoc() }]] as const) {
  const tool = label === 'with Pandoc' ? needsTool('pandoc') : {};
  test(`verify ${label}: an inline note that cites two works verifies, with each work checked`, tool, () => {
    const { status, out, record } = verifyWithBothAssigned(NOTE_DRAFT, env);
    assert.equal(status, 0, out);
    assert.equal(record.status, 'verified');
    assert.deepEqual(record.citations.map((c) => [c.citekey, c.verdict]), [['zeta2020', 'OK'], ['alpha2019', 'OK']]);
  });

  test(`verify ${label}: the second work of an inline note is checked like any other, and one with no entry fails the section (exit 2)`, tool, () => {
    const { status, out, record } = verifyWithBothAssigned(NOTE_WITH_UNKNOWN_WORK, env);
    assert.equal(status, 2, out);
    assert.equal(record.status, 'failed');
    assert.deepEqual(record.citations.map((c) => [c.citekey, c.verdict]), [['zeta2020', 'OK'], ['ghost2021', 'FABRICATED']]);
  });
}

for (const format of ['md', 'docx'] as const) {
  test(`compile and done --format ${format}: an inline note that cites two works exports with both in the note and in the reference list`, needsTool('pandoc'), async () => {
    const root = compiled(await verifiedPaper([{ slug: 'intro', title: 'Introduction', draft: NOTE_DRAFT, sources: ['zeta2020', 'alpha2019'] }]));
    const path = exported(root, format);
    const text = format === 'md' ? readFileSync(path, 'utf8') : readBack(path, 'plain');
    assert.match(text, /Compare Zeta \(2020, p\. 5\) with Alpha \(2019, p\. 12\)\./, text);
    const references = text.slice(text.indexOf('References'));
    assert.match(references, /Tidal Sediment Transport/, text);
    assert.match(references, /Barrage Effects/, text);
  });
}

// Footnote and link labels belong to a section. Sections are written and
// verified one at a time, so each numbers its notes from [^1]; Pandoc keeps
// one definition of a label for the whole document. Joined as they stood,
// two such sections exported the first section's claim under the second
// section's note and source, and dropped the first note's work from the
// reference list, with every step exiting 0.
const SEDIMENT = 'Barrages trap sediment behind the wall.[^1] The bed rises for decades.\n\n[^1]: The sediment budget is worked out by Zeta [@zeta2020, p. 5].\n';
const BEDS = 'Estuary beds upstream grow finer.[^1] The change is slow.\n\n[^1]: The grain sizes are tabulated by Alpha [@alpha2019, p. 12].\n';

/** A paper of the sections given, each verified by the real `pensmith verify`. */
async function verifiedPaper(sections: Array<{ slug: string; title: string; draft: string; sources: string[] }>): Promise<string> {
  const root = await compiledPaper({ title: 'Tidal Barrages', bib: CHECKED_BIB, sections });
  for (let n = 1; n <= sections.length; n += 1) {
    const v = runCli(['verify', String(n)], root);
    assert.equal(v.status, 0, `verify ${n}\n${v.stdout}${v.stderr}`);
  }
  return root;
}

const twoSections = (first: string, second: string): Promise<string> => verifiedPaper([
  { slug: 'sediment', title: 'Sediment', draft: first, sources: ['zeta2020'] },
  { slug: 'beds', title: 'Estuary Beds', draft: second, sources: ['alpha2019'] },
]);

/** The verified paper at `root`, compiled by the real `pensmith compile`. */
function compiled(root: string): string {
  const c = runCli(['compile', '--yolo'], root);
  assert.equal(c.status, 0, c.stdout + c.stderr);
  return root;
}

/** A paper of two sections with the drafts given, each verified and then compiled. */
const compiledFromTwo = async (first: string, second: string): Promise<string> => compiled(await twoSections(first, second));

/** `done --yolo --raw --format <format>` in `root`, which must export; the exported manuscript's path. */
function exported(root: string, format: 'md' | 'docx'): string {
  const r = runCli(['done', '--yolo', '--raw', '--format', format], root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return join(root, '.paper', 'export', `DRAFT.${format}`);
}

/** How Pandoc reads the exported file at `path`, written as `to`. */
function readBack(path: string, to: 'plain' | 'html'): string {
  const r = spawnSync('pandoc', [path, '--to', to, '--wrap=none'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

test('compile and done --format docx: two verified sections that both use [^1] export both notes, each under its own claim, and both works', needsTool('pandoc'), async () => {
  const root = await compiledFromTwo(SEDIMENT, BEDS);
  const text = readBack(exported(root, 'docx'), 'plain');
  // Each claim carries its own section's note.
  assert.match(text, /behind the wall\.\[1\]/, text);
  assert.match(text, /grow finer\.\[2\]/, text);
  assert.match(text, /\[1\] The sediment budget is worked out by Zeta \(Zeta, 2020, p\. 5\)\./, text);
  assert.match(text, /\[2\] The grain sizes are tabulated by Alpha \(Alpha, 2019, p\. 12\)\./, text);
  // And the reference list holds both works.
  const references = text.slice(text.indexOf('References'));
  assert.match(references, /Tidal Sediment Transport/, text);
  assert.match(references, /Barrage Effects/, text);
});

test('compile and done --format md: each section\'s note keeps its own label, mark and definition alike', async () => {
  const root = await compiledFromTwo(SEDIMENT, BEDS);
  const md = readFileSync(exported(root, 'md'), 'utf8');
  /** The text of the note whose mark follows `claim`. */
  const noteAfter = (claim: string): string => {
    const label = new RegExp(`${claim}\\[\\^([^\\]\\s]+)\\]`).exec(md)?.[1];
    assert.ok(label, `no note mark after "${claim}":\n${md}`);
    const definitions = md.split('\n').filter((line) => line.startsWith(`[^${label}]:`));
    assert.equal(definitions.length, 1, `[^${label}] is defined ${definitions.length} times:\n${md}`);
    return definitions[0]!;
  };
  assert.match(noteAfter('behind the wall\\.'), /The sediment budget is worked out by Zeta \(Zeta, 2020, p\. 5\)/);
  assert.match(noteAfter('grow finer\\.'), /The grain sizes are tabulated by Alpha \(Alpha, 2019, p\. 12\)/);
  assert.match(md, /Tidal Sediment Transport/);
  assert.match(md, /Barrage Effects/);
});

test('compile and done --format docx: two sections that both name a link [src] export each link to its own address', needsTool('pandoc'), async () => {
  const root = await compiledFromTwo(
    'Barrages trap sediment [@zeta2020, p. 5]. The survey is public: see [the survey data][src] or [src].\n\n[src]: https://one.example/survey\n',
    'Estuary beds grow finer [@alpha2019, p. 12]. The tables are public: see [the tide tables][src].\n\n[src]: https://two.example/tides\n',
  );
  const html = readBack(exported(root, 'docx'), 'html');
  assert.match(html, /<a href="https:\/\/one\.example\/survey">the survey data<\/a> or <a href="https:\/\/one\.example\/survey">src<\/a>/, html);
  assert.match(html, /<a href="https:\/\/two\.example\/tides">the tide tables<\/a>/, html);
});

test('compile and done: colliding notes that hold quotations export, and done does not read a quotation the sections never held', needsTool('pandoc'), async () => {
  const root = await compiledFromTwo(
    'Barrages trap sediment behind the wall.[^1]\n\n[^1]: Zeta calls the wall "a slow and patient trap" [@zeta2020, p. 5].\n',
    'Estuary beds upstream grow finer.[^1]\n\n[^1]: Alpha calls the bed "a record of every tide" [@alpha2019, p. 12].\n',
  );
  const text = readBack(exported(root, 'docx'), 'plain');
  assert.match(text, /\[1\] Zeta calls the wall “a slow and patient trap” \(Zeta, 2020, p\. 5\)\./, text);
  assert.match(text, /\[2\] Alpha calls the bed “a record of every tide” \(Alpha, 2019, p\. 12\)\./, text);
});

// The backstop. compile reads a note's definition and a link's on one line.
// A label defined twice in another form, or twice within one section, still
// reaches Pandoc as one label with two definitions: Pandoc prints one of
// them under every use and only warns. The export refuses on that warning.
const TWICE = /defined more than once/;

test('export: a manuscript in which Pandoc finds a note or a link label defined twice is refused, with each label', needsTool('pandoc'), async () => {
  const compiled = [
    '# Tidal Barrages',
    '',
    'Barrages trap sediment.[^1] See [the survey][src].',
    '',
    '[^1]: The budget is worked out by Zeta [@zeta2020, p. 5].',
    '',
    '[src]: https://one.example/survey',
    '',
    'Estuary beds grow finer.[^1] See [the tables][src].',
    '',
    '[^1]: The grain sizes are tabulated by Alpha [@alpha2019, p. 12].',
    '',
    '[src]: https://two.example/tides',
    '',
  ].join('\n');
  for (const format of ['docx', 'latex'] as const) {
    const root = await compiledPaper({ bib: BIB, compiled, sections: [{ slug: 'intro', title: 'Introduction', draft: 'x\n' }] });
    await assert.rejects(
      exportDraft({ inputPath: join(root, '.paper', 'DRAFT.md'), format, paperRoot: root, style: 'apa' }),
      (err: unknown) => {
        assert.ok(err instanceof ExportError, String(err));
        assert.equal(err.kind, 'invalid-input', format);
        assert.match(err.message, TWICE);
        assert.deepEqual(err.details, ['[^1]', '[src]']);
        return true;
      },
    );
    nothingExported(root, format);
  }
});

test('done --format docx: two sections whose [src] definitions compile does not read are refused (exit 2) with the label, and nothing is exported', needsTool('pandoc'), async () => {
  // The address is on the line under the label, a form Pandoc reads as a definition.
  const root = await compiledFromTwo(
    'Barrages trap sediment [@zeta2020, p. 5]. See [the survey data][src].\n\n[src]:\n    https://one.example/survey\n',
    'Estuary beds grow finer [@alpha2019, p. 12]. See [the tide tables][src].\n\n[src]:\n    https://two.example/tides\n',
  );
  const out = refusedDone(root, 'docx');
  assert.match(out, TWICE);
  assert.match(out, /\[src\]/);
  nothingExported(root);
});

test('done --format docx: a section that defines one note label twice is refused (exit 2) with the label as compile wrote it', needsTool('pandoc'), async () => {
  const root = await compiledFromTwo(
    'Barrages trap sediment.[^1] The bed rises.[^1]\n\n[^1]: See Zeta [@zeta2020, p. 5].\n\n[^1]: See Zeta again [@zeta2020, p. 9].\n',
    BEDS,
  );
  const out = refusedDone(root, 'docx');
  assert.match(out, TWICE);
  assert.match(out, /\[\^1-1\]/);
  nothingExported(root);
});

// A table whose columns are set by position. Written as its section's own, a
// label is longer: with every section's labels rewritten, the mark of a note
// in a tight cell of a one-section paper ran into the next column, Pandoc
// read no note there, and the note's source left the reference list while
// every step exited 0.
const TIGHT_TABLE = [
  'Barrages trap sediment [@zeta2020, p. 5]. The beds were sampled at two sites.',
  '',
  'Site    Depth',
  '------- -----',
  'bed[^1] 12',
  'wall    7',
  '',
  '[^1]: The grain sizes are tabulated by Alpha [@alpha2019, p. 12].',
  '',
].join('\n');
const ROOMY_TABLE = TIGHT_TABLE.replace('Site    Depth\n------- -----\nbed[^1] 12\nwall    7', 'Site       Depth\n---------  -----\nbed[^1]    12\nwall       7');

test('compile and done --format docx: a one-section paper with a note in a tight table cell keeps the table as typed, the note and both works', needsTool('pandoc'), async () => {
  const root = compiled(await verifiedPaper([{ slug: 'sediment', title: 'Sediment', draft: TIGHT_TABLE, sources: ['zeta2020', 'alpha2019'] }]));
  assert.match(readFileSync(join(root, '.paper', 'DRAFT.md'), 'utf8'), /^bed\[\^1\] 12$/m, 'no other section uses the label: it is left as typed');
  const text = readBack(exported(root, 'docx'), 'plain');
  assert.match(text, /bed\[1\]\s+12/, text);
  assert.match(text, /\[1\] The grain sizes are tabulated by Alpha \(Alpha, 2019, p\. 12\)\./, text);
  const references = text.slice(text.indexOf('References'));
  assert.match(references, /Tidal Sediment Transport/, text);
  assert.match(references, /Barrage Effects/, text);
});

test('compile and done --format docx: a note label two sections share, in a table cell with room, exports the table and each note under its own claim', needsTool('pandoc'), async () => {
  const root = await compiledFromTwo(ROOMY_TABLE.replace('@alpha2019, p. 12', '@zeta2020, p. 9'), BEDS);
  assert.match(readFileSync(join(root, '.paper', 'DRAFT.md'), 'utf8'), /^bed\[\^1-1\]  12$/m, 'the longer label takes two of the spaces that end its cell');
  const text = readBack(exported(root, 'docx'), 'plain');
  assert.match(text, /bed\[1\]\s+12/, text);
  assert.match(text, /grow finer\.\[2\]/, text);
  assert.match(text, /\[1\] The grain sizes are tabulated by Alpha \(Zeta, 2020, p\. 9\)\./, text);
  assert.match(text, /\[2\] The grain sizes are tabulated by Alpha \(Alpha, 2019, p\. 12\)\./, text);
});

test('compile: a note label two sections share, in a table cell with no room for a longer label, is refused (exit 2) with its section, label and line', async () => {
  const root = await twoSections(TIGHT_TABLE.replace('@alpha2019, p. 12', '@zeta2020, p. 9'), BEDS);
  const r = runCli(['compile', '--yolo'], root);
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 2, out);
  assert.match(out, /REFUSE: section 1 \(sediment\): line 5 holds the label \[\^1\], which another section uses too, in a table/, out);
  assert.match(out, /pensmith verify 1/, out);
  assert.doesNotMatch(out, /REFUSE: section 2/, out);
  assert.match(out, /No DRAFT\.md written/);
  assert.equal(existsSync(join(root, '.paper', 'DRAFT.md')), false, 'no compiled draft');
});

// A row that opens with four or more spaces (a right-aligned first cell) is
// the table's row to Pandoc and an indented code block read line by line.
// compile wrote the shared label's definition in the section's own form and
// left the mark in the row as typed: the note lost its mark, or the link its
// address, with verify and compile exiting 0.
const INDENTED_ROW = [
  'Barrages trap sediment [@zeta2020, p. 5]. The beds were sampled at two sites.',
  '',
  '        Site  Depth',
  '------------  -----',
  '     bed[^1]  12',
  '        wall  7',
  '',
  '[^1]: The grain sizes are tabulated by Zeta [@zeta2020, p. 9].',
  '',
].join('\n');
const INDENTED_ROW_LINK = INDENTED_ROW.replace('     bed[^1]  12', '       [src]  12').replace(/\[\^1\]: .*/, '[src]: https://one.example/survey');
const BEDS_LINK = 'Estuary beds grow finer [@alpha2019, p. 12]. See [the tide tables][src].\n\n[src]: https://two.example/tides\n';

for (const [kind, first, second, label] of [['note', INDENTED_ROW, BEDS, '\\[\\^1\\]'], ['link', INDENTED_ROW_LINK, BEDS_LINK, '\\[src\\]']] as const) {
  test(`compile: a ${kind} label two sections share, on a table row indented four or more spaces, is refused (exit 2) with its section, label and line`, async () => {
    const root = await twoSections(first, second);
    const r = runCli(['compile', '--yolo'], root);
    const out = r.stdout + r.stderr;
    assert.equal(r.status, 2, out);
    assert.match(out, new RegExp(`REFUSE: section 1 \\(sediment\\): line 5 holds the label ${label}, which another section uses too, in a table[^\\n]*on a row indented four or more spaces`), out);
    assert.match(out, /pensmith verify 1/, out);
    assert.doesNotMatch(out, /REFUSE: section 2/, out);
    assert.match(out, /No DRAFT\.md written/);
    assert.equal(existsSync(join(root, '.paper', 'DRAFT.md')), false, 'no compiled draft');
  });
}

test('compile and done --format docx: a label on an indented table row that no other section uses is left as typed, and the table exports with its note', needsTool('pandoc'), async () => {
  const root = compiled(await verifiedPaper([{ slug: 'sediment', title: 'Sediment', draft: INDENTED_ROW, sources: ['zeta2020'] }]));
  assert.match(readFileSync(join(root, '.paper', 'DRAFT.md'), 'utf8'), /^ {5}bed\[\^1\] {2}12$/m);
  const text = readBack(exported(root, 'docx'), 'plain');
  assert.match(text, /bed\[1\]\s+12/, text);
  assert.match(text, /\[1\] The grain sizes are tabulated by Zeta \(Zeta, 2020, p\. 9\)\./, text);
});

test('export: a manuscript with a note compile wrote a label for that nothing refers to is refused, with the label', needsTool('pandoc'), async () => {
  // As a table split by position leaves it when a longer label has pushed the mark out of its cell.
  const body = (note: string): string => [
    '# Tidal Barrages',
    '',
    'Barrages trap sediment [@zeta2020, p. 5].',
    '',
    'Site    Depth',
    '------- -----',
    `bed[^${note}] 12`,
    '',
    `[^${note}]: The grain sizes are tabulated by Alpha [@alpha2019, p. 12].`,
    '',
  ].join('\n');
  for (const format of ['docx', 'latex'] as const) {
    const root = await compiledPaper({ bib: BIB, compiled: body('2-1'), sections: [{ slug: 'intro', title: 'Introduction', draft: 'x\n' }] });
    await assert.rejects(
      exportDraft({ inputPath: join(root, '.paper', 'DRAFT.md'), format, paperRoot: root, style: 'apa' }),
      (err: unknown) => {
        assert.ok(err instanceof ExportError, String(err));
        assert.equal(err.kind, 'invalid-input', format);
        assert.match(err.message, /no mark in it refers to/);
        assert.deepEqual(err.details, ['[^2-1]']);
        return true;
      },
    );
    nothingExported(root, format);
  }
  // The same table with the label as typed has its note, and exports.
  const root = await compiledPaper({ bib: BIB, compiled: body('1'), sections: [{ slug: 'intro', title: 'Introduction', draft: 'x\n' }] });
  await exportDraft({ inputPath: join(root, '.paper', 'DRAFT.md'), format: 'docx', paperRoot: root, style: 'apa' });
});

// Pandoc prints an escaped mark as the mark, so the escapes pensmith's own
// reasons advise (`\(`, `\,`) print no backslash without Pandoc either.
test('export: offline LaTeX prints an escaped punctuation mark as the mark, outside code and formulas', async () => {
  const draft = [
    'The Commune \\(1871) held, as WHO\\, 2021 \\[1] says at 50\\% and \\$5 of \\_it.',
    'Code `a\\,b` and the formula $x\\,y$ keep theirs.',
    '',
    '```',
    'printf\\(1)',
    '```',
  ].join('\n');
  const root = await compiledPaper({ title: 'Cities', bib: '', sections: [{ slug: 'intro', title: 'The \\(1871) Commune\\, again', draft }] });
  const out = await exportDraft({ inputPath: join(root, '.paper', 'DRAFT.md'), format: 'latex', paperRoot: root, pandocPresent: false, style: 'apa' });
  const tex = readFileSync(out.outputPath, 'utf8');
  assert.match(tex, /\\section\{The \(1871\) Commune, again\}/);
  assert.match(tex, /The Commune \(1871\) held, as WHO, 2021 \[1\] says at 50\\% and \\\$5 of \\_it\./);
  assert.match(tex, /a\\textbackslash\{\},b/);
  assert.match(tex, /x\\textbackslash\{\},y/);
  assert.match(tex, /printf\\textbackslash\{\}\(1\)/);
});

// An export made without Pandoc has no warning of Pandoc's to read: the text
// itself shows a label compile wrote that stands nowhere but in its definition.
test('export: a Markdown or offline LaTeX export of a manuscript with a note compile wrote a label for that nothing refers to is refused, with the label', async () => {
  const body = (mark: string, note: string): string => [
    '# Tidal Barrages',
    '',
    `Barrages trap sediment [@zeta2020, p. 5]. The beds were sampled.${mark}`,
    '',
    `> [^${note}]: The grain sizes are tabulated by Alpha [@alpha2019, p. 12].`,
    '',
  ].join('\n');
  const exportOf = async (compiled: string, format: 'md' | 'latex'): Promise<{ root: string; run: Promise<unknown> }> => {
    const root = await compiledPaper({ bib: BIB, compiled, sections: [{ slug: 'intro', title: 'Introduction', draft: 'x\n' }] });
    return { root, run: exportDraft({ inputPath: join(root, '.paper', 'DRAFT.md'), format, paperRoot: root, pandocPresent: false, style: 'apa' }) };
  };
  for (const format of ['md', 'latex'] as const) {
    // The mark kept its typed label, or is gone; the definition has the label compile wrote.
    for (const mark of ['[^1]', '']) {
      const { root, run } = await exportOf(body(mark, '2--1'), format);
      await assert.rejects(run, (err: unknown) => {
        assert.ok(err instanceof ExportError, String(err));
        assert.equal(err.kind, 'invalid-input', format);
        assert.match(err.message, /no mark in it refers to/);
        assert.deepEqual(err.details, ['[^2--1]']);
        return true;
      });
      nothingExported(root, format);
    }
    // With its mark, and under a label the author typed, the note exports.
    await (await exportOf(body('[^2--1]', '2--1'), format)).run;
    await (await exportOf(body('', 'spare'), format)).run;
    // A definition shown in a code block is no note.
    await (await exportOf('# Tidal Barrages\n\nBarrages trap sediment [@zeta2020, p. 5]. A note is typed so:\n\n```\n[^2-1]: The text of the note.\n```\n', format)).run;
  }
});

// The verifier's reasons advise `\,` inside a citation's own words, so an
// escaped mark there prints as the mark without Pandoc too. A mark that would
// start markup in Markdown keeps its backslash.
test("export: an escaped mark in a citation's own prefix and suffix prints as the mark without Pandoc", async () => {
  const draft = 'Sediment moves [see also\\, @zeta2020, figures for Japan\\, 2018 \\(sic\\) at 50\\% \\*not\\* \\_so\\_ \\@home \\\\ here].';
  for (const style of ['apa', 'chicago-notes-bib']) {
    const exportOf = async (format: 'md' | 'latex'): Promise<string> => {
      const root = await compiledPaper({ title: 'Cities', bib: BIB, sections: [{ slug: 'intro', title: 'Introduction', draft }] });
      const out = await exportDraft({ inputPath: join(root, '.paper', 'DRAFT.md'), format, paperRoot: root, pandocPresent: false, style });
      return readFileSync(out.outputPath, 'utf8');
    };
    const md = await exportOf('md');
    assert.match(md, /[Ss]ee also, /);
    assert.ok(md.includes('figures for Japan, 2018 (sic) at 50% \\*not\\* \\_so\\_ \\@home \\\\ here'), md);
    const tex = await exportOf('latex');
    assert.match(tex, /[Ss]ee also, /);
    assert.ok(tex.includes('figures for Japan, 2018 (sic) at 50\\% *not* \\_so\\_ @home \\textbackslash{} here'), tex);
  }
});

// Text copied from a PDF with an icon font can hold private-use characters.
test('export: offline LaTeX leaves a private-use character of the draft or of a title as it is', async () => {
  const icon = '\ue12c';
  const bib = `@article{zeta2020, author = {Zeta, Zed}, title = {Sediment ${icon} Transport}, journal = {Estuarine Science}, year = {2020}, doi = {10.1000/zeta}}\n`;
  const draft = `An icon ${icon} stays, and WHO\\, 2021 [@zeta2020, p. 5${icon}] too.`;
  const root = await compiledPaper({ title: `Cities ${icon}`, bib, sections: [{ slug: 'intro', title: `Introduction ${icon}`, draft }] });
  const out = await exportDraft({ inputPath: join(root, '.paper', 'DRAFT.md'), format: 'latex', paperRoot: root, pandocPresent: false, style: 'apa' });
  const tex = readFileSync(out.outputPath, 'utf8');
  assert.ok(tex.includes(`An icon ${icon} stays, and WHO, 2021`), tex);
  assert.ok(tex.includes(`\\section{Introduction ${icon}}`), tex);
  assert.ok(tex.includes(`Sediment ${icon} Transport`), tex);
  assert.equal(tex.split(icon).length - 1, 5, tex);
});

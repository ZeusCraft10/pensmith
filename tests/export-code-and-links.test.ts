// tests/export-code-and-links.test.ts — the export leaves code and link
// addresses as they were written.
//
// The grammar used to read `@` in an indented code block, an autolink and a
// link destination as a narrative citation. With no bibliography entry for
// it, the exporter wrote it as `\@word` so that Pandoc would print it as
// text, and the backslash then showed in the exported code block and in the
// hyperlink's address, where Pandoc prints every character as written. An
// `@` in prose that cites nothing is still escaped, and prints as `@`.
//
// Needs Pandoc. It skips where Pandoc is missing, and the export CI lane sets
// PENSMITH_REQUIRE_EXPORT_TOOLS=1, which turns a missing Pandoc into a failure.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { exportDraft } from '../bin/lib/exporter.js';
import { docxParts } from './lib/docx-fixture.js';
import { compiledPaper, needsTool } from './lib/export-fixture.js';

const BIB = '@article{zeta2020, author = {Zeta, Zed}, title = {Tidal Sediment Transport}, journal = {Estuarine Science}, year = {2020}, doi = {10.1000/zeta}}\n';

const MANUSCRIPT = [
  '# Tidal Barrages',
  '',
  '## Methods',
  '',
  'Barrages trap sediment upstream [@zeta2020, p. 5]. The model is a small class:',
  '',
  '    class Pool:',
  '        @staticmethod',
  '        def make(): ...',
  '',
  'See the release notes (<https://medium.com/@lab/dataset-release>) and [the post](https://medium.com/@lab/1234).',
  '',
  'Write to the team at the handle @tidelab.',
  '',
].join('\n');

test('a docx export keeps `@` in code and link addresses as written, and prints an uncited `@word` as text', needsTool('pandoc'), async () => {
  const root = await compiledPaper({ bib: BIB, compiled: MANUSCRIPT, sections: [{ slug: 'methods', title: 'Methods', draft: 'x\n' }] });
  const res = await exportDraft({ inputPath: join(root, '.paper', 'DRAFT.md'), format: 'docx', paperRoot: root, pandocPresent: true, style: 'apa' });
  const parts = await docxParts(res.outputPath);
  const body = parts.get('word/document.xml') ?? '';
  const rels = parts.get('word/_rels/document.xml.rels') ?? '';
  assert.doesNotMatch(body + rels, /\\@/, 'no backslash before an @ anywhere in the document');
  assert.match(body, /@staticmethod/, 'the code block keeps its decorator');
  assert.match(rels, /Target="https:\/\/medium\.com\/@lab\/dataset-release"/, rels);
  assert.match(rels, /Target="https:\/\/medium\.com\/@lab\/1234"/, rels);
  assert.match(body, /handle @tidelab/, 'an @word that cites nothing prints as text');
  assert.match(body, /Zeta, 2020, p\. 5/, 'the real citation is rendered');
});

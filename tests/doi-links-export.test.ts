// tests/doi-links-export.test.ts — a DOI typed as a link is a citation nothing
// checked, whatever address the link has: verify, compile and done refuse it.
//
// Only `https://doi.org/…` and `https://dx.doi.org/…` used to be read as a
// DOI typed as text. The same DOI behind `www.doi.org`, no scheme, or a
// publisher's own address passed verify (exit 0, "verified"), and compile and
// `done --format docx` printed it as the support for a claim, though no
// registry was ever asked whether it exists.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { VISIBLE_ISLANDS_BIB } from './lib/verify-cli.js';
import { compiledPaper, needsTool, nothingExported, pathWithoutPandoc, refusedDone, runCli } from './lib/export-fixture.js';

const KEY = 'islands';
const BIB = VISIBLE_ISLANDS_BIB(KEY);

/** Two links to a DOI no registry holds, one typed with its scheme and one without. */
const LINKS = ['https://www.doi.org/10.1234/fake.5678', 'link.springer.com/article/10.1234/fake.5678'];
const DRAFT = `One claim rests on this work [@${KEY}] (${LINKS[0]}), and another on a book (${LINKS[1]}).\n`;
const CLEAN = `One claim rests on this work [@${KEY}].\n`;

// The same DOI behind doubled slashes, which most servers resolve, and with its
// slash percent-encoded, which Springer serves: both exported at the base.
const SPELLINGS = ['https://link.springer.com//article//10.1234/fake.5678', 'https://link.springer.com/content/pdf/10.1007%2Fs00123-020-01234-5.pdf'];
const SPELLED = `One claim rests on this work [@${KEY}] (${SPELLINGS[0]}), and another on a book [the survey](${SPELLINGS[1]}).\n`;

/** Drafts that cite a DOI as a link, and the links each one holds. */
const CASES = [
  ['a DOI typed as a link', LINKS, DRAFT],
  ['a DOI behind doubled slashes or an encoded slash', SPELLINGS, SPELLED],
] as const;

const LEGS = [['without Pandoc', { PATH: pathWithoutPandoc() }], ['with Pandoc', {}]] as const;

/** A compiled paper of one section holding `draft`. */
const paperOf = (draft: string): Promise<string> =>
  compiledPaper({ title: 'Visible Islands', bib: BIB, sections: [{ slug: 'intro', title: 'Introduction', draft, sources: [KEY] }] });

/** Name each of `links` in `out`, as a citation typed as text that blocks. */
function assertNamesLinks(out: string, links: readonly string[] = LINKS): void {
  for (const link of links) assert.ok(out.includes(`"${link}" is RAW_CITATION`), `${link} is named:\n${out}`);
}

/** Each of `links` is a RAW_CITATION row of `record`. */
function assertRows(record: string, links: readonly string[]): void {
  const lines = record.split('\n');
  for (const link of links) assert.ok(lines.some((line) => line.startsWith(`- ${link}: **RAW_CITATION**`)), `${link} is a row:\n${record}`);
}

for (const [label, env] of LEGS) {
  const opts = label === 'with Pandoc' ? needsTool('pandoc') : {};

  for (const [what, links, draft] of CASES) {
    test(`${what} blocks verify, and compile then refuses the section verify blocked (${label})`, opts, async () => {
      const root = await paperOf(draft);
      const verify = runCli(['verify', '1'], root, env);
      assert.equal(verify.status, 2, verify.stdout + verify.stderr);
      const record = readFileSync(join(root, '.paper', 'sections', '01-intro', 'VERIFICATION.md'), 'utf8');
      assert.match(record, /^Status: failed$/m, record);
      assertRows(record, links);
      const compile = runCli(['compile', '--yolo'], root, env);
      assert.equal(compile.status, 2, compile.stdout + compile.stderr);
      assert.match(compile.stdout + compile.stderr, /REFUSED/);
      assert.match(compile.stdout + compile.stderr, /No DRAFT\.md written/);
    });

    test(`done refuses a Markdown export of ${what}, and exports nothing (${label})`, opts, async () => {
      const root = await paperOf(draft);
      const out = refusedDone(root, 'md', env, what);
      assert.match(out, /BLOCKED/);
      assertNamesLinks(out, links);
      nothingExported(root);
    });
  }

  test(`compile's own re-check of a section edited since verify refuses a DOI typed as a link (${label})`, opts, async () => {
    const root = await paperOf(CLEAN);
    writeFileSync(join(root, '.paper', 'sections', '01-intro', 'DRAFT.md'), DRAFT);
    const r = runCli(['compile', '--yolo'], root, env);
    const out = r.stdout + r.stderr;
    assert.equal(r.status, 2, out);
    assert.match(out, /REFUSED/);
    assertNamesLinks(out);
    assert.match(out, /No DRAFT\.md written/);
  });
}

test('done refuses a docx export of a DOI typed as a link, as it refuses a doi.org one', needsTool('pandoc'), async () => {
  const links = [...LINKS, 'https://doi.org/10.1234/fake.5678', ...SPELLINGS];
  const root = await paperOf(`${CLEAN}\n${links.map((link) => `A survey found 87% of teams use them (${link}).`).join('\n\n')}\n`);
  const out = refusedDone(root, 'docx');
  assert.match(out, /BLOCKED/);
  assertNamesLinks(out, links);
  nothingExported(root);
});

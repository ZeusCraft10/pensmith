// tests/pass1-character-references.test.ts — an entry the library stores from
// a Crossref title is the title Pass 1 reads from the same record.
//
// Crossref sends a letter as a named character reference ("Caf&eacute;"). The
// library decodes every name HTML5 defines when it stores the title, so the
// entry holds "Café"; Pass 1 reads the record as Crossref sent it. When the
// two decoded different sets of names, the entry was MIS-CITED against its own
// record. The works are synthetic (crossref/synthetic-character-references.json,
// 10.0000 prefix).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runPass1 } from '../bin/lib/verify/pass1.js';
import { fetchById } from '../bin/lib/sources/crossref.js';
import { namedEntities } from '../bin/lib/html-entities.js';
import { decodeEntities } from '../bin/lib/csl-html.js';
import { nfkcNormalize } from '../bin/lib/normalize.js';
import { stripMarkup } from '../bin/lib/verify/work-match.js';
import { bibFile } from './lib/bib-fixture.js';
import { throughLibrary } from './lib/library-views.js';

const doiOf = (slug: string): string => `10.0000/pensmith-ref-${slug}`;

/** The entry the library writes for the work Crossref holds under `slug`. */
async function storedEntry(slug: string): Promise<string> {
  const candidate = await fetchById(doiOf(slug));
  assert.ok(candidate, `${slug}: no recorded Crossref answer`);
  const { bibPath } = await throughLibrary([candidate]);
  return readFileSync(bibPath, 'utf8');
}

/** The Pass-1 verdict of `bib`'s one entry, cited once, with its DOI changed to that of `slug` when given. */
async function verdictOf(bib: string, against?: string) {
  const text = against ? bib.replace(/(doi\s*=\s*\{)[^}]*\}/i, `$1${doiOf(against)}}`) : bib;
  assert.ok(!against || text !== bib, 'the entry holds no DOI to change');
  const key = /^@\w+\{([^,]+),/m.exec(text)![1]!;
  const [row] = await runPass1(`# S\n\nA claim [@${key}].\n`, bibFile(text));
  return row;
}

const LETTERS = [
  { own: 'eacute', other: 'ouml' },
  { own: 'alpha', other: 'beta' },
  { own: 'iuml', other: 'uuml' },
  // A name that ends in a digit.
  { own: 'sup2', other: 'sup3' },
  // The subtitle is the title's own text, typed once as a reference and once as the letter.
  { own: 'subtitle', other: 'subtitle-ouml' },
] as const;

test('an entry the library stores from a Crossref title with a named letter reference is OK against its own record', async () => {
  const wrong: string[] = [];
  for (const { own } of LETTERS) {
    const bib = await storedEntry(own);
    assert.doesNotMatch(bib, /&[A-Za-z][A-Za-z0-9]*;/, `${own}: the entry holds the decoded title`);
    const row = await verdictOf(bib);
    if (row?.verdict !== 'OK') wrong.push(`${own}: ${row?.verdict} ${row?.reason}`);
  }
  assert.deepEqual(wrong, []);
});

test('the same entry is MIS-CITED against a record whose title has another letter', async () => {
  for (const { own, other } of LETTERS) {
    const row = await verdictOf(await storedEntry(own), other);
    assert.equal(row?.verdict, 'MIS-CITED', `${own} against ${other}: ${row?.reason}`);
    assert.match(row!.reason, /title is not the one Crossref gives/);
  }
});

test('references that were already read stay read: numeric, ampersand, quotation, degree', async () => {
  const bib = await storedEntry('plain');
  assert.match(bib, /Women’s health .* culture at 20°/, bib);
  const row = await verdictOf(bib);
  assert.equal(row?.verdict, 'OK', row?.reason);
});

// What Pass 1 makes of a name must agree with the library's decoding in every
// letter and digit, for every name HTML5 defines: Pass 1 may read dashes,
// quotes and spaces its own way, and nothing else.
test('Pass 1 and the library read every named character reference to the same letters and digits', () => {
  const alphanumerics = (s: string): string => nfkcNormalize(s).replace(/[^\p{L}\p{N}]/gu, '');
  const disagree: string[] = [];
  for (const name of namedEntities().keys()) {
    const reference = `&${name};`;
    if (alphanumerics(stripMarkup(reference)) !== alphanumerics(decodeEntities(reference))) disagree.push(reference);
  }
  assert.deepEqual(disagree, []);
});

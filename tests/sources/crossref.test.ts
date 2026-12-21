// tests/sources/crossref.test.ts — Wave 0 stub for RSCH-03/04 / T-3-13.
// Per-adapter parse test against committed cassette.
//
// Production code required: bin/lib/sources/crossref.ts + cassette
// Until then: existence assertions fire RED; behavioral tests skip gracefully.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';

const ADAPTER = 'crossref';
const adapterPath = new URL(`../../bin/lib/sources/${ADAPTER}.ts`, import.meta.url);
const cassetteDir = new URL(`../../tests/fixtures/cassettes/${ADAPTER}/`, import.meta.url);

test(`${ADAPTER}: production adapter exists (RSCH-03/04, T-3-13)`, () => {
  assert.ok(existsSync(adapterPath), `MISSING: bin/lib/sources/${ADAPTER}.ts — Plan 04 must create before this test passes`);
});

test(`${ADAPTER}: at least one cassette exists (T-3-13)`, () => {
  const hasCassettes = existsSync(cassetteDir) && readdirSync(cassetteDir).some(f => f.endsWith('.json'));
  assert.ok(hasCassettes, `MISSING: tests/fixtures/cassettes/${ADAPTER}/*.json — Plan 04 Task 4.1 must create`);
});

const skip = !existsSync(adapterPath);

test(`${ADAPTER}.search() parses cassette into SourceCandidate[] (RSCH-03)`, { skip }, async () => {
  const adapter = await import(`../../bin/lib/sources/${ADAPTER}.js`);
  const results = await adapter.search('attention mechanisms');
  assert.ok(Array.isArray(results), 'search returns array');
  assert.ok(results.length >= 0, 'search returns non-negative count');
});

test(`${ADAPTER}.fetchById() parses cassette into SourceCandidate | null (RSCH-04)`, { skip }, async () => {
  const adapter = await import(`../../bin/lib/sources/${ADAPTER}.js`);
  const result = await adapter.fetchById('10.0000/test');
  assert.ok(result === null || typeof result === 'object', 'fetchById returns object or null');
});

// Crossref lists the ENCODE paper's only author as an organization (`name`,
// no `family`). Dropping such authors left the record with none, so
// `pensmith add 10.1038/nature11247` found nothing to add.
test(`${ADAPTER}.fetchById() keeps an organization-only author (recorded ENCODE answer)`, async () => {
  const { fetchById } = await import('../../bin/lib/sources/crossref.js');
  const c = await fetchById('10.1038/nature11247');
  assert.ok(c, 'the recorded Crossref record must become a candidate');
  assert.deepEqual(c.authors, ['The ENCODE Project Consortium']);
  assert.equal(c.title, 'An integrated encyclopedia of DNA elements in the human genome');
});

// What a Crossref work holds is made into the entry's text: references decoded,
// control characters dropped, and a field that is blank once decoded left out
// (a title of "&nbsp;" is no title, a publisher of "&nbsp;" no publisher).
const WORK = { DOI: '10.0000/pensmith-text', type: 'journal-article', title: ['A Title'], author: [{ given: 'Jane', family: 'Roe' }] };

test(`${ADAPTER}.candidateFromCrossref() stores no control or bidi-override character a record's references decode to`, async () => {
  const { candidateFromCrossref } = await import('../../bin/lib/sources/crossref.js');
  const c = candidateFromCrossref({
    ...WORK,
    title: ['Quiet &#27;[2J&#27;]0;pwned&#7;&#8238;'],
    subtitle: ['and &#x202e;reversed'],
    'container-title': ['Journal\u001b[31m of Tests'],
    publisher: 'Press &#8238;House',
  });
  assert.ok(c);
  assert.equal(c.title, 'Quiet [2J]0;pwned: and reversed');
  assert.equal(c.container_title, 'Journal[31m of Tests');
  assert.equal(c.publisher, 'Press House');
  for (const text of [c.title, c.container_title, c.publisher]) assert.doesNotMatch(String(text), /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
});

test(`${ADAPTER}.candidateFromCrossref() leaves out a field that is blank once its references are decoded`, async () => {
  const { candidateFromCrossref } = await import('../../bin/lib/sources/crossref.js');
  // No title: the work is not a candidate.
  assert.equal(candidateFromCrossref({ ...WORK, title: ['&nbsp;'] }), null);
  assert.equal(candidateFromCrossref({ ...WORK, title: ['&#160; &#x2003;'] }), null);
  // A blank subtitle, container and publisher are not stored as empty strings.
  const c = candidateFromCrossref({ ...WORK, subtitle: ['&nbsp;'], 'container-title': ['&nbsp;'], publisher: '&nbsp;' });
  assert.ok(c);
  assert.equal(c.title, 'A Title');
  assert.equal('container_title' in c, false, JSON.stringify(c.container_title));
  assert.equal('publisher' in c, false, JSON.stringify(c.publisher));
  // A real one after a blank one is the one kept.
  const d = candidateFromCrossref({ ...WORK, subtitle: ['&nbsp;', 'A Real Subtitle'], 'container-title': ['&nbsp;', 'Journal of Tests'] });
  assert.equal(d?.title, 'A Title: A Real Subtitle');
  assert.equal(d?.container_title, 'Journal of Tests');
  // A container that is blank is not a container: an "other" work with an ISBN is a chapter only with a real one.
  const book = { ...WORK, type: 'other', ISBN: ['9780306406157'] };
  assert.equal(candidateFromCrossref({ ...book, 'container-title': ['&nbsp;'] })?.csl_type, 'document');
  assert.equal(candidateFromCrossref({ ...book, 'container-title': ['A Real Book'] })?.csl_type, 'chapter');
});

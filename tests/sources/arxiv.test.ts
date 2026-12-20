// tests/sources/arxiv.test.ts — Wave 0 stub for RSCH-03/04 / T-3-13.
// Per-adapter parse test against committed cassette.
//
// Production code required: bin/lib/sources/arxiv.ts + cassette
// Until then: existence assertions fire RED; behavioral tests skip gracefully.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';

const ADAPTER = 'arxiv';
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
  const results = await adapter.search('attention mechanisms transformers');
  assert.ok(Array.isArray(results), 'search returns array');
  assert.ok(results.length >= 0, 'search returns non-negative count');
});

test(`${ADAPTER}.fetchById() parses cassette into SourceCandidate | null (RSCH-04)`, { skip }, async () => {
  const adapter = await import(`../../bin/lib/sources/${ADAPTER}.js`);
  const result = await adapter.fetchById('1706.03762');
  assert.ok(result === null || typeof result === 'object', 'fetchById returns object or null');
});

// An arXiv submitter who types "Author One, Author Two, Institute of X, City,
// Country" leaves arXiv's feed with one <author> per comma-separated piece, so
// the affiliation's pieces ("Chair of Physics", "8700", "Austria.") are
// listed as authors, and the stored bibliography named them as such. The
// records are arXiv's real answers (arxiv/affiliations-as-authors.json,
// arxiv/collaboration-author.json); the people are the ones each paper's
// authors are, which an abstract page lists first.
const KHAN_PEOPLE = ['Khan', 'Peil', 'Sharma', 'Selyshchev', 'Valencia', 'Kronast', 'Zimmermann', 'Aslam', 'Raith', 'Teichert', 'Zahn', 'Salvan', 'Matković'];
const MAZIER_PEOPLE = ['Mazier', 'Bilger', 'Forte', 'Peterlik', 'Hale', 'Bordas'];

test(`${ADAPTER}.fetchById() stores a paper's people, not the pieces of the affiliations typed after them`, async () => {
  const { fetchById } = await import(`../../bin/lib/sources/${ADAPTER}.js`);
  for (const [id, people] of [['2304.06533', KHAN_PEOPLE], ['2102.13455', MAZIER_PEOPLE]] as const) {
    const c = await fetchById(id);
    assert.ok(c, `${id} is recorded`);
    assert.deepEqual((c.names ?? []).map((n: { family?: string }) => n.family), people, c.authors.join(' | '));
    assert.equal(c.authors.length, people.length);
    for (const piece of ['Chair of Physics', '8700', 'Austria.', 'D-09107', 'Institute of Computational Engineering']) {
      assert.ok(!c.authors.some((a: string) => a.includes(piece)), `${piece} is not an author of ${id}`);
    }
  }
});

test(`${ADAPTER}.lookupArxiv() gives Pass 1 the same people the store keeps`, async () => {
  const { lookupArxiv, fetchById } = await import(`../../bin/lib/sources/${ADAPTER}.js`);
  for (const [id, people] of [['2304.06533', KHAN_PEOPLE], ['2102.13455', MAZIER_PEOPLE]] as const) {
    const found = await lookupArxiv(id);
    assert.equal(found.kind, 'found');
    const record = found.kind === 'found' ? found.record : null;
    assert.equal(record?.authors.length, people.length, `${id}: ${JSON.stringify(record?.authors.map((a: { text?: string }) => a.text))}`);
    const stored = (await fetchById(id))!.authors;
    assert.deepEqual(record?.authors.map((a: { text?: string }) => a.text).map((t: string | undefined) => (t ?? '').split(' ').pop()), stored.map((a: string) => a.split(',')[0]));
  }
});

test(`${ADAPTER}.fetchById() keeps a collaboration that is an author (recorded ATLAS record)`, async () => {
  const { fetchById } = await import(`../../bin/lib/sources/${ADAPTER}.js`);
  const c = await fetchById('1104.0326');
  assert.ok(c, 'the recorded record must become a candidate');
  assert.deepEqual(c.authors, ['The ATLAS Collaboration']);
});

test(`${ADAPTER}.authorNames() stops at the first name that is not a person, and keeps suffixes and collaborations`, async () => {
  const { authorNames } = await import(`../../bin/lib/sources/${ADAPTER}.js`);
  // A suffix after a name is not the end of a sentence.
  assert.deepEqual(authorNames(['John Doe', 'Jane Smith Jr.', 'Institute of Physics', 'Berlin']), ['John Doe', 'Jane Smith Jr.']);
  // A name that is only punctuation, or holds a digit, or ends a sentence after a word.
  assert.deepEqual(authorNames(['Jane Smith', '.', 'Lund University']), ['Jane Smith']);
  assert.deepEqual(authorNames(['Jane Smith', 'D-09107', 'Chemnitz']), ['Jane Smith']);
  assert.deepEqual(authorNames(['Jane Smith', 'Sweden.', 'Lund']), ['Jane Smith']);
  // A collaboration's name holds "and" and "the" and is still its author, first or later.
  assert.deepEqual(authorNames(['LIGO Scientific Collaboration and Virgo Collaboration']), ['LIGO Scientific Collaboration and Virgo Collaboration']);
  assert.deepEqual(authorNames(['Jane Smith', 'The ATLAS Collaboration', 'Chair of Physics']), ['Jane Smith', 'The ATLAS Collaboration']);
  // A group's name is an author whatever it holds: a digit, a lowercase "for the", a plural.
  for (const group of ['T2K Collaboration', 'NA62 Collaboration', 'for the CMS collaboration', 'ATLAS and CMS Collaborations', 'The Planck Consortium']) {
    assert.deepEqual(authorNames(['Jane Smith', group, 'K. Abe', 'Chair of Physics', 'Berlin']), ['Jane Smith', group, 'K. Abe'], group);
  }
  // A list that would be cut to nothing is left as arXiv gave it.
  assert.deepEqual(authorNames(['Institute of Physics', 'Berlin']), ['Institute of Physics', 'Berlin']);
});

// A list is cut only where a name is certainly part of an address. A word a
// real author's name can hold (the "in" of "Joost in 't Veld", a "for the"
// credit, "and" between two people, a footnote number on a name) never cuts it:
// the authors after such a name would be dropped from the store, and Pass 1
// would call a correct entry mis-cited for naming them.
test(`${ADAPTER}.authorNames() keeps every author after a name that only looks like part of an address`, async () => {
  const { authorNames } = await import(`../../bin/lib/sources/${ADAPTER}.js`);
  const kept = (list: string[]) => assert.deepEqual(authorNames(list), list, list.join(' | '));
  // Dutch surnames with "in": 't (with either apostrophe), het, de, den, der.
  for (const surname of ["in 't Veld", 'in ’t Zand', 'in het Panhuis', 'in de Braekt', 'in den Bosch', 'in der Maur']) {
    kept(['Anneke Ruiter', `Joost ${surname}`, 'Lotte Brandsma']);
  }
  // A credit for a collaboration or a team, in the middle of the list.
  kept(['Jane Smith', 'for the Fermi-LAT Team', 'Bob Jones']);
  kept(['Jane Smith', 'on behalf of the Euclid Team', 'Bob Jones']);
  // Two people typed as one name.
  kept(['Jane Smith', 'A. Jones and B. White', 'Bob Jones']);
  // A footnote number after a name: glued, in parentheses, or as TeX.
  kept(['Jane Smith', 'John Lee1', 'Bob Jones2']);
  kept(['Jane Smith', 'John Lee (1)', 'Bob Jones (1,2)']);
  kept(['Jane Smith', 'John Lee$^1$', 'Bob Jones$^{1,2}$']);
  // The address after them is still cut, with nothing of the people lost.
  assert.deepEqual(authorNames(['Jane Smith', "Joost in 't Veld", 'A. Jones and B. White', 'John Lee1', 'Chair of Physics', '8700']), ['Jane Smith', "Joost in 't Veld", 'A. Jones and B. White', 'John Lee1']);
  assert.deepEqual(authorNames(['Jane Smith', 'for the Fermi-LAT Team', 'Bob Jones', 'Sweden.', 'Lund']), ['Jane Smith', 'for the Fermi-LAT Team', 'Bob Jones']);
  // A street, with its number, is an address.
  assert.deepEqual(authorNames(['Jane Smith', 'Albert-Einstein-Str. 15', 'Berlin']), ['Jane Smith']);
  assert.deepEqual(authorNames(['Jane Smith', 'Leoben 8700', 'Austria.']), ['Jane Smith']);
});

// The same, on a whole record: a synthetic feed with invented authors, one of
// whom has a surname with "in" (arxiv/synthetic-particle-surname.json).
test(`${ADAPTER}.fetchById() and lookupArxiv() keep every author of a record whose list holds a surname with "in"`, async () => {
  const { fetchById, lookupArxiv } = await import(`../../bin/lib/sources/${ADAPTER}.js`);
  const c = await fetchById('2201.04117');
  assert.ok(c, 'the recorded record is a candidate');
  assert.equal(c.authors.length, 3, c.authors.join(' | '));
  assert.ok(c.authors[2]!.startsWith('Brandsma'), c.authors.join(' | '));
  const found = await lookupArxiv('2201.04117');
  assert.equal(found.kind, 'found');
  const texts = found.kind === 'found' ? found.record.authors.map((a: { text?: string }) => a.text) : [];
  assert.deepEqual(texts, ['Anneke Ruiter', "Joost in 't Veld", 'Lotte Brandsma']);
});

// candidateFromArxiv is exported and takes any ArxivEntry, so it cuts the list
// itself: an entry whose authors still hold the pieces of an affiliation (one
// that did not come through the feed's parser) gives the people only.
test(`${ADAPTER}.candidateFromArxiv() cuts the affiliation pieces from the authors of an entry it is given`, async () => {
  const { candidateFromArxiv } = await import(`../../bin/lib/sources/${ADAPTER}.js`);
  const entry = {
    id: 'http://arxiv.org/abs/2412.88888v1',
    title: 'A synthetic paper',
    published: '2024-12-20T10:00:00Z',
    updated: undefined,
    authors: ['Jane Smith', 'Chair of Physics', '8700', 'Austria.'],
    doi: undefined,
    summary: undefined,
  };
  const c = candidateFromArxiv(entry);
  assert.deepEqual(c?.authors, ['Smith, Jane'], c?.authors.join(' | '));
});

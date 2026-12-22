// tests/pubmed-title-brackets.test.ts — which brackets in a PubMed title are PubMed's.
//
// PubMed puts an article's English translation in brackets ("[State of …].") and
// "[Formula: see text]" where a title holds a formula it cannot set. The
// brackets that wrap a whole title are PubMed's sign of a translation and are
// not stored; a title that only starts with a bracket and ends with one
// ("[18F]FDG uptake in tumours [corrected].", "[3H]thymidine uptake
// [proceedings]") is a title as it is printed, and the radiotracer's own
// bracket is part of it. Each title goes through the adapter's own readings of
// an esummary answer: research's (fetchById) and Pass 1's (lookupPmid).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchById, lookupPmid } from '../bin/lib/sources/pubmed.js';
import { pubmedAnswers, useMockRegistries } from './lib/mock-registries.js';

const agent = useMockRegistries('pensmith-pubmed-title-brackets-');

/** An esummary answer for `pmid` with `title` (and a vernacular title, when given). */
function esummary(pmid: string, title: string, vernacular?: string): string {
  return JSON.stringify({
    result: {
      uids: [pmid],
      [pmid]: {
        uid: pmid, title, ...(vernacular ? { vernaculartitle: vernacular } : {}), pubdate: '2012 Mar', source: 'J Nucl Med', fulljournalname: 'Journal of Nuclear Medicine',
        authors: [{ name: 'Doe J', authtype: 'Author' }], articleids: [{ idtype: 'pubmed', value: pmid }],
      },
    },
  });
}

/** Each answer is for a PMID of its own: the mock answers a PMID the same way every time it is asked. */
let nextPmid = 30000001;

/** What research stores, and what Pass 1 reads, as the title of the article PubMed answers `printed` for. */
async function readings(printed: string, vernacular?: string): Promise<{ stored: string | undefined; checked: string | undefined; alternatives: string[] }> {
  const pmid = String(nextPmid++);
  pubmedAnswers(agent(), pmid, 200, esummary(pmid, printed, vernacular));
  const stored = (await fetchById(pmid))?.title;
  const found = await lookupPmid(pmid);
  return found.kind === 'found'
    ? { stored, checked: found.record.title, alternatives: found.record.altTitles ?? [] }
    : { stored, checked: undefined, alternatives: [] };
}

test('a title that starts with a bracket and ends with one is kept as printed: a radiotracer\'s bracket is part of the title', async () => {
  for (const printed of ['[18F]FDG uptake in tumours [corrected].', '[3H]thymidine uptake [proceedings]', '[99mTc]sestamibi imaging [letter].']) {
    const r = await readings(printed);
    assert.equal(r.stored, printed, printed);
    assert.equal(r.checked, printed, printed);
  }
});

test('a title that is only the marker of a formula is kept as printed, not read as a translation', async () => {
  const r = await readings('[Formula: see text].');
  assert.equal(r.stored, '[Formula: see text].');
  assert.equal(r.checked, '[Formula: see text].');
});

test('a bracketed title that has unbalanced brackets is kept as printed', async () => {
  const r = await readings('[[Effect of dose].');
  assert.equal(r.stored, '[[Effect of dose].');
});

test('a translation PubMed brackets whole loses its brackets and keeps its full stop, even when it holds brackets of its own', async () => {
  assert.equal((await readings('[State of neurological medical services in the suburbs of Tokyo].')).stored, 'State of neurological medical services in the suburbs of Tokyo.');
  const nested = await readings('[Uptake of [18F]FDG in tumours (a trial)].');
  assert.equal(nested.stored, 'Uptake of [18F]FDG in tumours (a trial).');
  assert.equal(nested.checked, 'Uptake of [18F]FDG in tumours (a trial).');
  assert.equal((await readings('[Uptake of [18F]FDG in tumours] ')).stored, 'Uptake of [18F]FDG in tumours', 'no full stop to keep');
});

test('a translation that ends in the marker of a formula loses the marker as well, and the printed title stays an alternative for Pass 1', async () => {
  const r = await readings('[Dose of CO2 in children [Formula: see text]].');
  assert.equal(r.stored, 'Dose of CO2 in children.');
  assert.equal(r.checked, 'Dose of CO2 in children.');
  assert.deepEqual(r.alternatives, ['Dose of CO2 in children [Formula: see text].']);
});

test('with a title of its own, the translation is the alternative and the brackets in the vernacular title stay', async () => {
  const r = await readings('[A translated title].', '[18F]FDG-Aufnahme in Tumoren [korrigiert]');
  assert.equal(r.stored, '[18F]FDG-Aufnahme in Tumoren [korrigiert]');
  assert.deepEqual(r.alternatives, ['A translated title']);
});

test('a title that ends in the marker of a formula is read without it, and the title as printed is an alternative for Pass 1', async () => {
  const r = await readings('Cognitive therapy for nurses [Formula: see text].');
  assert.equal(r.stored, 'Cognitive therapy for nurses.');
  assert.equal(r.checked, 'Cognitive therapy for nurses.');
  assert.deepEqual(r.alternatives, ['Cognitive therapy for nurses [Formula: see text].']);
});


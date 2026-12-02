// tests/pubmed-translated-title.test.ts — a PubMed article not in English.
//
// For an article in another language, PubMed's esummary `title` is an English
// translation in brackets ("[Validation of SHI Claims Data …]."); the title
// the article was published under is its `vernaculartitle`. Research stored
// the translation as the title, beside the article's DOI. biology and
// psychology prefer PubMed's record, so the library printed the translation
// with the DOI, and Pass 1, checking the DOI against Crossref's
// German-language record, called a real article pensmith found itself
// MIS-CITED. Pass 1's own PubMed record had the same translation as its
// title, so an entry citing the article by PMID under its real title was
// MIS-CITED too.
//
// Now the original title is stored and matched, and the translation is an
// alternative title. Live recordings (2026-12-02): PubMed's esummary for PMID
// 26551850, and Crossref's and OpenAlex's records of its DOI
// 10.1055/s-0035-1565072.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchById } from '../bin/lib/sources/pubmed.js';
import { runPass1 } from '../bin/lib/verify/pass1.js';
import { pass1Verdict } from './lib/bib-fixture.js';
import { throughLibrary } from './lib/library-views.js';

const GERMAN = 'Validierung von GKV-Routinedaten am Beispiel von geschlechtsspezifischen Diagnosen';
const ENGLISH = 'Validation of SHI Claims Data Exemplified by Gender-specific Diagnoses';

test('research: a PubMed article not in English is stored under its own title, and verifies against its DOI', async () => {
  const c = await fetchById('26551850');
  assert.ok(c, 'the recorded esummary answers');
  assert.equal(c.title.replace(/\.$/, ''), GERMAN, 'the title it was published under, not the bracketed translation');
  assert.equal(c.doi, '10.1055/s-0035-1565072');
  const { bibPath } = await throughLibrary([c]);
  const [r] = await runPass1(`# S\n\nRoutine data agree with diagnoses [@${c.citekey}].\n`, bibPath);
  assert.equal(r?.verdict, 'OK', r?.reason);
  assert.match(r?.reason ?? '', /Crossref record for DOI 10\.1055\/s-0035-1565072/);
});

test('Pass 1: an article cited by its PMID matches its own title, and the English translation PubMed gives', async () => {
  const bib = (title: string): string =>
    `@article{hartmann2016,\n  title = {${title}},\n  author = {Hartmann, J. and Weidmann, C. and Biehle, R.},\n` +
    '  journal = {Gesundheitswesen},\n  year = {2016},\n  pmid = {26551850}\n}\n';
  const own = await pass1Verdict(bib(GERMAN));
  assert.equal(own.verdict, 'OK', own.reason);
  const translated = await pass1Verdict(bib(ENGLISH));
  assert.equal(translated.verdict, 'OK', translated.reason);
  const other = await pass1Verdict(bib('Validierung von GKV-Routinedaten am Beispiel von altersspezifischen Diagnosen'));
  assert.equal(other.verdict, 'MIS-CITED', other.reason);
});

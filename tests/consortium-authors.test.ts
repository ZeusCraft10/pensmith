// tests/consortium-authors.test.ts — a collaboration or consortium cited as the
// author, when the registry lists only the people.
//
// HEP and global-health papers are cited the way their journals ask:
// {ATLAS Collaboration}, {GBD 2019 Diseases and Injuries Collaborators}.
// Crossref (Elsevier's deposits) lists only the people, 2932 and 1030 of them,
// with no organisation. Pass 1 compared the consortium with each person's
// surname, found no shared word, and called a correct citation MIS-CITED
// (compile refused, and `next --yolo` removed the citation). The same rule let
// a made-up organisation pass whenever one of its words was some listed
// person's surname.
//
// Now an organisation is never matched against a person. When the record lists
// no organisation, a corporate author is accepted only when it calls itself a
// collective (a collaboration, consortium, its collaborators or investigators,
// a study group) and the record's title names it: every telling word of it is
// in the title, and one is a name the title prints in capitals (ATLAS, CMS) or
// spells out ("Global Burden of Disease" for GBD). Otherwise it is MIS-CITED,
// as an unknown author would be: ordinary title words make up any number of
// groups.
//
// The real CLI on live Crossref and OpenAlex recordings (2026-12-02). Each
// Crossref record's author list is cut to its first 20 people, and its
// reference and funder lists dropped, to fit the cassette budget; the full
// records list no organisation either.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { citationVerdicts, citingDraft, verifySection } from './lib/verify-cli.js';

const atlas = (author: string, key = 'atlas2012'): string =>
  `@article{${key},\n  title = {Observation of a new particle in the search for the Standard Model Higgs boson with the ATLAS detector at the LHC},\n` +
  `  author = {${author}},\n  journal = {Physics Letters B},\n  year = {2012},\n  doi = {10.1016/j.physletb.2012.08.020}\n}\n`;

const GBD =
  '@article{gbd2019,\n  title = {Global burden of 369 diseases and injuries in 204 countries and territories, 1990--2019: ' +
  'a systematic analysis for the Global Burden of Disease Study 2019},\n  author = {{GBD 2019 Diseases and Injuries Collaborators}},\n' +
  '  journal = {The Lancet},\n  year = {2020},\n  doi = {10.1016/S0140-6736(20)30925-9}\n}\n';

test('a collaboration the record lists only by its people is OK when the title names it', () => {
  const bib = atlas('{ATLAS Collaboration}') + GBD + atlas('Aad, G. and {ATLAS Collaboration}', 'aad2012') + atlas('ATLAS Collaboration', 'atlasplain2012');
  const v = verifySection(citingDraft(['atlas2012', 'gbd2019', 'aad2012', 'atlasplain2012']), bib);
  assert.deepEqual(citationVerdicts(v.record), { atlas2012: 'OK', gbd2019: 'OK', aad2012: 'OK', atlasplain2012: 'OK' }, JSON.stringify(v.record.citations, null, 1));
  assert.equal(v.status, 0, v.out);
  const row = v.record.citations.find((c) => c.citekey === 'atlas2012');
  assert.match(row?.reason ?? '', /lists no organisation/, 'the reason says how the consortium was accepted');
});

test('an organisation the record does not name is MIS-CITED, even when one of its words is a listed surname', () => {
  // Adams is among the people Crossref lists; "Adams Research Group" is not the author.
  const v = verifySection(citingDraft(['fake2012']), atlas('{Adams Research Group}', 'fake2012'));
  const [c] = v.record.citations;
  assert.equal(c?.verdict, 'MIS-CITED', JSON.stringify(c));
  assert.match(c?.reason ?? '', /Adams Research Group/);
  assert.equal(v.status, 2, v.out);
});

test('a consortium the title does not name is MIS-CITED when the record lists only people', () => {
  const v = verifySection(citingDraft(['cms2012']), atlas('{CMS Collaboration}', 'cms2012'));
  const [c] = v.record.citations;
  assert.equal(c?.verdict, 'MIS-CITED', JSON.stringify(c));
  assert.match(c?.reason ?? '', /CMS Collaboration/);
});

test('an organisation made up of the title\'s ordinary words is MIS-CITED when the record lists only people', () => {
  // Each is built from the ATLAS paper's own title words, and none is its author.
  const made = ['{Higgs Boson Search Group}', '{Standard Model Consortium}', '{LHC Detector Team}'];
  const keys = made.map((_, i) => `made${i}`);
  const v = verifySection(citingDraft(keys), made.map((a, i) => atlas(a, keys[i])).join(''));
  assert.deepEqual(citationVerdicts(v.record), { made0: 'MIS-CITED', made1: 'MIS-CITED', made2: 'MIS-CITED' }, JSON.stringify(v.record.citations, null, 1));
  assert.match(v.record.citations.find((c) => c.citekey === 'made0')?.reason ?? '', /lists people only/);
  assert.equal(v.status, 2, v.out);
});

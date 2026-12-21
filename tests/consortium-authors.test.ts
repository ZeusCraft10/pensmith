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
// spells out ("Global Burden of Disease" for GBD); or the title prints its
// name whole, as a name ("at Daya Bay"). Otherwise it is MIS-CITED, as an
// unknown author would be: ordinary title words make up any number of groups.
// A name printed whole needs more than capitals, which any Title Case title
// gives its words: two words of it with capitals of their own in a title that
// is not in Title Case, or a record listing a consortium's people (50 or more).
//
// The real CLI on live Crossref and OpenAlex recordings (2026-12-02). The
// ATLAS and GBD 2019 records' author lists are cut to their first 20 people,
// and their reference and funder lists dropped, to fit the cassette budget;
// the full records list no organisation either. Neither is accepted on the
// number of its people.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bibEntry, citationVerdicts, citingDraft, verifySection } from './lib/verify-cli.js';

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
  assert.match(v.record.citations.find((c) => c.citekey === 'made0')?.reason ?? '', /people \(first Aad\) and no group/);
  assert.equal(v.status, 2, v.out);
});

// Three more live records (2026-12-02): Daya Bay's first result in Physical
// Review Letters and the Global Burden of Disease Study 2013 paper in The
// Lancet, neither listing an organisation, and LeCun, Bengio and Hinton's
// "Deep learning" in Nature. The first two keep every person Crossref lists,
// 271 and 679, because the count is evidence here; each entry is cut to its
// name fields and the reference and funder lists dropped, to fit the budget.
const DAYA_BAY_TITLE = 'Observation of Electron-Antineutrino Disappearance at Daya Bay';
const GBD_2013_TITLE =
  'Global, regional, and national incidence, prevalence, and years lived with disability for 301 acute and chronic diseases ' +
  'and injuries in 188 countries, 1990--2013: a systematic analysis for the Global Burden of Disease Study 2013';

const dayaBay = (author: string, key: string): string =>
  `@article{${key},\n  title = {${DAYA_BAY_TITLE}},\n  author = {${author}},\n  journal = {Physical Review Letters},\n` +
  `  year = {2012},\n  doi = {10.1103/PhysRevLett.108.171803}\n}\n`;
const gbd2013 = (author: string, key: string): string =>
  `@article{${key},\n  title = {${GBD_2013_TITLE}},\n  author = {${author}},\n  journal = {The Lancet},\n` +
  `  year = {2015},\n  doi = {10.1016/S0140-6736(15)60692-4}\n}\n`;
const deepLearning = (author: string, key: string): string =>
  `@article{${key},\n  title = {Deep learning},\n  author = {${author}},\n  journal = {Nature},\n  year = {2015},\n  doi = {10.1038/nature14539}\n}\n`;

test('a consortium the title names in ordinary capitals, or in full, is OK when the record lists only people', () => {
  // Daya Bay is printed as any place name is, and the Lancet byline spells the
  // study's name out as the title does: neither is in capitals or an acronym.
  const v = verifySection(citingDraft(['daya2012', 'gbd2013']),
    dayaBay('{Daya Bay Collaboration}', 'daya2012') + gbd2013('{Global Burden of Disease Study 2013 Collaborators}', 'gbd2013'));
  assert.deepEqual(citationVerdicts(v.record), { daya2012: 'OK', gbd2013: 'OK' }, JSON.stringify(v.record.citations, null, 1));
  assert.equal(v.status, 0, v.out);
  assert.match(v.record.citations.find((c) => c.citekey === 'daya2012')?.reason ?? '', /lists no organisation/);
});

test('a collective the title does not print as a whole name stays MIS-CITED, and the reason says what is missing', () => {
  const bib = [
    // Another reactor experiment: its name is not in the title.
    dayaBay('{RENO Collaboration}', 'reno'),
    // Title words, but only part of the name "Electron-Antineutrino Disappearance".
    dayaBay('{Disappearance Collaboration}', 'part'),
    // The title's first word is capitalised because it comes first.
    gbd2013('{Global Collaboration}', 'first'),
    // Not a collective; and "learning" is not printed as a name.
    deepLearning('{Deep Learning Group}', 'group'),
    deepLearning('{Deep Learning Consortium}', 'consortium'),
    deepLearning('{Deep Collaboration}', 'deep'),
  ].join('');
  const keys = ['reno', 'part', 'first', 'group', 'consortium', 'deep'];
  const v = verifySection(citingDraft(keys), bib);
  assert.deepEqual(citationVerdicts(v.record), Object.fromEntries(keys.map((k) => [k, 'MIS-CITED'])), JSON.stringify(v.record.citations, null, 1));
  assert.equal(v.status, 2, v.out);
  const reason = (key: string): string => v.record.citations.find((c) => c.citekey === key)?.reason ?? '';
  assert.match(reason('reno'), /title does not name RENO Collaboration/);
  // Every word of these is in the title, so the reason must not say the title lacks them.
  for (const key of ['part', 'first', 'consortium', 'deep']) {
    assert.doesNotMatch(reason(key), /title does not name/, key);
    assert.match(reason(key), /does not print .* as a name/, key);
  }
  assert.match(reason('group'), /collaboration, consortium/);
});

// Two more live records (2026-12-02), every person kept: He, Zhang, Ren and
// Sun's ResNet paper (4 people, a Title Case title) and Silver et al.'s
// AlphaGo paper in Nature (20 people). A group made from words either title
// prints with capitals is not their author.
const resnet = (author: string, key: string): string =>
  `@inproceedings{${key},\n  title = {Deep Residual Learning for Image Recognition},\n  author = {${author}},\n` +
  `  booktitle = {2016 IEEE Conference on Computer Vision and Pattern Recognition (CVPR)},\n  year = {2016},\n  doi = {10.1109/CVPR.2016.90}\n}\n`;
const alphaGo = (author: string, key: string): string => bibEntry({
  citekey: key, title: 'Mastering the game of Go with deep neural networks and tree search', authors: [author],
  journal: 'Nature', year: 2016, doi: '10.1038/nature16961',
});

test('a group made from capitalised title words is MIS-CITED when the record lists a few people, and the reason says to cite them', () => {
  const bib = [
    resnet('{Image Recognition Consortium}', 'resnetgroup'),
    alphaGo('{Go Collaboration}', 'gogroup'),
    // The same entries with the people the records list are right.
    resnet('He, Kaiming and Zhang, Xiangyu and Ren, Shaoqing and Sun, Jian', 'resnet'),
    alphaGo('Silver, David and Huang, Aja and others', 'alphago'),
  ].join('');
  const keys = ['resnetgroup', 'gogroup', 'resnet', 'alphago'];
  const v = verifySection(citingDraft(keys), bib);
  assert.deepEqual(citationVerdicts(v.record), { resnetgroup: 'MIS-CITED', gogroup: 'MIS-CITED', resnet: 'OK', alphago: 'OK' },
    JSON.stringify(v.record.citations, null, 1));
  assert.equal(v.status, 2, v.out);
  const reason = (key: string): string => v.record.citations.find((c) => c.citekey === key)?.reason ?? '';
  for (const [key, people, first] of [['resnetgroup', 4, 'He'], ['gogroup', 20, 'Silver']] as const) {
    assert.match(reason(key), new RegExp(`lists ${people} people \\(first ${first}\\) and no group`), key);
    assert.match(reason(key), /the entry can cite the people Crossref lists instead/, key);
  }
  assert.match(reason('resnetgroup'), /capitalises too many of its words/);
  assert.match(reason('gogroup'), /one word/);
});

test('a name the title prints inside a longer one is not the author, however many people the record lists', () => {
  // "Disease Study" is the tail of "the Global Burden of Disease Study 2013".
  const v = verifySection(citingDraft(['tail']), gbd2013('{Disease Study 2013 Collaborators}', 'tail'));
  const [c] = v.record.citations;
  assert.equal(c?.verdict, 'MIS-CITED', JSON.stringify(c));
  assert.match(c?.reason ?? '', /does not print them as a name/);
  // Every word of it is in the title, so the reason must not say the title lacks them.
  assert.doesNotMatch(c?.reason ?? '', /title does not name/);
  assert.equal(v.status, 2, v.out);
});

// One more live record (2026-12-02): Shanahan's "Talking about Large Language
// Models" in Communications of the ACM, which Crossref lists by its one
// author (cut to the name fields, the reference list dropped, as above). Its
// title is in Title Case, which leaves a preposition such as "about" in lower
// case, so its capitals name no group.
const talking = (author: string, key: string): string => bibEntry({
  citekey: key, title: 'Talking about Large Language Models', authors: [author],
  journal: 'Communications of the ACM', year: 2024, doi: '10.1145/3624724',
});

test('a Title Case title that keeps its prepositions in lower case names no group by its capitals', () => {
  const v = verifySection(citingDraft(['llmgroup', 'shanahan']),
    talking('{Large Language Models Consortium}', 'llmgroup') + talking('Shanahan, Murray', 'shanahan'));
  assert.deepEqual(citationVerdicts(v.record), { llmgroup: 'MIS-CITED', shanahan: 'OK' }, JSON.stringify(v.record.citations, null, 1));
  assert.equal(v.status, 2, v.out);
  const reason = v.record.citations.find((c) => c.citekey === 'llmgroup')?.reason ?? '';
  assert.match(reason, /lists 1 person \(first Shanahan\) and no group/);
  assert.match(reason, /the entry can cite the people Crossref lists instead/);
});

// A record that lists only groups (live recordings, 2026-12-21). arXiv lists
// the ATLAS paper's authors as " The ATLAS Collaboration", and Crossref lists
// Nature's CMS and LHCb paper as "CMS Collaboration" and "LHCb Collaboration".
// Neither lists a person, so a person the entry names first (the lead author a
// reference manager prints, the way INSPIRE exports it) was compared with a
// group and refused: MIS-CITED, for entries that cite the work correctly. The
// Nature Communications version of the ATLAS paper lists the group and then
// 3,053 people (the recording keeps the group and the first 21), so a person
// there is still compared with the people.
const ATLAS_ARXIV_TITLE = 'Measurement of the Inelastic Proton-Proton Cross-Section at sqrt{s}=7 TeV with the ATLAS Detector';
const atlasArxiv = (key: string, author: string, extra = ''): string =>
  `@article{${key},\n  title = {${ATLAS_ARXIV_TITLE}},\n  author = {${author}},\n${extra}  eprint = {1104.0326},\n  archivePrefix = {arXiv},\n  year = {2011}\n}\n`;
const cmsLhcb = (key: string, author: string): string => bibEntry({
  citekey: key, title: 'Observation of the rare Bs0 →µ+µ− decay from the combined analysis of CMS and LHCb data',
  authors: [author], journal: 'Nature', year: 2015, doi: '10.1038/nature14474',
});
const atlasNcomms = (key: string, author: string): string => bibEntry({
  citekey: key, title: 'Measurement of the inelastic proton–proton cross-section at √s=7 TeV with the ATLAS detector',
  authors: [author], journal: 'Nature Communications', year: 2011, doi: '10.1038/ncomms1472',
});

test('a first author who ends in "others", or whose collaboration the record lists, is OK against a record of groups only, and no author is scored', () => {
  const bib = [
    atlasArxiv('ATLASArxiv', 'Aad, Georges and others', '  collaboration = "ATLAS",\n'),
    atlasArxiv('atlasothers', 'Aad, Georges and others'),
    atlasArxiv('atlasfield', 'Aad, Georges', '  collaboration = {{The ATLAS Collaboration}},\n'),
    cmsLhcb('cms2015', 'Khachatryan, Vardan and others'),
  ].join('');
  const keys = ['ATLASArxiv', 'atlasothers', 'atlasfield', 'cms2015'];
  const v = verifySection(citingDraft(keys), bib);
  assert.deepEqual(citationVerdicts(v.record), Object.fromEntries(keys.map((k) => [k, 'OK'])), JSON.stringify(v.record.citations, null, 1));
  assert.equal(v.status, 0, v.out);
  const row = (key: string) => v.record.citations.find((c) => c.citekey === key)!;
  for (const key of keys) {
    assert.match(row(key).reason, /lists only groups \(/, `${key}: the reason says the record lists only groups`);
    assert.doesNotMatch(row(key).reason, /could not be asked/, `${key}: every lookup was recorded`);
  }
  assert.match(row('cms2015').reason, /Crossref lists only groups \(CMS Collaboration, LHCb Collaboration\), so first author Khachatryan was not compared/);
  // Nothing about a person was compared, so the score is not a number; the collaboration the entry names was.
  assert.equal(row('atlasothers').author_score, null);
  assert.equal(row('cms2015').author_score, null);
  assert.equal(row('ATLASArxiv').author_score, 1);
  assert.equal(row('atlasfield').author_score, 1);
  const md = readFileSync(join(v.root, '.paper', 'sections', '01-intro', 'VERIFICATION.md'), 'utf8');
  assert.match(md, /- cms2015: \*\*OK\*\* — titleJW=\d\.\d\d, authorJW=n\/a — /);
  assert.match(md, /- ATLASArxiv: \*\*OK\*\* — titleJW=\d\.\d\d, authorJW=1\.00 — /);
});

test('a person who is not that first author, and no collaboration the record lists, stay MIS-CITED against a record of groups only', () => {
  const bib = [
    atlasArxiv('smitharxiv', 'Smith, John'),
    cmsLhcb('smithcms', 'Smith, John'),
    // A collaboration the record does not list is no evidence.
    atlasArxiv('smithfield', 'Smith, John', '  collaboration = "CMS",\n'),
    // A list the entry ends with "others" and a second person: the record lists no person to confirm either.
    atlasArxiv('twopeople', 'Aad, Georges and Smith, John and others'),
  ].join('');
  const keys = ['smitharxiv', 'smithcms', 'smithfield', 'twopeople'];
  const v = verifySection(citingDraft(keys), bib);
  assert.deepEqual(citationVerdicts(v.record), Object.fromEntries(keys.map((k) => [k, 'MIS-CITED'])), JSON.stringify(v.record.citations, null, 1));
  assert.equal(v.status, 2, v.out);
  const reason = (key: string): string => v.record.citations.find((c) => c.citekey === key)?.reason ?? '';
  assert.match(reason('smitharxiv'), /first author Smith is not the first author arXiv lists \(The ATLAS Collaboration\)/);
  assert.match(reason('smithcms'), /first author Smith is not the first author Crossref lists \(CMS Collaboration\)/);
  assert.match(reason('smithfield'), /first author Smith is not the first author arXiv lists/);
  assert.match(reason('twopeople'), /Smith is not an author of this work in arXiv/);
});

test('a record that lists the group and then people compares a person with the people, "others" or not', () => {
  const bib = atlasNcomms('atlasNcomms', 'Aad, G. and others') + atlasNcomms('atlasfirst', 'Aad, G. and Abbott, B.') +
    atlasNcomms('smithncomms', 'Smith, John and others');
  const keys = ['atlasNcomms', 'atlasfirst', 'smithncomms'];
  const v = verifySection(citingDraft(keys), bib);
  assert.deepEqual(citationVerdicts(v.record), { atlasNcomms: 'OK', atlasfirst: 'OK', smithncomms: 'MIS-CITED' }, JSON.stringify(v.record.citations, null, 1));
  const row = (key: string) => v.record.citations.find((c) => c.citekey === key)!;
  assert.equal(row('atlasNcomms').author_score, 1, 'the person was compared');
  assert.doesNotMatch(row('atlasNcomms').reason, /lists only groups/);
  assert.match(row('smithncomms').reason, /first author Smith is not the first author Crossref lists \(The ATLAS Collaboration\)/);
});

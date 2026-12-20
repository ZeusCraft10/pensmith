// tests/add-doi-registries.test.ts — `pensmith add <doi>` asks the registries
// verify asks.
//
// add used to ask Crossref alone. A Zenodo, figshare or other DataCite DOI,
// or one a JaLC or mEDRA agency holds, verified OK but could not be added
// ("Crossref has no record"); a Crossref record that names editors and no
// authors (an edited volume) was refused the same way; and a Crossref that
// did not answer was reported as having no record. Now add uses verify's
// chain, Crossref, then DataCite, then doi.org, and says which of these it
// was: found (through which registry), no such DOI, registered with nothing
// to read, or no answer.
//
// The real CLI on recordings of the real registries (tests/fixtures/cassettes),
// except the outage, which is synthetic (registry-errors/synthetic-429-503.json).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli, type CliOutput } from './lib/export-fixture.js';
import { citationVerdicts, citingDraft, verifySection } from './lib/verify-cli.js';

/** `pensmith add <doi>` in a fresh paper folder; the run and the folder. */
function add(doi: string): CliOutput & { root: string } {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-add-registries-'));
  mkdirSync(join(root, '.paper'));
  return { ...cli(root, ['add', doi]), root };
}

const bibOf = (root: string): string => readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8');

test('a Zenodo DOI, which only DataCite holds, is added through DataCite', () => {
  const r = add('10.5281/zenodo.592536');
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /found Matplotlib: Visualization with Python through DataCite/);
  const bib = bibOf(r.root);
  assert.match(bib, /doi = \{10\.5281\/zenodo\.592536\}/, bib);
  assert.match(bib, /The Matplotlib Development Team/, bib);
  const lib = JSON.parse(readFileSync(join(r.root, '.paper', 'LIBRARY.json'), 'utf8')) as { entries: Array<{ id: string; custom: { provenance: Array<{ source: string }> } }> };
  assert.equal(lib.entries[0]!.custom.provenance[0]!.source, 'datacite');
  // What add took, verify confirms.
  const key = lib.entries[0]!.id;
  const v = verifySection(citingDraft([key]), bib);
  assert.deepEqual(citationVerdicts(v.record), { [key]: 'OK' }, JSON.stringify(v.record.citations));
});

test('a DOI a JaLC agency holds is added through doi.org content negotiation', () => {
  const r = add('10.20651/jslis.62.1_1');
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /through doi\.org/);
  assert.match(bibOf(r.root), /doi = \{10\.20651\/jslis\.62\.1_1\}/);
});

test('an edited volume, whose Crossref record names editors and no authors, is added with its editors, and verifies', () => {
  const r = add('10.1007/978-3-319-24574-4');
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /added navab2015/, r.out);
  const bib = bibOf(r.root);
  assert.match(bib, /editor = \{Navab, Nassir and Hornegger, Joachim and Wells, William M\. and Frangi, Alejandro F\.\}/, bib);
  assert.doesNotMatch(bib, /^\s*author = /m, 'the editors are not its authors');
  const v = verifySection(citingDraft(['navab2015']), bib);
  assert.deepEqual(citationVerdicts(v.record), { navab2015: 'OK' }, JSON.stringify(v.record.citations));
});

test('a DOI no registry holds is refused as having no record anywhere', () => {
  const r = add('10.99999/fake.001');
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /no registry holds DOI 10\.99999\/fake\.001 \(Crossref, DataCite and doi\.org have no record of it\)/);
  assert.equal(existsSync(join(r.root, '.paper', 'CITATIONS.bib')), false);
});

test('a DOI whose agency gives no metadata pensmith can read is refused as such, not as unknown', () => {
  const r = add('10.6220/joq.2012.19(1).01');
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /DOI 10\.6220\/joq\.2012\.19\(1\)\.01 is registered, but its agency offers no metadata pensmith can read/);
  assert.doesNotMatch(r.out, /has no record/);
});

test('registries that do not answer are reported as not answering, never as having no record', { timeout: 120_000 }, () => {
  const r = add('10.0000/pensmith-registry-down');
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /could not be looked up/);
  assert.match(r.out, /Crossref: HTTP 429/);
  assert.match(r.out, /try again/);
  assert.doesNotMatch(r.out, /has no record/);
  assert.equal(existsSync(join(r.root, '.paper', 'CITATIONS.bib')), false);
});

// What Crossref sends is stored whole and as text: the title with its
// subtitle, and each character reference decoded once. The records are
// recordings of the real Crossref (crossref/xgboost-subtitle.json,
// html-entities-journals.json, html-entities-title.json,
// markup-subtitle-planck.json).

interface StoredEntry {
  id: string;
  title: string;
  'container-title'?: string;
  publisher?: string;
}
const storedOf = (root: string): StoredEntry[] =>
  (JSON.parse(readFileSync(join(root, '.paper', 'LIBRARY.json'), 'utf8')) as { entries: StoredEntry[] }).entries;
const risOf = (root: string): string => readFileSync(join(root, '.paper', 'CITATIONS.ris'), 'utf8');
/** The RIS lines that hold a title, a journal or a publisher (an abstract's lines are not these). */
const risNames = (ris: string): string => ris.split('\n').filter((l) => /^(?:TI|T1|T2|T3|JO|JF|JA|PB) {2}- /.test(l)).join('\n');
/** The .bib entry's title as text: the braces that protect capitals, and \textit, dropped. */
const bibTitle = (bib: string): string => (/^\s*title = (.*),$/m.exec(bib)?.[1] ?? '').replace(/\\textit|[{}]/g, '');

test('a Crossref work whose subtitle is a field of its own is added under its whole title, and verifies', () => {
  const r = add('10.1145/2939672.2939785');
  assert.equal(r.status, 0, r.out);
  const [entry] = storedOf(r.root);
  assert.equal(entry!.title, 'XGBoost: A Scalable Tree Boosting System');
  assert.equal(bibTitle(bibOf(r.root)), 'XGBoost: A Scalable Tree Boosting System', bibOf(r.root));
  assert.match(risOf(r.root), /^TI {2}- XGBoost: A Scalable Tree Boosting System$/m);
  // What add took, verify confirms: it was MIS-CITED against the title Crossref gives.
  const v = verifySection(citingDraft([entry!.id]), bibOf(r.root));
  assert.deepEqual(citationVerdicts(v.record), { [entry!.id]: 'OK' }, JSON.stringify(v.record.citations));
});

test('Crossref\'s character references are stored as the text they stand for, in titles and in journal names', () => {
  const journal = add('10.1016/j.socscimed.2005.03.019');
  assert.equal(journal.status, 0, journal.out);
  assert.equal(storedOf(journal.root)[0]!['container-title'], 'Social Science & Medicine');
  const report = add('10.3386/w7484');
  assert.equal(report.status, 0, report.out);
  assert.equal(storedOf(report.root)[0]!.title, 'Endogenous R&D Spillovers and Industrial Research Productivity');
  const astro = add('10.1051/0004-6361/201833910');
  assert.equal(astro.status, 0, astro.out);
  assert.equal(storedOf(astro.root)[0]!['container-title'], 'Astronomy & Astrophysics');
  for (const { root } of [journal, report, astro]) {
    // No ampersand reference anywhere in either file. The "<" and ">" ones are looked for in the lines that
    // name the work: the Planck abstract is JATS markup that Crossref sends escaped, and is stored as sent.
    for (const [name, text] of [['CITATIONS.bib', bibOf(root)], ['CITATIONS.ris', risOf(root)]] as const) {
      assert.doesNotMatch(text, /&amp;|&Amp;/, `${name} holds a character reference:\n${text}`);
    }
    for (const [name, text] of [['CITATIONS.bib', bibOf(root)], ['CITATIONS.ris', risNames(risOf(root))]] as const) {
      assert.doesNotMatch(text, /&lt;|&gt;/, `${name} holds a character reference:\n${text}`);
    }
  }
  assert.match(risOf(journal.root), /^T2 {2}- Social Science & Medicine$/m);
  assert.match(risOf(report.root), /^TI {2}- Endogenous R&D Spillovers and Industrial Research Productivity$/m);
  // BibTeX writes the ampersand as itself, escaped.
  assert.match(bibOf(journal.root), /journal = \{Social Science \\& Medicine\}/, bibOf(journal.root));
});

test('a Crossref title with markup and a subtitle is stored whole, and its RIS record holds no markup', () => {
  const r = add('10.1051/0004-6361/201833910');
  assert.equal(r.status, 0, r.out);
  const [entry] = storedOf(r.root);
  // The record's title is "<i>Planck</i>" and, after its own line break, "2018 results"; its subtitle is "VI. Cosmological parameters".
  assert.equal(entry!.title, '<i>Planck</i> 2018 results: VI. Cosmological parameters');
  // BibTeX and the reference list keep the italics.
  assert.match(bibOf(r.root), /title = \{\\textit\{\{?Planck\}?\} 2018 results/, bibOf(r.root));
  assert.equal(bibTitle(bibOf(r.root)), 'Planck 2018 results: VI. Cosmological parameters', bibOf(r.root));
  // RIS has no markup, and a record's field is one line.
  assert.match(risOf(r.root), /^TI {2}- Planck 2018 results: VI\. Cosmological parameters$/m, risOf(r.root));
  assert.doesNotMatch(risOf(r.root), /<\/?i>/);
  // What add took, verify confirms.
  const v = verifySection(citingDraft([entry!.id]), bibOf(r.root));
  assert.deepEqual(citationVerdicts(v.record), { [entry!.id]: 'OK' }, JSON.stringify(v.record.citations));
});

// Some records hold markup typed twice over (`&lt;i&gt;Escherichia coli&lt;/i&gt;`).
// Decoded to `<i>…</i>`, the entry's title would no longer read as the registry's
// own text and verify would call the entry mis-cited, so such a reference is kept
// as sent; the references of ordinary text, and of a comparison, are decoded.
// Synthetic records (crossref/synthetic-escaped-markup.json).
test('a Crossref title whose markup is typed as character references is stored as sent, and verifies', () => {
  const r = add('10.0000/pensmith-escaped-markup');
  assert.equal(r.status, 0, r.out);
  const [entry] = storedOf(r.root);
  assert.equal(entry!.title, '&lt;i&gt;Escherichia coli&lt;/i&gt; growth in soil');
  const v = verifySection(citingDraft([entry!.id]), bibOf(r.root));
  assert.deepEqual(citationVerdicts(v.record), { [entry!.id]: 'OK' }, JSON.stringify(v.record.citations));
});

test('a Crossref title with a comparison and quotes typed as character references is stored as text, and verifies', () => {
  const r = add('10.0000/pensmith-escaped-comparison');
  assert.equal(r.status, 0, r.out);
  const [entry] = storedOf(r.root);
  assert.equal(entry!.title, 'Effects below P < 0.05 & the "significance" of small trials');
  const v = verifySection(citingDraft([entry!.id]), bibOf(r.root));
  assert.deepEqual(citationVerdicts(v.record), { [entry!.id]: 'OK' }, JSON.stringify(v.record.citations));
});

// The publisher is text as well: Crossref sends "Taylor &amp; Francis".
test('a Crossref publisher typed with a character reference is stored as text, written escaped in BibTeX, and plain in RIS', () => {
  const r = add('10.0000/pensmith-escaped-publisher');
  assert.equal(r.status, 0, r.out);
  const [entry] = storedOf(r.root);
  assert.equal(entry!.publisher, 'Taylor & Francis');
  assert.match(bibOf(r.root), /publisher = \{Taylor \\& Francis\}/, bibOf(r.root));
  assert.match(risOf(r.root), /^PB {2}- Taylor & Francis$/m, risOf(r.root));
  assert.doesNotMatch(bibOf(r.root) + risOf(r.root), /&amp;|&Amp;/);
  const v = verifySection(citingDraft([entry!.id]), bibOf(r.root));
  assert.deepEqual(citationVerdicts(v.record), { [entry!.id]: 'OK' }, JSON.stringify(v.record.citations));
});

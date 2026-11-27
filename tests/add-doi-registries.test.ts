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

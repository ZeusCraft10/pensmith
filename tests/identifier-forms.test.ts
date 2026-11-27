// tests/identifier-forms.test.ts — identifiers as real reference lists write
// them, through the real `pensmith verify` (and `pensmith add`) on recordings
// of the real registries (tests/fixtures/cassettes):
//
//   - a DOI that ends in a bracket it opened, as ASCE's did before about
//     2010, keeps it, so Crossref is asked for the DOI the entry prints;
//   - an arXiv ID from before April 2007 resolves: a retired archive
//     (q-alg), a subject class arXiv's API does not take (math.DG, cs.CL),
//     and a version suffix.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { citationVerdicts, citingDraft, verifySection } from './lib/verify-cli.js';
import { cli } from './lib/export-fixture.js';

test('a DOI ending in a bracket it opened (ASCE, 1983) is the DOI Crossref holds, and the citation is OK', () => {
  const bib =
    '@article{wrzecioniarz1983,\n  author = {Wrzecioniarz, Piotr A.},\n  title = {Stability Investigations of Variable Core Sandwich},\n' +
    '  journal = {Journal of Engineering Mechanics},\n  year = {1983},\n  doi = {10.1061/(ASCE)0733-9399(1983)109:6(1460)}\n}\n';
  const v = verifySection(citingDraft(['wrzecioniarz1983']), bib);
  assert.equal(v.status, 0, v.out);
  assert.deepEqual(citationVerdicts(v.record), { wrzecioniarz1983: 'OK' }, JSON.stringify(v.record.citations));
  assert.match(v.record.citations[0]!.reason, /Crossref record for DOI 10\.1061\/\(ASCE\)0733-9399\(1983\)109:6\(1460\)/);
});

/** An arXiv-only entry (no DOI), as reference lists give pre-2007 preprints. */
const eprint = (key: string, id: string, title: string, author: string, year: number): string =>
  `@article{${key},\n  title = {${title}},\n  author = {${author}},\n  year = {${year}},\n  eprint = {${id}},\n  archivePrefix = {arXiv}\n}\n`;

const OLD_STYLE = [
  // A retired archive.
  eprint('kontsevich1997', 'q-alg/9709040', 'Deformation quantization of Poisson manifolds, I', 'Kontsevich, Maxim', 1997),
  // A subject class, which is not part of the ID.
  eprint('perelman2002', 'math.DG/0211159', 'The entropy formula for the Ricci flow and its geometric applications', 'Perelman, Grisha', 2002),
  // A version suffix.
  eprint('maldacena1997', 'hep-th/9711200v3', 'The Large N Limit of Superconformal Field Theories and Supergravity', 'Maldacena, Juan M.', 1997),
  // A subject class arXiv's API answers with an empty feed when sent as written.
  eprint('androutsopoulos2000', 'cs.CL/0008019',
    'An Experimental Comparison of Naive Bayesian and Keyword-Based Anti-Spam Filtering with Personal E-mail Messages',
    'Androutsopoulos, Ion and Koutsias, John and Chandrinos, Konstantinos V. and Spyropoulos, Constantine D.', 2000),
  // An arxiv.org link.
  '@article{kontsevichurl,\n  title = {Deformation quantization of Poisson manifolds, I},\n  author = {Kontsevich, Maxim},\n  year = {1997},\n' +
    '  url = {https://arxiv.org/abs/q-alg/9709040}\n}\n',
].join('\n');

test('arXiv IDs from before 2007 resolve: a retired archive, a subject class, a version, an arxiv.org link', () => {
  const keys = ['kontsevich1997', 'perelman2002', 'maldacena1997', 'androutsopoulos2000', 'kontsevichurl'];
  const v = verifySection(citingDraft(keys), OLD_STYLE);
  assert.deepEqual(citationVerdicts(v.record), Object.fromEntries(keys.map((k) => [k, 'OK'])), JSON.stringify(v.record.citations, null, 1));
  assert.equal(v.status, 0, v.out);
  const reason = (k: string): string => v.record.citations.find((c) => c.citekey === k)!.reason;
  assert.match(reason('perelman2002'), /arXiv record for arXiv:math\/0211159/);
  assert.match(reason('maldacena1997'), /arXiv:hep-th\/9711200v3/);
});

test('pensmith add takes an arXiv ID from a retired archive, and the bibliography prints it', () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-add-old-arxiv-'));
  mkdirSync(join(root, '.paper'));
  const r = cli(root, ['add', 'q-alg/9709040']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /added kontsevich1997/);
  const bib = readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8');
  assert.match(bib, /eprint = \{q-alg\/9709040\}/, bib);
});

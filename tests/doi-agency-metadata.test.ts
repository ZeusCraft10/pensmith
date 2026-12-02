// tests/doi-agency-metadata.test.ts — DOIs whose registration agency is not
// Crossref or DataCite, through the real `pensmith verify` on recordings of the
// real registries (tests/fixtures/cassettes):
//
//   - a DOI whose agency offers no metadata pensmith can read (Airiti sends
//     doi.org's content negotiation to a plain-http host) is UNRESOLVED once,
//     with what to do. It is not a "registry did not answer" that verify, and
//     the router after it, would repeat for ever;
//   - the EU Publications Office, an agency that serves CSL-JSON, is read.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { citationVerdicts, citingDraft, verifySection } from './lib/verify-cli.js';
import { resolveNextAction } from '../bin/lib/router.js';

/** A one-entry bibliography citing `doi` as an EU report would be. */
const report = (key: string, doi: string, title: string, author: string, year: number): string =>
  `@book{${key},\n  doi = {${doi}},\n  author = {${author}},\n  title = {${title}},\n  year = {${year}}\n}\n`;

test('a DOI whose agency gives no metadata pensmith can read is UNRESOLVED once, with what to do, and the router does not send verify again', async () => {
  // Airiti serves its CSL-JSON over plain http only, which could be altered
  // on the way, so pensmith does not read it.
  const bib = report('chen2012', '10.6220/joq.2012.19(1).01',
    'The Study of Second Level of People Capability Maturity Model on the Industrial Control Industry in Taiwan',
    'Chen, Yin-Che and Hsieh, King-Ching and Wu, Mei-Tai', 2012);
  const v = verifySection(citingDraft(['chen2012']), bib);
  assert.equal(v.status, 2, `nothing confirmed the entry, so the section is blocked\n${v.out}`);
  const [c] = v.record.citations;
  assert.equal(c?.verdict, 'UNRESOLVED', JSON.stringify(c));
  assert.notEqual(c?.retry, true, 'every registry answered: verify again would say the same');
  assert.match(c?.reason ?? '', /registered/);
  assert.match(c?.reason ?? '', /no metadata pensmith can read/);
  assert.doesNotMatch(c?.reason ?? '', /when the registry answers/);
  assert.match(c?.reason ?? '', /cite an edition|another edition/);

  // The single-command flow stops for the user instead of looping on verify.
  const paper = join(v.root, '.paper');
  writeFileSync(join(paper, 'STATE.json'), JSON.stringify({ $schemaVersion: 2, paperId: 'probe', createdAt: '2026-11-26T00:00:00.000Z', sections: [{ n: 1, slug: 'intro' }] }));
  writeFileSync(join(paper, 'RESEARCH.md'), '# Research\n');
  const d = await resolveNextAction(v.root);
  assert.equal(d.verb, 'status', JSON.stringify(d));
  assert.equal(d.verb === 'status' ? d.reason : '', 'attention', JSON.stringify(d));
  assert.match(d.why, /UNRESOLVED \[@chen2012\]/);
  assert.doesNotMatch(d.why, /runs again/);
});

test('an entry whose DOI has no metadata to read and whose arXiv ID is found is UNRESOLVED once: verify again would say the same, so the router stops', async () => {
  // Kontsevich's preprint is in arXiv, but the entry also prints the Airiti
  // DOI, which nothing can check. Every identifier a reference list prints
  // must be confirmed, and no retry will confirm this one.
  const bib = '@article{kontsevich1997,\n  doi = {10.6220/joq.2012.19(1).01},\n  eprint = {q-alg/9709040},\n' +
    '  archiveprefix = {arXiv},\n  author = {Kontsevich, Maxim},\n  title = {Deformation quantization of Poisson manifolds, I},\n' +
    '  year = {1997}\n}\n';
  const v = verifySection(citingDraft(['kontsevich1997']), bib);
  assert.equal(v.status, 2, `an identifier the entry prints is unconfirmed, so the section is blocked\n${v.out}`);
  const [c] = v.record.citations;
  assert.equal(c?.verdict, 'UNRESOLVED', JSON.stringify(c));
  assert.notEqual(c?.retry, true, 'every registry answered: verify again would say the same');
  assert.match(c?.reason ?? '', /no metadata pensmith can read/);
  assert.match(c?.reason ?? '', /arXiv:q-alg\/9709040 was found/);
  assert.match(c?.reason ?? '', /correct or remove the one that cannot be/);
  assert.doesNotMatch(c?.reason ?? '', /re-run verify later/);

  const paper = join(v.root, '.paper');
  writeFileSync(join(paper, 'STATE.json'), JSON.stringify({ $schemaVersion: 2, paperId: 'probe', createdAt: '2026-11-26T00:00:00.000Z', sections: [{ n: 1, slug: 'intro' }] }));
  writeFileSync(join(paper, 'RESEARCH.md'), '# Research\n');
  const d = await resolveNextAction(v.root);
  assert.equal(d.verb, 'status', JSON.stringify(d));
  assert.equal(d.verb === 'status' ? d.reason : '', 'attention', JSON.stringify(d));
  assert.match(d.why, /UNRESOLVED \[@kontsevich1997\]/);
  assert.doesNotMatch(d.why, /runs again/);
});

test('a DOI the EU Publications Office registered is read through its content negotiation, and the citation is OK', () => {
  const bib = report('jrc2017', '10.2760/38842',
    'DigComp 2.1: the digital competence framework for citizens with eight proficiency levels and examples of use',
    '{European Commission. Joint Research Centre.}', 2017);
  const v = verifySection(citingDraft(['jrc2017']), bib);
  assert.deepEqual(citationVerdicts(v.record), { jrc2017: 'OK' }, JSON.stringify(v.record.citations));
  assert.equal(v.status, 0, v.out);
  assert.match(v.record.citations[0]!.reason, /doi\.org record for DOI 10\.2760\/38842/);
});

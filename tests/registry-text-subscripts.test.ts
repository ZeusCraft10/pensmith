// tests/registry-text-subscripts.test.ts — a title a registry prints with its
// subscripts on lines of their own is stored on one line, with the formula whole.
//
// Crossref hands IEEE and IOP titles pretty-printed ("C\n    <sub>4</sub>\n    F\n
// <sub>7</sub>\n    N-Mixture"). `add` stored "C <sub>4</sub> F <sub>7</sub> N-Mixture"
// and the bibliography printed the spaces: "C 4 F 7 N". Pass 1 reads the
// record with the indentation dropped, so the entry and the record are one
// title either way; this is about what the paper prints. Each case runs the
// real `pensmith add` on Crossref's recorded answer (crossref/pass1-spaced-subscripts.json).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli, storedEntries } from './lib/export-fixture.js';
import { citationVerdicts, citingDraft, verifySection } from './lib/verify-cli.js';

function added(doi: string): { root: string; title: string; bib: string } {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-subscripts-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  const r = cli(root, ['add', doi]);
  assert.equal(r.status, 0, r.out);
  const [entry] = storedEntries<{ title: string }>(root);
  return { root, title: entry!.title, bib: readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8') };
}

test('add stores an IEEE title\'s formula whole, and the bibliography prints it without spaces', () => {
  const { title, bib } = added('10.1109/tdei.2026.3741475');
  assert.equal(title, 'Enhancing Partial Discharge Diagnostics in C<sub>4</sub>F<sub>7</sub>N-Mixture, CO2 and Technical Air: A Simultaneous Measurement Approach');
  assert.doesNotMatch(bib, /\{C\} \\textsubscript|textsubscript\{4\} \{F\}/, bib);
  assert.match(bib, /\{C\}\\textsubscript\{4\}\{F\}\\textsubscript\{7\}\{N\}/, bib);
});

test('add keeps the word break after an IOP subscript: "CO2 pulsed", not "CO2pulsed"', () => {
  const { title } = added('10.1088/0143-0807/30/4/023');
  assert.equal(title, 'Optimization performance of a CO<sub>2</sub> pulsed tuneable laser');
});

test('the entry add wrote is still OK at Pass 1', () => {
  for (const [doi, key] of [['10.1109/tdei.2026.3741475', 'ullah2026'], ['10.1088/0143-0807/30/4/023', 'ribeiro2009']] as const) {
    const { bib } = added(doi);
    const v = verifySection(citingDraft([key]), bib);
    assert.deepEqual(citationVerdicts(v.record), { [key]: 'OK' }, v.out);
  }
});

// tests/citekey-readable.test.ts — `pensmith add` keys a work by a word that names it.
//
// A work whose first author is an organisation was keyed by the last word of
// its name (team2026 for The Matplotlib Development Team, centre2017 for
// European Commission. Joint Research Centre.), and one whose first author's
// name has no Latin letters by nothing at all (anon2016 for 滑川 貴之). Each
// case adds the DOI through the real CLI on the recorded registry answers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli } from './lib/export-fixture.js';

function keyAdded(doi: string): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-citekey-readable-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  const r = cli(root, ['add', doi, '--yolo']);
  assert.equal(r.status, 0, r.out);
  const lib = JSON.parse(readFileSync(join(root, '.paper', 'LIBRARY.json'), 'utf8')) as { entries: Array<{ id: string }> };
  return lib.entries[0]!.id;
}

for (const [who, doi, key] of [
  ['The Matplotlib Development Team (DataCite)', '10.5281/zenodo.592536', /^matplotlib\d{4}$/],
  ['European Commission. Joint Research Centre. (EU Publications Office)', '10.2760/38842', /^european2017$/],
  ['滑川 貴之, a Japanese title (JaLC): the DOI\'s journal', '10.20651/jslis.62.1_1', /^jslis2016$/],
] as const) {
  test(`add <doi> keys a work by ${who} readably`, () => {
    assert.match(keyAdded(doi), key);
  });
}

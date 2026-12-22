// tests/library-shape-error.test.ts — an item the library schema refuses.
//
// A field of the wrong shape (a list where the schema holds text) used to stop
// `pensmith add` with a dump of the schema's issues, or, from `add <doi>`, with
// an uncaught error and its stack. It is now one line that names the work and
// the field, with exit 2, and nothing is written.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from './lib/export-fixture.js';
import { LibraryShapeError, updateLibrary } from '../bin/lib/library.js';

function project(files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-shape-error-'));
  mkdirSync(join(root, '.paper'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  return root;
}

test('an item the library schema still refuses is one line that names the work and the field', async () => {
  const root = project();
  await assert.rejects(
    () => updateLibrary(root, (lib, at) => {
      lib.entries.push({
        id: 'smith2020', type: 'book', title: 'A Book', publisher: ['One', 'Two'],
        custom: { identities: [], retracted: false, provenance: [], added_at: at },
      } as never);
    }),
    (e: unknown) => {
      assert.ok(e instanceof LibraryShapeError, String(e));
      assert.equal(e.key, 'smith2020');
      assert.equal(e.field, 'publisher');
      assert.match(e.message, /^could not store smith2020: its publisher is a list, not text$/);
      return true;
    },
  );
  assert.ok(!existsSync(join(root, '.paper', 'LIBRARY.json')), 'nothing is written');
  assert.ok(!existsSync(join(root, '.paper', 'CITATIONS.bib')), 'nothing is written');
});

test('a field deep in an item is named by its path, and an empty text as empty', async () => {
  await assert.rejects(
    () => updateLibrary(project(), (lib, at) => {
      lib.entries.push({
        id: 'k1', type: 'article', title: 'T', volume: '', custom: { identities: [], retracted: false, provenance: [], added_at: at },
      } as never);
    }),
    (e: unknown) => e instanceof LibraryShapeError && e.field === 'volume' && /its volume is empty$/.test(e.message),
  );
  await assert.rejects(
    () => updateLibrary(project(), (lib, at) => {
      lib.entries.push({
        id: 'k2', type: 'article', title: 'T', author: [{ family: 3 }], custom: { identities: [], retracted: false, provenance: [], added_at: at },
      } as never);
    }),
    (e: unknown) => e instanceof LibraryShapeError && e.key === 'k2' && e.field === 'author.0.family',
  );
});

test('add of a CSL-JSON file whose item has a list for its publisher is one line, exit 2, nothing added', () => {
  const root = project({
    'refs.json': JSON.stringify([
      { id: 'lee2020', type: 'book', title: 'Notes on Graphs', publisher: ['Springer Science', 'Business Media LLC'], DOI: '10.1000/lee' },
    ]),
  });
  const r = runCli(['add', 'refs.json'], root);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  const said = r.stdout + r.stderr;
  assert.match(r.stderr, /^pensmith add: could not store lee2020: its publisher is a list, not text\. Nothing added\.$/m);
  assert.doesNotMatch(said, /ZodError|invalid_type|"code"|\n\s+at /);
  assert.equal(said.trim().split('\n').length, 1, said);
  assert.ok(!existsSync(join(root, '.paper', 'LIBRARY.json')), 'LIBRARY.json is not written');
});

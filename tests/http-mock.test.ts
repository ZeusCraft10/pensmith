/**
 * tests/http-mock.test.ts — the cassette module loads and replays by request.
 *
 * http.ts loads http-mock.ts lazily in test runs (PENSMITH_TEST_CASSETTES=1)
 * and calls replayCassette(); tests call loadCassetteFile() and
 * scrubRecordedPath(). The module must load with nothing but Node and
 * pensmith's own code, since the bundles carry it.
 *
 * Path resolution via fileURLToPath(import.meta.url) — spaced-path safe.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const HTTP_MOCK_PATH = join(__dirname, '..', 'bin', 'lib', 'http-mock.ts');

test('replay and fixture helpers (replayCassette/loadCassetteFile/scrubRecordedPath) load and work', async () => {
  // Dynamically import the module using a file:// URL so Node resolves it correctly
  // even on spaced OneDrive paths. tsx must be registered (--import tsx) for .ts files.
  const moduleUrl = new URL('file://' + HTTP_MOCK_PATH.replace(/\\/g, '/'));

  const mod = await import(moduleUrl.href) as {
    replayCassette: (method: string, url: string) => { status: number; body: string };
    loadCassetteFile: (adapter: string, basename: string) => unknown[] | null;
    scrubRecordedPath: (p: string) => string;
  };

  // replayCassette() — a recorded request replays; an unrecorded one throws a miss.
  const hit = mod.replayCassette('GET', 'https://api.crossref.org/works/10.1038%2Fnphys1170');
  assert.equal(hit.status, 200);
  assert.throws(
    () => mod.replayCassette('GET', 'https://api.crossref.org/works/10.9999%2Fnot-recorded'),
    /no cassette recorded/,
  );

  // loadCassetteFile() — returns null when file doesn't exist (no throw)
  const file = mod.loadCassetteFile('crossref', '__nonexistent_test_sentinel__');
  assert.strictEqual(
    file,
    null,
    'loadCassetteFile(\'crossref\', \'__nonexistent_test_sentinel__\') must return null for a missing cassette',
  );

  assert.equal(mod.scrubRecordedPath('/v2/x?email=a%40b.c'), '/v2/x');
});

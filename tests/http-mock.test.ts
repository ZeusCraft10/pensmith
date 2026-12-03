/**
 * tests/http-mock.test.ts — the cassette module loads and replays by request.
 *
 * http.ts loads http-mock.ts lazily in test runs (PENSMITH_TEST_CASSETTES=1)
 * and calls replayCassette(); tests call loadCassetteFile() and
 * scrubRecordedPath(). The module must load with nothing but Node and
 * pensmith's own code, since the bundles carry it.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCassetteFile, replayCassette, scrubRecordedPath } from '../bin/lib/http-mock.js';

test('replay and fixture helpers (replayCassette/loadCassetteFile/scrubRecordedPath) load and work', () => {
  // replayCassette() — a recorded request replays; an unrecorded one throws a miss.
  const hit = replayCassette('GET', 'https://api.crossref.org/works/10.1038%2Fnphys1170');
  assert.equal(hit.status, 200);
  assert.throws(
    () => replayCassette('GET', 'https://api.crossref.org/works/10.9999%2Fnot-recorded'),
    /no cassette recorded/,
  );

  // loadCassetteFile() — returns null when file doesn't exist (no throw)
  const file = loadCassetteFile('crossref', '__nonexistent_test_sentinel__');
  assert.strictEqual(
    file,
    null,
    'loadCassetteFile(\'crossref\', \'__nonexistent_test_sentinel__\') must return null for a missing cassette',
  );

  assert.equal(scrubRecordedPath('/v2/x?email=a%40b.c'), '/v2/x');
});

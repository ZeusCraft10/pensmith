// tests/citekey.test.ts — Plan 04 Task 4.4 (REVIEWS amendment, Plan 00 Wave 0 sentinel).
//
// 6 cases:
//   1. simple surname
//   2. particle handling ("van den Berg")
//   3. diacritics + hyphen ("Müller-Schmidt")
//   4. empty authors -> 'anon' fallback
//   5. missing year -> 'noyear' suffix
//   6. idempotency under 100 invocations
//
// Plus an explicit D-14 regex check on every case to keep the citekey contract
// LOCKED in the test suite (not just in the runtime throw inside generateCitekey).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateCitekey, CITEKEY_RE } from '../bin/lib/citekey.js';
import type { SourceCandidate } from '../bin/lib/schemas/source-candidate.js';

function fix(partial: Partial<SourceCandidate>): Partial<SourceCandidate> {
  return partial;
}

test('citekey 1: simple surname yields surname+year (vaswani2017)', () => {
  const k = generateCitekey(fix({ authors: ['Vaswani, A.'], year: 2017 }));
  assert.equal(k, 'vaswani2017');
  assert.match(k, CITEKEY_RE);
});

test('citekey 2: particle handling strips spaces (van den Berg, R. -> vandenberg2020)', () => {
  const k = generateCitekey(fix({ authors: ['van den Berg, R.'], year: 2020 }));
  assert.equal(k, 'vandenberg2020');
  assert.match(k, CITEKEY_RE);
});

test('citekey 3: diacritics + hyphen stripped (Müller-Schmidt -> mullerschmidt2019)', () => {
  const k = generateCitekey(fix({ authors: ['Müller-Schmidt'], year: 2019 }));
  assert.equal(k, 'mullerschmidt2019');
  assert.match(k, CITEKEY_RE);
});

test('citekey 4: empty authors fallback to anon (anon2024)', () => {
  const k = generateCitekey(fix({ authors: [], year: 2024 }));
  assert.equal(k, 'anon2024');
  assert.match(k, CITEKEY_RE);
});

test('citekey 5: missing year fallback to noyear (wunoyear)', () => {
  const k = generateCitekey(fix({ authors: ['Wu, Y.'] }));
  assert.equal(k, 'wunoyear');
  assert.match(k, CITEKEY_RE);
});

test('citekey 6: idempotency — 100 invocations all return identical string', () => {
  const input = fix({ authors: ['Vaswani, A.'], year: 2017 });
  const expected = generateCitekey(input);
  for (let i = 0; i < 100; i++) {
    assert.equal(generateCitekey(input), expected);
  }
});

// A key names its work to the person writing: anon2016 (滑川), team2026 (The
// Matplotlib Development Team) and centre2017 (European Commission. Joint
// Research Centre.) did not, and NFKD leaves ø, ł and ß as no letter at all.

test('citekey 7: a corporate first author is keyed by the first word of its name that is not "The"', () => {
  assert.equal(generateCitekey({ authors: ['The Matplotlib Development Team'], names: [{ literal: 'The Matplotlib Development Team' }], year: 2026 }), 'matplotlib2026');
  assert.equal(
    generateCitekey({ authors: ['European Commission. Joint Research Centre.'], names: [{ literal: 'European Commission. Joint Research Centre.' }], year: 2017 }),
    'european2017',
  );
  // An organisation a registry files as a family name with no given name.
  assert.equal(generateCitekey({ authors: ['The Matplotlib Development Team'], names: [{ family: 'The Matplotlib Development Team' }], year: 2026 }), 'matplotlib2026');
  // A display name read as an organisation, with no structured name given.
  assert.equal(generateCitekey({ authors: ['The ATLAS Collaboration'], year: 2012 }), 'atlas2012');
  // A person is still keyed by the family name.
  assert.equal(generateCitekey({ authors: ['Team, Alice'], names: [{ family: 'Team', given: 'Alice' }], year: 2020 }), 'team2020');
});

test('citekey 8: Latin letters with no decomposition, Greek and Cyrillic surnames are spelled in ASCII letters', () => {
  for (const [author, key] of [
    ['Østergaard, Jens', 'ostergaard2020'],
    ['Łukasiewicz, Jan', 'lukasiewicz2020'],
    ['Gauß, Carl Friedrich', 'gauss2020'],
    ['Æsir, Odd', 'aesir2020'],
    ['Пушкин, Александр', 'pushkin2020'],
    ['Щербаков, Юрий', 'shcherbakov2020'],
    ['Чайковский, Пётр', 'chaykovskiy2020'],
    ['Παπαδόπουλος, Γιώργος', 'papadopoulos2020'],
    // The letters normalize.ts folds are read from the same table.
    ['Kılıç, Ayşe', 'kilic2020'],
    ['Dı́az, Sandra', 'diaz2020'],
    ['Naȷera, Ana', 'najera2020'],
    ['Þórðarson, Jón', 'thordarson2020'],
    ['Đokić, Milan', 'dokic2020'],
    ['Ðurić, Ana', 'duric2020'],
    ['Cœur, Marie', 'coeur2020'],
    ['Gołąb, Piotr', 'golab2020'],
  ] as const) {
    const k = generateCitekey({ authors: [author], year: 2020 });
    assert.equal(k, key, author);
    assert.match(k, CITEKEY_RE);
  }
});

test('citekey 9: a first author with no spelling in letters is keyed by the title, then the DOI, then anon', () => {
  const author = ['滑川, 貴之'];
  assert.equal(generateCitekey({ authors: author, title: 'Business support services of public libraries', year: 2016 }), 'business2016');
  assert.equal(generateCitekey({ authors: author, title: 'The library as a business partner', year: 2016 }), 'library2016');
  assert.equal(
    generateCitekey({ authors: author, title: '起業者の情報行動からみた公共図書館のビジネス支援サービス', doi: '10.20651/jslis.62.1_1', year: 2016 }),
    'jslis2016',
  );
  assert.equal(generateCitekey({ authors: author, title: '起業者の情報行動', year: 2016 }), 'anon2016');
  assert.equal(generateCitekey({ authors: [], title: 'Attention is all you need', year: 2017 }), 'attention2017');
});

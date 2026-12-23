// tests/normalize.test.ts — Wave 0 stub for VRFY-04.
// Tests: NFKC + ligature/soft-hyphen/smart-quote/em-dash/diacritic stripping.
//
// Production code required: bin/lib/normalize.ts
// Until then: existence assertion fires RED; behavioral tests skip gracefully.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

const normalizePath = new URL('../bin/lib/normalize.ts', import.meta.url);

test('normalize: bin/lib/normalize.ts production module exists (VRFY-04)', () => {
  assert.ok(
    existsSync(normalizePath),
    'MISSING: bin/lib/normalize.ts — Wave 2 must create Unicode normalization module (VRFY-04)',
  );
});

const skip = !existsSync(normalizePath);

test('normalize: ligature fi (U+FB01) → "fi" via NFKC (VRFY-04)',
  { skip },
  async () => {
    const { normalizeText } = await import('../bin/lib/normalize.js');
    // U+FB01 LATIN SMALL LIGATURE FI
    const input = 'ﬁnal';
    const result = normalizeText(input);
    assert.equal(result, 'final', `Expected "final" from NFKC ligature decomposition, got "${result}"`);
  },
);

test('normalize: soft hyphen (U+00AD) is stripped (VRFY-04)',
  { skip },
  async () => {
    const { normalizeText } = await import('../bin/lib/normalize.js');
    // U+00AD SOFT HYPHEN — should be stripped in quote matching context
    const input = 'trans­former';
    const result = normalizeText(input);
    assert.ok(
      !result.includes('­'),
      `Soft hyphen U+00AD must be stripped, got "${result}"`,
    );
    assert.equal(result, 'transformer', `Expected "transformer" after soft-hyphen strip, got "${result}"`);
  },
);

test('normalize: smart quotes (“”) → straight quotes (VRFY-04)',
  { skip },
  async () => {
    const { normalizeText } = await import('../bin/lib/normalize.js');
    // U+201C LEFT DOUBLE QUOTATION MARK, U+201D RIGHT DOUBLE QUOTATION MARK
    const input = '“attention”';
    const result = normalizeText(input);
    assert.ok(
      !result.includes('“') && !result.includes('”'),
      `Smart quotes must be replaced, got "${result}"`,
    );
  },
);

test('normalize: em-dash (U+2014) → hyphen-minus (VRFY-04)',
  { skip },
  async () => {
    const { normalizeText } = await import('../bin/lib/normalize.js');
    // U+2014 EM DASH
    const input = 'end—to—end';
    const result = normalizeText(input);
    assert.ok(
      !result.includes('—'),
      `Em-dash U+2014 must be normalized, got "${result}"`,
    );
    assert.match(result, /end.to.end/, 'Em-dash normalized form must contain end...to...end pattern');
  },
);

test('normalize: diacritic é (U+00E9) → e via NFD + combining-mark strip (VRFY-04)',
  { skip },
  async () => {
    const { normalizeText } = await import('../bin/lib/normalize.js');
    // U+00E9 LATIN SMALL LETTER E WITH ACUTE
    const input = 'naïve';
    const result = normalizeText(input);
    assert.ok(
      !result.includes('ï') && !result.includes('̀') && !result.includes('̈'),
      `Diacritics must be stripped, got "${result}"`,
    );
    assert.equal(result, 'naive', `Expected "naive" after diacritic strip, got "${result}"`);
  },
);

// A dotless i (U+0131) is a letter of its own, not an i with a mark taken off,
// so NFD leaves it alone. BibTeX writes the accented one as {\'\i}, and
// citation-js reads that as the dotless i followed by the combining acute,
// which "Díaz" in a registry does not hold.
test('normalize: a dotless i or j, with or without the accent TeX puts on it, is the plain letter', async () => {
  const { nfkcNormalize } = await import('../bin/lib/normalize.js');
  assert.equal(nfkcNormalize('Dı́az'), 'Diaz', 'D{\\\'\\i}az as citation-js reads it');
  assert.equal(nfkcNormalize('guı́a'), 'guia');
  assert.equal(nfkcNormalize('ȷ'), 'j');
  assert.equal(nfkcNormalize('Naȷ́era'), 'Najera', 'a dotless j under the acute that TeX sets over it');
  assert.equal(nfkcNormalize('Kılıç'), 'Kilic', 'a Turkish surname spelled with its own letter');
  assert.equal(nfkcNormalize('Díaz'), 'Diaz', 'the accented letter still loses its mark');
  assert.equal(nfkcNormalize(nfkcNormalize('Dı́az')), 'Diaz', 'idempotent');
});

// ß æ œ ø ł đ ð þ are letters of their own as well: NFD takes nothing off them,
// so "Groß" and "Gross", "Høj" and "Hoj" were different names to every
// comparison, and a registry that prints one for a bibliography that types the
// other made a correct citation MIS-CITED. They read as the letters a name is
// spelled with where they are not typed, as the citekey generator spells them.
test('normalize: ß æ œ ø ł đ ð þ are read as the plain spelling, in lower case and in capitals', async () => {
  const { nfkcNormalize } = await import('../bin/lib/normalize.js');
  for (const [typed, plain] of [
    ['Groß', 'Gross'], ['Strauß', 'Strauss'], ['Kjær', 'Kjaer'], ['Høj', 'Hoj'], ['Gołąb', 'Golab'], ['Đokić', 'Dokic'],
    ['Þórðarson', 'Thordarson'], ['Cœur', 'Coeur'], ['Ðurić', 'Duric'],
    // A capital is read as the capital: it is the lower case a comparison reads.
    ['ØSTERGAARD', 'OSTERGAARD'], ['ŁUKASIEWICZ', 'LUKASIEWICZ'], ['ÆSIR', 'AeSIR'], ['ŒUVRE', 'OeUVRE'], ['GROẞ', 'GROSS'],
    ['Østergaard', 'Ostergaard'], ['Łukasiewicz', 'Lukasiewicz'], ['Ærø', 'Aero'], ['Œuvre', 'Oeuvre'],
  ] as const) {
    assert.equal(nfkcNormalize(typed), plain, typed);
  }
  // A letter that also carries an accent is the plain letter once the accent is off.
  assert.equal(nfkcNormalize('ǿ'), 'o');
  assert.equal(nfkcNormalize('ǽ'), 'ae');
  assert.equal(nfkcNormalize('Ǿ'), 'O');
  assert.equal(nfkcNormalize('Ǽ'), 'Ae');
  // The letters of the first table are still read, and a plain word is left as it is.
  assert.equal(nfkcNormalize('Kılıç'), 'Kilic');
  assert.equal(nfkcNormalize('Gross'), 'Gross');
  // One reading, however often it is applied.
  for (const s of ['Groß', 'Høj', 'ǿ', 'ŒUVRE', 'Þórðarson']) assert.equal(nfkcNormalize(nfkcNormalize(s)), nfkcNormalize(s), s);
});

// tests/doi.test.ts — spec tests for bin/lib/doi.ts (ARCH-15, D-15/D-17/D-18).
//
// Coverage targets:
//   - All 6 prefix forms strip correctly (D-15 step 1)
//   - All 10 trailing-punctuation chars strip in one pass (D-15 step 2)
//   - ASCII case-fold ([A-Z] → [a-z]) preserves non-ASCII bytes (D-15 step 3)
//   - Whitespace trimmed
//   - Garbage returns null (5+ adversarial cases)
//   - normalizeArxiv: new format, old format, garbage
//   - normalizePmid: bare digits, PMID: prefix (any case), garbage
//   - normalizePmcid: PMC prefix (any case), missing prefix → null
//   - All 4 typeguards mirror normalize* !== null
//
// The property test (tests/doi.property.test.ts) covers idempotence over
// 1000 fast-check iterations — see D-19. This file is the example-driven
// spec gate; the property test is the fuzz gate.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  arxivFromLink,
  normalizeDoi,
  normalizeArxiv,
  normalizePmid,
  normalizePmcid,
  isDoi,
  isArxiv,
  isPmid,
  isPmcid,
  gluedDoiCuts,
} from '../bin/lib/doi.js';

// ---------------------------------------------------------------------------
// normalizeDoi — D-15 spec (3 steps)
// ---------------------------------------------------------------------------

test('normalizeDoi: bare DOI passes through unchanged', () => {
  assert.equal(
    normalizeDoi('10.1038/s41586-021-03819-2'),
    '10.1038/s41586-021-03819-2',
  );
});

test('normalizeDoi: all 6 prefix forms strip (D-15 step 1)', () => {
  const target = '10.1038/s41586-021-03819-2';
  const prefixes = [
    'doi:',
    'DOI:',
    'https://doi.org/',
    'http://doi.org/',
    'https://dx.doi.org/',
    'http://dx.doi.org/',
  ];
  for (const p of prefixes) {
    assert.equal(normalizeDoi(p + target), target, `prefix ${p} should strip`);
  }
});

test('normalizeDoi: prefix match is case-insensitive on the prefix only', () => {
  // The prefix matcher should accept 'Doi:' / 'HTTPS://DOI.ORG/' etc.
  const target = '10.1038/s41586-021-03819-2';
  assert.equal(normalizeDoi('Doi:' + target), target);
  assert.equal(normalizeDoi('HTTPS://DOI.ORG/' + target), target);
  assert.equal(normalizeDoi('Https://Dx.Doi.Org/' + target), target);
});

test('normalizeDoi: all 10 trailing-punctuation chars strip (D-15 step 2)', () => {
  const target = '10.1038/s41586-021-03819-2';
  // The plan describes "8 forms" via 10 chars per the D-15 wording.
  const punct = ['.', ',', ';', ':', ')', ']', '}', '>', '"', "'"];
  for (const p of punct) {
    assert.equal(
      normalizeDoi(target + p),
      target,
      `trailing ${JSON.stringify(p)} should strip`,
    );
  }
});

test('normalizeDoi: trailing-punctuation strip is one-pass (multi-char run)', () => {
  // The TRAILING_PUNCT regex uses + so a run of mixed punct strips entirely.
  // This is correct because the spec says "strip in ONE pass" — the regex
  // greedily matches the run, but the regex itself only runs once.
  const target = '10.1038/s41586-021-03819-2';
  assert.equal(normalizeDoi(target + ').'), target);
  assert.equal(normalizeDoi(target + '.,;'), target);
  assert.equal(normalizeDoi(target + '")'), target);
});

test('normalizeDoi: prefix + trailing-punct combine', () => {
  const target = '10.1038/s41586-021-03819-2';
  assert.equal(
    normalizeDoi('https://doi.org/10.1038/s41586-021-03819-2,'),
    target,
  );
  assert.equal(
    normalizeDoi('http://dx.doi.org/10.1038/s41586-021-03819-2.'),
    target,
  );
  assert.equal(normalizeDoi('doi:10.1038/s41586-021-03819-2)'), target);
});

test('normalizeDoi: lowercases ASCII suffix (D-15 step 3)', () => {
  assert.equal(
    normalizeDoi('10.1038/S41586-021-03819-2'),
    '10.1038/s41586-021-03819-2',
  );
  assert.equal(normalizeDoi('10.1038/AAA'), '10.1038/aaa');
  assert.equal(normalizeDoi('10.1038/AbCdEf'), '10.1038/abcdef');
});

test('normalizeDoi: preserves non-ASCII bytes verbatim (D-15 step 3)', () => {
  // Latin-1 supplement, combining marks, CJK, emoji — all preserved.
  assert.equal(normalizeDoi('10.1234/résumé'), '10.1234/résumé');
  assert.equal(normalizeDoi('10.1234/abç'), '10.1234/abç');
  assert.equal(normalizeDoi('10.1234/naïve'), '10.1234/naïve');
});

test('normalizeDoi: trims whitespace', () => {
  assert.equal(normalizeDoi('  10.1038/s41586  '), '10.1038/s41586');
  assert.equal(normalizeDoi('\t10.1038/s41586\n'), '10.1038/s41586');
});

test('normalizeDoi: prefix + url + trailing combinations from a real corpus', () => {
  // These mirror citation strings seen in the wild that the verifier MUST
  // collapse to the same canonical form.
  const canonical = '10.1038/s41586-021-03819-2';
  const variants = [
    '10.1038/s41586-021-03819-2',
    'doi:10.1038/s41586-021-03819-2',
    'DOI:10.1038/S41586-021-03819-2',
    'https://doi.org/10.1038/s41586-021-03819-2',
    'http://dx.doi.org/10.1038/s41586-021-03819-2,',
    '  https://doi.org/10.1038/S41586-021-03819-2.  ',
  ];
  for (const v of variants) {
    assert.equal(normalizeDoi(v), canonical, `variant ${JSON.stringify(v)}`);
  }
});

test('normalizeDoi: garbage returns null', () => {
  assert.equal(normalizeDoi(''), null);
  assert.equal(normalizeDoi('not-a-doi'), null);
  assert.equal(normalizeDoi('10.'), null); // no suffix
  assert.equal(normalizeDoi('10.123'), null); // no slash
  assert.equal(normalizeDoi('10.1/x'), null); // 1-digit registrant (need 4-9)
  assert.equal(normalizeDoi('10.12/x'), null); // 2 digits
  assert.equal(normalizeDoi('10.123/x'), null); // 3 digits
  assert.equal(normalizeDoi('foo/bar'), null);
  assert.equal(normalizeDoi('   '), null); // whitespace-only
});

test('normalizeDoi: rejects 10-digit registrant (upper bound is 9)', () => {
  // /^10\.\d{4,9}\/\S+$/ caps at 9 digits in the registrant slot.
  assert.equal(normalizeDoi('10.1234567890/x'), null);
});

test('normalizeDoi: a closing bracket the DOI opened is part of it, and only an unbalanced one is punctuation', () => {
  // ASCE journal DOIs before about 2010, and SICI DOIs, end in a ')' or '>'
  // they opened themselves. Dropping it named a DOI no registry holds, so a
  // correct citation was FABRICATED.
  assert.equal(normalizeDoi('10.1061/(ASCE)0733-9399(1983)109:6(1460)'), '10.1061/(asce)0733-9399(1983)109:6(1460)');
  assert.equal(normalizeDoi('10.1061/(ASCE)0733-9399(1983)109:6(1460).'), '10.1061/(asce)0733-9399(1983)109:6(1460)');
  assert.equal(normalizeDoi('(doi:10.1061/(ASCE)0733-9399(1983)109:6(1460))'.slice(1)), '10.1061/(asce)0733-9399(1983)109:6(1460)');
  assert.equal(normalizeDoi('10.1002/(SICI)1097-4636(199706)35:4<419::AID-JBM1>3.0.CO;2-E'), '10.1002/(sici)1097-4636(199706)35:4<419::aid-jbm1>3.0.co;2-e');
  assert.equal(normalizeDoi('10.1000/x(y)'), '10.1000/x(y)');
  assert.equal(normalizeDoi('10.1000/x[2]'), '10.1000/x[2]');
  assert.equal(normalizeDoi('10.1000/x<y>'), '10.1000/x<y>');
  // A bracket the DOI did not open is still the sentence's.
  assert.equal(normalizeDoi('10.1016/0002-9149(88)90086-X)'), '10.1016/0002-9149(88)90086-x');
  assert.equal(normalizeDoi('10.1000/x(y))'), '10.1000/x(y)');
  assert.equal(normalizeDoi('10.1000/x(y)).'), '10.1000/x(y)');
  assert.equal(normalizeDoi('10.1000/x(y)".'), '10.1000/x(y)');
});

test('normalizeDoi: trimming a long run of closing brackets takes linear time', () => {
  // A bibliography field is the user's (or a registry's) text; a run of
  // brackets must not hang verify.
  const started = Date.now();
  assert.equal(normalizeDoi(`10.1000/x${')'.repeat(200_000)}`), '10.1000/x');
  assert.equal(normalizeDoi(`10.1000/${'('.repeat(100_000)}x${')'.repeat(100_001)}`), `10.1000/${'('.repeat(100_000)}x${')'.repeat(100_000)}`);
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
});

test('normalizeDoi: a DOI with a "." or ".." path segment is not a DOI', () => {
  // A URL parser resolves dot segments, so doi.org was asked for another DOI
  // (10.9999/fake/../../10.1038/nature14539 reached 10.1038/nature14539) and
  // a string no registry holds verified OK.
  assert.equal(normalizeDoi('10.9999/fake/../../10.1038/nature14539'), null);
  assert.equal(normalizeDoi('10.9999/./10.1038/nature14539'), null);
  assert.equal(normalizeDoi('10.9999/a/../b'), null);
  assert.equal(normalizeDoi('https://doi.org/10.9999/fake/../../10.1038/nature14539'), null);
  // Dots inside a segment are ordinary.
  assert.equal(normalizeDoi('10.1000/a..b/c.d'), '10.1000/a..b/c.d');
  assert.equal(normalizeDoi('10.1000/...x'), '10.1000/...x');
});

test('normalizeDoi: a control or format character is not part of a DOI', () => {
  // `\S` let any of these through, so a DOI typed as an escape sequence was
  // asked of the registries, named in a message, and stored.
  assert.equal(normalizeDoi('10.1234/\u001b[2Jabc'), null);
  for (const ch of ['\u0000', '\u0007', '\u001b', '\u007f', '\u009b', '\u00ad', '\u200b', '\u200e', '\u202e', '\u2066', '\u2060', '\u{e0041}']) {
    const label = `U+${ch.codePointAt(0)!.toString(16)}`;
    assert.equal(normalizeDoi(`10.1234/ab${ch}cd`), null, `${label} inside the suffix`);
    assert.equal(normalizeDoi(`https://doi.org/10.1234/ab${ch}cd`), null, `${label} in a doi.org link`);
    assert.equal(normalizeDoi(`10.1234/abcd${ch}`), null, `${label} at the end`);
  }
  // What is not a control or format character stays, as before.
  assert.equal(normalizeDoi('10.1234/abc'), '10.1234/abc');
  assert.equal(normalizeDoi('10.1234/Résumé-日本語'), '10.1234/résumé-日本語');
});

test('normalizeDoi: a byte-order mark or no-break space at either end of the input is trimmed, and the same character inside the DOI refuses it', () => {
  // The input is trimmed first, and String#trim also drops U+FEFF (a format character) and U+00A0, so a DOI a
  // spreadsheet or a copy left one at its ends on is read as the DOI it is, and the registries are asked for the clean one.
  for (const ch of ['\ufeff', '\u00a0']) {
    const label = `U+${ch.codePointAt(0)!.toString(16)}`;
    assert.equal(normalizeDoi(`10.1234/abc${ch}`), '10.1234/abc', `${label} at the end`);
    assert.equal(normalizeDoi(`${ch}10.1234/abc`), '10.1234/abc', `${label} at the start`);
    assert.equal(normalizeDoi(`https://doi.org/10.1234/abc${ch}`), '10.1234/abc', `${label} after a doi.org link`);
    assert.equal(normalizeDoi(`10.1234/a${ch}bc`), null, `${label} inside`);
  }
  // A zero-width space is no white space for trim, so it is refused at the end as well as inside.
  assert.equal(normalizeDoi('10.1234/a\u200bbc'), null);
  assert.equal(normalizeDoi('10.1234/abc\u200b'), null);
});

// ---------------------------------------------------------------------------
// normalizeArxiv — D-17 spec
// ---------------------------------------------------------------------------

test('normalizeArxiv: new format YYMM.NNNNN', () => {
  assert.equal(normalizeArxiv('arXiv:2103.00020'), 'arxiv:2103.00020');
  assert.equal(normalizeArxiv('ARXIV:2103.00020'), 'arxiv:2103.00020');
  assert.equal(normalizeArxiv('arxiv:2103.00020'), 'arxiv:2103.00020');
  assert.equal(normalizeArxiv('2103.00020'), 'arxiv:2103.00020'); // bare body
});

test('normalizeArxiv: new format with version suffix', () => {
  assert.equal(normalizeArxiv('arXiv:2103.00020v2'), 'arxiv:2103.00020v2');
  assert.equal(normalizeArxiv('2103.00020v15'), 'arxiv:2103.00020v15');
});

test('normalizeArxiv: old format archive/YYMMNNN; a subject class is not part of the ID', () => {
  // Before April 2007 an arXiv ID was archive/YYMMNNN. References often add
  // the paper's subject class (math.DG/0211159), which arXiv's API does not
  // take: it answers math.AG/0001001 with an empty feed. The ID is the
  // archive and the number.
  assert.equal(normalizeArxiv('cs.CL/0301012'), 'cs/0301012');
  assert.equal(normalizeArxiv('astro-ph/0301012'), 'astro-ph/0301012');
  assert.equal(normalizeArxiv('math.AG/9912345'), 'math/9912345');
  assert.equal(normalizeArxiv('math.DG/0211159'), 'math/0211159');
  assert.equal(normalizeArxiv('cs.CC/0301012'), 'cs/0301012');
  assert.equal(normalizeArxiv('cond-mat.mes-hall/0102003'), 'cond-mat/0102003');
  assert.equal(normalizeArxiv('physics.acc-ph/0601001'), 'physics/0601001');
});

test('normalizeArxiv: every archive that had old-style IDs is one, a version is kept', () => {
  // The archives arXiv retired (q-alg, alg-geom, cmp-lg, ...) still name
  // real papers; Kontsevich's q-alg/9709040 was called invalid.
  const archives = [
    'acc-phys', 'adap-org', 'alg-geom', 'ao-sci', 'astro-ph', 'atom-ph', 'bayes-an', 'chao-dyn', 'chem-ph', 'cmp-lg',
    'comp-gas', 'cond-mat', 'cs', 'dg-ga', 'funct-an', 'gr-qc', 'hep-ex', 'hep-lat', 'hep-ph', 'hep-th', 'math',
    'math-ph', 'mtrl-th', 'nlin', 'nucl-ex', 'nucl-th', 'patt-sol', 'physics', 'plasm-ph', 'q-alg', 'q-bio', 'quant-ph',
    'solv-int', 'supr-con',
  ];
  for (const a of archives) assert.equal(normalizeArxiv(`${a}/9709040`), `${a}/9709040`, a);
  assert.equal(normalizeArxiv('hep-th/9711200v3'), 'hep-th/9711200v3');
  assert.equal(normalizeArxiv('arXiv:hep-th/9711200v3'), 'hep-th/9711200v3');
  assert.equal(normalizeArxiv('math.DG/0211159v1'), 'math/0211159v1');
  assert.equal(normalizeArxiv('HEP-TH/9711200'), 'hep-th/9711200');
});

test('normalizeArxiv: old format strips the arxiv: prefix', () => {
  assert.equal(normalizeArxiv('arxiv:cs.CL/0301012'), 'cs/0301012');
  assert.equal(normalizeArxiv('arXiv:astro-ph/0301012'), 'astro-ph/0301012');
});

test('normalizeArxiv: garbage returns null', () => {
  assert.equal(normalizeArxiv(''), null);
  assert.equal(normalizeArxiv('garbage'), null);
  assert.equal(normalizeArxiv('cs.UNKNOWN/0301012'), null); // no subject class is spelled so
  assert.equal(normalizeArxiv('foo/0301012'), null); // no such archive
  assert.equal(normalizeArxiv('hepth/9711200'), null); // no such archive
  assert.equal(normalizeArxiv('hep-th/9711200v'), null); // a version needs its number
  assert.equal(normalizeArxiv('cs/abc'), null); // body not 7 digits
  assert.equal(normalizeArxiv('cs/030101'), null); // body 6 digits
  assert.equal(normalizeArxiv('cs/03010122'), null); // body 8 digits
  assert.equal(normalizeArxiv('arxiv:'), null); // empty body
});

test('normalizeArxiv: no whitespace between the arxiv: prefix and the ID', () => {
  // A bibliography's "arXiv: 2103.00020" is accepted by Pass 1, which drops
  // the space itself (bin/lib/verify/resolve.ts arxivQueryId); the shared
  // normalizer stays strict.
  for (const s of ['arXiv: 2103.00020', 'arxiv: cs.CL/0301012', 'arXiv:\t2103.00020v2']) {
    assert.equal(normalizeArxiv(s), null, s);
    assert.equal(isArxiv(s), false, s);
  }
});

test('arxivFromLink: slashes at the end of an abstract or PDF link are not part of the ID', () => {
  assert.equal(arxivFromLink('https://arxiv.org/abs/hep-th/9711200/'), 'hep-th/9711200');
  assert.equal(arxivFromLink('https://arxiv.org/abs/1706.03762/'), '1706.03762');
  assert.equal(arxivFromLink('https://arxiv.org/pdf/1706.03762/'), '1706.03762');
  assert.equal(arxivFromLink('https://arxiv.org/abs/1706.03762//'), '1706.03762');
  // Slashes before a query or a fragment, and after the ".pdf" a link may end in.
  assert.equal(arxivFromLink('https://arxiv.org/abs/1706.03762/?context=cs'), '1706.03762');
  assert.equal(arxivFromLink('https://arxiv.org/abs/hep-th/9711200/#abstract'), 'hep-th/9711200');
  assert.equal(arxivFromLink('https://arxiv.org/pdf/1706.03762v5.pdf/'), '1706.03762v5');
  // Slashes alone are no ID.
  assert.equal(arxivFromLink('https://arxiv.org/abs//'), '');
});

test('arxivFromLink: the forms that read before still read the same', () => {
  assert.equal(arxivFromLink('https://arxiv.org/pdf/1706.03762v5.pdf'), '1706.03762v5');
  assert.equal(arxivFromLink('https://arxiv.org/pdf/1706.03762.pdf'), '1706.03762');
  assert.equal(arxivFromLink('https://arxiv.org/abs/1706.03762v7'), '1706.03762v7');
  assert.equal(arxivFromLink('http://arxiv.org/abs/math.DG/0211159v1'), 'math.DG/0211159v1');
  assert.equal(arxivFromLink('https://arxiv.org/abs/1706.03762?context=cs'), '1706.03762');
  assert.equal(arxivFromLink('https://arxiv.org/abs/1706.03762#abstract'), '1706.03762');
  // Not an abstract or PDF link, or no ID after it.
  assert.equal(arxivFromLink('https://arxiv.org/list/cs.CL/recent'), '');
  assert.equal(arxivFromLink('https://arxiv.org/abs/'), '');
  assert.equal(arxivFromLink('https://example.org/abs/1706.03762'), '');
});

test('arxivFromLink: a long run of slashes is read in linear time', () => {
  const started = Date.now();
  assert.equal(arxivFromLink(`https://arxiv.org/abs/1${'/'.repeat(20000)} x`), '');
  assert.equal(arxivFromLink(`https://arxiv.org/abs/1706.03762${'/'.repeat(20000)}`), '1706.03762');
  assert.equal(arxivFromLink(`https://arxiv.org/abs/${'a/'.repeat(20000)} x`), '');
  // About a millisecond here; the bound only has to be far below what a pattern that
  // is cubic in the run takes (minutes), not to hold on a busy runner.
  assert.ok(Date.now() - started < 10_000, `${Date.now() - started} ms`);
});

// ---------------------------------------------------------------------------
// normalizePmid — D-18 spec
// ---------------------------------------------------------------------------

test('normalizePmid: bare digits + PMID: prefix in any case', () => {
  assert.equal(normalizePmid('12345678'), '12345678');
  assert.equal(normalizePmid('PMID:12345678'), '12345678');
  assert.equal(normalizePmid('pmid:12345678'), '12345678');
  assert.equal(normalizePmid('Pmid:12345678'), '12345678');
  assert.equal(normalizePmid(' 12345678 '), '12345678'); // whitespace
  assert.equal(normalizePmid('PMID: 12345678'), '12345678'); // a space after the colon, as bibliographies write it
});

test('normalizePmid: garbage returns null', () => {
  assert.equal(normalizePmid(''), null);
  assert.equal(normalizePmid('abc'), null);
  assert.equal(normalizePmid('1234567890'), null); // 10 digits — over PubMed's 9-digit limit
  assert.equal(normalizePmid('PMID:abc'), null);
  assert.equal(normalizePmid('12.34'), null); // dot not allowed
});

// ---------------------------------------------------------------------------
// normalizePmcid — D-18 spec
// ---------------------------------------------------------------------------

test('normalizePmcid: PMC + digits, prefix case-insensitive', () => {
  assert.equal(normalizePmcid('PMC1234567'), 'PMC1234567');
  assert.equal(normalizePmcid('pmc1234567'), 'PMC1234567');
  assert.equal(normalizePmcid('Pmc1234567'), 'PMC1234567');
  assert.equal(normalizePmcid(' PMC1234567 '), 'PMC1234567');
});

test('normalizePmcid: missing prefix returns null', () => {
  // Bare digits cannot be disambiguated from PMID; we require the PMC prefix.
  assert.equal(normalizePmcid('1234567'), null);
  assert.equal(normalizePmcid(''), null);
  assert.equal(normalizePmcid('PMCabc'), null); // body not all digits
});

// ---------------------------------------------------------------------------
// Typeguards mirror normalize* !== null
// ---------------------------------------------------------------------------

test('isDoi / isArxiv / isPmid / isPmcid mirror normalize* !== null', () => {
  // Positive
  assert.equal(isDoi('10.1038/x'), true);
  assert.equal(isArxiv('arXiv:2103.00020'), true);
  assert.equal(isArxiv('cs.CL/0301012'), true);
  assert.equal(isArxiv('q-alg/9709040'), true);
  assert.equal(isPmid('12345678'), true);
  assert.equal(isPmid('PMID:12345678'), true);
  assert.equal(isPmcid('PMC1234567'), true);

  // Negative
  assert.equal(isDoi('xyz'), false);
  assert.equal(isDoi(''), false);
  assert.equal(isArxiv('garbage'), false);
  assert.equal(isPmid('abc'), false);
  assert.equal(isPmcid('1234567'), false); // missing PMC prefix
});

// ---------------------------------------------------------------------------
// gluedDoiCuts: a DOI a text extraction ran the next words into
// ---------------------------------------------------------------------------

test('gluedDoiCuts: a link, a date or a word run on after the last digits is cut off, at most twice', () => {
  // A journal's address, as an MDPI page prints it after its DOI.
  assert.deepEqual(gluedDoiCuts('10.0000/pensmith-su12010001www.mdpi.com/journal/sustainability'), ['10.0000/pensmith-su12010001']);
  assert.deepEqual(gluedDoiCuts('10.0000/pensmith-su12010001https://www.mdpi.com/journal/sustainability'), ['10.0000/pensmith-su12010001']);
  // A date, as a PLOS footer sets it, with its page number run on.
  assert.deepEqual(gluedDoiCuts('10.0000/pensmith.pone.0262768january21,20221'), ['10.0000/pensmith.pone.0262768']);
  assert.deepEqual(gluedDoiCuts('10.0000/pensmith.pone.0185809october18,20171'), ['10.0000/pensmith.pone.0185809']);
  // A DOI is case-insensitive, so capitals are read as lower case.
  assert.deepEqual(gluedDoiCuts('10.0000/pensmith.pone.0262768January21,20221'), ['10.0000/pensmith.pone.0262768']);
  // A word after the digits.
  assert.deepEqual(gluedDoiCuts('10.1234/abc.0012345received'), ['10.1234/abc.0012345']);
  // More than two readings are cut to two, the leftmost first: that is the nearest to where the DOI ends.
  assert.deepEqual(gluedDoiCuts('10.0000/x.00123456www.example.org/journal/some.0045678january2,2020'), [
    '10.0000/x.00123456',
    '10.0000/x.00123456www.example.org/journal/some.0045678',
  ]);
});

test('gluedDoiCuts: a DOI that is whole has nothing to cut, and a cut is itself a DOI', () => {
  for (const doi of [
    '10.1038/nature14539',
    '10.1038/s41598-021-84393-5',
    '10.1371/journal.pone.0262768',
    '10.1371/journal.pmed.0020124',
    '10.1002/anie.201601582',
    '10.1016/j.cell.2015.01.001',
    '10.1126/science.aaa8415',
    '10.18653/v1/N19-1423',
    '10.5194/acp-20-1-2020',
    '10.3390/su12010001',
    '10.48550/arXiv.1412.6980',
  ]) {
    assert.deepEqual(gluedDoiCuts(doi), [], doi);
  }
  assert.deepEqual(gluedDoiCuts('not a doi'), []);
  assert.deepEqual(gluedDoiCuts(''), []);
  // Nothing is left of the DOI to cut it to.
  assert.deepEqual(gluedDoiCuts('10.1234/www.example.org'), []);
});

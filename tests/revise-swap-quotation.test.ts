// tests/revise-swap-quotation.test.ts — a swap never moves a quotation to another work.
//
// A misquotation (a Pass 3 NOT_FOUND row) could already only be removed. But
// when the quoted work itself failed Pass 1 (FABRICATED, MIS-CITED, RETRACTED)
// the quotation's Pass 3 row reads PDF_UNAVAILABLE, or OK, or is not there at
// all, and a swap renamed the citation under it: words quoted from a work that
// does not exist came out as a word-for-word quotation of a real one, page
// number included. Where the real work has no open text Pass 3 cannot check
// them, the section is only "unverifiable", and compile and done go through.
// With --yolo nothing asked.
//
// Now a swap is refused whenever the sentence it would change holds a
// quotation attributed to the flagged key, whatever Pass 3 said of it. Remove
// is left, and it takes the quotation out with the key.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findCitations, findQuotes } from '../bin/lib/citation-grammar.js';
import { importBibliography, updateLibrary } from '../bin/lib/library.js';
import { numberOutline, writeOutline } from '../bin/lib/outline-store.js';
import { runRevise, type ReviseSwapProposal } from '../bin/lib/revise.js';
import { renderPass1VerdictRow, renderPass3VerdictRow } from '../bin/lib/verify/verdict-rows.js';
import { scriptedCli } from './lib/cli-env.js';

const PLAN = [
  '---', 'section: 1', 'slug: arrays', 'title: Arrays', 'depends_on: []',
  'assigned_sources:', '  - numpy-braced', '  - higgs-mass', '  - ghost2099',
  "verified_against_draft_hash: 'deadbeefcafe'", 'status: failed', '---', '', '## Brief', '',
].join('\n');

const QUOTE = 'a decisive and lasting break with every earlier array library';
const QUOTING = `One report calls the approach "${QUOTE}" [@ghost2099, p. 3].`;
const PLAIN = 'Broadcasting removes most explicit loops [@ghost2099, p. 9].';

function seed(draft: string, rows: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-revise-quotation-'));
  const dir = join(root, '.paper', 'sections', '01-arrays');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'DRAFT.md'), draft);
  writeFileSync(join(dir, 'PLAN.md'), PLAN);
  writeFileSync(join(dir, 'VERIFICATION.md'), ['# VERIFICATION (Section 1, arrays)', '', 'Status: failed', '', ...rows, ''].join('\n'));
  return root;
}

const draftOf = (root: string): string => readFileSync(join(root, '.paper', 'sections', '01-arrays', 'DRAFT.md'), 'utf8');

function proposal(action: 'swap' | 'remove', flagged: string, replacement: string | null): string {
  return JSON.stringify({
    action, flagged_citekey: flagged, replacement_citekey: replacement, rationale: 'repair',
    patch: { before_excerpt: `[@${flagged}]`, after_excerpt: replacement === null ? '' : `[@${replacement}]` },
  });
}

interface Revised { res: Awaited<ReturnType<typeof runRevise>>; shown: ReviseSwapProposal[]; asked: number }

async function revise(root: string, raw: string, opts: { yolo?: boolean } = {}): Promise<Revised> {
  const shown: ReviseSwapProposal[] = [];
  let asked = 0;
  const res = await runRevise({
    paperRoot: root, n: 1, slug: 'arrays', yolo: opts.yolo ?? false,
    proposeSwap: () => { asked += 1; return Promise.resolve(raw); },
    ...(opts.yolo ? {} : { approve: (p: ReviseSwapProposal) => { shown.push(p); return Promise.resolve(true); } }),
  });
  return { res, shown, asked };
}

/** The quotations in `md`, each with the keys it is attributed to. */
const attributions = (md: string): Array<{ text: string; keys: string[] }> =>
  findQuotes(md, findCitations(md)).map((q) => ({ text: q.text, keys: q.citation?.items.map((i) => i.key) ?? [] }));

// The quotation's own Pass 3 row, for each way the flagged key can fail Pass 1:
// no readable text (the usual row for a work that does not exist), found word
// for word (a retracted work's text can still be read), or no row at all.
const PASS1 = ['FABRICATED', 'MIS-CITED', 'RETRACTED'] as const;
const PASS3: Array<[string, string[]]> = [
  ['PDF_UNAVAILABLE', [renderPass3VerdictRow('ghost2099', QUOTE, 'PDF_UNAVAILABLE', 0, 'no open-access text for this work')]],
  ['TEXT_UNAVAILABLE', [renderPass3VerdictRow('ghost2099', QUOTE, 'TEXT_UNAVAILABLE', 0, 'the PDF holds no text')]],
  ['OK', [renderPass3VerdictRow('ghost2099', QUOTE, 'OK', 1, 'quote found word for word')]],
  ['no Pass 3 row', []],
];

for (const pass1 of PASS1) {
  for (const [pass3, quoteRows] of PASS3) {
    const rows = [renderPass1VerdictRow('ghost2099', pass1, 0, 0, 'the work failed Pass 1'), ...quoteRows];
    for (const yolo of [false, true]) {
      test(`a ${pass1} key's quotation (${pass3}) is never swapped to another work${yolo ? ' under --yolo' : ''}`, async () => {
        const draft = `${QUOTING}\n${PLAIN}\n`;
        const root = seed(draft, rows);
        const { res, shown } = await revise(root, proposal('swap', 'ghost2099', 'higgs-mass'), { yolo });
        assert.equal(res.accepted, false, res.message);
        assert.equal(shown.length, 0, 'nothing is put to the person');
        assert.equal(draftOf(root), draft, 'DRAFT.md is unchanged');
        assert.match(res.rejectedReason ?? '', /quot/i, res.rejectedReason);
        assert.match(res.rejectedReason ?? '', /remove/, res.rejectedReason);
        assert.doesNotMatch(res.rejectedReason ?? '', /not in ghost2099|misquotation/, 'Pass 3 did not say the words are missing, so the reason does not either');
      });
    }
  }
}

test('a remove is still offered for it, and takes the quotation out with the key', async () => {
  const root = seed(`${QUOTING}\n${PLAIN}\n`, [
    renderPass1VerdictRow('ghost2099', 'FABRICATED', 0, 0, 'DOI did not resolve'),
    renderPass3VerdictRow('ghost2099', QUOTE, 'PDF_UNAVAILABLE', 0, 'no open-access text for this work'),
  ]);
  const { res } = await revise(root, proposal('remove', 'ghost2099', null));
  assert.equal(res.accepted, true, res.message);
  assert.equal(draftOf(root), 'Broadcasting removes most explicit loops.\n');
});

test('a block quotation the flagged citation introduces is not swapped either', async () => {
  for (const intro of ['As @ghost2099 [p. 3] wrote:', 'One report puts it this way [@ghost2099, p. 3]:']) {
    const draft = `${intro}\n\n> ${QUOTE}, as every reviewer agreed at the time.\n\n${PLAIN}\n`;
    const root = seed(draft, [renderPass1VerdictRow('ghost2099', 'FABRICATED', 0, 0, 'DOI did not resolve')]);
    for (const yolo of [false, true]) {
      const { res, shown } = await revise(root, proposal('swap', 'ghost2099', 'higgs-mass'), { yolo });
      assert.equal(res.accepted, false, `${intro}: ${res.message}`);
      assert.equal(shown.length, 0);
      assert.equal(draftOf(root), draft);
      assert.match(res.rejectedReason ?? '', /quot/i);
    }
  }
});

test('a quotation that cites the flagged key beside another work is not handed to a third', async () => {
  const draft = `One report calls the approach "${QUOTE}" [@numpy-braced; @ghost2099, p. 3].\n`;
  const root = seed(draft, [
    renderPass1VerdictRow('numpy-braced', 'OK', 1, 1, 'matched'),
    renderPass1VerdictRow('ghost2099', 'FABRICATED', 0, 0, 'DOI did not resolve'),
  ]);
  const { res, shown } = await revise(root, proposal('swap', 'ghost2099', 'higgs-mass'));
  assert.equal(res.accepted, false, res.message);
  assert.equal(shown.length, 0);
  assert.equal(draftOf(root), draft);
});

test('a sentence that quotes nothing is still swapped, and the key\'s quotation in a later sentence stays where it is', async () => {
  const draft = `${PLAIN}\n${QUOTING}\n`;
  const root = seed(draft, [renderPass1VerdictRow('ghost2099', 'FABRICATED', 0, 0, 'DOI did not resolve')]);
  const { res, shown } = await revise(root, proposal('swap', 'ghost2099', 'higgs-mass'));
  assert.equal(res.accepted, true, res.message);
  assert.equal(shown.length, 1);
  assert.equal(draftOf(root), `Broadcasting removes most explicit loops [@higgs-mass, p. 9].\n${QUOTING}\n`);
  assert.deepEqual(attributions(draftOf(root)), [{ text: QUOTE, keys: ['ghost2099'] }], 'the quotation is still attributed to the flagged key alone');

  // The next verify flags the key again, and now the sentence shown is the one that quotes it.
  const again = await revise(root, proposal('swap', 'ghost2099', 'higgs-mass'));
  assert.equal(again.res.accepted, false, again.res.message);
  assert.deepEqual(attributions(draftOf(root)), [{ text: QUOTE, keys: ['ghost2099'] }]);
});

test('under --yolo every attempt at the swap is refused, and the section is left for a person', async () => {
  const draft = `${QUOTING}\n`;
  const root = seed(draft, [renderPass1VerdictRow('ghost2099', 'FABRICATED', 0, 0, 'DOI did not resolve')]);
  const { res, asked } = await revise(root, proposal('swap', 'ghost2099', 'higgs-mass'), { yolo: true });
  assert.equal(res.accepted, false, res.message);
  assert.equal(res.retryExhausted, true);
  assert.equal(asked, 3, 'the retry cap is the misquotation path\'s');
  assert.equal(draftOf(root), draft);
});

// The same through the real CLI: a section the CLI planned, drafted and
// verified on the recorded registry answers, with a scripted model that
// answers revise with a swap.
const GENERATOR = fileURLToPath(new URL('./lib/swap-generator.ts', import.meta.url));

function corpusEntry(key: string): string {
  const corpus = readFileSync(new URL('./fixtures/pass1-known-good.bib', import.meta.url), 'utf8');
  const at = corpus.indexOf(`{${key},`);
  assert.ok(at > 0, key);
  return corpus.slice(corpus.lastIndexOf('@', at), corpus.indexOf('\n}\n', at) + 3);
}

const FABRICATED =
  '@article{smith2024attention,\n  title = {Attention Mechanisms in Modern Transformer Architectures},\n  author = {Smith, A. B.},\n' +
  '  year = {2024},\n  doi = {10.99999/fake.001}\n}\n';
const CLI_QUOTE = 'the single most consequential architectural idea of the decade';

test('pensmith plan --revise --yolo: a swap never puts a fabricated work\'s quotation under a real work, and the section stays blocked', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-revise-quotation-cli-'));
  await writeOutline(root, numberOutline({
    title: 'One Section',
    thesis: 'A quotation stays with the work it was quoted from.',
    sections: [{
      slug: 'arrays', title: 'Array Computing', purpose: 'Section 1.', depends_on: [], word_target: 300,
      assigned_sources: ['numpy-braced', 'smith2024attention'], counterargument: false,
    }],
  }));
  await updateLibrary(root, (lib, at) => importBibliography(lib, `${corpusEntry('numpy-braced')}\n${FABRICATED}`, at, 'refs.bib'));
  const cli = (answer: string) => {
    const run = scriptedCli(GENERATOR, { PENSMITH_TEST_REVISE: answer });
    return (...args: string[]) => {
      const r = run(root, args);
      return { status: r.status, out: r.stdout + r.stderr };
    };
  };
  const swap = cli('swap:numpy-braced');
  for (const args of [['plan', '1', '--yolo'], ['write', '1']]) {
    const r = swap(...args);
    assert.equal(r.status, 0, `${args.join(' ')}\n${r.out}`);
  }
  const draftPath = join(root, '.paper', 'sections', '01-arrays', 'DRAFT.md');
  const quoting = `${readFileSync(draftPath, 'utf8').trimEnd()} One survey calls skip connections "${CLI_QUOTE}" [@smith2024attention, p. 3].\n`;
  writeFileSync(draftPath, quoting);

  const verify = swap('verify', '1');
  assert.equal(verify.status, 2, verify.out);
  const verification = readFileSync(join(root, '.paper', 'sections', '01-arrays', 'VERIFICATION.md'), 'utf8');
  assert.match(verification, /smith2024attention: \*\*FABRICATED\*\*/, verification);
  assert.doesNotMatch(verification, /NOT_FOUND/, 'the quotation of a fabricated work is not a Pass 3 NOT_FOUND row');

  const revised = swap('plan', '1', '--revise', '--yolo');
  assert.equal(revised.status, 2, `the swap is refused\n${revised.out}`);
  assert.doesNotMatch(revised.out, /Applied swap/, revised.out);
  assert.equal(readFileSync(draftPath, 'utf8'), quoting, 'DRAFT.md is unchanged');
  assert.deepEqual(attributions(readFileSync(draftPath, 'utf8')), [{ text: CLI_QUOTE, keys: ['smith2024attention'] }]);

  // Still blocked: the section does not verify and the paper does not compile.
  assert.equal(swap('verify', '1').status, 2);
  const compiled = swap('compile');
  assert.equal(compiled.status, 2, compiled.out);
  assert.ok(!existsSync(join(root, '.paper', 'DRAFT.md')), 'nothing is compiled');

  // A remove is the repair: the quotation goes with the key, and the section verifies.
  const removed = cli('remove')('plan', '1', '--revise', '--yolo');
  assert.equal(removed.status, 0, removed.out);
  const after = readFileSync(draftPath, 'utf8');
  assert.ok(!after.includes(CLI_QUOTE), after);
  assert.doesNotMatch(after, /smith2024attention/);
  assert.equal(swap('verify', '1').status, 0);
});

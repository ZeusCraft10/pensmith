// tests/revise-swap-scope.test.ts — a revise changes only what the person was shown.
//
// A swap renamed every citation of the flagged key while the model saw one
// sentence and the approval gate showed the model's own one-line excerpt.
// Claims Pass 1 had confirmed were re-cited to a work nobody judged them
// against, and a quotation Pass 3 had shown is not in its source was
// re-attributed to a work with no open-access text, where it reads
// "could not be checked" instead of NOT_FOUND, and was exported.
//
// Now a misquotation can only be removed, a swap renames the citations in the
// sentence the model was shown and nothing else, and the gate shows the real
// before and after of every passage the change touches, built from the draft.
// (A sentence that quotes the flagged key is not swapped at all, whatever
// Pass 3 said of the quotation: tests/revise-swap-quotation.test.ts.)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateNote, runRevise, type ReviseGateContext, type ReviseSwapProposal } from '../bin/lib/revise.js';
import { renderPass1VerdictRow, renderPass3VerdictRow } from '../bin/lib/verify/verdict-rows.js';

const PLAN = [
  '---', 'section: 1', 'slug: arrays', 'title: Arrays', 'depends_on: []',
  'assigned_sources:', '  - numpy-braced', '  - higgs-mass', '  - ghost2099',
  "verified_against_draft_hash: 'deadbeefcafe'", 'status: failed', '---', '', '## Brief', '',
].join('\n');

const QUOTE = 'a single, unified array model';

const DRAFT = [
  `NumPy offers what its authors call "${QUOTE}" [@numpy-braced, p. 4].`,
  'Broadcasting removes most explicit loops [@numpy-braced, p. 9].',
  '',
  'Its memory layout follows the C convention by default [@numpy-braced, p. 12].',
  '',
].join('\n');

// The same three claims by a work that failed Pass 1, none of them a quotation.
const CLAIM = 'NumPy offers a single, unified array model';
const FAILED_DRAFT = DRAFT.replace(`NumPy offers what its authors call "${QUOTE}"`, CLAIM).replaceAll('numpy-braced', 'ghost2099');

function seed(draft: string, rows: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-revise-scope-'));
  const dir = join(root, '.paper', 'sections', '01-arrays');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'DRAFT.md'), draft);
  writeFileSync(join(dir, 'PLAN.md'), PLAN);
  writeFileSync(join(dir, 'VERIFICATION.md'), ['# VERIFICATION (Section 1, arrays)', '', 'Status: failed', '', ...rows, ''].join('\n'));
  return root;
}

const draftOf = (root: string): string => readFileSync(join(root, '.paper', 'sections', '01-arrays', 'DRAFT.md'), 'utf8');

function proposal(action: 'swap' | 'remove', flagged: string, replacement: string | null): string {
  // The excerpt is the model's own and need not match the draft.
  return JSON.stringify({
    action, flagged_citekey: flagged, replacement_citekey: replacement, rationale: 'repair',
    patch: { before_excerpt: 'is "a single…" [@x]', after_excerpt: 'is "a single…" [@y]' },
  });
}

async function revise(root: string, raw: string, opts: { yolo?: boolean } = {}): Promise<{
  res: Awaited<ReturnType<typeof runRevise>>; shown: Array<{ p: ReviseSwapProposal; context: ReviseGateContext }>;
}> {
  const shown: Array<{ p: ReviseSwapProposal; context: ReviseGateContext }> = [];
  const res = await runRevise({
    paperRoot: root, n: 1, slug: 'arrays', yolo: opts.yolo ?? false,
    proposeSwap: () => Promise.resolve(raw),
    ...(opts.yolo ? {} : { approve: (p: ReviseSwapProposal, context: ReviseGateContext) => { shown.push({ p, context }); return Promise.resolve(true); } }),
  });
  return { res, shown };
}

const MISQUOTE_ROWS = [
  renderPass1VerdictRow('numpy-braced', 'OK', 1, 1, 'matched'),
  renderPass3VerdictRow('numpy-braced', QUOTE, 'NOT_FOUND', 0.4, 'not in the source text'),
];

test('a misquotation is never swapped to another work: the swap is refused and DRAFT.md is unchanged', async () => {
  const root = seed(DRAFT, MISQUOTE_ROWS);
  const { res, shown } = await revise(root, proposal('swap', 'numpy-braced', 'higgs-mass'));
  assert.equal(res.accepted, false, res.message);
  assert.equal(shown.length, 0, 'nothing is put to the person');
  assert.match(res.rejectedReason ?? '', /misquot|quotation/i);
  assert.match(res.rejectedReason ?? '', /remove/);
  assert.equal(draftOf(root), DRAFT);
});

test('under --yolo a misquotation swap is never applied either', async () => {
  const root = seed(DRAFT, MISQUOTE_ROWS);
  const { res } = await revise(root, proposal('swap', 'numpy-braced', 'higgs-mass'), { yolo: true });
  assert.equal(res.accepted, false, res.message);
  assert.equal(draftOf(root), DRAFT);
  assert.doesNotMatch(draftOf(root), /higgs-mass/);
});

// Pass 3 checks every quotation whatever Pass 1 said, and VERIFICATION.md lists
// the Pass-1 rows first: a quoted work that is also RETRACTED or MIS-CITED has
// its Pass-1 row first, and the misquotation must still never be swapped.
for (const pass1 of ['RETRACTED', 'MIS-CITED'] as const) {
  const rows = [
    renderPass1VerdictRow('numpy-braced', pass1, 1, 1, 'the work failed Pass 1'),
    renderPass3VerdictRow('numpy-braced', QUOTE, 'NOT_FOUND', 0.4, 'not in the source text'),
  ];
  for (const yolo of [false, true]) {
    test(`a misquoted work that is also ${pass1} is never swapped${yolo ? ' under --yolo' : ''}: DRAFT.md is unchanged`, async () => {
      const root = seed(DRAFT, rows);
      const { res, shown } = await revise(root, proposal('swap', 'numpy-braced', 'higgs-mass'), { yolo });
      assert.equal(res.accepted, false, res.message);
      assert.equal(shown.length, 0, 'nothing is put to the person');
      assert.equal(draftOf(root), DRAFT);
      assert.doesNotMatch(draftOf(root), /higgs-mass/);
    });
  }
  test(`a remove for a misquoted work that is also ${pass1} takes the misquotation out first`, async () => {
    const root = seed(DRAFT, rows);
    const { res } = await revise(root, proposal('remove', 'numpy-braced', null));
    assert.equal(res.accepted, true, res.message);
    const after = draftOf(root);
    assert.ok(!after.includes(QUOTE), after);
    assert.match(after, /explicit loops \[@numpy-braced, p\. 9\]/, `the work's other claims are left for the ${pass1} repair`);
  });
}

test('a swap of a failed key renames only the citations in the sentence the model was shown', async () => {
  const root = seed(FAILED_DRAFT, [renderPass1VerdictRow('ghost2099', 'FABRICATED', 0, 0, 'DOI did not resolve')]);
  const { res, shown } = await revise(root, proposal('swap', 'ghost2099', 'higgs-mass'));
  assert.equal(res.accepted, true, res.message);
  const after = draftOf(root);
  assert.match(after, /a single, unified array model \[@higgs-mass, p\. 4\]\./, 'the shown sentence is swapped, its locator kept');
  assert.match(after, /explicit loops \[@ghost2099, p\. 9\]/, 'a claim the model never saw keeps its citation');
  assert.match(after, /by default \[@ghost2099, p\. 12\]/, 'so does one in another paragraph');
  assert.match(res.message, /2 other citation/, 'the person is told the others are left for verify and revise');

  // The gate showed the real sentence, before and after, not the model's excerpt.
  const note = gateNote(shown[0]!.p, shown[0]!.context);
  assert.ok(note.includes(`- ${CLAIM} [@ghost2099, p. 4].`), note);
  assert.ok(note.includes(`+ ${CLAIM} [@higgs-mass, p. 4].`), note);
  assert.doesNotMatch(note, /\[@x\]|\[@y\]/, 'the model\'s own excerpt is not what the gate shows');
});

test('a swap to an assigned work this record itself fails is refused, so revise never swaps back and forth', async () => {
  const draft = FAILED_DRAFT;
  const root = seed(draft, [
    renderPass1VerdictRow('ghost2099', 'FABRICATED', 0, 0, 'DOI did not resolve'),
    renderPass1VerdictRow('higgs-mass', 'RETRACTED', 1, 1, 'the work was retracted'),
  ]);
  const sourcesSeen: string[] = [];
  for (const yolo of [false, true]) {
    const res = await runRevise({
      paperRoot: root, n: 1, slug: 'arrays', yolo,
      proposeSwap: (v) => { sourcesSeen.push(v.available_sources); return Promise.resolve(proposal('swap', 'ghost2099', 'higgs-mass')); },
      approve: () => Promise.resolve(true),
    });
    assert.equal(res.accepted, false, res.message);
    assert.match(res.rejectedReason ?? '', /higgs-mass/);
    assert.match(res.rejectedReason ?? '', /RETRACTED/);
    assert.equal(draftOf(root), draft);
  }
  // The model is told which assigned works failed here, so it does not propose them.
  assert.match(sourcesSeen[0]!, /higgs-mass \(RETRACTED\)/, sourcesSeen[0]);
});

test('a remove of a failed key shows every citation it takes out', async () => {
  const draft = 'Broadcasting removes loops [@ghost2099, p. 9].\n\nThe layout is C order [@higgs-mass; @ghost2099].\n';
  const root = seed(draft, [renderPass1VerdictRow('ghost2099', 'FABRICATED', 0, 0, 'DOI did not resolve')]);
  const { res, shown } = await revise(root, proposal('remove', 'ghost2099', null));
  assert.equal(res.accepted, true, res.message);
  assert.equal(draftOf(root), 'Broadcasting removes loops.\n\nThe layout is C order [@higgs-mass].\n');
  const note = gateNote(shown[0]!.p, shown[0]!.context);
  assert.ok(note.includes('- Broadcasting removes loops [@ghost2099, p. 9].\n+ Broadcasting removes loops.'), note);
  assert.ok(note.includes('- The layout is C order [@higgs-mass; @ghost2099].\n+ The layout is C order [@higgs-mass].'), note);
});

test('without a terminal the kept change shows the real passage, and approving it applies exactly that', async () => {
  const draft = FAILED_DRAFT;
  const root = seed(draft, [renderPass1VerdictRow('ghost2099', 'FABRICATED', 0, 0, 'DOI did not resolve')]);
  const res = await runRevise({
    paperRoot: root, n: 1, slug: 'arrays', yolo: false,
    proposeSwap: () => Promise.resolve(proposal('swap', 'ghost2099', 'higgs-mass')),
  });
  assert.ok(res.pending, res.message);
  assert.ok(res.pendingChange?.includes('[@higgs-mass, p. 4].'), res.pendingChange);
  assert.doesNotMatch(res.pendingChange ?? '', /\[@x\]/);
  assert.equal(draftOf(root), draft, 'nothing is applied before the answer');
});

test('the verifier reason the model is shown never names the tool (the export refuses a draft that does)', async () => {
  const root = seed(DRAFT.replaceAll('numpy-braced', 'ghost2099'), [
    renderPass1VerdictRow('ghost2099', 'RETRACTED', 1, 1,
      'the work was retracted — if the paper must cite it, run `pensmith ack 1 ghost2099 --reason "<why>"`; or cite it from CITATIONS.bib (add it with `pensmith add` if it is missing), which pensmith could not confirm'),
  ]);
  const seen: string[] = [];
  await runRevise({
    paperRoot: root, n: 1, slug: 'arrays', yolo: false,
    proposeSwap: (v) => { seen.push(v.verifier_reason); return Promise.resolve(proposal('remove', 'ghost2099', null)); },
    approve: () => Promise.resolve(false),
  });
  assert.equal(seen.length, 1);
  assert.match(seen[0]!, /RETRACTED/);
  assert.match(seen[0]!, /retracted/, 'the reason itself is kept');
  assert.doesNotMatch(seen[0]!, /pensmith/i, seen[0]);
});

// The words the person reads about the citations a swap leaves alone, at the
// gate and once it is applied, and the context an approver is handed.
const GATE_LEFT = '2 other citation(s) of [@ghost2099] are left as they are: verify flags them again, and each gets a proposal of its own.';
const APPLIED_LEFT = '2 other citation(s) of [@ghost2099] make other claims and are unchanged: verify flags them again, and revise proposes a repair for each.';

test('a swap that leaves other citations of the key says so in its own words at the gate, in the kept change and once applied', async () => {
  const draft = FAILED_DRAFT;
  const rows = [renderPass1VerdictRow('ghost2099', 'FABRICATED', 0, 0, 'DOI did not resolve')];
  const root = seed(draft, rows);
  const { res, shown } = await revise(root, proposal('swap', 'ghost2099', 'higgs-mass'));
  assert.equal(res.accepted, true, res.message);
  assert.ok(gateNote(shown[0]!.p, shown[0]!.context).includes(`\n\n${GATE_LEFT}`), gateNote(shown[0]!.p, shown[0]!.context));
  assert.ok(res.message.includes(` ${APPLIED_LEFT} Verification hash reset`), res.message);

  // Without a terminal the kept change, and its record in .paper/gates/, read the same as the gate.
  const kept = seed(draft, rows);
  const pending = await runRevise({
    paperRoot: kept, n: 1, slug: 'arrays', yolo: false,
    proposeSwap: () => Promise.resolve(proposal('swap', 'ghost2099', 'higgs-mass')),
  });
  assert.ok(pending.pending, pending.message);
  assert.ok(pending.pendingChange?.includes(GATE_LEFT), pending.pendingChange);
  const gates = join(kept, '.paper', 'gates');
  const record = readFileSync(join(gates, readdirSync(gates)[0]!), 'utf8');
  assert.ok(record.includes(JSON.stringify(GATE_LEFT).slice(1, -1)), record);
});

test('the approver is handed each change as its before and after only, and a count of untouched citations only when there are some', async () => {
  const swapRoot = seed(FAILED_DRAFT, [renderPass1VerdictRow('ghost2099', 'FABRICATED', 0, 0, 'DOI did not resolve')]);
  const swap = await revise(swapRoot, proposal('swap', 'ghost2099', 'higgs-mass'));
  assert.equal(swap.res.accepted, true, swap.res.message);
  assert.deepEqual(swap.shown[0]!.context, {
    changes: [{ before: `${CLAIM} [@ghost2099, p. 4].`, after: `${CLAIM} [@higgs-mass, p. 4].` }],
    unchanged: 2,
  });

  const removeRoot = seed('Broadcasting removes loops [@ghost2099, p. 9].\n', [renderPass1VerdictRow('ghost2099', 'FABRICATED', 0, 0, 'DOI did not resolve')]);
  const remove = await revise(removeRoot, proposal('remove', 'ghost2099', null));
  assert.equal(remove.res.accepted, true, remove.res.message);
  assert.deepEqual(remove.shown[0]!.context, {
    changes: [{ before: 'Broadcasting removes loops [@ghost2099, p. 9].', after: 'Broadcasting removes loops.' }],
  });
});

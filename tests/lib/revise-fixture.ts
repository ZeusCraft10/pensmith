// tests/lib/revise-fixture.ts — a failed section for runRevise to repair
// (revise-swap-scope, revise-swap-quotation), and the hooks for a test that
// sends the real revise prompt to a model it records (revise-swap-context,
// revise-reason-fenced).
//
// Not a test file (the runner collects only *.test.ts).

import { afterEach, beforeEach } from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _setGeneratorForTest } from '../../bin/lib/anthropic.js';
import { runRevise, type ReviseGateContext, type ReviseSwapProposal } from '../../bin/lib/revise.js';

// Section 1, `arrays`: verified and failed, with three assigned works.
const PLAN = [
  '---', 'section: 1', 'slug: arrays', 'title: Arrays', 'depends_on: []',
  'assigned_sources:', '  - numpy-braced', '  - higgs-mass', '  - ghost2099',
  "verified_against_draft_hash: 'deadbeefcafe'", 'status: failed', '---', '', '## Brief', '',
].join('\n');

/** A paper whose section 1 (`01-arrays`) holds `draft` and a failed VERIFICATION.md with the verdict `rows`; its folder. */
export function seed(draft: string, rows: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-revise-arrays-'));
  const dir = join(root, '.paper', 'sections', '01-arrays');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'DRAFT.md'), draft);
  writeFileSync(join(dir, 'PLAN.md'), PLAN);
  writeFileSync(join(dir, 'VERIFICATION.md'), ['# VERIFICATION (Section 1, arrays)', '', 'Status: failed', '', ...rows, ''].join('\n'));
  return root;
}

/** That section's DRAFT.md. */
export const draftOf = (root: string): string => readFileSync(join(root, '.paper', 'sections', '01-arrays', 'DRAFT.md'), 'utf8');

export interface Revised {
  res: Awaited<ReturnType<typeof runRevise>>;
  /** Each change put to the person: the proposal as the gate shows it, and what the approver was handed with it. */
  shown: Array<{ p: ReviseSwapProposal; context: ReviseGateContext }>;
  /** How many proposals the model was asked for. */
  asked: number;
}

/** runRevise on that section with a model that answers `raw` every time, and a person who approves whatever is shown (nobody is asked under `yolo`). */
export async function revise(root: string, raw: string, opts: { yolo?: boolean } = {}): Promise<Revised> {
  const shown: Revised['shown'] = [];
  let asked = 0;
  const res = await runRevise({
    paperRoot: root, n: 1, slug: 'arrays', yolo: opts.yolo ?? false,
    proposeSwap: () => { asked += 1; return Promise.resolve(raw); },
    ...(opts.yolo ? {} : { approve: (p: ReviseSwapProposal, context: ReviseGateContext) => { shown.push({ p, context }); return Promise.resolve(true); } }),
  });
  return { res, shown, asked };
}

const MODEL_ENV = ['PENSMITH_NO_LLM', 'ANTHROPIC_API_KEY'];

/**
 * Register, in the calling test file, hooks for tests that put a model in
 * place with _setGeneratorForTest and run the real proposeSwap: each test
 * runs with the LLM on and a key configured (it is asked for before any model
 * call, and never sent), and afterwards the test generator is taken out and
 * the environment put back.
 */
export function useReviseModel(): void {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of MODEL_ENV) saved[k] = process.env[k];
    delete process.env['PENSMITH_NO_LLM'];
    process.env['ANTHROPIC_API_KEY'] = 'sk-ant-test-not-sent';
  });
  afterEach(() => {
    _setGeneratorForTest(null);
    for (const k of MODEL_ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
}

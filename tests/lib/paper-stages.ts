// tests/lib/paper-stages.ts — a paper at each stage of its journey, built by hand.
//
// The tests of what comes next (`next --json`, `--dry-run`) need a paper at a
// known stage, from an empty folder to an exported draft, and at each place a
// paper can be stopped on the way. These build one as the router's own tests
// do (tests/router-table.test.ts): the files a real run would have left, with
// each section's verdicts written through the production record builder.
//
// JOURNEY lists the stages by name. A test that holds two accounts of the next
// step to each other walks that list, so a stage added here is checked by
// every such test.
//
// Not a test file (the runner collects only *.test.ts).

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computeDraftHash } from '../../bin/lib/draft-hash.js';
import { writeExportRecord } from '../../bin/lib/export-record.js';
import type { NetworkMode } from '../../bin/lib/network-mode.js';
import { recordReviseOutcome } from '../../bin/lib/revise-outcome.js';
import { sha256 } from '../../bin/lib/verify/verification-record.js';
import { writeCompileManifestFixture, writeVerificationFixture, type VerificationSpec } from './verification-fixture.js';

export const SECTIONS = [{ n: 1, slug: 'intro' }, { n: 2, slug: 'body' }];

export interface SectionSpec {
  status: string;
  draft?: string | null;
  record?: Omit<VerificationSpec, 'n' | 'slug' | 'draft'> | null;
}

/** The folder of section `n` of a paper built here. */
export const sectionFolder = (root: string, n: number): string => join(root, '.paper', 'sections', `0${n}-${SECTIONS[n - 1]!.slug}`);

/** A new empty folder for a paper. */
export function emptyFolder(): string {
  return mkdtempSync(join(tmpdir(), 'pensmith-paper-'));
}

/** A researched, outlined paper whose sections are as `specs` say (default: verified with a clean record). */
export function paper(specs: Partial<Record<number, SectionSpec>> = {}): string {
  const root = emptyFolder();
  const pdir = join(root, '.paper');
  mkdirSync(pdir, { recursive: true });
  writeFileSync(join(pdir, 'STATE.json'), JSON.stringify({ $schemaVersion: 2, paperId: 'paper-stages', createdAt: new Date().toISOString(), sections: SECTIONS }));
  writeFileSync(join(pdir, 'RESEARCH.md'), '# Research\n');
  writeFileSync(
    join(pdir, 'OUTLINE.md'),
    '| # | slug | title | depends_on | word target | assigned_sources |\n| --- | --- | --- | --- | --- | --- |\n' +
      SECTIONS.map((s) => `| ${s.n} | ${s.slug} | ${s.slug} | | 300 | a2020 |`).join('\n') + '\n',
  );
  writeFileSync(join(pdir, 'CITATIONS.bib'), '@article{a2020, title={A}, author={Doe, Jane}, year={2020}, doi={10.1000/a}}\n');
  for (const { n, slug } of SECTIONS) {
    const spec: SectionSpec = specs[n] ?? { status: 'verified' };
    const sdir = sectionFolder(root, n);
    mkdirSync(sdir, { recursive: true });
    const draft = spec.draft === undefined ? `Section ${n} rests on prior work [@a2020].\n` : spec.draft;
    if (draft !== null) writeFileSync(join(sdir, 'DRAFT.md'), draft);
    writeFileSync(
      join(sdir, 'PLAN.md'),
      `---\nsection: ${n}\nslug: ${slug}\nstatus: ${spec.status}\nassigned_sources: [a2020]\n` +
        `verified_against_draft_hash: ${draft === null ? 'null' : computeDraftHash(Buffer.from(draft), ['a2020'])}\n---\n`,
    );
    if (spec.record !== null) {
      writeVerificationFixture(sdir, { n, slug, draft: draft ?? '', assignedSources: ['a2020'], ...(spec.record ?? {}) });
    }
  }
  return root;
}

/** Compile `root` as compile would record it: .paper/DRAFT.md from the section drafts, and the manifest. */
export async function compiled(root: string): Promise<string> {
  writeFileSync(join(root, '.paper', 'DRAFT.md'), '# Paper\n\nSection 1 rests on prior work [@a2020].\n\nSection 2 rests on prior work [@a2020].\n');
  await writeCompileManifestFixture(root, SECTIONS);
  return root;
}

/** Record an export of the compiled draft as done does: FINAL.md and EXPORT.json. */
export async function exported(root: string): Promise<string> {
  const draft = readFileSync(join(root, '.paper', 'DRAFT.md'));
  writeFileSync(join(root, '.paper', 'FINAL.md'), draft);
  await writeExportRecord(root, {
    $schemaVersion: 1, exported_at: new Date().toISOString(), draft_sha256: sha256(draft), final_sha256: sha256(draft), format: 'md', humanized: false,
  });
  return root;
}

/** A folder with a started paper and nothing else (`files` are written into .paper/). */
export function started(files: Record<string, string> = {}): string {
  const root = emptyFolder();
  mkdirSync(join(root, '.paper'), { recursive: true });
  writeFileSync(join(root, '.paper', 'STATE.json'), JSON.stringify({ $schemaVersion: 2, paperId: 'paper-stages', createdAt: new Date().toISOString(), sections: [] }));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, '.paper', name), text);
  return root;
}

/** A section draft as PENSMITH_NO_LLM leaves it: flagged placeholder text, which no one wrote. */
export const PLACEHOLDER_DRAFT = '---\nplaceholder: true\n---\n[PENSMITH_NO_LLM placeholder — Write section 1, "intro".]\n';
export const PLACEHOLDER_RECORD = { status: 'failed' as const, checked: false, citations: [], reason: 'DRAFT.md is placeholder text from PENSMITH_NO_LLM, not a draft' };

/**
 * Section 1's record marked as made with the network in `mode`, as verify
 * records the one it ran with. The builder takes it from the process that
 * writes the fixture, which under the test runner answers from recordings.
 */
export function verifiedWith(mode: NetworkMode, root: string): string {
  const file = join(sectionFolder(root, 1), 'VERIFICATION.json');
  writeFileSync(file, `${JSON.stringify({ ...(JSON.parse(readFileSync(file, 'utf8')) as object), network_mode: mode }, null, 2)}\n`);
  return root;
}

/** Text a fixture plants where a file, a model or a registry would have put its own words. */
export const PLANTED = 'zebra-quagga';

export interface Stage {
  name: string;
  /** Builds the paper, and returns its folder. */
  build: () => string | Promise<string>;
  /** Flags the stage is asked about with: how the run it stands for was started. */
  flags?: string[];
  /** Settings of that run. */
  env?: Record<string, string>;
}

const noDraft = (status: string): string => paper({ 1: { status, draft: null, record: null } });
const unresolved = (citation: { reason: string; retryable?: boolean }): string =>
  paper({ 1: { status: 'failed', record: { citations: [{ citekey: 'a2020', verdict: 'UNRESOLVED', ...citation }] } } });

/** A paper at each stage of its journey, in order, and at each kind of place it can be stopped at. */
export const JOURNEY: readonly Stage[] = [
  { name: 'no paper yet', build: emptyFolder },
  { name: 'started, no research yet', build: () => started() },
  { name: 'researched, no outline yet', build: () => started({ 'RESEARCH.md': '# Research\n' }) },
  { name: 'researched, and set to stop after research', build: () => started({ 'RESEARCH.md': '# Research\n', 'config.toml': '[project]\ngoal = "learning"\n' }) },
  { name: 'a section not planned', build: () => noDraft('stub') },
  { name: 'a section planned', build: () => noDraft('planned') },
  { name: 'a section drafted', build: () => paper({ 1: { status: 'written' } }) },
  {
    name: 'a fabricated citation to repair',
    build: () => paper({ 1: { status: 'failed', record: { citations: [{ citekey: 'a2020', verdict: 'FABRICATED', reason: `no record found ${PLANTED}` }] } } }),
  },
  { name: 'a placeholder draft to replace', build: () => paper({ 1: { status: 'failed', draft: PLACEHOLDER_DRAFT, record: PLACEHOLDER_RECORD } }) },
  {
    name: 'a placeholder draft, and no model in this run',
    build: () => paper({ 1: { status: 'failed', draft: PLACEHOLDER_DRAFT, record: PLACEHOLDER_RECORD } }),
    env: { PENSMITH_NO_LLM: '1' },
  },
  // A registry that did not answer is asked again: the next step is verify, with the network on.
  { name: 'a registry did not answer', build: () => verifiedWith('live', unresolved({ retryable: true, reason: `Crossref: HTTP 503 ${PLANTED}` })) },
  {
    name: 'a registry did not answer, and the network is off for this run',
    build: () => verifiedWith('live', unresolved({ retryable: true, reason: `Crossref: HTTP 503 ${PLANTED}` })),
    flags: ['--offline'],
  },
  // Verified with the network off, so no registry was asked: with it on again, verify runs again.
  { name: 'verified with the network off', build: () => verifiedWith('offline', unresolved({ retryable: true, reason: 'registry not queried (offline)' })) },
  { name: 'an entry no registry can confirm', build: () => verifiedWith('live', unresolved({ reason: `the entry has no DOI, arXiv ID, PMID or ISBN ${PLANTED}` })) },
  {
    name: 'a repair that left the draft unchanged',
    build: async () => {
      const root = paper({ 1: { status: 'failed', record: { citations: [{ citekey: 'a2020', verdict: 'RETRACTED' }] } } });
      await recordReviseOutcome(root, 1, 'intro', { citekey: 'a2020', outcome: 'refused', reason: `the model answered: ${PLANTED}` });
      return root;
    },
  },
  { name: 'every section verified, nothing compiled', build: () => paper() },
  { name: 'compiled', build: () => compiled(paper()) },
  {
    name: 'the compiled draft edited by hand',
    build: async () => {
      const root = await compiled(paper());
      writeFileSync(join(root, '.paper', 'DRAFT.md'), `# Paper\n\nAn edit made after compile. ${PLANTED}\n`);
      return root;
    },
  },
  { name: 'exported', build: async () => exported(await compiled(paper())) },
];

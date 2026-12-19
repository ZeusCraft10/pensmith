// tests/lib/planned-paper.ts — a researched, outlined paper with planned
// sections, built by the stores' own writers.
//
// The tests of drafting (tests/write-action.test.ts, tests/tier-trace.test.ts)
// start from a paper whose outline, library and plans are what the engine's
// own writers leave, and whose sections are not yet drafted.
//
// Not a test file (the runner collects only *.test.ts).

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseFrontmatter } from '../../bin/lib/frontmatter.js';
import { importBibliography, updateLibrary } from '../../bin/lib/library.js';
import { lastCheckedOutline } from '../../bin/lib/outline-read.js';
import { numberOutline, writeOutline } from '../../bin/lib/outline-store.js';
import { renderPlan, sectionEntry } from '../../bin/lib/plan-store.js';
import { corpusEntries } from './verify-cli.js';

export interface SectionSpec {
  slug: string;
  title: string;
  /** The sources the outline gives the section. */
  keys: string[];
  /** The sources its plan assigns; the outline's by default. Null: the section is not planned. */
  assigned?: string[] | null;
}

export const ONE = [{ slug: 'arrays', title: 'Array Computing', keys: ['numpy-braced'] }];
export const THREE: SectionSpec[] = [
  { slug: 'arrays', title: 'Array Computing', keys: ['numpy-braced'] },
  { slug: 'encyclopedia', title: 'The DNA Encyclopedia', keys: ['encode-doi'] },
  { slug: 'genomes', title: 'Comparing Genomes', keys: ['salmonella'] },
];

/**
 * A researched, outlined paper in `root`: the outline and the library written
 * by their own stores, each planned section's PLAN.md by the planner's own
 * renderer, and no section drafted.
 */
export async function paperIn(root: string, sections: readonly SectionSpec[], library: readonly string[]): Promise<string> {
  const paper = join(root, '.paper');
  mkdirSync(paper, { recursive: true });
  writeFileSync(join(paper, 'STATE.json'), JSON.stringify({
    $schemaVersion: 2, paperId: 'planned-paper', createdAt: new Date().toISOString(),
    sections: sections.map((s, i) => ({ n: i + 1, slug: s.slug })),
  }));
  writeFileSync(join(paper, 'RESEARCH.md'), '# Research\n');
  await writeOutline(root, numberOutline({
    title: 'Recorded Works',
    thesis: 'Each section draws on its own sources.',
    sections: sections.map((s, i) => ({
      slug: s.slug, title: s.title, purpose: `Section ${i + 1}.`, depends_on: [], word_target: 300, assigned_sources: s.keys, counterargument: false,
    })),
  }));
  await updateLibrary(root, (lib, at) => importBibliography(lib, corpusEntries(library), at, 'refs.bib'));
  for (const [i, s] of sections.entries()) {
    const assigned = s.assigned === undefined ? s.keys : s.assigned;
    if (assigned === null) continue;
    writeFileSync(planOf(root, i + 1, s.slug), renderPlan(sectionEntry(lastCheckedOutline(root), i + 1, s.slug), {
      assigned_sources: assigned,
      claims: [{ claim: 'What the cited work reports.', sources: assigned.slice(0, 1) }],
      brief: `The section sets out what its sources report about ${s.title.toLowerCase()}.`,
      voice: 'plain and exact',
    }));
  }
  return root;
}

export const newPaper = (sections: readonly SectionSpec[] = ONE, library: readonly string[] = ['numpy-braced']): Promise<string> =>
  paperIn(mkdtempSync(join(tmpdir(), 'pensmith-planned-paper-')), sections, library);

export const folderOf = (n: number, slug: string): string => `${String(n).padStart(2, '0')}-${slug}`;
export const sectionDir = (root: string, n: number, slug: string): string => join(root, '.paper', 'sections', folderOf(n, slug));
export const planOf = (root: string, n: number, slug: string): string => join(sectionDir(root, n, slug), 'PLAN.md');
export const statusOf = (root: string, n: number, slug: string): unknown => parseFrontmatter(readFileSync(planOf(root, n, slug), 'utf8')).frontmatter['status'];

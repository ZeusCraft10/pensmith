// tests/lib/wave-paper.ts — a paper for the tests of a wave write.
//
// Not a test file (the runner collects only *.test.ts).

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** A paper whose sections, one per slug, are planned and independent: a wave write drafts them all. */
export function wavePaper(prefix: string, slugs: readonly string[]): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  const paper = path.join(dir, '.paper');
  mkdirSync(paper, { recursive: true });
  writeFileSync(path.join(paper, 'OUTLINE.md'),
    '# Paper\n\n| # | slug | title | depends_on | word target | assigned_sources |\n| --- | --- | --- | --- | --- | --- |\n' +
    slugs.map((slug, i) => `| ${i + 1} | ${slug} | ${slug} | | 300 | |\n`).join(''));
  slugs.forEach((slug, i) => {
    const sec = path.join(paper, 'sections', `0${i + 1}-${slug}`);
    mkdirSync(sec, { recursive: true });
    writeFileSync(path.join(sec, 'PLAN.md'), `---\nsection: ${i + 1}\nslug: ${slug}\ntitle: ${slug}\nstatus: planned\nassigned_sources: []\n---\n# ${slug}\n\nBrief.\n`);
  });
  return dir;
}

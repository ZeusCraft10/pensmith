// tests/lib/pandoc-ast.ts — Pandoc's reading of a Markdown text, as the tests
// compare it with the grammar's. Not a test file (the runner collects only
// *.test.ts).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { PANDOC_READER } from '../../bin/lib/pandoc.js';

/** Pandoc's blocks for `md`, read as the export and the cross-check read it (PANDOC_READER), and what it warned of. */
export function pandocRead(md: string): { blocks: unknown[]; warnings: string } {
  const r = spawnSync('pandoc', [...PANDOC_READER, '-t', 'json'], { input: md, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return { blocks: (JSON.parse(r.stdout) as { blocks: unknown[] }).blocks, warnings: r.stderr };
}

/** Pandoc's AST of `md` (pandocRead). */
export const pandocAst = (md: string): unknown => pandocRead(md).blocks;

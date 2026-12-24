// tests/lib/cost-ledger.ts — read the cost ledger the paid-call tests assert
// against (llm-generator, model-post-once, cost-cap, write-cap-holds).
//
// Not a test file (the runner collects only *.test.ts).

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** The rows of the paper at `root`'s .paper/COSTS.jsonl, in order; none when it does not exist. */
export function costRows(root: string): Array<Record<string, unknown>> {
  const file = path.join(root, '.paper', 'COSTS.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
}

/** What the rows of the paper at `root`'s ledger add up to, read here and not by the code a cost cap reads it with. */
export function costTotal(root: string): number {
  return costRows(root).reduce((n, row) => n + Number(row['costUsd']), 0);
}

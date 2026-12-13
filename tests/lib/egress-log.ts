// tests/lib/egress-log.ts — a paper's EGRESS.log, as the tests read it.
//
// Not a test file (the runner collects only *.test.ts).

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EgressLine } from '../../bin/lib/egress-log.js';

/** The egress log of the paper in `root`. */
export const egressLogOf = (root: string): string => join(root, '.paper', 'EGRESS.log');

/** The text of the log at `file`; empty when there is none. */
export function egressText(file: string): string {
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

/** The lines of the log at `file`, each parsed; none when there is no file. Every line must end with a newline. */
export function egressLines(file: string): EgressLine[] {
  const text = egressText(file);
  if (text === '') return [];
  if (!text.endsWith('\n')) throw new Error(`${file} ends in the middle of a line`);
  return text.slice(0, -1).split('\n').map((line) => JSON.parse(line) as EgressLine);
}

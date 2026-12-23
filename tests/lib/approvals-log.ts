// tests/lib/approvals-log.ts — what a paper's APPROVALS.log holds, read as it stands.
//
// The engine's own reader (bin/lib/approvals.ts, readApprovals) leaves out a
// line that is no JSON or breaks the line schema, which is right for the
// engine and wrong for a test that says which approvals a paper holds: a line
// a regression wrote badly (an unknown gate, a made-up `captured_by`, an extra
// key, text that is no JSON) has to show up in the list, or break the read,
// and not vanish from it.
//
// Not a test file (the runner collects only *.test.ts).

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Every line of `<root>/.paper/APPROVALS.log` as [gate, options, captured_by],
 * unchecked. A line that is no JSON throws, and a missing log does too.
 */
export function approvalTuples(root: string): Array<[unknown, unknown, unknown]> {
  return readFileSync(join(root, '.paper', 'APPROVALS.log'), 'utf8').trim().split('\n').map((line) => {
    const l = JSON.parse(line) as Record<string, unknown>;
    return [l['gate'], l['options'], l['captured_by']];
  });
}

/** The lines of `<root>/.paper/APPROVALS.log` as objects, none when the paper has no log. */
export function approvalLines(root: string): Array<Record<string, unknown>> {
  const file = join(root, '.paper', 'APPROVALS.log');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter((l) => l !== '').map((l) => JSON.parse(l) as Record<string, unknown>);
}

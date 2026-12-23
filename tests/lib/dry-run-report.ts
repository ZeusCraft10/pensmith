// tests/lib/dry-run-report.ts — reading a dry run's report.
//
// Not a test file (the runner collects only *.test.ts).

/** The text of the line `label` ("Reads", "Writes", "Model", "Network", "Asks") of a dry-run report; null when it has none. */
export const reportLine = (stdout: string, label: string): string | null => new RegExp(`^ {2}${label}: +(.*)$`, 'm').exec(stdout)?.[1] ?? null;

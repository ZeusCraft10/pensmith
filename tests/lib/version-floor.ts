// tests/lib/version-floor.ts — compare a version with the oldest one a check
// allows. Not a test file (the runner collects only *.test.ts).

/** Whether the version `v` (major, minor, patch) is `floor` or newer. */
export function atLeast(v: readonly number[], floor: readonly number[]): boolean {
  const differs = v.findIndex((part, i) => part !== floor[i]);
  return differs === -1 || v[differs]! > floor[differs]!;
}

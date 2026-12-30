/**
 * The CPU time of this process that `fn` uses, in milliseconds. A test of how
 * a reading grows with its input times it with this: a busy machine makes a
 * read wait, and waiting is not counted.
 */
export function cpuMs(fn: () => unknown): number {
  const start = process.cpuUsage();
  fn();
  const used = process.cpuUsage(start);
  return (used.user + used.system) / 1000;
}

/** cpuMs for a step that answers later. */
export async function cpuMsAsync(fn: () => Promise<unknown>): Promise<number> {
  const start = process.cpuUsage();
  await fn();
  const used = process.cpuUsage(start);
  return (used.user + used.system) / 1000;
}

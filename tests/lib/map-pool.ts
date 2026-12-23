// tests/lib/map-pool.ts — an async function run over many items, a few at a
// time. Each item may start a process (a Pandoc read), so they never all
// start at once.
//
// Not a test file (the runner collects only *.test.ts).

/** Runs `fn` on each of `items`, at most `width` of them at a time; resolves when every run has. */
export async function mapPool<T>(items: readonly T[], width: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: width }, async () => {
    while (next < items.length) await fn(items[next++]!);
  }));
}

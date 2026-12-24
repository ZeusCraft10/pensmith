// tests/lib/gated-generator.ts — a generator whose calls wait for the test to
// let them go, for the tests of the cost cap that count how many calls run at
// once (tests/cost-cap.test.ts, tests/write-cap-holds.test.ts).
//
// Not a test file (the runner collects only *.test.ts).

import type { GenerateRequest, Generator, UsageRow } from '../../bin/lib/generator.js';

/** What a gated generator's calls did: how many reached it, and how many were in it at once. */
export interface InFlight {
  started: number;
  inFlight: number;
  mostInFlight: number;
}

/**
 * A generator that holds every call until `open()` is called, counting how
 * many were started and how many were in flight at once. Each call answers
 * `text(request)` and reports `usage(model)`.
 */
export function gatedGenerator(
  usage: (model: string) => UsageRow,
  text: (req: GenerateRequest) => string = () => 'An answer.',
): { generator: Generator; open: () => void; count: InFlight } {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  const count: InFlight = { started: 0, inFlight: 0, mostInFlight: 0 };
  const generator: Generator = {
    async generate(req) {
      count.started += 1;
      count.inFlight += 1;
      count.mostInFlight = Math.max(count.mostInFlight, count.inFlight);
      try {
        await gate;
      } finally {
        count.inFlight -= 1;
      }
      return { text: text(req), model: req.model, stop: 'complete', stopReason: 'end_turn', usage: [usage(req.model)] };
    },
  };
  return { generator, open, count };
}

/**
 * Wait until `n` calls have reached the provider, then a while longer: the
 * checks that come before a call is sent take turns and each reads the ledger,
 * so a call that is let through wrongly can be a few tens of milliseconds
 * behind the one before it.
 */
export async function untilStarted(count: Pick<InFlight, 'started'>, n: number): Promise<void> {
  const giveUpAt = Date.now() + 30_000;
  while (count.started < n && Date.now() < giveUpAt) await new Promise((r) => setTimeout(r, 2));
  await new Promise((r) => setTimeout(r, 250));
}

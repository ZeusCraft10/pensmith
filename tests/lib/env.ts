// tests/lib/env.ts — this process's environment, changed for one piece of a test.
//
// Not a test file (the runner collects only *.test.ts).

/**
 * Run `fn` with `vars` set (undefined unsets), then put the old values back,
 * also when `fn` throws. Calls nest: each puts back what it changed.
 */
export async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved = Object.keys(vars).map((k) => [k, process.env[k]] as const);
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

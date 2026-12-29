// tests/lib/registry-sim-preload.ts — loaded into a spawned CLI with
// `node --import`: live network mode, answered by the simulated registries
// (tests/lib/registry-sim.ts) and nothing else.
//
//   PENSMITH_SIM_LOG      a file that gets one line for each request
//   PENSMITH_SIM_LATENCY  how long each answer takes, in milliseconds
//   PENSMITH_SIM_LIMITED  `<host>=<seconds>`: that host answers 429 with that Retry-After
//
// Not a test file (the runner collects only *.test.ts).

import dnsPromises from 'node:dns/promises';
import { syncBuiltinESMExports } from 'node:module';
import { setGlobalDispatcher } from 'undici';
import { registrySim } from './registry-sim.js';

delete process.env['PENSMITH_TEST_CASSETTES'];
// The guard for links looks a host up before the request; no real lookup is made.
dnsPromises.lookup = (async (_host: string, o?: { all?: boolean }) => {
  const answer = { address: '93.184.215.14', family: 4 };
  return o?.all ? [answer] : answer;
}) as unknown as typeof dnsPromises.lookup;
syncBuiltinESMExports();
// The transport must be loaded first: a dispatcher installed after it is the one it uses.
await import('../../bin/lib/http.js');
const [host, seconds] = (process.env['PENSMITH_SIM_LIMITED'] ?? '').split('=');
setGlobalDispatcher(registrySim({
  latencyMs: Number(process.env['PENSMITH_SIM_LATENCY'] ?? 0),
  ...(process.env['PENSMITH_SIM_LOG'] ? { log: process.env['PENSMITH_SIM_LOG'] } : {}),
  ...(host && seconds ? { limited: { host, retryAfterS: Number(seconds) } } : {}),
}));

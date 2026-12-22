// tests/lib/body-destroy-probe.ts — one request to a local socket server, then
// a wait, run in a child process by tests/http-declared-length.test.ts.
//
// A response body that is destroyed unread fails with an 'error' event on the
// next tick. If nobody listens, Node ends the process, and only a real socket
// shows it: undici's MockAgent never emits it. The probe puts a listener on the
// process, so the child outlives the failure and says what it saw; the test
// reads that report.
//
// Not a test file (the runner collects only *.test.ts).
//
// usage: node --import tsx tests/lib/body-destroy-probe.ts <scenario>

import * as net from 'node:net';
import { chokepointFetch, fetch as httpFetch } from '../../bin/lib/http.js';

const SCENARIOS = ['fetch-declared-length', 'chokepoint-declared-length', 'chokepoint-head'] as const;
type Scenario = (typeof SCENARIOS)[number];

/** The bytes a response declares and sends, and the most a caller will read. */
const DECLARED = 5000;
const LIMIT = 100;
/** How long the probe waits after the request for a late failure. */
const SETTLE_MS = 400;

const scenario = process.argv[2] as Scenario;
if (!SCENARIOS.includes(scenario)) throw new Error(`unknown scenario: ${String(scenario)}`);

const late: string[] = [];
process.on('uncaughtException', (e) => { late.push(`uncaughtException ${(e as Error).name}`); });
process.on('unhandledRejection', (e) => { late.push(`unhandledRejection ${(e as Error).name}`); });

const head = `HTTP/1.1 200 OK\r\nContent-Type: application/pdf\r\nContent-Length: ${DECLARED}\r\nConnection: close\r\n\r\n`;
const server = net.createServer((sock) => {
  sock.on('error', () => { /* the client hangs up on a body it refuses */ });
  sock.once('data', (req) => {
    // A HEAD answer declares the length of a body it does not carry.
    sock.end(req.toString('latin1').startsWith('HEAD ') ? head : head + 'y'.repeat(DECLARED));
  });
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/paper.pdf`;

let outcome: string;
try {
  if (scenario === 'fetch-declared-length') {
    await httpFetch(url, { source: 'generic', untrusted: false, noCache: true, noRetry: true, maxBodyBytes: LIMIT });
    outcome = 'returned';
  } else {
    const get = chokepointFetch({ source: 'generic', timeoutMs: 5_000, maxBodyBytes: LIMIT, untrusted: false });
    const res = await get(url, { method: scenario === 'chokepoint-head' ? 'HEAD' : 'GET' });
    outcome = scenario === 'chokepoint-head' ? `status ${res.status}, body ${String(res.body)}` : 'returned';
  }
} catch (e) {
  outcome = (e as Error).name;
}
await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
server.close();
process.stdout.write(JSON.stringify({ scenario, outcome, late }) + '\n');
process.exit(0);

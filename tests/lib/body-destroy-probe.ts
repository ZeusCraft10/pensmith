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

const SCENARIOS = [
  'fetch-declared-length',
  'chokepoint-declared-length',
  'chokepoint-head',
  'chokepoint-205-silent',
  'chokepoint-205-drip',
] as const;
type Scenario = (typeof SCENARIOS)[number];

/** The bytes a response declares and sends, and the most a caller will read. */
const DECLARED = 5000;
const LIMIT = 100;
/** How long the probe waits after the request for a late failure. */
const SETTLE_MS = 100;
/** The body a 205 declares in the drip scenario, and how often one byte of it arrives. */
const DRIP_DECLARED = 100_000;
const DRIP_MS = 200;
/**
 * How long a bodyless answer may take to come back. It is far under the
 * request's own timeout, so a wait for the declared body shows as no answer.
 */
const ANSWER_MS = 2_000;
const REQUEST_TIMEOUT_MS = 5_000;

const scenario = process.argv[2] as Scenario;
if (!SCENARIOS.includes(scenario)) throw new Error(`unknown scenario: ${String(scenario)}`);
const isHead = scenario === 'chokepoint-head';
const is205 = scenario === 'chokepoint-205-silent' || scenario === 'chokepoint-205-drip';

const late: string[] = [];
process.on('uncaughtException', (e) => { late.push(`uncaughtException ${(e as Error).name}`); });
process.on('unhandledRejection', (e) => { late.push(`unhandledRejection ${(e as Error).name}`); });

const declared = scenario === 'chokepoint-205-drip' ? DRIP_DECLARED : DECLARED;
const head = `HTTP/1.1 ${is205 ? '205 Reset Content' : '200 OK'}\r\nContent-Type: application/pdf\r\nContent-Length: ${declared}\r\nConnection: close\r\n\r\n`;
const server = net.createServer((sock) => {
  sock.on('error', () => { /* the client hangs up on a body it refuses */ });
  sock.once('data', (req) => {
    if (scenario === 'chokepoint-205-silent') {
      // The head declares a body that never comes, and the socket stays open.
      sock.write(head);
    } else if (scenario === 'chokepoint-205-drip') {
      // One byte every so often: the body is never quiet for long, and never done.
      sock.write(head);
      const drip = setInterval(() => sock.write('y'), DRIP_MS);
      sock.on('close', () => clearInterval(drip));
    } else {
      // A HEAD answer declares the length of a body it does not carry.
      sock.end(req.toString('latin1').startsWith('HEAD ') ? head : head + 'y'.repeat(DECLARED));
    }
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
    const get = chokepointFetch({ source: 'generic', timeoutMs: REQUEST_TIMEOUT_MS, maxBodyBytes: LIMIT, untrusted: false });
    const res = await Promise.race([
      get(url, { method: isHead ? 'HEAD' : 'GET' }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), ANSWER_MS)),
    ]);
    if (res === null) outcome = `no answer within ${ANSWER_MS} ms`;
    else outcome = isHead || is205 ? `status ${res.status}, body ${String(res.body)}` : 'returned';
  }
} catch (e) {
  outcome = (e as Error).name;
}
await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
server.close();
process.stdout.write(JSON.stringify({ outcome, late }) + '\n');
process.exit(0);

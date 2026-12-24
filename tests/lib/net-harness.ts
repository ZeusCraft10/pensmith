// tests/lib/net-harness.ts — shared helpers for the in-process tests that
// drive bin/lib/http.ts against local servers: http-deadline, http-proxy and
// ssrf-pinned among them.
//
// Not a test file (the runner collects only *.test.ts).

import * as net from 'node:net';
import { fetch as httpFetch, _resetBucketsForTest } from '../../bin/lib/http.js';

/** Variables that pick the network route or mode; cleared around each in-process run. */
export const NETWORK_ENV_VARS = [
  'HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy',
  'PENSMITH_OFFLINE', 'PENSMITH_TEST_CASSETTES',
] as const;

/**
 * Run `fn` with every NETWORK_ENV_VARS entry cleared, then `env` applied, and
 * fresh rate-limit buckets. The previous values come back afterwards.
 */
export async function withNetworkEnv<T>(
  env: Partial<Record<(typeof NETWORK_ENV_VARS)[number], string>>,
  fn: () => Promise<T>,
): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const k of NETWORK_ENV_VARS) {
    saved.set(k, process.env[k]);
    delete process.env[k];
  }
  for (const [k, v] of Object.entries(env)) if (v !== undefined) process.env[k] = v;
  _resetBucketsForTest();
  try {
    return await fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/**
 * Answer `req` with the head of a 200 event stream on the wire first, then
 * `events` (none, where it is empty), and then say nothing more ('quiet') or,
 * after a pause that lets all of that reach the client, hang up ('reset').
 * MockAgent can do neither, so tests of a stream that stalls or is cut off
 * partway use a local server that calls this for each request.
 */
export function answerHeadThen(
  // What a node:http server's request and response hand over; typed by shape because node:http is imported only by the tests that run a server.
  req: { socket: { destroy(): unknown } },
  res: { writeHead(status: number, headers: Record<string, string>): unknown; flushHeaders(): void; write(chunk: string, callback: () => void): unknown },
  events: string,
  ending: 'quiet' | 'reset',
): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.flushHeaders();
  const hangUp = (): void => {
    if (ending === 'reset') setTimeout(() => req.socket.destroy(), 100);
  };
  if (events) res.write(events, hangUp);
  else hangUp();
}

export interface Settled<T> {
  outcome: 'ok' | 'error' | 'hung';
  value?: T;
  error?: unknown;
  ms: number;
}

/**
 * Wait for `p` to settle, or report 'hung' after `guardMs`. The guard only
 * keeps a regression from hanging the whole run; callers pick it far above the
 * timeoutMs their requests ask for.
 */
export async function settle<T>(p: Promise<T>, guardMs: number): Promise<Settled<T>> {
  const started = Date.now();
  let guard: NodeJS.Timeout | undefined;
  const hung = new Promise<'hung'>((resolve) => { guard = setTimeout(() => resolve('hung'), guardMs); });
  try {
    const r = await Promise.race([
      p.then((value) => ({ value }), (error: unknown) => ({ error })),
      hung,
    ]);
    const ms = Date.now() - started;
    if (r === 'hung') return { outcome: 'hung', ms };
    if ('error' in r) return { outcome: 'error', error: r.error, ms };
    return { outcome: 'ok', value: r.value, ms };
  } finally {
    clearTimeout(guard);
  }
}

/** The options bin/lib/anthropic.ts sends to the provider: a billed generation. */
export function providerPost(url: string, timeoutMs: number): ReturnType<typeof httpFetch> {
  return httpFetch(url, {
    method: 'POST',
    body: JSON.stringify({ prompt: 'draft section 3' }),
    source: 'generic',
    noCache: true,
    untrusted: false,
    timeoutMs,
  });
}

/** What the fake proxy answers every request with, itself or through a tunnel. */
const BODY = JSON.stringify({ via: 'proxy' });
const CANNED =
  'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n' +
  `Content-Length: ${Buffer.byteLength(BODY)}\r\nConnection: close\r\n\r\n${BODY}`;

export interface FakeProxy {
  url: string;
  requestLines: string[];
  /** TCP connections the proxy accepted. */
  connections: () => number;
  /** Connections that carried a CONNECT and are still open. */
  openConnects: () => number;
  close: () => Promise<void>;
}

/** What the proxy does with a CONNECT: 'refuse' answers 502, `{ refuse: status }` answers that status. */
export type ConnectBehaviour = 'tunnel' | 'refuse' | { refuse: number } | 'stall' | 'hang-up';

/** Read from `sock` until a full request head (\r\n\r\n) has arrived. */
function onHead(sock: net.Socket, cb: (head: string) => void): void {
  let buf = '';
  const onData = (chunk: Buffer): void => {
    buf += chunk.toString('latin1');
    const end = buf.indexOf('\r\n\r\n');
    if (end < 0) return;
    sock.off('data', onData);
    cb(buf.slice(0, end));
  };
  sock.on('data', onData);
}

/**
 * A proxy on 127.0.0.1 that records each request line it receives (a
 * tunnelled one as `tunnel: <line>`) and answers {"via":"proxy"} itself, so
 * nothing leaves the machine. `onConnect` picks how each CONNECT is handled;
 * a function lets a test change behaviour between attempts (the n-th CONNECT
 * is passed, counting from 1) or by tunnel target (`host:port`).
 * `answerAfterMs` delays the tunnelled answer.
 */
export async function startFakeProxy(
  opts: {
    onConnect?: ConnectBehaviour | ((n: number, target: string) => ConnectBehaviour);
    answerAfterMs?: (target: string) => number;
  } = {},
): Promise<FakeProxy> {
  const requestLines: string[] = [];
  const sockets = new Set<net.Socket>();
  const connectSockets = new Set<net.Socket>();
  let accepted = 0;
  let connects = 0;
  const server = net.createServer((sock) => {
    accepted += 1;
    sockets.add(sock);
    sock.on('close', () => {
      sockets.delete(sock);
      connectSockets.delete(sock);
    });
    sock.on('error', () => { /* client may hang up mid-test */ });
    onHead(sock, (head) => {
      const line = head.split('\r\n')[0] ?? '';
      requestLines.push(line);
      if (line.startsWith('CONNECT ')) {
        connects += 1;
        connectSockets.add(sock);
        const target = line.split(' ')[1] ?? '';
        const pick = opts.onConnect ?? 'tunnel';
        const behaviour = typeof pick === 'function' ? pick(connects, target) : pick;
        if (behaviour === 'refuse' || typeof behaviour === 'object') {
          const status = behaviour === 'refuse' ? 502 : behaviour.refuse;
          sock.end(`HTTP/1.1 ${status} Refused\r\nContent-Length: 0\r\n\r\n`);
          return;
        }
        if (behaviour === 'stall') return; // read the CONNECT, never answer
        if (behaviour === 'hang-up') {
          sock.destroy();
          return;
        }
        sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        onHead(sock, (inner) => {
          requestLines.push(`tunnel: ${inner.split('\r\n')[0] ?? ''}`);
          const delay = opts.answerAfterMs?.(target) ?? 0;
          if (delay === 0) sock.end(CANNED);
          else setTimeout(() => { if (!sock.destroyed) sock.end(CANNED); }, delay);
        });
        return;
      }
      sock.end(CANNED);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requestLines,
    connections: () => accepted,
    openConnects: () => connectSockets.size,
    close: () => new Promise<void>((resolve) => {
      for (const s of sockets) s.destroy();
      server.close(() => resolve());
    }),
  };
}

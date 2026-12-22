// tests/http-deadline.test.ts — what a missed timeoutMs does to direct requests.
//
// Each attempt in bin/lib/http.ts is bounded by timeoutMs. Two things must hold
// when that deadline passes:
//
//   - A request that may already have reached the server is re-sent only if
//     repeating it is harmless. A POST to an LLM provider that answers slowly
//     is a billed generation; sending it five times bills five.
//   - Only the late request is given up. Requests to other servers running at
//     the same moment (research fans out across registries) keep going, are not
//     sent twice, and do not fail with an error naming someone else's deadline.
//
// A request its caller has already cancelled never gets that far: it fails with
// the caller's reason before any connection is opened, so a slow connect cannot
// turn the cancel into a deadline that "may have reached the server".
//
// The servers are tiny TCP listeners on 127.0.0.1 that speak just enough HTTP
// to count the requests they receive. Proxy variables are cleared, so every
// request here is a direct connection. Proxy tunnels are covered in
// tests/http-proxy.test.ts.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as net from 'node:net';
import { ProviderError } from '../bin/lib/generator.js';
import { openAiGenerator } from '../bin/lib/generators/openai.js';
import { chokepointFetch, fetch as httpFetch, HttpDeadlineError, mayHaveReachedServer, missedDeadline } from '../bin/lib/http.js';
import { providerPost, settle, withNetworkEnv } from './lib/net-harness.js';

const withDirectNetwork = <T>(fn: () => Promise<T>): Promise<T> => withNetworkEnv({}, fn);

interface CountingServer {
  url: string;
  /** Requests whose head the server received. */
  hits: () => number;
  /** TCP connections the server accepted. */
  connections: () => number;
  close: () => Promise<void>;
}

/**
 * `answerAfterMs(n)` says when to answer the n-th request (counting from 1);
 * `null` means never.
 */
async function startServer(answerAfterMs: (n: number) => number | null): Promise<CountingServer> {
  let hits = 0;
  let connections = 0;
  const timers = new Set<NodeJS.Timeout>();
  const sockets = new Set<net.Socket>();
  const answer = (sock: net.Socket, n: number): void => {
    const delay = answerAfterMs(n);
    if (delay === null) return;
    const body = JSON.stringify({ n });
    const t = setTimeout(() => {
      timers.delete(t);
      if (sock.destroyed) return;
      sock.end(
        'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n' +
        `Content-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
      );
    }, delay);
    timers.add(t);
  };
  const server = net.createServer((sock) => {
    connections += 1;
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    sock.on('error', () => { /* the client may abort mid-request */ });
    // Count every request head on the connection, skipping each request body.
    let buf = Buffer.alloc(0);
    let skip = 0;
    sock.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (skip > 0) {
          const n = Math.min(skip, buf.length);
          buf = buf.subarray(n);
          skip -= n;
          if (skip > 0) return;
        }
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        const head = buf.subarray(0, end).toString('latin1');
        buf = buf.subarray(end + 4);
        skip = Number(/\r\ncontent-length:\s*(\d+)/i.exec(head)?.[1] ?? 0);
        hits += 1;
        answer(sock, hits);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    hits: () => hits,
    connections: () => connections,
    close: () => new Promise<void>((resolve) => {
      for (const t of timers) clearTimeout(t);
      for (const s of sockets) s.destroy();
      server.close(() => resolve());
    }),
  };
}

// Keeps a regression from hanging the run; far above every timeoutMs below.
const GUARD_MS = 10_000;
const settleWithin = <T>(p: Promise<T>) => settle(p, GUARD_MS);

test('http deadline: a POST whose response is slower than timeoutMs reaches the server exactly once', async () => {
  const server = await startServer(() => 3_000);
  try {
    const r = await withDirectNetwork(() => settleWithin(providerPost(`${server.url}/v1/messages`, 300)));
    assert.ok(r.error, `the request must fail at its deadline; it resolved after ${r.ms} ms`);
    assert.match(String(r.error), /deadline/i);
    assert.ok(r.error instanceof HttpDeadlineError, `expected a deadline error, got ${String(r.error)}`);
    assert.equal(r.error.stage, 'response', 'the deadline passed while waiting for the response');
    assert.equal(server.hits(), 1, `the provider received the same POST ${server.hits()} times`);
    assert.ok(r.ms < 2_000, `failed after ${r.ms} ms; timeoutMs was 300`);
  } finally {
    await server.close();
  }
});

test('http deadline: a GET that missed its deadline is retried', async () => {
  const server = await startServer((n) => (n === 1 ? null : 0));
  try {
    const r = await withDirectNetwork(() => settleWithin(httpFetch(`${server.url}/works/slow`, {
      source: 'crossref', noCache: true, timeoutMs: 300,
    })));
    assert.equal(r.error, undefined, `the retry must succeed; got ${String(r.error)}`);
    assert.equal(r.value?.status, 200);
    assert.equal(server.hits(), 2);
  } finally {
    await server.close();
  }
});

for (const noRetry of [true, false]) {
  test(`http deadline: a missed deadline leaves an unrelated request alone (noRetry: ${noRetry})`, async () => {
    const stalled = await startServer(() => null);
    const healthy = await startServer(() => 700);
    try {
      const [late, fine] = await withDirectNetwork(() => Promise.all([
        settleWithin(httpFetch(`${stalled.url}/works/late`, { source: 'crossref', noCache: true, noRetry: true, timeoutMs: 300 })),
        settleWithin(httpFetch(`${healthy.url}/works/fine`, { source: 'openalex', noCache: true, noRetry, timeoutMs: 5_000 })),
      ]));
      assert.match(String(late.error), /deadline/i, 'the late request fails at its own deadline');
      assert.equal(fine.error, undefined, `the healthy request must succeed; got ${String(fine.error)}`);
      assert.equal(fine.value?.status, 200);
      assert.equal(healthy.hits(), 1, `the healthy server received the request ${healthy.hits()} times`);
    } finally {
      await stalled.close();
      await healthy.close();
    }
  });
}

// An API SDK may hand chokepointFetch an AbortSignal. undici, given one that
// is already aborted, still opens the connection (a TLS handshake that names
// the host, or a CONNECT to the proxy) and aborts only once it is open.
test('http deadline: a request its caller has already cancelled fails with the caller\'s reason and opens no connection', async () => {
  const server = await startServer(() => 0);
  try {
    const cancelled = new AbortController();
    const reason = new Error('cancelled by the caller');
    cancelled.abort(reason);
    const f = chokepointFetch({ source: 'generic', timeoutMs: 300, maxBodyBytes: 1_000_000, untrusted: false });
    const r = await withDirectNetwork(() => settleWithin(f(`${server.url}/v1/messages`, {
      method: 'POST', body: '{}', signal: cancelled.signal,
    })));
    assert.equal(r.outcome, 'error', `the request must fail, not ${r.outcome}`);
    // Give a connection opened for it time to be seen.
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(server.connections(), 0, 'a connection was opened for a request its caller had already cancelled');
    assert.equal(server.hits(), 0);
    assert.equal(r.error, reason, `the request must fail with the caller's reason, not ${String(r.error)}`);
  } finally {
    await server.close();
  }
});

// A host that sends its head and then one byte every 100 ms keeps undici's idle
// timer (bodyTimeout) from ever firing, and fetch() read such a body for as
// long as the host liked.
interface TrickleServer extends CountingServer {
  /** Bytes the server had written when it was closed. */
  bytesSent: () => number;
}

/**
 * Answers every request with a 200 head and a chunked body of one byte per
 * `everyMs`, for `chunks` chunks (for ever when null). `done` ends the body
 * with its last chunk.
 */
async function startTrickleServer(everyMs: number, chunks: number | null): Promise<TrickleServer> {
  let hits = 0;
  let sent = 0;
  const sockets = new Set<net.Socket>();
  const intervals = new Set<NodeJS.Timeout>();
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    sock.on('error', () => { /* the client gives up mid-body */ });
    let buf = '';
    sock.on('data', (chunk: Buffer) => {
      buf += chunk.toString('latin1');
      if (!buf.includes('\r\n\r\n')) return;
      buf = '';
      hits += 1;
      sock.write('HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nTransfer-Encoding: chunked\r\n\r\n');
      let n = 0;
      const timer = setInterval(() => {
        if (sock.destroyed) { clearInterval(timer); intervals.delete(timer); return; }
        n += 1;
        sent += 1;
        sock.write('1\r\nx\r\n');
        if (chunks !== null && n >= chunks) {
          clearInterval(timer);
          intervals.delete(timer);
          sock.end('0\r\n\r\n');
        }
      }, everyMs);
      intervals.add(timer);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    hits: () => hits,
    connections: () => sockets.size,
    bytesSent: () => sent,
    close: () => new Promise<void>((resolve) => {
      for (const t of intervals) clearInterval(t);
      for (const s of sockets) s.destroy();
      server.close(() => resolve());
    }),
  };
}

const TRICKLE_REQUEST = { source: 'generic', untrusted: false, noCache: true } as const;

test('http deadline: a body that never stops trickling in fails at the total deadline, once, and is not retried', async () => {
  const server = await startTrickleServer(100, null);
  try {
    const r = await withDirectNetwork(() => settle(httpFetch(`${server.url}/doc`, { ...TRICKLE_REQUEST, timeoutMs: 300 }), 4_000));
    assert.equal(r.outcome, 'error', `the request must fail, not ${r.outcome} (${r.ms} ms)`);
    assert.ok(r.error instanceof HttpDeadlineError, `expected a deadline error, got ${String(r.error)}`);
    assert.equal(r.error.stage, 'body');
    assert.match(r.error.message, /deadline/i);
    assert.ok(r.error.mayHaveReachedServer, 'the host had answered, so the request had reached it');
    assert.equal(missedDeadline(r.error), 'idle', 'a caller that reads a model answer through fetch() gets the stopped-partway message');
    assert.ok(mayHaveReachedServer(r.error));
    assert.equal(server.hits(), 1, `the server saw ${server.hits()} requests; a body deadline is not retried`);
    // Four times timeoutMs is the default total.
    assert.ok(r.ms >= 1_000 && r.ms < 2_500, `failed after ${r.ms} ms; the default total for timeoutMs 300 is 1200 ms`);
    // The connection is dropped, so the host is not left sending to nobody.
    const sentThen = server.bytesSent();
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.ok(server.bytesSent() - sentThen <= 1, 'the host went on sending after the deadline');
  } finally {
    await server.close();
  }
});

test('http deadline: a body deadline is not retried for a POST either, and totalTimeoutMs sets it', async () => {
  const server = await startTrickleServer(100, null);
  try {
    const r = await withDirectNetwork(() => settle(httpFetch(`${server.url}/v1/chat`, {
      ...TRICKLE_REQUEST, method: 'POST', body: '{}', timeoutMs: 300, totalTimeoutMs: 600,
    }), 4_000));
    assert.ok(r.error instanceof HttpDeadlineError, `expected a deadline error, got ${String(r.error)}`);
    assert.equal(r.error.stage, 'body');
    assert.ok(r.ms >= 500 && r.ms < 2_000, `failed after ${r.ms} ms; totalTimeoutMs was 600`);
    assert.equal(server.hits(), 1);
  } finally {
    await server.close();
  }
});

test('http deadline: a body that arrives in full within the deadline is returned unchanged', async () => {
  const server = await startTrickleServer(100, 5);
  try {
    const r = await withDirectNetwork(() => settle(httpFetch(`${server.url}/doc`, { ...TRICKLE_REQUEST, timeoutMs: 300 }), 5_000));
    assert.equal(r.error, undefined, `the answer must be read; got ${String(r.error)}`);
    assert.equal(r.value?.status, 200);
    assert.equal(r.value?.body, 'xxxxx');
    assert.equal(server.hits(), 1);
  } finally {
    await server.close();
  }
});

test('http deadline: a slow download is allowed the total a caller asks for, past four times timeoutMs', async () => {
  // 1500 ms of trickle against a default total of 1200 ms.
  const server = await startTrickleServer(100, 15);
  try {
    const r = await withDirectNetwork(() => settle(httpFetch(`${server.url}/big.pdf`, {
      ...TRICKLE_REQUEST, timeoutMs: 300, totalTimeoutMs: 4_000,
    }), 6_000));
    assert.equal(r.error, undefined, `the download must finish under its own total; got ${String(r.error)}`);
    assert.equal(r.value?.body, 'x'.repeat(15));
  } finally {
    await server.close();
  }
});

test('http deadline: a model answer read through fetch() that trickles in says it stopped partway', async () => {
  const server = await startTrickleServer(100, null);
  try {
    const generator = openAiGenerator({ apiKey: 'not-a-real-key', baseUrl: `${server.url}/v1`, timeoutMs: 300 });
    const r = await withDirectNetwork(() => settle(generator.generate({
      model: 'a-model', system: '', maxTokens: 100, messages: [{ role: 'user', content: 'hello' }],
    }), 4_000));
    assert.equal(r.outcome, 'error', `the call must fail, not ${r.outcome} (${r.ms} ms)`);
    assert.ok(r.error instanceof ProviderError, String(r.error));
    assert.equal(r.error.kind, 'timeout');
    assert.match(r.error.message, /stopped sending/);
    assert.equal(server.hits(), 1);
  } finally {
    await server.close();
  }
});

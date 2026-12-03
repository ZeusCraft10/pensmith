// tests/ssrf-pinned.test.ts — the SSRF guard checks the address pensmith
// connects to, and does not refuse every link on a proxy-only network.
//
// Two defects in bin/lib/http.ts:
//
// - The guard looked a host up, checked the answer, and then let the socket
//   look it up again. A name whose first answer is public and whose second is
//   127.0.0.1 (DNS rebinding) passed the check and reached loopback.
// - On a network where only a proxy can resolve names, the local lookup fails
//   and the guard, failing closed, refused every link a registry record or a
//   page names: each Pass 3 PDF and each `add <url>`. Pass 3 then said the
//   link "points to a private or local address", which it never saw.
//
// Every name here is under .example, every lookup is answered by a stub, and
// every server is on 127.0.0.1, so nothing leaves the machine.

import { test, mock, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import * as net from 'node:net';
import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { checkSsrf, fetch as httpFetch, SsrfBlockedError, _resetBucketsForTest } from '../bin/lib/http.js';
import { workText } from '../bin/lib/verify/source-text.js';
import { withNetworkEnv } from './lib/net-harness.js';
import { JSON_HEADERS } from './lib/mock-registries.js';

// The live transport is under test, not cassette replay (each test file runs
// in its own process).
delete process.env['PENSMITH_TEST_CASSETTES'];
delete process.env['PENSMITH_CONTACT_EMAIL'];

const HOME_VARS = ['XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'LOCALAPPDATA', 'HOME'];
const savedHome = Object.fromEntries(HOME_VARS.map((k) => [k, process.env[k]]));
let home = '';
before(() => {
  home = mkdtempSync(path.join(tmpdir(), 'pensmith-ssrf-pinned-'));
  for (const k of HOME_VARS) process.env[k] = home;
});
after(() => {
  for (const k of HOME_VARS) {
    if (savedHome[k] === undefined) delete process.env[k];
    else process.env[k] = savedHome[k];
  }
  rmSync(home, { recursive: true, force: true });
});

type Answer = Array<{ address: string; family: number }>;

/**
 * Answer every DNS lookup in this process, the socket's own (dns.lookup) and
 * the promise API's alike, with `answer(hostname, n)`, where n counts the
 * lookups from 1. Undefined means the name does not resolve.
 */
async function withDns<T>(answer: (hostname: string, n: number) => Answer | undefined, fn: () => Promise<T>): Promise<T> {
  let n = 0;
  const resolve = (hostname: string): Answer => {
    n += 1;
    const got = answer(hostname, n);
    if (!got) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND', hostname });
    return got;
  };
  type Cb = (err: Error | null, address?: string | Answer, family?: number) => void;
  const callbackLookup = mock.method(dns, 'lookup', (hostname: string, options: unknown, cb?: Cb) => {
    const done = (typeof options === 'function' ? options : cb) as Cb;
    const all = typeof options === 'object' && options !== null && (options as { all?: boolean }).all === true;
    let got: Answer;
    try {
      got = resolve(hostname);
    } catch (err) {
      process.nextTick(() => done(err as Error));
      return;
    }
    process.nextTick(() => (all ? done(null, got) : done(null, got[0]!.address, got[0]!.family)));
  });
  const promiseLookup = mock.method(dnsPromises, 'lookup', async (hostname: string, options?: { all?: boolean }) => {
    const got = resolve(hostname);
    return options?.all ? got : got[0];
  });
  syncBuiltinESMExports();
  try {
    return await fn();
  } finally {
    callbackLookup.mock.restore();
    promiseLookup.mock.restore();
    syncBuiltinESMExports();
  }
}

const PUBLIC: Answer = [{ address: '93.184.215.14', family: 4 }];
const LOOPBACK: Answer = [{ address: '127.0.0.1', family: 4 }];

/** A server on 127.0.0.1 that answers every request with a PDF, counting them. */
async function loopbackServer<T>(fn: (port: number, hits: () => number) => Promise<T>): Promise<T> {
  let hits = 0;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    hits += 1;
    req.resume();
    res.writeHead(200, { 'content-type': 'application/pdf' });
    res.end('%PDF-1.4 a secret from the loopback interface');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    return await fn((server.address() as net.AddressInfo).port, () => hits);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
}

const isBlocked = (reason: string) => (err: unknown): boolean => {
  assert.ok(err instanceof SsrfBlockedError, `expected an SSRF refusal, got ${String(err)}`);
  assert.equal(err.reason, reason, err.message);
  return true;
};

test('a name that answers a public address to the check and 127.0.0.1 to the connection never reaches loopback', async () => {
  await loopbackServer(async (port, hits) => {
    await withNetworkEnv({}, () => withDns(
      (_host, n) => (n === 1 ? PUBLIC : LOOPBACK),
      async () => {
        await assert.rejects(
          httpFetch(`http://rebind.example:${port}/paper.pdf`, { source: 'generic', noCache: true, noRetry: true, timeoutMs: 5_000 }),
          isBlocked('private_address'),
        );
      },
    ));
    assert.equal(hits(), 0, 'the request reached the loopback server');
  });
});

/** A proxy on 127.0.0.1 that opens every CONNECT tunnel and answers the tunnelled request itself. */
async function tunnellingProxy<T>(fn: (url: string, seen: string[]) => Promise<T>): Promise<T> {
  const seen: string[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    sock.on('error', () => { /* the client may hang up */ });
    let buf = '';
    let tunnelled = false;
    sock.on('data', (chunk: Buffer) => {
      buf += chunk.toString('latin1');
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      const line = buf.slice(0, buf.indexOf('\r\n'));
      buf = buf.slice(end + 4);
      if (!tunnelled && line.startsWith('CONNECT ')) {
        seen.push(line);
        tunnelled = true;
        sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        return;
      }
      const body = '%PDF-1.4 via the proxy';
      sock.end(`HTTP/1.1 200 OK\r\nContent-Type: application/pdf\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    return await fn(`http://127.0.0.1:${(server.address() as net.AddressInfo).port}`, seen);
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise<void>((r) => server.close(() => r()));
  }
}

test('on a network where only the proxy resolves names, a link a registry names is fetched through the proxy', async () => {
  await tunnellingProxy(async (proxy, seen) => {
    const res = await withNetworkEnv({ HTTP_PROXY: proxy, http_proxy: proxy, NO_PROXY: '', no_proxy: '' }, () =>
      withDns(() => undefined, () =>
        httpFetch('http://pdfs.publisher.example/p.pdf', { source: 'generic', noCache: true, noRetry: true, timeoutMs: 5_000 })));
    assert.equal(res.status, 200);
    assert.match(res.body, /via the proxy/);
    assert.deepEqual(seen, ['CONNECT pdfs.publisher.example:80 HTTP/1.1']);
  });
});

test('through a proxy, local addresses and names are still refused before anything is sent', async () => {
  await tunnellingProxy(async (proxy, seen) => {
    await withNetworkEnv({ HTTP_PROXY: proxy, http_proxy: proxy, NO_PROXY: '', no_proxy: '' }, () =>
      withDns((host) => (host === 'wiki.example' ? [{ address: '10.1.2.3', family: 4 }] : undefined), async () => {
        const refused: Array<[url: string, reason: string]> = [
          ['http://127.0.0.1:8080/x', 'private_address'],
          ['http://2130706433/x', 'private_address'],
          ['http://[::1]/x', 'private_address'],
          ['http://[::ffff:127.0.0.1]/x', 'private_address'],
          ['http://169.254.169.254/latest/meta-data/', 'private_address'],
          ['http://10.0.0.7/x', 'private_address'],
          ['http://localhost:8080/x', 'local_name'],
          ['http://api.localhost/x', 'local_name'],
          ['http://LOCALHOST./x', 'local_name'],
          ['http://printer.local/x', 'local_name'],
          ['http://metadata.google.internal/computeMetadata/v1/', 'local_name'],
          ['http://router.home.arpa/x', 'local_name'],
          ['http://intranet/x', 'local_name'],
          // The proxy would look this one up itself, but pensmith's own lookup
          // saw a private address, so it is not sent.
          ['http://wiki.example/x', 'private_address'],
        ];
        for (const [url, reason] of refused) {
          await assert.rejects(httpFetch(url, { source: 'generic', noCache: true, noRetry: true, timeoutMs: 5_000 }), isBlocked(reason), url);
        }
      }));
    assert.deepEqual(seen, [], 'a refused link never reaches the proxy');
  });
});

test('the guard refuses the reserved ranges that embed or stand for a local address', async () => {
  const answering = (address: string) => async (): Promise<Answer> => [{ address, family: address.includes(':') ? 6 : 4 }];
  const blocked = [
    '0:0:0:0:0:0:0:1', // loopback, written out
    '::7f00:1', // IPv4-compatible 127.0.0.1
    '::ffff:7f00:1', // IPv4-mapped
    '::ffff:0:a00:1', // IPv4-translated 10.0.0.1
    '64:ff9b::7f00:1', // NAT64 of 127.0.0.1
    '64:ff9b::a9fe:a9fe', // NAT64 of 169.254.169.254
    '64:ff9b:1::1', // local-use NAT64
    '2002:7f00:1::1', // 6to4 of 127.0.0.1
    '2002:a00:1::1', // 6to4 of 10.0.0.1
    'fec0::1', // site-local
    'fe80::1', 'fd00::1', 'ff02::1', '100::1', '2001:db8::1', '2001::1',
    '192.0.0.8', '198.18.0.1', '198.19.255.255', '224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255',
    'not-an-address',
  ];
  for (const address of blocked) {
    await assert.rejects(checkSsrf('https://host.example/x', answering(address)), isBlocked('private_address'), address);
  }
  const allowed = ['93.184.215.14', '8.8.8.8', '2606:2800:220:1:248:1893:25c8:1946', '64:ff9b::5db8:d70e', '2002:5db8:d70e::1', '100.63.255.255', '198.20.0.1'];
  for (const address of allowed) {
    await assert.doesNotReject(checkSsrf('https://host.example/x', answering(address)), address);
  }
  // A literal address is judged as written, without a lookup.
  const noLookup = async (): Promise<Answer> => { throw new Error('a literal address was looked up'); };
  await assert.rejects(checkSsrf('http://[64:ff9b::a00:1]/x', noLookup), isBlocked('private_address'));
  await assert.rejects(checkSsrf('http://[2002:c0a8:101::1]/x', noLookup), isBlocked('private_address'));
  await assert.doesNotReject(checkSsrf('http://93.184.215.14/x', noLookup));
});

test('Pass 3 says a PDF link\'s host could not be looked up, never that it is a private address, when the lookup fails', async () => {
  // A MockAgent installed as the global dispatcher stands in for a host
  // application's own: pensmith cannot see where it connects, so the lookup
  // before the request still fails closed.
  const prev = getGlobalDispatcher();
  const agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  _resetBucketsForTest();
  try {
    agent.get('https://api.openalex.org').intercept({ path: () => true }).reply(200,
      JSON.stringify({ id: 'https://openalex.org/W1', best_oa_location: { is_oa: true, pdf_url: 'https://pdfs.publisher.example/p.pdf' }, locations: [] }),
      { headers: JSON_HEADERS }).persist();
    const got = await withDns(() => undefined, () =>
      workText({ doi: '10.1000/x', arxiv: null }, { title: 'A Paper', names: [{ family: 'Smith' }] }, new Map()));
    assert.equal(got.kind, 'none');
    if (got.kind !== 'none') return;
    assert.match(got.reason, /pdfs\.publisher\.example/, got.reason);
    assert.doesNotMatch(got.reason, /private|local address/, got.reason);
    assert.match(got.reason, /could not be looked up/, got.reason);
  } finally {
    setGlobalDispatcher(prev);
    await agent.close();
  }
});

// tests/ssrf-pinned.test.ts — the SSRF guard checks the address pensmith
// connects to, does not refuse every link on a proxy-only network, and its
// lookup counts against the request's deadline.
//
// Three defects in bin/lib/http.ts:
//
// - The guard looked a host up, checked the answer, and then let the socket
//   look it up again. A name whose first answer is public and whose second is
//   127.0.0.1 (DNS rebinding) passed the check and reached loopback.
// - On a network where only a proxy can resolve names, the local lookup fails
//   and the guard, failing closed, refused every link a registry record or a
//   page names: each Pass 3 PDF and each `add <url>`. Pass 3 then said the
//   link "points to a private or local address", which it never saw.
// - The guard's lookup ran before the request's timeoutMs started. A resolver
//   that hangs then held the request, and the command waiting on it, for as
//   long as the resolver liked; and a lookup that answered late still sent the
//   request, with a fresh deadline.
//
// Every name here is under .example, every lookup is answered by a stub (late,
// or never, in the deadline tests), and every server is on 127.0.0.1 (the one
// connection to a public address is a stub that never opens), so nothing
// leaves the machine.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import diagnosticsChannel from 'node:diagnostics_channel';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { checkSsrf, fetch as httpFetch, HttpDeadlineError, SsrfBlockedError, _resetBucketsForTest } from '../bin/lib/http.js';
import { workText } from '../bin/lib/verify/source-text.js';
import { settle, startFakeProxy, withNetworkEnv, type FakeProxy } from './lib/net-harness.js';
import { JSON_HEADERS, withDns, type DnsAnswer } from './lib/mock-registries.js';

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

const PUBLIC: DnsAnswer = [{ address: '93.184.215.14', family: 4 }];
const LOOPBACK: DnsAnswer = [{ address: '127.0.0.1', family: 4 }];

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
    const get = () => httpFetch(`http://rebind.example:${port}/paper.pdf`, { source: 'generic', noCache: true, noRetry: true, timeoutMs: 5_000 });
    // pensmith looks the name up before the request (PUBLIC), and the
    // connection looks it up again (LOOPBACK): with no proxy, and with a proxy
    // that NO_PROXY sends this host past.
    const unusedProxy = 'http://127.0.0.1:9';
    for (const env of [{}, { HTTP_PROXY: unusedProxy, http_proxy: unusedProxy, NO_PROXY: 'rebind.example', no_proxy: 'rebind.example' }]) {
      await withNetworkEnv(env, () =>
        withDns((_host, n) => (n === 1 ? PUBLIC : LOOPBACK), () => assert.rejects(get(), isBlocked('private_address'))));
    }
    assert.equal(hits(), 0, 'the request reached the loopback server');
  });
});

/** Requests undici created for `host` while `fn` ran, as origin + path. */
async function requestsCreatedFor<T>(host: string, fn: () => Promise<T>): Promise<{ value: T; created: string[] }> {
  const created: string[] = [];
  const onCreate = (message: unknown): void => {
    const { origin, path: reqPath } = (message as { request: { origin: unknown; path: string } }).request;
    if (String(origin).includes(host)) created.push(`${String(origin)}${reqPath}`);
  };
  diagnosticsChannel.subscribe('undici:request:create', onCreate);
  try {
    return { value: await fn(), created };
  } finally {
    diagnosticsChannel.unsubscribe('undici:request:create', onCreate);
  }
}

// A refusal made only when a socket connects never sees a request sent on a
// kept-alive socket, opened while the name still answered a public address.
// So a direct request is refused on pensmith's own lookup before it is handed
// to the connection pool, and the connection checks its own answer again.
test('with no proxy, a name that looks up to a private address is refused before the request is handed to the connection pool', async () => {
  const { created } = await requestsCreatedFor('pooled.example', () =>
    withNetworkEnv({}, () => withDns(() => LOOPBACK, () => assert.rejects(
      httpFetch('http://pooled.example/paper.pdf', { source: 'generic', noCache: true, noRetry: true, timeoutMs: 5_000 }),
      isBlocked('private_address')))));
  assert.deepEqual(created, [], 'the request was handed to the connection pool before it was refused');
});

/** Run `fn` with a fake proxy configured for every request, then close it. */
async function viaProxy<T>(fn: (proxy: FakeProxy) => Promise<T>): Promise<T> {
  const proxy = await startFakeProxy();
  try {
    return await withNetworkEnv({ HTTP_PROXY: proxy.url, http_proxy: proxy.url, NO_PROXY: '', no_proxy: '' }, () => fn(proxy));
  } finally {
    await proxy.close();
  }
}

test('on a network where only the proxy resolves names, a link a registry names is fetched through the proxy', async () => {
  await viaProxy(async (proxy) => {
    const res = await withDns(() => undefined, () =>
      httpFetch('http://pdfs.publisher.example/p.pdf', { source: 'generic', noCache: true, noRetry: true, timeoutMs: 5_000 }));
    assert.equal(res.status, 200);
    assert.match(res.body, /"via":"proxy"/);
    assert.deepEqual(proxy.requestLines.filter((l) => l.startsWith('CONNECT ')), ['CONNECT pdfs.publisher.example:80 HTTP/1.1']);
  });
});

test('through a proxy, local addresses and names are still refused before anything is sent', async () => {
  await viaProxy(async (proxy) => {
    await withDns((host) => (host === 'wiki.example' ? [{ address: '10.1.2.3', family: 4 }] : undefined), async () => {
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
    });
    assert.deepEqual(proxy.requestLines, [], 'a refused link never reaches the proxy');
  });
});

test('the guard refuses the reserved ranges that embed or stand for a local address', async () => {
  const answering = (address: string) => async (): Promise<DnsAnswer> => [{ address, family: address.includes(':') ? 6 : 4 }];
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
  const noLookup = async (): Promise<DnsAnswer> => { throw new Error('a literal address was looked up'); };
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

// ---- The guard's lookup and the request's deadline ----

const TIMEOUT_MS = 300;
// Keeps a regression from hanging the run; far above TIMEOUT_MS.
const GUARD_MS = 5_000;
// The lookup answers a public address, but only after the deadline: the
// request has already failed, so it must not be sent once the answer comes.
const LATE_MS = TIMEOUT_MS + 400;

/**
 * GET <scheme>://<host>/paper.pdf under TIMEOUT_MS, with every DNS lookup in this
 * process answering PUBLIC after `afterMs`, or never when it is null. Lookups
 * before the `slowFrom`-th (counted from 1) answer PUBLIC at once. When the
 * answer comes after the deadline, the helper waits `afterMs` + 300 ms once the
 * request has settled, well past that answer, so a request sent on it would be
 * seen. The wait is fixed, not tied to the answer, so a regression that never
 * looks the name up still fails at once instead of hanging the file.
 */
async function fetchWithSlowDns(host: string, afterMs: number | null, slowFrom = 1, scheme: 'http' | 'https' = 'http') {
  const slow = (_host: string, n: number): DnsAnswer | Promise<DnsAnswer> => (n < slowFrom ? PUBLIC : new Promise((r) => {
    if (afterMs !== null) setTimeout(() => r(PUBLIC), afterMs);
  }));
  return withDns(slow, async () => {
    const got = await settle(httpFetch(`${scheme}://${host}/paper.pdf`, { source: 'generic', noCache: true, noRetry: true, timeoutMs: TIMEOUT_MS }), GUARD_MS);
    if (afterMs !== null && afterMs > TIMEOUT_MS) await new Promise((r) => setTimeout(r, afterMs + 300));
    return got;
  });
}

function assertLookupDeadline(r: Awaited<ReturnType<typeof settle>>, host: string): void {
  assert.notEqual(r.outcome, 'hung', `the request was still waiting on the lookup after ${GUARD_MS} ms; timeoutMs was ${TIMEOUT_MS}`);
  assert.equal(r.outcome, 'error', 'the request must fail at its deadline');
  assert.ok(r.error instanceof HttpDeadlineError, `expected a deadline error, got ${String(r.error)}`);
  assert.equal(r.error.stage, 'lookup', 'the deadline passed while the name was being looked up');
  assert.equal(r.error.mayHaveReachedServer, false, 'nothing was sent while the name was being looked up');
  assert.match(r.error.message, new RegExp(`looking up ${host.replace(/\./g, '\\.')} took more than ${TIMEOUT_MS} ms`), r.error.message);
  assert.ok(r.ms < 2_000, `failed after ${r.ms} ms; timeoutMs was ${TIMEOUT_MS}`);
}

test('a lookup that never answers ends a direct request at its deadline, with nothing sent', async () => {
  const host = 'hang-direct.example';
  const { value: r, created } = await requestsCreatedFor(host, () => withNetworkEnv({}, () => fetchWithSlowDns(host, null)));
  assertLookupDeadline(r, host);
  assert.deepEqual(created, [], 'a request was handed to the connection pool');
});

test('a lookup that never answers ends a proxied request at its deadline, and the proxy is never asked', async () => {
  const host = 'hang-proxied.example';
  await viaProxy(async (proxy) => {
    assertLookupDeadline(await fetchWithSlowDns(host, null), host);
    assert.deepEqual(proxy.requestLines, [], 'the proxy was sent the request');
  });
});

test('a lookup that never answers ends the request at its deadline under a dispatcher someone else installed', async () => {
  const host = 'hang-installed.example';
  const prev = getGlobalDispatcher();
  const agent = new MockAgent();
  agent.disableNetConnect();
  agent.get(`http://${host}`).intercept({ path: '/paper.pdf' }).reply(200, '%PDF-1.4');
  setGlobalDispatcher(agent);
  _resetBucketsForTest();
  try {
    assertLookupDeadline(await withNetworkEnv({}, () => fetchWithSlowDns(host, null)), host);
    assert.equal(agent.pendingInterceptors().length, 1, 'the installed dispatcher was sent the request');
  } finally {
    setGlobalDispatcher(prev);
    await agent.close();
  }
});

test('a lookup that answers after the deadline sends nothing on a direct route', async () => {
  const host = 'late-direct.example';
  const { value: r, created } = await requestsCreatedFor(host, () => withNetworkEnv({}, () => fetchWithSlowDns(host, LATE_MS)));
  assertLookupDeadline(r, host);
  assert.deepEqual(created, [], 'the request was handed to the connection pool after its deadline');
});

test('a lookup that answers after the deadline sends nothing through a proxy', async () => {
  const host = 'late-proxied.example';
  await viaProxy(async (proxy) => {
    assertLookupDeadline(await fetchWithSlowDns(host, LATE_MS), host);
    assert.deepEqual(proxy.requestLines, [], 'the proxy was sent the request after its deadline');
  });
});

test('a lookup that answers in time leaves the rest of the deadline to the request, which succeeds', async () => {
  await viaProxy(async (proxy) => {
    const r = await fetchWithSlowDns('prompt.example', 50);
    assert.equal(r.outcome, 'ok', `the request must succeed; got ${String(r.error)}`);
    assert.equal(r.value?.status, 200);
    assert.deepEqual(proxy.requestLines, ['CONNECT prompt.example:80 HTTP/1.1', 'tunnel: GET /paper.pdf HTTP/1.1']);
  });
});

// On a direct route the connection looks the name up again, checking the very
// answer it connects to, after the request has been handed to the connection
// pool. A hang there was reported as "no response from <host>", a request
// that may have reached the server, though no connection existed to send it on.
// The lookup is tied to its request only if the connection starts it while
// the request is being handed over, and a plain and a TLS connection are
// opened by different code, so each is run.
for (const scheme of ['http', 'https'] as const) {
  test(`a connection lookup that never answers, after the first lookup answered, ends a direct ${scheme} request as a lookup with nothing sent`, async () => {
    const host = `hang-pinned-${scheme}.example`;
    const { value: r, created } = await requestsCreatedFor(host, () => withNetworkEnv({}, () => fetchWithSlowDns(host, null, 2, scheme)));
    // The first lookup answered, so the request went on to the connection pool,
    // whose connection made the lookup that hangs.
    assert.deepEqual(created, [`${scheme}://${host}/paper.pdf`], 'the request never got as far as its connection');
    assertLookupDeadline(r, host);
  });
}

// The other half of that: once the connection's lookup has answered, a
// deadline is "no response" again, because from then on the request may be on
// its way. If the mark outlived the lookup, a request that was sent would be
// called unsent, and a caller that never re-sends a sent POST would re-send
// it. The socket is a stub that looks its host up through the lookup undici
// gave it, as net.connect does, and then never opens, so nothing is sent to
// the public address.
test('a connection whose lookup answered and which then never opens ends a direct request as no response, which may have been sent', async (t) => {
  const host = 'hang-connect.example';
  let answers = 0;
  const sockets: net.Socket[] = [];
  t.mock.method(net, 'connect', (options: net.TcpNetConnectOpts) => {
    const socket = new net.Socket();
    sockets.push(socket);
    options.lookup!(String(options.host), { all: true }, (err) => {
      if (!err) answers += 1;
    });
    return socket;
  });
  t.after(() => {
    for (const s of sockets) s.destroy();
  });
  const r = await withNetworkEnv({}, () => withDns(() => PUBLIC, () =>
    settle(httpFetch(`http://${host}/paper.pdf`, { source: 'generic', noCache: true, noRetry: true, timeoutMs: TIMEOUT_MS }), GUARD_MS)));
  assert.equal(answers, 1, 'the connection looked its host up once and was answered');
  assert.equal(r.outcome, 'error', 'the request must fail at its deadline');
  assert.ok(r.error instanceof HttpDeadlineError, `expected a deadline error, got ${String(r.error)}`);
  assert.equal(r.error.stage, 'response', 'the lookup had answered when the deadline passed');
  assert.equal(r.error.mayHaveReachedServer, true, 'a request whose connection had its address may have been sent');
  assert.ok(r.error.message.includes(`no response from ${host} within ${TIMEOUT_MS} ms`), r.error.message);
});

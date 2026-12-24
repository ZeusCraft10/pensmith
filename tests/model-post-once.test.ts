// tests/model-post-once.test.ts — a billed POST is sent once.
//
// http.ts retried 429 and 5xx answers and socket resets for any method, five
// attempts in all. A model POST is a billed generation, so one complete() on
// an OpenAI-compatible server behind a proxy that timed out (504) or hung up
// (reset) started five generations; the step then failed and COSTS.jsonl got
// no row, so the cost cap never saw that spend. The GPTZero POST went the same
// way. Only a failure that proves nothing reached the server (a 429, no
// address, no connection) is retried for a POST now. The Anthropic SDK still
// retries its own answers (429, 529); a POST that may have reached the API,
// or that a server answered with a 5xx, is not handed back to it, and an
// attempt that may have been billed with no usage reported is charged its
// estimate. A request that never left the machine (a refused certificate, a
// proxy that refuses the tunnel) is charged nothing.

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { createServer as createRawServer, type AddressInfo, type Socket } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MockAgent, setGlobalDispatcher, getGlobalDispatcher, type Dispatcher } from 'undici';
import { complete, _setGeneratorForTest, ProviderError } from '../bin/lib/anthropic.js';
import { chokepointFetch, fetch as httpFetch, mayHaveReachedServer, RequestNotResentError, ResponseTooLargeError, ServerAnsweredError } from '../bin/lib/http.js';
import { anthropicGenerator } from '../bin/lib/generators/anthropic.js';
import { openAiGenerator } from '../bin/lib/generators/openai.js';
import { scoreHonestyWithOptions } from '../bin/lib/honesty.js';
import { cliAsync } from './lib/cli-env.js';
import { costRows } from './lib/cost-ledger.js';
import { egressLines, egressLogOf } from './lib/egress-log.js';
import { startFakeProxy, withNetworkEnv, type ConnectBehaviour } from './lib/net-harness.js';
import { wavePaper } from './lib/wave-paper.js';

// These tests drive the live transport against local servers and MockAgents,
// not cassette replay (each test file runs in its own process).
delete process.env['PENSMITH_TEST_CASSETTES'];

const ENV_KEYS = ['PENSMITH_NO_LLM', 'PENSMITH_COST_CAP_USD', 'PENSMITH_CONTACT_EMAIL', 'GPTZERO_API_KEY', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'LOCALAPPDATA', 'HOME'];
let saved: Record<string, string | undefined> = {};
let root: string;
let origCwd: string;

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ['PENSMITH_NO_LLM', 'PENSMITH_COST_CAP_USD', 'PENSMITH_CONTACT_EMAIL']) delete process.env[k];
  root = mkdtempSync(path.join(tmpdir(), 'pensmith-post-once-'));
  for (const k of ['XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'LOCALAPPDATA', 'HOME']) process.env[k] = root;
  mkdirSync(path.join(root, '.paper'), { recursive: true });
  origCwd = process.cwd();
  process.chdir(root);
});

afterEach(() => {
  _setGeneratorForTest(null);
  process.chdir(origCwd);
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(root, { recursive: true, force: true });
});

type Failure = 'reset' | 'stall-after-head' | 'close-after-head' | 'declared-too-large' | 'body-past-the-cap' | 500 | 502 | 503 | 504 | 520 | 524;

/** One mebibyte of server-sent-event comment lines, which a stream reader skips. */
const COMMENT_MIB = Buffer.from(`: ${'x'.repeat(1021)}\n`.repeat(1024));

/** Send `res` more than the 32 MiB a model answer may have, in chunks and with no length declared. */
async function sendPastTheCap(res: ServerResponse): Promise<void> {
  res.on('error', () => { /* the client hangs up on a body it refuses */ });
  const closed = new Promise<void>((r) => res.once('close', r));
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (let sent = 0; sent < 34 && !res.destroyed; sent += 1) {
    if (!res.write(COMMENT_MIB)) await Promise.race([once(res, 'drain'), closed]);
  }
  if (!res.destroyed) res.end();
}

/**
 * A local server that reads each request's whole body and then fails as
 * `failure` says, counting the requests: it hangs up, answers with that
 * status, sends the head of a 200 answer and then stalls or hangs up (the
 * head is on the wire first), or sends a 200 answer that is larger than a
 * model answer may be, by the length its head declares or by the body that
 * follows it. `fn` gets its base URL.
 */
async function failingServer<T>(failure: Failure, fn: (base: string, hits: () => number) => Promise<T>, errorType = 'api_error'): Promise<T> {
  let hits = 0;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    req.resume();
    req.on('end', () => {
      hits += 1;
      if (failure === 'reset') {
        req.socket.destroy();
        return;
      }
      if (failure === 'declared-too-large') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'content-length': '99999999999' });
        res.flushHeaders();
        return;
      }
      if (failure === 'body-past-the-cap') {
        void sendPastTheCap(res);
        return;
      }
      if (failure === 'stall-after-head' || failure === 'close-after-head') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.flushHeaders();
        if (failure === 'close-after-head') setTimeout(() => req.socket.destroy(), 100);
        return;
      }
      res.writeHead(failure, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: errorType, message: 'upstream failed' } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    return await withNetworkEnv({ NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' }, () =>
      fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, () => hits));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
}

const ASK = { system: 'You draft academic prose.', messages: [{ role: 'user' as const, content: 'Write the introduction.' }], role: 'write' as const };

for (const failure of ['reset', 500, 502, 503, 504, 520, 524] as const) {
  test(`an OpenAI-compatible server that fails (${failure}) after reading the request is sent it once, and charged its estimate`, async () => {
    await failingServer(failure, async (base, hits) => {
      _setGeneratorForTest(openAiGenerator({ apiKey: 'sk-openai-test', baseUrl: `${base}/v1` }));
      await assert.rejects(complete(ASK), (e: unknown) => {
        assert.ok(e instanceof ProviderError, `got ${String(e)}`);
        assert.match(e.message, /not sent again/, e.message);
        if (failure === 'reset') assert.doesNotMatch(e.message, /could not reach/, 'the server was reached');
        else assert.equal(e.status, failure);
        assert.match(e.message, /may still be billed/);
        assert.equal(e.mayHaveBilled, true);
        return true;
      });
      assert.equal(hits(), 1, 'one billed generation was asked for');
    });
    // A broken connection, or an answer that came after the server (or the
    // model behind a gateway) read the request: the model may have worked on
    // it, and nothing says what it used, so its estimate is charged.
    const rows = costRows(root);
    assert.equal(rows.length, 1, JSON.stringify(rows));
    assert.equal(rows[0]!['estimated'], true);
    assert.ok(Number(rows[0]!['outputTokens']) > 0);
  });
}

test('an Anthropic request reset after the API read it is not handed back to the SDK to send again', async () => {
  await failingServer('reset', async (base, hits) => {
    _setGeneratorForTest(anthropicGenerator({ apiKey: 'sk-ant-test', baseUrl: base }));
    await assert.rejects(complete(ASK), (e: unknown) => {
      assert.ok(e instanceof ProviderError, `got ${String(e)}`);
      assert.equal(e.kind, 'connection');
      assert.match(e.message, /not sent again/, e.message);
      assert.match(e.message, /may still be billed/);
      assert.doesNotMatch(e.message, /could not reach|did not answer within/);
      // It names what failed under the SDK's wrapping, not the wrapper.
      assert.match(e.message, /broke after the request was sent \((other side closed|socket hang up|[^)]*ECONNRESET)/, e.message);
      return true;
    });
    assert.equal(hits(), 1, 'the SDK retry was refused');
  });
  const rows = costRows(root);
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0]!['estimated'], true);
});

// An Anthropic gateway's 5xx came after the origin may have run the model. The
// SDK sent such a request three times; it is sent once, and charged.
for (const failure of [500, 502, 503, 504] as const) {
  test(`an Anthropic request answered ${failure} after the API read it is sent once, and charged its estimate`, async () => {
    await failingServer(failure, async (base, hits) => {
      const e = await anthropicFailure(base);
      assert.equal(hits(), 1, 'the SDK was not let send it again');
      assert.equal(e.kind, 'server');
      assert.equal(e.status, failure);
      assert.match(e.message, /not sent again/, e.message);
      assert.match(e.message, /may still be billed/);
      assert.equal(e.mayHaveBilled, true);
    });
    const rows = costRows(root);
    assert.equal(rows.length, 1, JSON.stringify(rows));
    assert.equal(rows[0]!['estimated'], true);
    assert.equal(rows[0]!['outputTokens'], 10_000, 'the write role\'s expected output');
  });
}

// Only a 529 says the API was too busy to start. A gateway can send another
// 5xx with an overloaded_error body after the origin ran the model, and the
// SDK is not told to resend it either, so it is charged like any other 5xx.
test('an Anthropic request answered 503 with an overloaded_error body is sent once, and charged like any 5xx', async () => {
  await failingServer(503, async (base, hits) => {
    const e = await anthropicFailure(base);
    assert.equal(hits(), 1, 'the SDK was not let send it again');
    assert.equal(e.kind, 'server');
    assert.match(e.message, /not sent again/);
    assert.doesNotMatch(e.message, /kept refusing after retries/);
    assert.equal(e.mayHaveBilled, true);
  }, 'overloaded_error');
  const rows = costRows(root);
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0]!['estimated'], true);
});

// An answer that stalls or breaks after its 200 head reached the model, and
// nothing in it says what it used: it is charged its estimate, and the message
// that says so is true. The timeout is long enough for a slow runner to get the
// head in; the server then says nothing more.
test('an OpenAI-compatible answer that stalls after its head is sent once, and charged its estimate', async () => {
  await failingServer('stall-after-head', async (base, hits) => {
    _setGeneratorForTest(openAiGenerator({ apiKey: 'sk-openai-test', baseUrl: `${base}/v1`, timeoutMs: 2000 }));
    await assert.rejects(complete(ASK), (e: unknown) => {
      assert.ok(e instanceof ProviderError, `got ${String(e)}`);
      assert.equal(e.kind, 'timeout');
      assert.match(e.message, /partway through its answer/, e.message);
      assert.doesNotMatch(e.message, /did not answer within/, 'the head did arrive');
      assert.match(e.message, /counted in \.paper\/COSTS\.jsonl/);
      assert.equal(e.mayHaveBilled, true);
      return true;
    });
    assert.equal(hits(), 1, 'one billed generation was asked for');
  });
  const rows = costRows(root);
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0]!['estimated'], true);
  assert.equal(rows[0]!['outputTokens'], 10_000, 'the write role\'s expected output');
});

test('an OpenAI-compatible connection that closes after its head is sent once, and charged its estimate', async () => {
  await failingServer('close-after-head', async (base, hits) => {
    _setGeneratorForTest(openAiGenerator({ apiKey: 'sk-openai-test', baseUrl: `${base}/v1`, timeoutMs: 2000 }));
    await assert.rejects(complete(ASK), (e: unknown) => {
      assert.ok(e instanceof ProviderError, `got ${String(e)}`);
      assert.match(e.message, /not sent again/, e.message);
      assert.equal(e.mayHaveBilled, true);
      return true;
    });
    assert.equal(hits(), 1, 'one billed generation was asked for');
  });
  const rows = costRows(root);
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0]!['estimated'], true);
});

test('an Anthropic answer that stalls after its head, with no event, is sent once, and charged its estimate', async () => {
  await failingServer('stall-after-head', async (base, hits) => {
    _setGeneratorForTest(anthropicGenerator({ apiKey: 'sk-ant-test', baseUrl: base, timeoutMs: 2000 }));
    await assert.rejects(complete(ASK), (e: unknown) => {
      assert.ok(e instanceof ProviderError, `got ${String(e)}`);
      assert.equal(e.kind, 'timeout');
      assert.match(e.message, /partway through its answer/, e.message);
      assert.doesNotMatch(e.message, /did not answer within/, 'the head did arrive');
      assert.match(e.message, /counted in \.paper\/COSTS\.jsonl/);
      assert.equal(e.mayHaveBilled, true);
      return true;
    });
    assert.equal(hits(), 1, 'the SDK was not let send it again');
  });
  const rows = costRows(root);
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0]!['estimated'], true);
  assert.equal(rows[0]!['outputTokens'], 10_000);
});

test('an Anthropic connection that closes after its head, with no event, is sent once, and charged its estimate', async () => {
  await failingServer('close-after-head', async (base, hits) => {
    const e = await anthropicFailure(base);
    assert.match(e.message, /partway/, e.message);
    assert.match(e.message, /counted in \.paper\/COSTS\.jsonl/);
    assert.doesNotMatch(e.message, /could not reach|did not answer within/);
    assert.equal(e.mayHaveBilled, true);
    assert.equal(hits(), 1, 'the SDK was not let send it again');
  });
  const rows = costRows(root);
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0]!['estimated'], true);
});

// A server that read the request and answered 200, whose answer pensmith then
// refuses for its size, may have worked on the request and billed it: the
// refusal says nothing of what it used. It is not sent again, whether the head
// declares a length past the cap or a body with none grows past it, and the
// call is charged its estimate. (The Anthropic SDK sent such a request three
// times, and nothing was charged for any of them.)
const GENERATORS = {
  Anthropic: (base: string) => anthropicGenerator({ apiKey: 'sk-ant-test', baseUrl: base }),
  'OpenAI-compatible': (base: string) => openAiGenerator({ apiKey: 'sk-openai-test', baseUrl: `${base}/v1` }),
} as const;

for (const [name, generator] of Object.entries(GENERATORS)) {
  for (const failure of ['declared-too-large', 'body-past-the-cap'] as const) {
    const what = failure === 'declared-too-large' ? 'whose head declares more than a model answer may have' : 'whose body grows past what a model answer may have';
    test(`an ${name} answer ${what} is sent once, and charged its estimate`, async () => {
      await failingServer(failure, async (base, hits) => {
        _setGeneratorForTest(generator(base));
        await assert.rejects(complete(ASK), (e: unknown) => {
          assert.ok(e instanceof ProviderError, `got ${String(e)}`);
          assert.match(e.message, /larger than 33554432 bytes/, 'it says why the answer was refused');
          assert.match(e.message, /not sent again/, e.message);
          assert.match(e.message, /may still be billed/, e.message);
          assert.match(e.message, /counted in \.paper\/COSTS\.jsonl/);
          assert.doesNotMatch(e.message, /could not reach/, 'the server was reached');
          assert.equal(e.mayHaveBilled, true);
          return true;
        });
        assert.equal(hits(), 1, 'one billed generation was asked for');
      });
      const rows = costRows(root);
      assert.equal(rows.length, 1, JSON.stringify(rows));
      assert.equal(rows[0]!['estimated'], true);
      assert.equal(rows[0]!['outputTokens'], 10_000, 'the write role\'s expected output');
    });
  }
}

test('a POST whose answer is refused for the length its head declares is marked as one that may be billed, and a second ask of it is refused', async () => {
  let hits = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      hits += 1;
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': '5000' });
      res.flushHeaders();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    await withNetworkEnv({ NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' }, async () => {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/messages`;
      const f = chokepointFetch({ source: 'generic', purpose: 'model', timeoutMs: 5_000, maxBodyBytes: 100, untrusted: false });
      const first = await f(url, { method: 'POST', body: '{}' }).then(() => null, (e: unknown) => e);
      assert.ok(first instanceof ResponseTooLargeError, `got ${String(first)}`);
      assert.equal(mayHaveReachedServer(first), true, 'the server answered it, so it may be billed');
      const again = await f(url, { method: 'POST', body: '{}' }).then(() => null, (e: unknown) => e);
      assert.ok(again instanceof RequestNotResentError, `got ${String(again)}`);
      assert.equal(again.cause, first);
      assert.equal(mayHaveReachedServer(again), true);
      assert.equal(hits, 1, 'the second ask never left');
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

// Only a model's request is billed. A registry's answer or a PDF that is
// refused for its size is a failed lookup: it is sent no differently, and
// nothing is charged.
test('a GET whose answer is refused for its size is a failed lookup: asked as before, refused with the same error, and charged nothing', async () => {
  let hits = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      hits += 1;
      res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': '5000' });
      res.flushHeaders();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    await withNetworkEnv({ NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' }, async () => {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/paper.pdf`;
      // The SDK's fetch: a GET may be asked again, so the second ask reaches the server.
      const f = chokepointFetch({ source: 'generic', timeoutMs: 5_000, maxBodyBytes: 100, untrusted: false });
      for (const ask of [1, 2]) {
        const e = await f(url).then(() => null, (err: unknown) => err);
        assert.ok(e instanceof ResponseTooLargeError, `ask ${ask}: got ${String(e)}`);
        assert.equal(e.limitBytes, 100);
      }
      assert.equal(hits, 2, 'a GET is not refused as one that may be billed');
      // fetch(): one attempt, the same error, and no cost row.
      hits = 0;
      const e = await httpFetch(url, { source: 'generic', noCache: true, untrusted: false, maxBodyBytes: 100 }).then(() => null, (err: unknown) => err);
      assert.ok(e instanceof ResponseTooLargeError, `got ${String(e)}`);
      assert.equal(e.limitBytes, 100);
      assert.equal(hits, 1, 'a size refusal is not retried');
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
  assert.deepEqual(costRows(root), [], 'a lookup is not a model call');
});

// A request that never left the machine is not billed. The SDK's failure for
// it was reported as "broke after the request was sent", and charged.
const ANTHROPIC_HOST_TEXT = /could not reach the Anthropic API/;

/** What `complete()` throws for a call to the Anthropic API at `baseUrl`. */
async function anthropicFailure(baseUrl: string): Promise<ProviderError> {
  _setGeneratorForTest(anthropicGenerator({ apiKey: 'sk-ant-test', baseUrl }));
  try {
    await complete(ASK);
  } catch (e) {
    assert.ok(e instanceof ProviderError, `got ${String(e)}`);
    return e;
  }
  return assert.fail('the call should have failed');
}

/** `e` says that the request could not reach the API, `detail` says what failed, and nothing was charged. */
function assertNeverSent(e: ProviderError, detail: RegExp): void {
  assert.equal(e.kind, 'connection');
  assert.match(e.message, ANTHROPIC_HOST_TEXT);
  assert.match(e.message, detail);
  assert.doesNotMatch(e.message, /may still be billed|not sent again|broke after the request was sent/);
  assert.equal(e.mayHaveBilled, false);
  assert.deepEqual(costRows(root), [], 'a request that never left the machine is not charged');
}

interface Listener { port: number; requests: () => number; connections: () => number }

/** Start `server` on 127.0.0.1, count what reaches it, and close it after `fn`. */
async function listening<T>(server: ReturnType<typeof createServer> | ReturnType<typeof createTlsServer>, fn: (l: Listener) => Promise<T>): Promise<T> {
  let requests = 0;
  let connections = 0;
  server.on('request', (_req, res: ServerResponse) => { requests += 1; res.end('{}'); });
  server.on('connection', () => { connections += 1; });
  // A client that refuses the server's answer hangs up; that is no failure of the test.
  server.on('tlsClientError', () => { /* the refusal under test */ });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    return await withNetworkEnv({ NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' }, () =>
      fn({ port: (server.address() as AddressInfo).port, requests: () => requests, connections: () => connections }));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
}

test('an https address that a plain http server holds is a call that never left, and is not charged', async () => {
  await listening(createServer(), async (l) => {
    assertNeverSent(await anthropicFailure(`https://127.0.0.1:${l.port}`), /wrong version number|SSL/i);
    assert.ok(l.connections() >= 1, 'the server was reached at the TCP level, so the failure is the handshake');
    assert.equal(l.requests(), 0, 'no request was read');
  });
});

test('a server whose certificate is refused is a call that never left, and is not charged', async () => {
  const tls = (name: string): Buffer => readFileSync(fileURLToPath(new URL(`./fixtures/tls/${name}`, import.meta.url)));
  await listening(createTlsServer({ key: tls('key.pem'), cert: tls('cert.pem') }), async (l) => {
    assertNeverSent(await anthropicFailure(`https://127.0.0.1:${l.port}`), /self[- ]signed/i);
    assert.ok(l.connections() >= 1, 'the server was reached at the TCP level, so the failure is the certificate');
    assert.equal(l.requests(), 0, 'no request was read');
  });
});

for (const status of [403, 407, 502]) {
  test(`a proxy that refuses the tunnel with ${status} is a call that never left, and is not charged`, async () => {
    const proxy = await startFakeProxy({ onConnect: { refuse: status } satisfies ConnectBehaviour });
    try {
      await withNetworkEnv({ HTTPS_PROXY: proxy.url, https_proxy: proxy.url }, async () => {
        const e = await anthropicFailure('https://llm.example.invalid');
        assertNeverSent(e, new RegExp(`proxy refused .*\\(HTTP ${status}\\)`));
      });
      const connects = proxy.requestLines.filter((l) => l.startsWith('CONNECT '));
      assert.deepEqual(connects, ['CONNECT llm.example.invalid:443 HTTP/1.1'], 'the tunnel was asked for once: a refusal does not change on a second ask');
    } finally {
      await proxy.close();
    }
  });
}

// A failure that asking the same server again cannot change is not asked for
// again: the second ask is answered with that failure itself, for any method,
// without a connection. It is the failure of a request that never left, so it
// is not wrapped as one that may have reached the server.
test('a server whose certificate was refused is not asked again: the second ask of its address, by any method, gets the same failure', async () => {
  const tls = (name: string): Buffer => readFileSync(fileURLToPath(new URL(`./fixtures/tls/${name}`, import.meta.url)));
  await listening(createTlsServer({ key: tls('key.pem'), cert: tls('cert.pem') }), async (l) => {
    const sdkFetch = chokepointFetch({ source: 'generic', purpose: 'model', timeoutMs: 5_000, maxBodyBytes: 1024, untrusted: false });
    const url = `https://127.0.0.1:${l.port}/v1/messages`;
    const ask = (method: string): Promise<unknown> => sdkFetch(url, { method, ...(method === 'POST' ? { body: '{}' } : {}) }).then(() => null, (e: unknown) => e);
    const first = await ask('POST');
    assert.match(String((first as { code?: unknown } | null)?.code), /SELF_SIGNED/, String(first));
    const connected = l.connections();
    assert.ok(connected >= 1, 'the first ask reached the server at the TCP level');
    for (const method of ['POST', 'GET', 'HEAD']) {
      const again = await ask(method);
      assert.equal(again, first, `${method}: the failure is handed back unchanged, not wrapped as a request that may have been sent`);
      assert.ok(!(again instanceof RequestNotResentError), method);
    }
    assert.equal(l.connections(), connected, 'no further connection was made');
    assert.equal(l.requests(), 0, 'no request was read');
    // The failure is the address's: another server is asked as usual.
    await listening(createServer(), async (other) => {
      const res = await sdkFetch(`http://127.0.0.1:${other.port}/v1/messages`, { method: 'POST', body: '{}' });
      assert.equal(res.status, 200);
      assert.equal(other.requests(), 1);
    });
  });
});

// A call that never left the machine was charged an estimate, as if it had
// reached the model: a certificate that is refused, or an https address that a
// plain http server holds, and the ledger grew by five rows a run until the
// paper was locked at its cap with the model never asked.
test('a wave write against an https address that a plain http server holds charges nothing, run after run', async () => {
  const slugs = ['s1', 's2', 's3', 's4', 's5'] as const;
  const dir = wavePaper('pensmith-never-sent-', slugs);
  const data = mkdtempSync(path.join(tmpdir(), 'pensmith-never-sent-data-'));
  try {
    await listening(createServer(), async (l) => {
      mkdirSync(path.join(data, 'pensmith'), { recursive: true });
      writeFileSync(path.join(data, 'pensmith', 'runtime.json'), JSON.stringify({
        $schemaVersion: 1,
        providers: { anthropic: { name: 'anthropic', apiKeyEnv: 'ANTHROPIC_API_KEY', baseUrl: `https://127.0.0.1:${l.port}` } },
      }));
      // Nothing of the shell's proxy settings may stand between the CLI and this server.
      const env = {
        XDG_DATA_HOME: data,
        ANTHROPIC_API_KEY: 'sk-ant-not-sent',
        PENSMITH_NO_LLM: undefined, PENSMITH_COST_CAP_USD: undefined,
        PENSMITH_TEST_CASSETTES: undefined,
        HTTPS_PROXY: undefined, https_proxy: undefined, HTTP_PROXY: undefined, http_proxy: undefined, ALL_PROXY: undefined, all_proxy: undefined,
        NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1',
      };
      for (let run = 1; run <= 3; run += 1) {
        const r = await cliAsync(dir, ['write'], env);
        assert.notEqual(r.status, 0, `run ${run}: stdout=${r.stdout} stderr=${r.stderr}`);
        for (const [i, slug] of slugs.entries()) {
          assert.match(r.stderr, new RegExp(`section ${i + 1} \\(${slug}\\):[^\\n]*could not reach the Anthropic API`), `run ${run}: section ${i + 1} says the API could not be reached\n${r.stderr}`);
        }
        assert.doesNotMatch(r.stderr, /may still be billed/, `run ${run}`);
        assert.deepEqual(costRows(dir), [], `run ${run}: nothing reached the model, so nothing is charged`);
      }
      assert.equal(l.requests(), 0, 'the server read no request');
      assert.ok(l.connections() >= 1, 'the CLI did go to this server, so what is shown is a refused handshake and not a refusal before any request');
      const lines = egressLines(egressLogOf(dir));
      assert.ok(lines.length >= 1, 'the request was logged');
      assert.ok(lines.every((x) => x.host === `127.0.0.1:${l.port}` && x.purpose === 'model'), `only the configured host was asked: ${JSON.stringify(lines)}`);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(data, { recursive: true, force: true });
  }
});

// A failure that is not provably unsent stays charged: the server read the
// request and answered with something that is not HTTP.
test('an answer that is not HTTP, after the API read the request, is sent once and charged its estimate', async () => {
  let requests = 0;
  const sockets = new Set<Socket>();
  const server = createRawServer((sock) => {
    sockets.add(sock);
    let head = '';
    sock.on('data', (chunk) => {
      head += chunk.toString('latin1');
      if (!head.includes('\r\n\r\n') || !head.includes('POST /v1/messages')) return;
      requests += 1;
      head = '';
      sock.end('this is not an HTTP answer\r\n\r\n');
    });
    sock.on('error', () => { /* the client may hang up */ });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    await withNetworkEnv({ NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' }, async () => {
      const e = await anthropicFailure(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      assert.match(e.message, /may still be billed/, e.message);
      assert.equal(e.mayHaveBilled, true);
    });
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise<void>((r) => server.close(() => r()));
  }
  assert.equal(requests, 1, 'the SDK was not let send it again');
  const rows = costRows(root);
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0]!['estimated'], true);
});

// The SDK obeys `x-should-retry` before its own status rules, so the fetch it
// is given says "do not retry" on a POST a server answered with a 5xx, and the
// next ask of that POST is refused in case the SDK does not obey.
test('a POST answered with a 5xx is marked not to be retried, and a second ask of it is refused as one that may be billed', async () => {
  const answers = new Map<string, number>([['/500', 500], ['/503', 503], ['/529', 529], ['/400', 400]]);
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(answers.get(req.url ?? '') ?? 200, { 'content-type': 'application/json', 'x-should-retry': 'true' });
      res.end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    await withNetworkEnv({ NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' }, async () => {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const fresh = () => chokepointFetch({ source: 'generic', timeoutMs: 5_000, maxBodyBytes: 1024, untrusted: false });
      const shouldRetry = async (method: string, path: string): Promise<string | null> => {
        const res = await fresh()(`${base}${path}`, { method, ...(method === 'POST' ? { body: '{}' } : {}) });
        return res.headers.get('x-should-retry');
      };
      assert.equal(await shouldRetry('POST', '/503'), 'false', 'a gateway\'s own "retry" is overridden: it may have sent the 5xx after the model worked');
      assert.equal(await shouldRetry('POST', '/500'), 'false');
      assert.equal(await shouldRetry('POST', '/529'), 'true', 'a 529 is the server too busy to start; the SDK may retry it');
      assert.equal(await shouldRetry('POST', '/400'), 'true', 'only a 5xx is touched');
      assert.equal(await shouldRetry('GET', '/503'), 'true', 'a GET may be sent twice');

      const f = fresh();
      assert.equal((await f(`${base}/503`, { method: 'POST', body: '{}' })).status, 503);
      const again = await f(`${base}/503`, { method: 'POST', body: '{}' }).then(() => null, (e: unknown) => e);
      assert.ok(again instanceof RequestNotResentError, `got ${String(again)}`);
      assert.equal(mayHaveReachedServer(again), true, 'the server answered it, so it may be billed');
      // What the refusal names is the server's answer, which is itself a request that reached it.
      const answered = again.cause;
      assert.ok(answered instanceof ServerAnsweredError, `got ${String(answered)}`);
      assert.equal(answered.status, 503);
      assert.equal(mayHaveReachedServer(answered), true, 'the answer says so without what wraps it');
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test('a POST is retried only when the failure proves nothing reached the server', async () => {
  const prev: Dispatcher = getGlobalDispatcher();
  const agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  const counts: Record<string, number> = {};
  const answer = (p: string, first: () => void, then: { status: number } = { status: 200 }): void => {
    counts[p] = 0;
    agent.get('https://api.example.org').intercept({ path: p, method: 'POST' }).reply(() => {
      counts[p]! += 1;
      if (counts[p] === 1) first();
      return { statusCode: then.status, data: '{}' };
    }).persist();
  };
  const fail = (code: string) => () => { throw Object.assign(new Error(code), { code }); };
  try {
    // A 429 was refused before any work; a name that did not resolve, or a
    // connection that was never made, reached nobody.
    agent.get('https://api.example.org').intercept({ path: '/429', method: 'POST' }).reply(429, '{}', { headers: { 'retry-after': '0' } });
    agent.get('https://api.example.org').intercept({ path: '/429', method: 'POST' }).reply(200, '{}');
    for (const code of ['ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']) {
      agent.get('https://api.example.org').intercept({ path: `/${code}`, method: 'POST' }).replyWithError(Object.assign(new Error(code), { code }));
      agent.get('https://api.example.org').intercept({ path: `/${code}`, method: 'POST' }).reply(200, '{}');
    }
    const post = (p: string) => httpFetch(`https://api.example.org${p}`, { method: 'POST', body: '{}', source: 'generic', noCache: true, untrusted: false });
    assert.equal((await post('/429')).status, 200);
    assert.equal((await post('/ENOTFOUND')).status, 200);
    assert.equal((await post('/EAI_AGAIN')).status, 200);
    assert.equal((await post('/UND_ERR_CONNECT_TIMEOUT')).status, 200);
    // A reset or a socket that closed mid-request may come after the server read it.
    for (const code of ['ECONNRESET', 'UND_ERR_SOCKET', 'ETIMEDOUT']) {
      answer(`/${code}`, fail(code));
      await assert.rejects(post(`/${code}`));
      assert.equal(counts[`/${code}`], 1, code);
    }
  } finally {
    setGlobalDispatcher(prev);
    await agent.close();
  }
});

for (const failure of ['reset', 500] as const) {
  test(`the GPTZero POST of the paper is sent once when it fails (${failure})`, async () => {
    const prev: Dispatcher = getGlobalDispatcher();
    const agent = new MockAgent();
    agent.disableNetConnect();
    setGlobalDispatcher(agent);
    process.env['GPTZERO_API_KEY'] = 'gptzero-dummy-key';
    let hits = 0;
    agent.get('https://api.gptzero.me').intercept({ path: () => true, method: 'POST' }).reply(() => {
      hits += 1;
      if (failure === 'reset') throw Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' });
      return { statusCode: 500, data: '{}' };
    }).persist();
    try {
      const score = await scoreHonestyWithOptions('Some paper text to score.', { consentGranted: true, disclosed: true, paperRoot: root });
      assert.equal(score, null);
      assert.equal(hits, 1);
      // A connection lost after the request was sent may still be billed, so
      // the cap is charged the score's estimate; an error answer is not.
      const rows = costRows(root);
      if (failure === 'reset') {
        assert.equal(rows.length, 1, JSON.stringify(rows));
        assert.equal(rows[0]!['scopeId'], 'honesty-gptzero');
        assert.equal(rows[0]!['costUsd'], 0.02);
        assert.equal(rows[0]!['estimated'], true);
      } else {
        assert.deepEqual(rows, []);
      }
    } finally {
      setGlobalDispatcher(prev);
      await agent.close();
    }
  });
}

// The score is a billed POST too: an answer to it that is refused for its size
// is one the service may have worked on, so the cap is charged its estimate.
test('the GPTZero POST of the paper is charged its estimate when its answer is refused for its size, and sent once', async () => {
  const prev: Dispatcher = getGlobalDispatcher();
  const agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  process.env['GPTZERO_API_KEY'] = 'gptzero-dummy-key';
  let hits = 0;
  agent.get('https://api.gptzero.me').intercept({ path: () => true, method: 'POST' }).reply(() => {
    hits += 1;
    return { statusCode: 200, data: '{}', responseOptions: { headers: { 'content-type': 'application/json', 'content-length': '999999999' } } };
  }).persist();
  try {
    const score = await scoreHonestyWithOptions('Some paper text to score.', { consentGranted: true, disclosed: true, paperRoot: root });
    assert.equal(score, null);
    assert.equal(hits, 1);
    const rows = costRows(root);
    assert.equal(rows.length, 1, JSON.stringify(rows));
    assert.equal(rows[0]!['scopeId'], 'honesty-gptzero');
    assert.equal(rows[0]!['costUsd'], 0.02);
    assert.equal(rows[0]!['estimated'], true);
  } finally {
    setGlobalDispatcher(prev);
    await agent.close();
  }
});

// tests/model-post-once.test.ts — a billed POST is sent once.
//
// http.ts retried 429 and 5xx answers and socket resets for any method, five
// attempts in all. A model POST is a billed generation, so one complete() on
// an OpenAI-compatible server behind a proxy that timed out (504) or hung up
// (reset) started five generations; the step then failed and COSTS.jsonl got
// no row, so the cost cap never saw that spend. The GPTZero POST went the same
// way. Only a failure that proves nothing reached the server (a 429, no
// address, no connection) is retried for a POST now. The Anthropic SDK still
// retries its own answers (429, 529, 5xx); a POST that may have reached the
// API is not handed back to it, and an attempt that may have been billed with
// no usage reported is charged its estimate.

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MockAgent, setGlobalDispatcher, getGlobalDispatcher, type Dispatcher } from 'undici';
import { complete, _setGeneratorForTest, ProviderError } from '../bin/lib/anthropic.js';
import { fetch as httpFetch } from '../bin/lib/http.js';
import { anthropicGenerator } from '../bin/lib/generators/anthropic.js';
import { openAiGenerator } from '../bin/lib/generators/openai.js';
import { scoreHonestyWithOptions } from '../bin/lib/honesty.js';
import { withNetworkEnv } from './lib/net-harness.js';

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

function costRows(): Array<Record<string, unknown>> {
  const file = path.join(root, '.paper', 'COSTS.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
}

type Failure = 'reset' | 500 | 502 | 504;

/**
 * A local server that reads each request's whole body and then fails as
 * `failure` says, counting the requests. `fn` gets its base URL.
 */
async function failingServer<T>(failure: Failure, fn: (base: string, hits: () => number) => Promise<T>): Promise<T> {
  let hits = 0;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    req.resume();
    req.on('end', () => {
      hits += 1;
      if (failure === 'reset') {
        req.socket.destroy();
        return;
      }
      res.writeHead(failure, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { type: 'api_error', message: 'upstream failed' } }));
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

for (const failure of ['reset', 500, 502, 504] as const) {
  test(`an OpenAI-compatible server that fails (${failure}) after reading the request is sent it once`, async () => {
    await failingServer(failure, async (base, hits) => {
      _setGeneratorForTest(openAiGenerator({ apiKey: 'sk-openai-test', baseUrl: `${base}/v1` }));
      await assert.rejects(complete(ASK), (e: unknown) => {
        assert.ok(e instanceof ProviderError, `got ${String(e)}`);
        assert.match(e.message, /not sent again/, e.message);
        if (failure === 'reset') assert.doesNotMatch(e.message, /could not reach/, 'the server was reached');
        else assert.equal(e.status, failure);
        if (failure !== 500) assert.match(e.message, /may still be billed/);
        return true;
      });
      assert.equal(hits(), 1, 'one billed generation was asked for');
    });
    if (failure === 500) {
      assert.equal(costRows().length, 0, 'the server answered that it failed; nothing is charged');
    } else {
      // A broken connection, or a gateway answering for the model behind it:
      // the model may have worked on it, and nothing says what it used, so
      // its estimate is charged.
      const rows = costRows();
      assert.equal(rows.length, 1, JSON.stringify(rows));
      assert.equal(rows[0]!['estimated'], true);
      assert.ok(Number(rows[0]!['outputTokens']) > 0);
    }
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
  const rows = costRows();
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0]!['estimated'], true);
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
      const rows = costRows();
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

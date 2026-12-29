// tests/http-pacing.test.ts — requests are paced as each registry publishes its
// limits, and a registry that asks for a pause gets it from every request.
//
// Real sessions lost citations and searches to HTTP 429: Crossref was asked up
// to thirteen times in one second, and each request retried a 429 on its own
// within about three seconds.
//
// The real transport runs against an undici MockAgent (mock-registries.ts) on
// a mocked clock: every timer and Date.now() are virtual, so a pause of a
// minute takes no time here.

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { _resetBucketsForTest, fetch as httpFetch, type HttpResponse, type HttpSource } from '../bin/lib/http.js';
import * as openalex from '../bin/lib/sources/openalex.js';
import { lookupDoi as crossrefLookup } from '../bin/lib/sources/crossref.js';
import { lookupDoi as doiOrgLookup } from '../bin/lib/sources/doi-content.js';
import { JSON_HEADERS, useMockRegistries } from './lib/mock-registries.js';

const agent = useMockRegistries('pensmith-http-pacing-');

interface Sent { at: number; path: string }

interface Answer { status?: number; headers?: Record<string, string>; body?: string }

/**
 * Answer every GET to `origin` with `answer(n, path)` (n counts from 1), after
 * `delayMs`, and keep when each request arrived.
 */
function serve(origin: string, answer: (n: number, path: string) => Answer = () => ({}), delayMs = 0): Sent[] {
  const sent: Sent[] = [];
  const reply = agent().get(origin).intercept({ path: () => true, method: 'GET' }).reply((o) => {
    sent.push({ at: Date.now(), path: String(o.path) });
    const a = answer(sent.length, String(o.path));
    return { statusCode: a.status ?? 200, data: a.body ?? '{}', responseOptions: { headers: { ...JSON_HEADERS, ...a.headers } } };
  });
  (delayMs > 0 ? reply.delay(delayMs) : reply).persist();
  return sent;
}

/**
 * Let real input and output go on, without moving the mocked clock, until no
 * file operation is under way: on a busy machine one can take as long as many
 * ticks, and the clock would run on while nothing was waited for.
 */
const breathe = async (): Promise<void> => {
  do {
    for (let i = 0; i < 4; i++) await new Promise<void>((r) => setImmediate(r));
  } while (process.getActiveResourcesInfo().some((r) => r.startsWith('FSReq')));
};

/** Everything written to stderr while `fn` runs. */
async function stderrOf(fn: () => Promise<unknown>): Promise<string[]> {
  const printed: string[] = [];
  const stderr = mock.method(process.stderr, 'write', (chunk: unknown) => { printed.push(String(chunk)); return true; });
  try {
    await fn();
  } finally {
    stderr.mock.restore();
  }
  return printed;
}

/** Move the mocked clock on, 10 ms at a time, until `p` settles. */
async function onTheClock<T>(p: Promise<T>): Promise<T> {
  let settled = false;
  p.then(() => { settled = true; }, () => { settled = true; });
  // Ten virtual minutes: far past anything a command waits, so a hang is a failure here.
  for (let ticks = 0; !settled && ticks < 60_000; ticks++) {
    await breathe();
    if (!settled) mock.timers.tick(10);
  }
  assert.ok(settled, 'the requests did not end within ten minutes of the clock');
  return p;
}

/** A test on the mocked clock, which starts at a round time. */
function clocked(name: string, fn: () => Promise<void>): void {
  test(name, async () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 });
    try {
      await fn();
    } finally {
      mock.timers.reset();
    }
  });
}

const gaps = (sent: readonly Sent[]): number[] => sent.slice(1).map((s, i) => s.at - sent[i]!.at);
const atLeast = (sent: readonly Sent[], ms: number): void => {
  assert.ok(gaps(sent).every((g) => g >= ms), `requests closer than ${ms} ms: ${gaps(sent).join(', ')}`);
};

const CROSSREF = 'https://api.crossref.org';
const get = (url: string): Promise<HttpResponse> => httpFetch(url, { source: 'crossref', noCache: true });
const lookups = (n: number): Array<Promise<HttpResponse>> => Array.from({ length: n }, (_, i) => get(`${CROSSREF}/works/10.5555%2Fl${i}`));
const queries = (n: number): Array<Promise<HttpResponse>> => Array.from({ length: n }, (_, i) => get(`${CROSSREF}/works?query=q${i}`));
const statusOf = (r: PromiseSettledResult<HttpResponse>): unknown => (r.status === 'fulfilled' ? r.value.status : (r.reason as { status?: number }).status);

// ---- the published limits ----

clocked('anonymous Crossref lookups are one at a time, five a second at most', async () => {
  const sent = serve(CROSSREF, () => ({}), 300);
  await onTheClock(Promise.all(lookups(6)));
  assert.equal(sent.length, 6);
  atLeast(sent, 300); // one at a time: the next starts when the last has been answered

});

clocked('anonymous Crossref lookups do not burst past five a second when answers are quick', async () => {
  const sent = serve(CROSSREF);
  await onTheClock(Promise.all(lookups(8)));
  atLeast(sent, 200);
});

clocked('Crossref queries are a kind of their own, one a second, and a lookup does not queue behind them', async () => {
  const sent = serve(CROSSREF);
  await onTheClock(Promise.all([...queries(3), ...lookups(1)]));
  const asked = sent.filter((s) => s.path.startsWith('/works?'));
  atLeast(asked, 1000);
  const lookup = sent.find((s) => s.path.startsWith('/works/'))!;
  assert.ok(lookup.at < asked[1]!.at, 'the lookup waited for the queries');
});

clocked('anonymous Crossref has one request open at a time, a query or a lookup', async () => {
  let open = 0;
  let most = 0;
  agent().get(CROSSREF).intercept({ path: () => true, method: 'GET' }).reply(() => {
    most = Math.max(most, ++open);
    return { statusCode: 200, data: '{}', responseOptions: { headers: JSON_HEADERS } };
  }).delay(400).persist();
  const answered = [...queries(2), ...lookups(4)].map((p) => p.then(() => { open -= 1; }));
  await onTheClock(Promise.all(answered));
  assert.equal(most, 1, `${most} requests were open together`);
});

clocked('with a contact address Crossref takes three lookups at a time, ten a second', async () => {
  process.env['PENSMITH_CONTACT_EMAIL'] = 'someone@example.org';
  const sent = serve(CROSSREF, () => ({}), 1000);
  await onTheClock(Promise.all(lookups(6)));
  atLeast(sent, 100);
  assert.ok(sent[2]!.at - sent[0]!.at < 1000, 'three are open together');
  assert.ok(sent[3]!.at - sent[0]!.at >= 1000, 'a fourth waits for one of them');
});

clocked('DataCite takes a burst, and 500 requests in any five minutes', async () => {
  const sent = serve('https://api.datacite.org');
  await onTheClock(Promise.all(Array.from({ length: 502 }, (_, i) =>
    httpFetch(`https://api.datacite.org/dois/10.5555%2Fd${i}`, { source: 'datacite', noCache: true }))));
  assert.ok(sent[40]!.at - sent[0]!.at < 1000, 'no spacing within the allowance');
  assert.ok(sent[500]!.at - sent[0]!.at >= 300_000, `the 501st was sent after ${sent[500]!.at - sent[0]!.at} ms`);
});

clocked('a redirect from doi.org to Crossref counts against Crossref', async () => {
  serve('https://doi.org', (_n, path) => ({ status: 302, headers: { location: `${CROSSREF}/works${path}/transform` }, body: '' }));
  const sent = serve(CROSSREF, () => ({ status: 404 }));
  await onTheClock(Promise.all([doiOrgLookup('10.5555/r1'), doiOrgLookup('10.5555/r2'), crossrefLookup('10.5555/r3')]));
  assert.equal(sent.length, 3);
  atLeast(sent, 200);
});

// ---- the answer's own headers ----

clocked('a lower limit in an answer is followed, and a higher or unreadable one is not', async () => {
  const headers = (limit: string, interval: string): Record<string, string> => ({ 'x-rate-limit-limit': limit, 'x-rate-limit-interval': interval });
  const sent = serve(CROSSREF, (n) => ({ headers: n === 1 ? headers('1', '2s') : n === 2 ? headers('900', '1s') : headers('all', 'day') }));
  await onTheClock(Promise.all(lookups(5)));
  atLeast(sent, 2000);
});

clocked('an absurd limit in an answer cannot hold a command', async () => {
  const sent = serve(CROSSREF, () => ({ headers: { 'x-rate-limit-limit': '1', 'x-rate-limit-interval': '99999s', 'x-concurrency-limit': '0' } }));
  await onTheClock(Promise.all(lookups(3)));
  assert.ok(sent[2]!.at - sent[0]!.at <= 25_000, `three lookups took ${sent[2]!.at - sent[0]!.at} ms`);
});

// ---- after a 429 ----

clocked('after a 429 every lookup of that registry waits, one second then two, four and eight; five tries in all', async () => {
  const sent = serve(CROSSREF, () => ({ status: 429 }));
  const [first] = await onTheClock(Promise.allSettled([get(`${CROSSREF}/works/10.5555%2Fa`)]));
  assert.equal(statusOf(first!), 429);
  assert.equal(sent.length, 5);
  const waited = gaps(sent);
  [1000, 2000, 4000, 8000].forEach((ms, i) => assert.ok(waited[i]! >= ms && waited[i]! < ms * 1.5, `pause ${i + 1}: ${waited[i]} ms`));
});

clocked('a 429 whose Retry-After has already passed gets the pauses of one that names no time', async () => {
  let past = '';
  const sent = serve(CROSSREF, () => ({ status: 429, headers: { 'retry-after': past } }));
  for (past of ['0', new Date(Date.now() - 60_000).toUTCString()]) {
    _resetBucketsForTest();
    sent.length = 0;
    await onTheClock(Promise.allSettled([get(`${CROSSREF}/works/10.5555%2Fa`)]));
    assert.equal(sent.length, 5, past);
    [1000, 2000, 4000, 8000].forEach((ms, i) => assert.ok(gaps(sent)[i]! >= ms, `${past}: pause ${i + 1} was ${gaps(sent)[i]} ms`));
  }
});

clocked('one 429 with Retry-After pauses the queued lookups too, says so once, and no other registry waits', async () => {
  const sent = serve(CROSSREF, (n) => (n === 1 ? { status: 429, headers: { 'retry-after': '5' } } : {}));
  const other = serve('https://api.datacite.org');
  const stdout = mock.method(process.stdout, 'write');
  let printed: string[] = [];
  try {
    printed = await stderrOf(async () => {
      const all = await onTheClock(Promise.all([...lookups(4), httpFetch('https://api.datacite.org/dois/x', { source: 'datacite', noCache: true })]));
      assert.deepEqual(all.map((r) => r.status), [200, 200, 200, 200, 200]);
      assert.equal(stdout.mock.calls.filter((c) => String(c.arguments[0]).startsWith('pensmith')).length, 0, 'stdout is for JSON');
    });
  } finally {
    stdout.mock.restore();
  }
  assert.ok(sent[1]!.at - sent[0]!.at >= 5000, `the next lookup went ${sent[1]!.at - sent[0]!.at} ms after the 429`);
  assert.ok(other[0]!.at - sent[0]!.at < 1000, 'DataCite waited for Crossref');
  const notices = printed.filter((l) => l.includes('429'));
  assert.equal(notices.length, 1, printed.join(''));
  assert.match(notices[0]!, /^pensmith: Crossref .*5 s/);
});

clocked('a registry that goes on refusing costs about two minutes of pauses, then each request is sent once', async () => {
  const sent = serve(CROSSREF, () => ({ status: 429, headers: { 'retry-after': '60' } }));
  const started = Date.now();
  const all = await onTheClock(Promise.allSettled(lookups(10)));
  assert.deepEqual(all.map(statusOf), Array(10).fill(429));
  const held = Date.now() - started;
  assert.ok(held >= 120_000 && held < 130_000, `the command was held ${held} ms`);
  assert.ok(sent.length <= 12, `${sent.length} requests for ten lookups`);
});

// ---- all the pauses of one command ----

/** One lookup at each of five registries, each with its own limits and pauses. */
const REGISTRY_LOOKUPS: ReadonlyArray<readonly [origin: string, path: string, source: HttpSource]> = [
  [CROSSREF, '/works/10.5555%2Fa', 'crossref'],
  ['https://api.openalex.org', '/works/W1', 'openalex'],
  ['https://api.datacite.org', '/dois/10.5555%2Fa', 'datacite'],
  ['https://eutils.ncbi.nlm.nih.gov', '/entrez/eutils/esummary.fcgi?db=pubmed&id=1', 'pubmed'],
  ['https://openlibrary.org', '/isbn/9780000000002.json', 'openlibrary'],
];
const lookUp = ([origin, path, source]: (typeof REGISTRY_LOOKUPS)[number]): Promise<HttpResponse> =>
  httpFetch(`${origin}${path}`, { source, noCache: true });
const refuseForAMinute = (): Answer => ({ status: 429, headers: { 'retry-after': '60' } });

clocked('registries that refuse one after another stop at five minutes of pauses in one command', async () => {
  const sent = REGISTRY_LOOKUPS.map(([origin]) => serve(origin, refuseForAMinute));
  const started = Date.now();
  for (const registry of REGISTRY_LOOKUPS.slice(0, 4)) {
    const [answer] = await onTheClock(Promise.allSettled([lookUp(registry)]));
    assert.equal(statusOf(answer!), 429);
  }
  const held = Date.now() - started;
  assert.ok(held >= 300_000 && held < 310_000, `the command was held ${held} ms`);
  assert.deepEqual(sent.map((s) => s.length), [3, 3, 2, 1, 0], 'requests at each registry');

  // The next command starts with nothing remembered.
  _resetBucketsForTest();
  await onTheClock(Promise.allSettled([lookUp(REGISTRY_LOOKUPS[4]!)]));
  assert.equal(sent[4]!.length, 3);
});

clocked('pauses that run at the same time are counted once, so each registry still gets both of its own', async () => {
  const sent = REGISTRY_LOOKUPS.map(([origin]) => serve(origin, (n) => (n <= 2 ? refuseForAMinute() : {})));
  const started = Date.now();
  const all = await onTheClock(Promise.all(REGISTRY_LOOKUPS.map(lookUp)));
  assert.deepEqual(all.map((r) => r.status), [200, 200, 200, 200, 200]);
  assert.deepEqual(sent.map((s) => s.length), [3, 3, 3, 3, 3]);
  assert.ok(Date.now() - started < 130_000);
});

// ---- a search registry that asks for a minute ----

clocked('a search registry that asks for a minute once loses no query', async () => {
  const sent = serve('https://api.openalex.org', (n) => (n === 1
    ? { status: 429, headers: { 'retry-after': '60' } }
    : { body: JSON.stringify({ results: [] }) }));
  const answers = await onTheClock(Promise.all([openalex.search('tides'), openalex.search('dunes'), openalex.search('kelp')]));
  assert.deepEqual(answers, [[], [], []]);
  assert.equal(sent.length, 4);
  assert.ok(sent[1]!.at - sent[0]!.at >= 60_000);
});

clocked('a Retry-After of 75 seconds is waited for, by a lookup too', async () => {
  const sent = serve(CROSSREF, (n) => (n === 1 ? { status: 429, headers: { 'retry-after': '75' } } : {}));
  const answer = await onTheClock(get(`${CROSSREF}/works/10.5555%2Fa`));
  assert.equal(answer.status, 200);
  assert.ok(sent[1]!.at - sent[0]!.at >= 75_000);
});

const s2Searches = (n: number, key: string | undefined): Array<Promise<HttpResponse>> => Array.from({ length: n }, (_, i) =>
  httpFetch(`https://api.semanticscholar.org/graph/v1/paper/search?query=q${i}`, {
    source: 'semanticscholar', noCache: true,
    ...(key ? { headers: { 'x-api-key': key } } : {}),
  }));

/** How long six Semantic Scholar searches that are all refused take, with `key` or none. */
async function refusedS2(key: string | undefined): Promise<number> {
  serve('https://api.semanticscholar.org', () => ({ status: 429 }));
  const started = Date.now();
  const all = await onTheClock(Promise.allSettled(s2Searches(6, key)));
  assert.deepEqual(all.map(statusOf), Array(6).fill(429));
  return Date.now() - started;
}

clocked("Semantic Scholar's shared pool gets fifteen seconds of pauses from a search without a key", async () => {
  const held = await refusedS2(undefined);
  assert.ok(held < 30_000, `the searches were held ${held} ms`);
});

clocked('with a key, Semantic Scholar searches get the pauses every registry gets', async () => {
  const held = await refusedS2('not-a-real-key');
  assert.ok(held > 60_000 && held < 135_000, `the searches were held ${held} ms`);
});

// ---- the notices ----

clocked("a registry's pause is said once, and again only when one is over fifteen seconds", async () => {
  const waits = ['5', '5', '15', '20', '5'];
  serve(CROSSREF, (n) => (waits[n - 1] ? { status: 429, headers: { 'retry-after': waits[n - 1]! } } : {}));
  const other = serve('https://api.datacite.org', (n) => (n === 1 ? { status: 429, headers: { 'retry-after': '5' } } : {}));
  const printed = await stderrOf(() => onTheClock(Promise.all([
    ...lookups(3),
    httpFetch('https://api.datacite.org/dois/x', { source: 'datacite', noCache: true }),
  ])));
  assert.equal(other.length, 2);
  const crossref = printed.filter((l) => l.startsWith('pensmith: Crossref'));
  assert.equal(crossref.length, 2, printed.join(''));
  assert.match(crossref[0]!, / 5 s/);
  assert.match(crossref[1]!, / 20 s/);
  assert.equal(printed.filter((l) => l.startsWith('pensmith: DataCite')).length, 1);
});

// ---- a 503 that says when to come back ----

clocked('a 503 with Retry-After pauses the registry as a 429 does, within the same budget', async () => {
  const sent = serve(CROSSREF, () => ({ status: 503, headers: { 'retry-after': '30' } }));
  const started = Date.now();
  let all: Array<PromiseSettledResult<HttpResponse>> = [];
  const printed = await stderrOf(async () => { all = await onTheClock(Promise.allSettled(lookups(50))); });
  assert.deepEqual(all.map(statusOf), Array(50).fill(503));
  const held = Date.now() - started;
  assert.ok(held < 140_000, `fifty lookups were held ${held} ms`);
  assert.equal(sent.length, 54, 'five tries of the first, then one each');
  const notices = printed.filter((l) => l.startsWith('pensmith: Crossref'));
  assert.equal(notices.length, 4, 'each of the four pauses of 30 s is over fifteen seconds');
  assert.match(notices[0]!, /503.*30 s/);
});

clocked('after a 503 with Retry-After the queued lookups wait the same pause', async () => {
  const sent = serve(CROSSREF, (n) => (n === 1 ? { status: 503, headers: { 'retry-after': '10' } } : {}));
  const all = await onTheClock(Promise.all(lookups(3)));
  assert.deepEqual(all.map((r) => r.status), [200, 200, 200]);
  assert.ok(sent[1]!.at - sent[0]!.at >= 10_000);
});

clocked('a 503 without Retry-After holds no other request', async () => {
  const sent = serve(CROSSREF, (n) => (n === 1 ? { status: 503 } : {}), 0);
  const all = await onTheClock(Promise.all(lookups(3)));
  assert.deepEqual(all.map((r) => r.status), [200, 200, 200]);
  assert.ok(sent[2]!.at - sent[0]!.at < 1000, 'the others did not wait out a pause');
});

clocked('a 503 that asks for longer than any pause is not waited for', async () => {
  const sent = serve(CROSSREF, () => ({ status: 503, headers: { 'retry-after': '600' } }));
  const answer = await onTheClock(crossrefLookup('10.5555/a'));
  assert.equal(answer.kind, 'unavailable');
  assert.match((answer as { detail: string }).detail, /will answer again in about 10 minutes/);
  assert.equal(sent.length, 1);
});

// ---- a Retry-After longer than any pause ----

clocked("OpenAlex's used-up daily allowance stops the searches with the reason, and a lookup by DOI is still sent", async () => {
  const sent = serve('https://api.openalex.org', (_n, path) => (path.includes('search=')
    ? { status: 429, headers: { 'retry-after': String(3 * 3600) }, body: JSON.stringify({ error: 'Rate limit exceeded', reason: 'daily_budget' }) }
    : { body: JSON.stringify({ is_retracted: false }) }));
  const search = (q: string): Promise<unknown> => openalex.search(q).then(() => 'answered', (e: Error) => e.message);
  const started = Date.now();
  const first = await onTheClock(search('tides'));
  const second = await onTheClock(search('dunes'));
  for (const message of [first, second]) {
    assert.match(String(message), /OpenAlex's free allowance for today is used up on this network; it refills in about 3 hours/);
  }
  assert.equal(sent.length, 1, 'one search was sent');
  assert.ok(Date.now() - started < 1000, 'nothing was waited for');
  assert.deepEqual(await onTheClock(openalex.lookupRetraction('10.5555/x')), { kind: 'found', retracted: false });
  assert.equal(sent.length, 2);
});

clocked('a used-up daily allowance is said of an OpenAlex 429 only, whatever words another answer holds', async () => {
  const body = JSON.stringify({ reason: 'daily_budget' });
  const headers = { 'retry-after': '600' };
  serve(CROSSREF, () => ({ status: 429, headers, body }));
  serve('https://api.openalex.org', () => ({ status: 503, headers, body }));
  const said = [
    (await onTheClock(crossrefLookup('10.5555/a')) as { detail?: string }).detail ?? '',
    await onTheClock(openalex.search('tides').then(() => 'answered', (e: Error) => e.message)),
  ];
  for (const why of said) {
    assert.match(why, /will answer again in about 10 minutes/);
    assert.doesNotMatch(why, /allowance/);
  }
});

clocked('a Retry-After of an absurd length is said in words, not as its figure', async () => {
  let far = '';
  serve(CROSSREF, () => ({ status: 429, headers: { 'retry-after': far } }));
  for (far of ['99999999999999999999', '9'.repeat(400), String(90 * 3600)]) {
    _resetBucketsForTest();
    const { detail } = await onTheClock(crossrefLookup('10.5555/a')) as { detail?: string };
    assert.match(detail ?? '', /will answer again in more than a day/, far.slice(0, 30));
  }
});

clocked('a long Retry-After from any registry is not waited for, and the verdict says when it answers again', async () => {
  const sent = serve(CROSSREF, () => ({ status: 429, headers: { 'retry-after': '600' } }));
  const first = await onTheClock(crossrefLookup('10.5555/a'));
  const second = await onTheClock(crossrefLookup('10.5555/b'));
  for (const answer of [first, second]) {
    assert.equal(answer.kind, 'unavailable');
    assert.match((answer as { detail: string }).detail, /will answer again in about 10 minutes/);
  }
  assert.equal(sent.length, 1);
});

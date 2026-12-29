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
import { fetch as httpFetch, type HttpResponse } from '../bin/lib/http.js';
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

/** Let real input and output go on, without moving the mocked clock. */
const breathe = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await new Promise<void>((r) => setImmediate(r));
};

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

clocked('one 429 with Retry-After pauses the queued lookups too, says so once, and no other registry waits', async () => {
  const sent = serve(CROSSREF, (n) => (n === 1 ? { status: 429, headers: { 'retry-after': '5' } } : {}));
  const other = serve('https://api.datacite.org');
  const printed: string[] = [];
  const stderr = mock.method(process.stderr, 'write', (chunk: unknown) => { printed.push(String(chunk)); return true; });
  const stdout = mock.method(process.stdout, 'write');
  try {
    const all = await onTheClock(Promise.all([...lookups(4), httpFetch('https://api.datacite.org/dois/x', { source: 'datacite', noCache: true })]));
    assert.deepEqual(all.map((r) => r.status), [200, 200, 200, 200, 200]);
    assert.equal(stdout.mock.calls.filter((c) => String(c.arguments[0]).startsWith('pensmith')).length, 0, 'stdout is for JSON');
  } finally {
    stderr.mock.restore();
    stdout.mock.restore();
  }
  assert.ok(sent[1]!.at - sent[0]!.at >= 5000, `the next lookup went ${sent[1]!.at - sent[0]!.at} ms after the 429`);
  assert.ok(other[0]!.at - sent[0]!.at < 1000, 'DataCite waited for Crossref');
  const notices = printed.filter((l) => l.includes('429'));
  assert.equal(notices.length, 1, printed.join(''));
  assert.match(notices[0]!, /^pensmith: Crossref .*5 s/);
});

clocked('a registry that goes on refusing costs about a minute of pauses, then each request is sent once', async () => {
  const sent = serve(CROSSREF, () => ({ status: 429, headers: { 'retry-after': '25' } }));
  const started = Date.now();
  const all = await onTheClock(Promise.allSettled(lookups(10)));
  assert.deepEqual(all.map(statusOf), Array(10).fill(429));
  assert.ok(Date.now() - started < 75_000, `the command was held ${Date.now() - started} ms`);
  assert.ok(sent.length <= 13, `${sent.length} requests for ten lookups`);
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

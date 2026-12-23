// tests/http-declared-length.test.ts — refusing a response for the length it
// declares must not leave its body behind to end the process.
//
// A response that declares more than the caller will read is refused before a
// byte of it is read, and its body is destroyed. Destroying an unread body
// emits an 'error' event on the next tick; with no listener Node ends the
// process, after the caller has already caught the refusal. `add <url>` and the
// check of a quotation against an open-access PDF both catch the refusal and
// print "the PDF is larger than 50 MB", so a host that declares more than that
// must not turn the next command into a stack trace.
//
// Only a real socket shows it: undici's MockAgent never emits the event, which
// is why tests/http-body-cap.test.ts passes either way. Each request here runs
// in a child process against a local server (tests/lib/body-destroy-probe.ts),
// and the child waits after the request for a failure that comes late.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedCliEnv } from './lib/cli-env.js';
import { NETWORK_ENV_VARS } from './lib/net-harness.js';

const PROBE = fileURLToPath(new URL('./lib/body-destroy-probe.ts', import.meta.url));

interface Report { outcome: string; late: string[] }

function runProbe(scenario: string): Report {
  // A proxy or a cassette would answer in place of the local server.
  const env = isolatedCliEnv(Object.fromEntries(NETWORK_ENV_VARS.map((k) => [k, undefined])));
  const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), PROBE, scenario], {
    env, encoding: 'utf8', timeout: 30_000,
  });
  const line = r.stdout.trim().split('\n').pop() ?? '';
  let report: Report;
  try {
    report = JSON.parse(line) as Report;
  } catch {
    assert.fail(`the probe printed no report (status ${r.status}, signal ${r.signal}): ${r.stderr}`);
  }
  assert.deepEqual(report.late, [], 'nothing fails after the request was answered');
  assert.equal(r.status, 0, r.stderr);
  return report;
}

test('fetch refuses a response that declares more than the limit, and the process lives on', () => {
  assert.equal(runProbe('fetch-declared-length').outcome, 'ResponseTooLargeError');
});

test('chokepointFetch refuses a response that declares more than the limit, and the process lives on', () => {
  assert.equal(runProbe('chokepoint-declared-length').outcome, 'ResponseTooLargeError');
});

test('chokepointFetch gives a HEAD answer a null body without a late failure', () => {
  // The length a HEAD answer declares is the size of what a GET would return,
  // so it is not refused for it. Its body is dropped unread all the same.
  assert.equal(runProbe('chokepoint-head').outcome, 'status 200, body null');
});

test('chokepointFetch answers a 205 that declares a body it does not send at once, not after the timeout', () => {
  // llhttp reads the body a 205 declares, so waiting for it (undici's dump())
  // holds the answer for the request's whole timeout, with nothing else to end
  // the wait. Destroying the unread body is what returns it.
  assert.equal(runProbe('chokepoint-205-silent').outcome, 'status 205, body null');
});

test('chokepointFetch answers a 205 whose declared body trickles in at once, not when it is all read', () => {
  // A byte every so often keeps undici's body timeout from firing, and
  // chokepointFetch has no total deadline of its own to end the wait.
  assert.equal(runProbe('chokepoint-205-drip').outcome, 'status 205, body null');
});

// tests/cost-cap.test.ts — the paper's cost cap, enforced before every paid call.
//
// The old gate summed .paper/COSTS.jsonl per scope id against a $0.50 default
// that no verb overrode. The ledger is never reset, so after a few re-drafts a
// section could never be written again, while the paper as a whole had no
// limit at all: PENSMITH_COST_CAP_USD only fed the --yolo pre-flight, and
// config.toml's [budget] cost_cap_usd was read by nothing. Now one cap covers
// everything the paper has spent, from PENSMITH_COST_CAP_USD, then
// `cost_cap_usd` under [budget] in .paper/config.toml, then $5, and a call that could pass it is refused before
// anything is sent.

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { complete, GenerationError, _setGeneratorForTest, type Generator } from '../bin/lib/anthropic.js';
import { CostCapConfigError, CostCapExceededError, resolveCostCap } from '../bin/lib/budget.js';
import { scoreHonestyWithOptions } from '../bin/lib/honesty.js';
import { numberOutline, writeOutline } from '../bin/lib/outline-store.js';
import { importBibliography, updateLibrary } from '../bin/lib/library.js';
import { pensmithDataDir } from '../bin/lib/paths.js';
import { isolatedCliEnv } from './lib/cli-env.js';

const ENV_KEYS = ['PENSMITH_NO_LLM', 'PENSMITH_COST_CAP_USD', 'PENSMITH_OFFLINE', 'GPTZERO_API_KEY', 'PENSMITH_TEST_CASSETTES'];
let saved: Record<string, string | undefined> = {};
let root: string;
let origCwd: string;
let calls = 0;

const echo: Generator = {
  async generate(req) {
    calls += 1;
    return { text: 'An answer.', model: req.model, stop: 'complete', stopReason: 'end_turn', usage: [{ model: req.model, inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 }] };
  },
};

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ['PENSMITH_NO_LLM', 'PENSMITH_COST_CAP_USD', 'PENSMITH_OFFLINE']) delete process.env[k];
  root = mkdtempSync(path.join(tmpdir(), 'pensmith-cost-cap-'));
  mkdirSync(path.join(root, '.paper'), { recursive: true });
  origCwd = process.cwd();
  process.chdir(root);
  calls = 0;
  _setGeneratorForTest(echo);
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

/** Seed the ledger with `rows` of [scopeId, costUsd]. */
function spent(dir: string, rows: Array<[string, number]>): void {
  writeFileSync(path.join(dir, '.paper', 'COSTS.jsonl'), rows.map(([scopeId, costUsd]) =>
    JSON.stringify({ ts: '2026-11-01T00:00:00.000Z', scope: 'section', scopeId, provider: 'anthropic', model: 'claude-opus-5-5', costUsd })).join('\n') + '\n');
}

const ASK = { system: 'Draft.', messages: [{ role: 'user' as const, content: 'Write section 1.' }], role: 'write' as const, scope: 'section' as const, scopeId: 'write-1' };

test('a section whose drafts have cost more than $0.50 can still be drafted again', async () => {
  spent(root, [['write-1', 0.2], ['write-1', 0.2], ['write-1', 0.2]]);
  const res = await complete(ASK);
  assert.equal(res.text, 'An answer.');
  assert.equal(calls, 1);
});

test('the paper cap refuses a call once spending across every step would pass it, before anything is sent', async () => {
  spent(root, Array.from({ length: 10 }, (_, i) => [`plan-${i + 1}`, 0.4995] as [string, number]));
  await assert.rejects(complete(ASK), (e: unknown) => {
    assert.ok(e instanceof CostCapExceededError, `got ${String(e)}`);
    assert.equal(e.exitCode, 2);
    assert.equal(e.cap, 5);
    assert.ok(Math.abs(e.spent - 4.995) < 1e-9);
    assert.match(e.message, /cost cap/);
    assert.match(e.message, /PENSMITH_COST_CAP_USD/);
    assert.match(e.message, /cost_cap_usd/);
    return true;
  });
  assert.equal(calls, 0, 'the provider was not called');
});

test('PENSMITH_COST_CAP_USD sets the cap', async () => {
  spent(root, [['plan-1', 4.995]]);
  process.env['PENSMITH_COST_CAP_USD'] = '20';
  await complete(ASK);
  assert.equal(calls, 1);
  process.env['PENSMITH_COST_CAP_USD'] = '4';
  await assert.rejects(complete(ASK), CostCapExceededError);
});

test('[budget] cost_cap_usd in .paper/config.toml sets it, and the variable overrides it', async () => {
  spent(root, [['outline', 1.5]]);
  writeFileSync(path.join(root, '.paper', 'config.toml'), '[budget]\ncost_cap_usd = 1.0\n');
  assert.deepEqual(resolveCostCap(root), { capUsd: 1, warnAtUsd: null, source: 'config.toml' });
  await assert.rejects(complete(ASK), CostCapExceededError);

  // A config.toml in the project root is the user's own file, not the paper's.
  rmSync(path.join(root, '.paper', 'config.toml'));
  writeFileSync(path.join(root, 'config.toml'), '[project]\ntitle = "x"\n\n[budget]\ncost_cap_usd = 1.25\n');
  assert.equal(resolveCostCap(root).source, 'default');
  writeFileSync(path.join(root, '.paper', 'config.toml'), '[budget]\ncost_cap_usd = 1.25\n');
  assert.equal(resolveCostCap(root).capUsd, 1.25);
  await assert.rejects(complete(ASK), CostCapExceededError);

  process.env['PENSMITH_COST_CAP_USD'] = '10';
  assert.equal(resolveCostCap(root).source, 'PENSMITH_COST_CAP_USD');
  await complete(ASK);
  assert.equal(calls, 1);
});

// A cap the user set, then a hand edit with a TOML mistake anywhere in the
// file: the cap used to become the $5 default (50 times what was set), with
// no warning, and a later refusal even called it "the default".
for (const [what, toml] of [
  ['an unterminated string in another table', '[budget]\ncost_cap_usd = 0.10\n\n[project]\ntitle = "Coastal wetlands\n'],
  ['a comma in the cap', '[budget]\ncost_cap_usd = 1,50\n'],
  ['a dollar sign in warn_at_usd', '[budget]\ncost_cap_usd = 0.10\nwarn_at_usd = $2\n'],
] as const) {
  test(`a config.toml with ${what} refuses every paid call with the parse error, never the $5 default`, async () => {
    writeFileSync(path.join(root, '.paper', 'config.toml'), toml);
    const refusal = (e: unknown): boolean => {
      assert.ok(e instanceof CostCapConfigError, `got ${String(e)}`);
      assert.equal(e.exitCode, 2);
      assert.match(e.message, /\.paper\/config\.toml/);
      assert.match(e.message, /line \d+, column \d+/);
      assert.match(e.message, /cost cap/);
      assert.doesNotMatch(e.message, /\$5\.00|the default/);
      return true;
    };
    assert.throws(() => resolveCostCap(root), refusal);
    await assert.rejects(complete(ASK), refusal);
    // The variable does not paper over it: the rest of the file is unread too.
    process.env['PENSMITH_COST_CAP_USD'] = '20';
    await assert.rejects(complete(ASK), refusal);
    assert.equal(calls, 0, 'the provider was not called');
  });
}

test('a missing config.toml is no error: the cap is the default', () => {
  assert.deepEqual(resolveCostCap(root), { capUsd: 5, warnAtUsd: null, source: 'default' });
});

// A cap that parses as TOML but is not an amount in dollars used to be
// ignored the same way: `cost_cap_usd = "$0.10"`, "1,50", 0 or -1 each gave
// the $5 default with no warning, as did a PENSMITH_COST_CAP_USD that was set
// but was not a number. Each now refuses, quoting the value.
for (const [what, toml, key, shown] of [
  ['a dollar sign in a quoted cap', '[budget]\ncost_cap_usd = "$0.10"\n', 'cost_cap_usd', '"$0.10"'],
  ['a comma in a quoted cap', '[budget]\ncost_cap_usd = "1,50"\n', 'cost_cap_usd', '"1,50"'],
  ['a negative cap', '[budget]\ncost_cap_usd = -1\n', 'cost_cap_usd', '-1'],
  ['a cap that is not a number at all', '[budget]\ncost_cap_usd = true\n', 'cost_cap_usd', 'true'],
  ['an infinite cap', '[budget]\ncost_cap_usd = inf\n', 'cost_cap_usd', 'Infinity'],
  ['an empty quoted cap', '[budget]\ncost_cap_usd = ""\n', 'cost_cap_usd', '""'],
  ['a dollar sign in a quoted warn_at_usd', '[budget]\ncost_cap_usd = 0.10\nwarn_at_usd = "$2"\n', 'warn_at_usd', '"$2"'],
] as const) {
  test(`a config.toml with ${what} refuses every paid call quoting the value, never the $5 default`, async () => {
    writeFileSync(path.join(root, '.paper', 'config.toml'), toml);
    const refusal = (e: unknown): boolean => {
      assert.ok(e instanceof CostCapConfigError, `got ${String(e)}`);
      assert.equal(e.exitCode, 2);
      assert.ok(e.message.includes(`${key} under [budget] in .paper/config.toml is ${shown},`), e.message);
      assert.match(e.message, /cost cap/);
      assert.match(e.message, /nothing was sent/);
      assert.doesNotMatch(e.message, /\$5\.00|the default/);
      return true;
    };
    assert.throws(() => resolveCostCap(root), refusal);
    await assert.rejects(complete(ASK), refusal);
    // The file's mistake is reported whatever the variable says.
    process.env['PENSMITH_COST_CAP_USD'] = '20';
    await assert.rejects(complete(ASK), refusal);
    assert.equal(calls, 0, 'the provider was not called');
  });
}

for (const value of ['$0.10', '1,50', '-1', 'abc', '', ' ', '0x10', '1e3', 'Infinity', 'NaN']) {
  test(`PENSMITH_COST_CAP_USD=${JSON.stringify(value)} refuses every paid call quoting the value, never the $5 default`, async () => {
    process.env['PENSMITH_COST_CAP_USD'] = value;
    const refusal = (e: unknown): boolean => {
      assert.ok(e instanceof CostCapConfigError, `got ${String(e)}`);
      assert.equal(e.exitCode, 2);
      assert.ok(e.message.startsWith(`PENSMITH_COST_CAP_USD is ${JSON.stringify(value)},`), e.message);
      assert.match(e.message, /cost cap/);
      assert.doesNotMatch(e.message, /\$5\.00|the default/);
      return true;
    };
    assert.throws(() => resolveCostCap(root), refusal);
    // A good cap in the file does not stand in for it: the variable is meant to override the file.
    writeFileSync(path.join(root, '.paper', 'config.toml'), '[budget]\ncost_cap_usd = 0.10\n');
    await assert.rejects(complete(ASK), refusal);
    assert.equal(calls, 0, 'the provider was not called');
  });
}

test('a cap written as a plain number, quoted or not, is read as one', () => {
  for (const [toml, cap] of [['"0.10"', 0.1], ['" 2.5 "', 2.5], ['".5"', 0.5], ['3', 3], ['"7."', 7]] as const) {
    writeFileSync(path.join(root, '.paper', 'config.toml'), `[budget]\ncost_cap_usd = ${toml}\nwarn_at_usd = ${toml}\n`);
    assert.deepEqual(resolveCostCap(root), { capUsd: cap, warnAtUsd: cap, source: 'config.toml' }, toml);
  }
  rmSync(path.join(root, '.paper', 'config.toml'));
  process.env['PENSMITH_COST_CAP_USD'] = ' 0.25 ';
  assert.deepEqual(resolveCostCap(root), { capUsd: 0.25, warnAtUsd: null, source: 'PENSMITH_COST_CAP_USD' });
});

/** The refusal of a paid call under a cap of 0. */
const noPaidCalls = (e: unknown): boolean => {
  assert.ok(e instanceof CostCapExceededError, `got ${String(e)}`);
  assert.equal(e.exitCode, 2);
  assert.equal(e.cap, 0);
  assert.match(e.message, /cost cap is \$0\.00 .*which allows no paid calls/, e.message);
  assert.match(e.message, /Nothing was sent/);
  return true;
};

// 0 is a cap, not a mistake: it allows no paid call at all.
test('a cap of 0 refuses every paid call, from config.toml or from PENSMITH_COST_CAP_USD', async () => {
  writeFileSync(path.join(root, '.paper', 'config.toml'), '[budget]\ncost_cap_usd = 0\n');
  assert.deepEqual(resolveCostCap(root), { capUsd: 0, warnAtUsd: null, source: 'config.toml' });
  await assert.rejects(complete(ASK), noPaidCalls);
  rmSync(path.join(root, '.paper', 'config.toml'));
  process.env['PENSMITH_COST_CAP_USD'] = '0';
  assert.equal(resolveCostCap(root).capUsd, 0);
  await assert.rejects(complete(ASK), noPaidCalls);
  process.env['GPTZERO_API_KEY'] = 'test-key-offline';
  process.env['PENSMITH_TEST_CASSETTES'] = '1';
  assert.equal(await scoreHonestyWithOptions('some text', { consentGranted: true }), null, 'no score either');
  assert.equal(calls, 0, 'the provider was not called');
});

/**
 * Run `fn` with runtime.json naming one provider, a local model priced at 0;
 * `priceAt(usd)` re-prices it per million tokens, in and out.
 */
async function withLocalModel(fn: (priceAt: (usdPerMtok: number) => void) => Promise<void>): Promise<void> {
  const runtime = path.join(pensmithDataDir(), 'runtime.json');
  mkdirSync(path.dirname(runtime), { recursive: true });
  const priceAt = (usd: number): void => writeFileSync(runtime, JSON.stringify({
    $schemaVersion: 1,
    providers: { local: { name: 'openai', apiKeyEnv: 'OPENAI_API_KEY', defaultModel: 'llama3.3', baseUrl: 'http://127.0.0.1:11434/v1', pricePerMtok: { input: usd, output: usd } } },
  }));
  priceAt(0);
  try {
    await fn(priceAt);
  } finally {
    rmSync(runtime, { force: true });
  }
}

// A local model priced at 0 (an Ollama server, say) adds nothing to what the
// paper spends, so no cap can refuse it: not a cap of 0 set to rule out paid
// calls once the paper has spent something, and not a cap the paper has
// already passed. It used to be refused as "a paid call" once COSTS.jsonl
// held any spending.
test('a call that costs nothing runs under any cap, a cap of 0 after earlier spending included', async () => {
  await withLocalModel(async (priceAt) => {
    spent(root, [['write-1', 0.2]]);
    writeFileSync(path.join(root, '.paper', 'config.toml'), '[budget]\ncost_cap_usd = 0\n');
    const res = await complete(ASK);
    assert.equal(res.text, 'An answer.');
    assert.equal(res.costUsd, 0);
    process.env['PENSMITH_COST_CAP_USD'] = '0';
    await complete(ASK);
    process.env['PENSMITH_COST_CAP_USD'] = '0.10';
    await complete(ASK);
    assert.equal(calls, 3, 'every free call was sent');

    // The same paper's paid calls are still refused, a cap of 0 with its own message.
    priceAt(1);
    process.env['PENSMITH_COST_CAP_USD'] = '0';
    await assert.rejects(complete(ASK), noPaidCalls);
    process.env['PENSMITH_COST_CAP_USD'] = '0.10';
    await assert.rejects(complete(ASK), (e: unknown) => {
      assert.ok(e instanceof CostCapExceededError, `got ${String(e)}`);
      assert.match(e.message, /\$0\.2000 spent so far/, e.message);
      return true;
    });
    assert.equal(calls, 3, 'no paid call was sent');
  });
});

// "Under any cap" needs a cap that can be read. A config.toml that does not
// parse, or a cap that is not a number, is a mistake reported whatever the
// call costs: a free call is refused like any other, with the same message,
// until the cap can be read.
for (const [what, setCap, names] of [
  ['a cost_cap_usd that is not a number', () => writeFileSync(path.join(root, '.paper', 'config.toml'), '[budget]\ncost_cap_usd = "$0.10"\n'), 'cost_cap_usd under [budget] in .paper/config.toml is "$0.10",'],
  ['a config.toml that does not parse', () => writeFileSync(path.join(root, '.paper', 'config.toml'), '[budget]\ncost_cap_usd = 1,50\n'), '.paper/config.toml'],
  ['a PENSMITH_COST_CAP_USD that is not a number', () => { process.env['PENSMITH_COST_CAP_USD'] = 'abc'; }, 'PENSMITH_COST_CAP_USD is "abc",'],
] as const) {
  test(`a call that costs nothing is refused too under ${what}`, async () => {
    await withLocalModel(async () => {
      setCap();
      await assert.rejects(complete(ASK), (e: unknown) => {
        assert.ok(e instanceof CostCapConfigError, `got ${String(e)}`);
        assert.equal(e.exitCode, 2);
        assert.ok(e.message.includes(names), e.message);
        assert.match(e.message, /nothing was sent/);
        return true;
      });
      assert.equal(calls, 0, 'the free call was sent');
      assert.ok(!existsSync(path.join(root, '.paper', 'COSTS.jsonl')), 'a cost row was written');
    });
  });
}

// The cap-of-0 wording says "this step makes a paid call", so it is used only
// for a call with a cost. A refusal built for a call with no estimate states
// the figures it was given instead of calling the step paid.
test('the cost-cap refusal says a step makes a paid call only when its estimate is above 0', () => {
  const capOf0 = { capUsd: 0, warnAtUsd: null, source: 'config.toml' } as const;
  for (const estimate of [0, -1]) {
    const e = new CostCapExceededError(capOf0, 0.2, estimate);
    assert.doesNotMatch(e.message, /makes a paid call/, `estimate ${estimate}: ${e.message}`);
    const figures = `$0.2000 spent so far plus about $${estimate.toFixed(4)} for this call is more than the $0.00 cap (set in config.toml)`;
    assert.ok(e.message.startsWith(`this step could take the paper past its cost cap: ${figures}. Nothing was sent.`), e.message);
    assert.equal(e.exitCode, 2);
  }
  assert.ok(noPaidCalls(new CostCapExceededError(capOf0, 0.2, 0.01)));
});

/** A paper with one section to plan and a work to plan it from, so only the cost cap can stop `plan 1`. */
async function plannablePaper(prefix: string): Promise<string> {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  mkdirSync(path.join(dir, '.paper'), { recursive: true });
  await writeOutline(dir, numberOutline({
    title: 'Capped', thesis: '',
    sections: [{ slug: 'intro', title: 'Introduction', purpose: 'Open.', depends_on: [], word_target: 300, assigned_sources: ['doe2020'], counterargument: false }],
  }));
  await updateLibrary(dir, (lib, at) => importBibliography(lib, '@article{doe2020,\n  title = {A Study},\n  author = {Doe, Jane},\n  year = {2020},\n  doi = {10.1000/real}\n}\n', at, 'refs.bib'));
  return dir;
}

/** The real CLI in `dir`, live (no stub model), with a key that is never sent. */
function cli(dir: string, args: readonly string[], env: Record<string, string | undefined> = {}): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('../bin/pensmith.ts', import.meta.url)), ...args], {
    cwd: dir,
    env: isolatedCliEnv({ ANTHROPIC_API_KEY: 'sk-ant-dummy', PENSMITH_NO_LLM: undefined, PENSMITH_COST_CAP_USD: undefined, ...env }),
    encoding: 'utf8',
    timeout: 60_000,
  });
}

test('the CLI refuses a paid step over a config.toml it cannot parse with exit 2 and the parse error, with or without --yolo', async () => {
  const dir = await plannablePaper('pensmith-cost-cap-toml-');
  writeFileSync(path.join(dir, '.paper', 'config.toml'), '[budget]\ncost_cap_usd = 0.10\n\n[project]\ntitle = "Coastal wetlands\n');
  try {
    for (const args of [['plan', '1'], ['plan', '1', '--yolo']]) {
      const r = cli(dir, args);
      assert.equal(r.status, 2, `${args.join(' ')}: stdout=${r.stdout} stderr=${r.stderr}`);
      assert.match(r.stderr, /REFUSED — .*\.paper\/config\.toml.*line 5, column 26/, args.join(' '));
      assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
      assert.match(readFileSync(path.join(dir, '.paper', 'sections', '01-intro', 'PLAN.md'), 'utf8'), /^status: stub$/m, 'the plan was not written');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI refuses a paid step over a cap that is not a number, in config.toml or PENSMITH_COST_CAP_USD, with exit 2 and the value', async () => {
  const dir = await plannablePaper('pensmith-cost-cap-value-');
  try {
    writeFileSync(path.join(dir, '.paper', 'config.toml'), '[budget]\ncost_cap_usd = "$0.10"\n');
    const fromFile = cli(dir, ['plan', '1']);
    assert.equal(fromFile.status, 2, `stdout=${fromFile.stdout} stderr=${fromFile.stderr}`);
    assert.match(fromFile.stderr, /REFUSED — cost_cap_usd under \[budget\] in \.paper\/config\.toml is "\$0\.10",/);
    rmSync(path.join(dir, '.paper', 'config.toml'));
    const fromEnv = cli(dir, ['plan', '1'], { PENSMITH_COST_CAP_USD: '1,50' });
    assert.equal(fromEnv.status, 2, `stdout=${fromEnv.stdout} stderr=${fromEnv.stderr}`);
    assert.match(fromEnv.stderr, /REFUSED — PENSMITH_COST_CAP_USD is "1,50",/);
    for (const r of [fromFile, fromEnv]) assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
    assert.match(readFileSync(path.join(dir, '.paper', 'sections', '01-intro', 'PLAN.md'), 'utf8'), /^status: stub$/m, 'the plan was not written');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('warn_at_usd prints the running total once when spending passes it', async () => {
  spent(root, [['outline', 0.6]]);
  writeFileSync(path.join(root, '.paper', 'config.toml'), '[budget]\ncost_cap_usd = 5\nwarn_at_usd = 0.5\n');
  const orig = process.stderr.write.bind(process.stderr);
  let stderr = '';
  process.stderr.write = ((c: string | Uint8Array) => { stderr += String(c); return true; }) as typeof process.stderr.write;
  try {
    await complete(ASK);
    await complete(ASK);
  } finally {
    process.stderr.write = orig;
  }
  assert.equal(stderr.match(/of the \$5\.00 cost cap/g)?.length, 1, stderr);
});

test('a call made for a named paper is capped and recorded on that paper, not where the cwd is', async () => {
  // The cwd (root) is at its cap; the paper the call is for has spent nothing.
  spent(root, [['write-1', 5]]);
  const other = mkdtempSync(path.join(tmpdir(), 'pensmith-cost-cap-other-'));
  const res = await complete({ ...ASK, paperRoot: other });
  assert.equal(res.text, 'An answer.');
  const rows = readFileSync(path.join(other, '.paper', 'COSTS.jsonl'), 'utf8').trim().split('\n');
  assert.equal(rows.length, 1, 'the call is on the named paper\'s ledger');
  assert.equal(readFileSync(path.join(root, '.paper', 'COSTS.jsonl'), 'utf8').trim().split('\n').length, 1, 'the cwd\'s ledger is untouched');
  // And the named paper's own cap applies.
  writeFileSync(path.join(other, '.paper', 'config.toml'), '[budget]\ncost_cap_usd = 0.000001\n');
  await assert.rejects(complete({ ...ASK, paperRoot: other }), CostCapExceededError);
  rmSync(other, { recursive: true, force: true });
});

// A wave write drafts up to five sections at once. Each call used to compare
// the ledger with the cap on its own, and the ledger row is written only when
// a call returns, so every section of the wave passed against the same total
// and the wave spent well past the cap. Each call running now holds its
// estimate against the cap until its cost is in the ledger.
test('calls running at the same time each hold their estimate against the cap, so a parallel wave cannot all pass', async () => {
  process.env['PENSMITH_COST_CAP_USD'] = '0.000001';
  const estimate = await complete(ASK).then(
    () => assert.fail('a call past a tiny cap should be refused'),
    (e: unknown) => (e as CostCapExceededError).estimatedAdd,
  );
  assert.ok(estimate > 0);
  // Room for two calls' estimates, not three.
  process.env['PENSMITH_COST_CAP_USD'] = String(estimate * 2.5);

  let open!: () => void;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  let started = 0;
  _setGeneratorForTest({
    async generate(req) {
      started += 1;
      await gate;
      // The call costs about what it was expected to: its output, priced like the estimate.
      return { text: 'An answer.', model: req.model, stop: 'complete', stopReason: 'end_turn', usage: [{ model: req.model, inputTokens: 0, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }] };
    },
  });
  const refusals: CostCapExceededError[] = [];
  const runs = Array.from({ length: 5 }, () => complete(ASK).then(
    () => 'ran',
    (e: unknown) => {
      if (!(e instanceof CostCapExceededError)) throw e;
      refusals.push(e);
      return 'refused';
    },
  ));
  // Wait until every call has either reached the provider or been refused. The checks take turns and each reads
  // the ledger, so on a busy machine the last refusal can be more than a second away: the limit is there only so
  // that a call that never settles fails the test, and it is long.
  const giveUpAt = Date.now() + 30_000;
  while (started + refusals.length < 5 && Date.now() < giveUpAt) await new Promise((r) => setTimeout(r, 2));
  assert.equal(started, 2, 'only the calls whose estimates fit under the cap together reach the provider');
  assert.equal(refusals.length, 3);
  for (const e of refusals) {
    assert.match(e.message, /still running/, e.message);
    assert.equal(calls, 0);
  }
  open();
  assert.deepEqual((await Promise.all(runs)).sort(), ['ran', 'ran', 'refused', 'refused', 'refused']);

  // Once those calls are in the ledger, what they held is free again.
  _setGeneratorForTest(echo);
  await complete(ASK);
  assert.equal(calls, 1);
  // A call that fails gives its share back too.
  _setGeneratorForTest({ async generate() { throw new GenerationError('LLM_EMPTY', 'no answer'); } });
  await assert.rejects(complete(ASK), GenerationError);
  await assert.rejects(complete(ASK), GenerationError);
  _setGeneratorForTest(echo);
  await complete(ASK);
  assert.equal(calls, 2);
});

test('the GPTZero score is skipped when the paper is at its cost cap', async () => {
  spent(root, [['write-1', 5]]);
  process.env['GPTZERO_API_KEY'] = 'test-key-offline';
  process.env['PENSMITH_TEST_CASSETTES'] = '1';
  const result = await scoreHonestyWithOptions('some text', { consentGranted: true });
  assert.equal(result, null, 'no score: the call would have passed the paper cap');
});

test('the CLI refuses a step over the cap with exit 2 and a plain message', async () => {
  const dir = await plannablePaper('pensmith-cost-cap-cli-');
  spent(dir, [['write-1', 5]]);
  const r = cli(dir, ['plan', '1']);
  assert.equal(r.status, 2, `stdout=${r.stdout} stderr=${r.stderr}`);
  assert.match(r.stderr, /REFUSED/);
  assert.match(r.stderr, /cost cap/);
  assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
  assert.match(readFileSync(path.join(dir, '.paper', 'sections', '01-intro', 'PLAN.md'), 'utf8'), /^status: stub$/m, 'the plan was not written');
  rmSync(dir, { recursive: true, force: true });
});

/** A paper whose sections, one per slug, are planned and independent: a wave write drafts them all. */
function wavePaper(prefix: string, slugs: readonly string[]): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  const paper = path.join(dir, '.paper');
  mkdirSync(paper, { recursive: true });
  writeFileSync(path.join(paper, 'OUTLINE.md'),
    '# Paper\n\n| # | slug | title | depends_on | word target | assigned_sources |\n| --- | --- | --- | --- | --- | --- |\n' +
    slugs.map((slug, i) => `| ${i + 1} | ${slug} | ${slug} | | 300 | |\n`).join(''));
  slugs.forEach((slug, i) => {
    const sec = path.join(paper, 'sections', `0${i + 1}-${slug}`);
    mkdirSync(sec, { recursive: true });
    writeFileSync(path.join(sec, 'PLAN.md'), `---\nsection: ${i + 1}\nslug: ${slug}\ntitle: ${slug}\nstatus: planned\nassigned_sources: []\n---\n# ${slug}\n\nBrief.\n`);
  });
  return dir;
}

test('a wave write at the cap names each refused section and exits 2', () => {
  // `pensmith write` with no section number drafts every planned section. Each
  // section's error used to be reduced to a "failed" count, exit 1, so the
  // cost-cap refusal never reached the person running it.
  const dir = wavePaper('pensmith-cost-cap-wave-', ['intro', 'method']);
  spent(dir, [['write-1', 5]]);
  const r = cli(dir, ['write']);
  try {
    assert.equal(r.status, 2, `stdout=${r.stdout} stderr=${r.stderr}`);
    assert.match(r.stderr, /section 1 \(intro\): REFUSED — this step could take the paper past its cost cap/);
    assert.match(r.stderr, /section 2 \(method\):/, 'the second section is accounted for too');
    assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
    assert.ok(!existsSync(path.join(dir, '.paper', 'sections', '01-intro', 'DRAFT.md')), 'nothing was drafted');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a wave write over a config.toml it cannot parse refuses the first section with the parse error and names each one it then skips, exit 2', () => {
  // One section at a time, so the second and third have not started when the
  // first is refused: they are skipped, each with the reason.
  const dir = wavePaper('pensmith-cost-cap-wave-toml-', ['intro', 'method', 'results']);
  writeFileSync(path.join(dir, '.paper', 'config.toml'), '[budget]\ncost_cap_usd = 0.10\n\n[project]\ntitle = "Coastal wetlands\n');
  const r = cli(dir, ['write', '--max-parallel', '1']);
  try {
    assert.equal(r.status, 2, `stdout=${r.stdout} stderr=${r.stderr}`);
    const refused = r.stderr.match(/section \d \(\w+\): REFUSED — \.paper\/config\.toml is not valid TOML \(line 5, column 26/g) ?? [];
    const skipped = r.stderr.match(/section \d \(\w+\): not drafted, because its cost cap cannot be read\./g) ?? [];
    assert.equal(refused.length, 1, r.stderr);
    assert.equal(skipped.length, 2, r.stderr);
    for (const [n, slug] of [[1, 'intro'], [2, 'method'], [3, 'results']] as const) {
      assert.ok([...refused, ...skipped].some((l) => l.startsWith(`section ${n} (${slug}):`)), `section ${n} is named\n${r.stderr}`);
      assert.ok(!existsSync(path.join(dir, '.paper', 'sections', `0${n}-${slug}`, 'DRAFT.md')), `section ${n} was not drafted`);
    }
    assert.doesNotMatch(r.stderr, /\$5\.00|the default/);
    assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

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
import { CostCapConfigError, CostCapExceededError, reserveWithinCostCap, resolveCostCap, type CostCapHold } from '../bin/lib/budget.js';
import { CHARS_PER_TOKEN } from '../bin/lib/generator.js';
import { callCost, resolveCall } from '../bin/lib/llm-config.js';
import { scoreHonestyWithOptions } from '../bin/lib/honesty.js';
import { numberOutline, writeOutline } from '../bin/lib/outline-store.js';
import { importBibliography, updateLibrary } from '../bin/lib/library.js';
import { pensmithDataDir } from '../bin/lib/paths.js';
import { isolatedCliEnv, scriptedCli, type Cli } from './lib/cli-env.js';
import { costRows, costTotal } from './lib/cost-ledger.js';
import { gatedGenerator, untilStarted } from './lib/gated-generator.js';

/** The scripted drafter that takes its time and reports a heavy usage (tests/lib/costly-drafter.ts). */
const COSTLY_DRAFTER = fileURLToPath(new URL('./lib/costly-drafter.ts', import.meta.url));

/** The real CLI with that drafter, under the default cap. */
const costlyCli = (): Cli => scriptedCli(COSTLY_DRAFTER, { PENSMITH_COST_CAP_USD: undefined });

/** The variables that say where the data folder is, pointed at a folder of this file's own. */
const HOME_VARS = ['XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'LOCALAPPDATA', 'HOME', 'USERPROFILE'];
const ENV_KEYS = [
  'PENSMITH_NO_LLM', 'PENSMITH_COST_CAP_USD', 'PENSMITH_OFFLINE', 'GPTZERO_API_KEY', 'PENSMITH_TEST_CASSETTES',
  ...HOME_VARS,
];
let saved: Record<string, string | undefined> = {};
let root: string;
let home: string;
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
  // The model's price comes from runtime.json in the data folder, which other test files
  // running at the same time write; a folder of this file's own keeps their prices out.
  home = mkdtempSync(path.join(tmpdir(), 'pensmith-cost-cap-home-'));
  for (const k of HOME_VARS) process.env[k] = home;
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
  rmSync(home, { recursive: true, force: true });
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

// A cap written where pensmith does not read it used to be ignored without a
// word, and the paper ran under the $5 default (50 times a $0.10 cap). The
// cap is read from `cost_cap_usd` under [budget] and nowhere else, so every
// other place it could have been meant for is a refusal that names it.
const MISPLACED_CAPS = [
  ['a cost_cap_usd at the top level', 'cost_cap_usd = 0.10\n', /cost_cap_usd is set outside \[budget\] in \.paper\/config\.toml/],
  ['a budget that is a number', 'budget = 0.10\n', /budget in \.paper\/config\.toml is 0\.1, not a \[budget\] table/],
  ['a budget that is text', 'budget = "0.10"\n', /budget in \.paper\/config\.toml is "0\.10", not a \[budget\] table/],
  // TOML's date, date-time and time of day are values smol-toml hands over as a Date, which is not a table: each used to count
  // as an empty [budget] and ran the paper under the $5 default. (The quoted value is the Date's own spelling, so these three
  // rows pin that the value is quoted and nothing of how it is spelt.)
  ['a budget that is a date', 'budget = 1979-05-27\n', /budget in \.paper\/config\.toml is "1979-05-27", not a \[budget\] table/],
  ['a budget that is a date and a time', 'budget = 1979-05-27T07:32:00Z\n', /budget in \.paper\/config\.toml is "1979-05-27T07:32:00[^"]*", not a \[budget\] table/],
  ['a budget that is a local date and time', 'budget = 1979-05-27T07:32:00\n', /budget in \.paper\/config\.toml is "1979-05-27T07:32:00[^"]*", not a \[budget\] table/],
  ['a budget that is a time of day', 'budget = 07:32:00\n', /budget in \.paper\/config\.toml is "07:32:00[^"]*", not a \[budget\] table/],
  // A list of dates is not a list of tables, and the refusal must not send the user to look for a [[budget]] table.
  ['a budget that is a list of dates', 'budget = [1979-05-27, 1980-01-01]\n', /budget in \.paper\/config\.toml is \["1979-05-27","1980-01-01"\], not a \[budget\] table/],
  ['a budget that is a table in a list with a date', 'budget = [ { x = 1 }, 1979-05-27 ]\n', /budget in \.paper\/config\.toml is \[\{"x":1\},"1979-05-27"\], not a \[budget\] table/],
  ['a list of budget tables', '[[budget]]\ncost_cap_usd = 0.10\n', /budget in \.paper\/config\.toml is a list of tables \(\[\[budget\]\]\), not one \[budget\] table/],
  ['a table written [Budget]', '[Budget]\ncost_cap_usd = 0.10\n', /\[Budget\] in \.paper\/config\.toml is not \[budget\]/],
  ['a table written [BUDGET]', '[BUDGET]\ncost_cap_usd = 0.10\n', /\[BUDGET\] in \.paper\/config\.toml is not \[budget\]/],
  ['a cost-cap-usd under [budget]', '[budget]\ncost-cap-usd = 0.10\n', /\[budget\] in \.paper\/config\.toml holds cost-cap-usd, which pensmith does not read/],
  ['a cost_cap under [budget]', '[budget]\ncost_cap = 0.10\n', /\[budget\] in \.paper\/config\.toml holds cost_cap, which pensmith does not read/],
  ['a cost_cap_usd_ under [budget]', '[budget]\ncost_cap_usd_ = 0.10\n', /\[budget\] in \.paper\/config\.toml holds cost_cap_usd_, which pensmith does not read/],
  ['a Cost_Cap_USD under [budget]', '[budget]\nCost_Cap_USD = 0.10\n', /\[budget\] in \.paper\/config\.toml holds Cost_Cap_USD, which pensmith does not read/],
  ['a sub-table of [budget]', '[budget]\ncost_cap_usd = 0.10\n[budget.extra]\nx = 1\n', /\[budget\] in \.paper\/config\.toml holds extra, which pensmith does not read/],
  ['a cost_cap_usd under [project]', '[project]\ncost_cap_usd = 0.10\n', /cost_cap_usd is set outside \[budget\] in \.paper\/config\.toml \(under \[project\]\)/],
  ['a cost-cap-usd at the top level', 'cost-cap-usd = 0.10\n', /cost-cap-usd is set outside \[budget\] in \.paper\/config\.toml \(at the top level\)/],
  ['a warn_at_usd at the top level', 'warn_at_usd = 2\n', /warn_at_usd is set outside \[budget\] in \.paper\/config\.toml \(at the top level\)/],
  ['a warn_at under [runtime]', '[budget]\ncost_cap_usd = 0.10\n[runtime]\nwarn_at = 2\n', /warn_at is set outside \[budget\] in \.paper\/config\.toml \(under \[runtime\]\)/],
  ['a cost_cap_usd in a nested table', '[project.limits]\ncost_cap_usd = 0.10\n', /cost_cap_usd is set outside \[budget\] in \.paper\/config\.toml \(under \[project\.limits\]\)/],
  ['a cost_cap_usd in a list of tables', '[[sources]]\ncost_cap_usd = 0.10\n', /cost_cap_usd is set outside \[budget\] in \.paper\/config\.toml \(under \[\[sources\]\]\)/],
] as const;

for (const [what, toml, names] of MISPLACED_CAPS) {
  test(`a config.toml with ${what} refuses every paid call naming it, never the $5 default`, async () => {
    writeFileSync(path.join(root, '.paper', 'config.toml'), toml);
    const refusal = (e: unknown): boolean => {
      assert.ok(e instanceof CostCapConfigError, `got ${String(e)}`);
      assert.equal(e.exitCode, 2);
      assert.match(e.message, names);
      assert.match(e.message, /cost cap is unknown and nothing was sent/);
      assert.doesNotMatch(e.message, /\$5\.00|the default/);
      return true;
    };
    assert.throws(() => resolveCostCap(root), refusal);
    await assert.rejects(complete(ASK), refusal);
    // The variable does not paper over it: the file is checked whatever the variable says.
    process.env['PENSMITH_COST_CAP_USD'] = '20';
    assert.throws(() => resolveCostCap(root), refusal);
    await assert.rejects(complete(ASK), refusal);
    assert.equal(calls, 0, 'the provider was not called');
  });
}

test('a cap written in a form TOML reads as the [budget] table is read, and a file with other tables is no mistake', () => {
  const caps = (toml: string): unknown => {
    writeFileSync(path.join(root, '.paper', 'config.toml'), toml);
    return resolveCostCap(root);
  };
  const tenCents = { capUsd: 0.1, warnAtUsd: null, source: 'config.toml' };
  assert.deepEqual(caps('[budget]\ncost_cap_usd = 0.10\n'), tenCents);
  assert.deepEqual(caps('budget.cost_cap_usd = 0.10\n'), tenCents, 'a dotted key is the same table');
  assert.deepEqual(caps('budget = { cost_cap_usd = 0.10 }\n'), tenCents, 'so is an inline table');
  assert.deepEqual(caps('[ budget ]\ncost_cap_usd = 0.10\n'), tenCents);
  assert.deepEqual(caps('[budget]\n'), { capUsd: 5, warnAtUsd: null, source: 'default' }, 'an empty [budget] sets nothing');
  assert.deepEqual(caps('[project]\ntitle = "x"\n'), { capUsd: 5, warnAtUsd: null, source: 'default' });
  // PRD §10's whole file: the tables other than [budget] hold keys that are none of the cap's.
  assert.deepEqual(caps([
    'schema_version = 1', '[project]', 'title = "..."', 'citation_style = "APA"', 'pii_redaction = false',
    '[sources]', 'require_doi = true', 'allowed_databases = ["openalex", "crossref"]',
    '[verification]', 'recheck_after_days = 30', '[humanizer]', 'enabled = true', '[style]', 'samples_dir = ""',
    '[runtime]', 'provider = "anthropic"', 'api_key_env = "ANTHROPIC_API_KEY"',
    '[budget]', 'cost_cap_usd = 0.10', 'warn_at_usd = 0.05',
    '[network]', 'http_max_retries = 5', '[honesty]', 'gptzero_consent = true', '',
  ].join('\n')), { capUsd: 0.1, warnAtUsd: 0.05, source: 'config.toml' });
});

test('the CLI refuses a write over a cap written outside [budget], or a budget that is a date, with exit 2 and the line, and drafts nothing', () => {
  const dir = wavePaper('pensmith-cost-cap-misplaced-', ['intro']);
  writeFileSync(path.join(dir, '.paper', 'config.toml'), 'cost_cap_usd = 0.10\n');
  try {
    const r = cli(dir, ['write'], { PENSMITH_TEST_CASSETTES: '1' });
    assert.equal(r.status, 2, `stdout=${r.stdout} stderr=${r.stderr}`);
    assert.match(r.stderr, /REFUSED — cost_cap_usd is set outside \[budget\] in \.paper\/config\.toml \(at the top level\)/);
    assert.doesNotMatch(r.stderr, /\$5\.00|the default|\n\s+at /);
    assert.ok(!existsSync(path.join(dir, '.paper', 'sections', '01-intro', 'DRAFT.md')), 'nothing was drafted');
    assert.ok(!existsSync(path.join(dir, '.paper', 'COSTS.jsonl')), 'nothing was charged');
    // A `budget` that is a date is no [budget] table either. It used to read as an empty one: the write ran under the
    // $5 default and went on to ask the provider (exit 1 here, where the cassettes have no answer; in production, a paid call).
    writeFileSync(path.join(dir, '.paper', 'config.toml'), 'budget = 1979-05-27\n');
    const dated = cli(dir, ['write'], { PENSMITH_TEST_CASSETTES: '1' });
    assert.equal(dated.status, 2, `stdout=${dated.stdout} stderr=${dated.stderr}`);
    assert.match(dated.stderr, /REFUSED — budget in \.paper\/config\.toml is "1979-05-27", not a \[budget\] table/);
    assert.doesNotMatch(dated.stderr, /\$5\.00|the default|could not reach|\n\s+at /);
    assert.ok(!existsSync(path.join(dir, '.paper', 'sections', '01-intro', 'DRAFT.md')), 'nothing was drafted');
    assert.ok(!existsSync(path.join(dir, '.paper', 'COSTS.jsonl')), 'nothing was charged');
    // Under [budget] it is a cap: the same call is then refused over the cap, not over the file.
    writeFileSync(path.join(dir, '.paper', 'config.toml'), '[budget]\ncost_cap_usd = 0\n');
    const capped = cli(dir, ['write'], { PENSMITH_TEST_CASSETTES: '1' });
    assert.equal(capped.status, 2, `stdout=${capped.stdout} stderr=${capped.stderr}`);
    assert.match(capped.stderr, /cost cap is \$0\.00 .*which allows no paid calls/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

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

test('the intake asks the clarifier nothing over a config.toml it cannot parse: the step is refused before any request, so no setting is read as off from it', () => {
  // `pii_redaction = true` sits in the file, which does not parse, so the intake's own reader sees no setting; the cap's strict read
  // refuses the clarifier's call before the assignment is sent anywhere.
  const dir = mkdtempSync(path.join(tmpdir(), 'pensmith-cost-cap-intake-'));
  mkdirSync(path.join(dir, '.paper'), { recursive: true });
  writeFileSync(path.join(dir, 'assignment.txt'), 'Write a 2000-word essay on attention mechanisms. Questions to jane.doe@example.edu.\n');
  writeFileSync(path.join(dir, '.paper', 'config.toml'), '[project]\npii_redaction = true\ntitle = "Coastal wetlands\n');
  try {
    const r = cli(dir, ['new'], { PENSMITH_TEST_CASSETTES: '1' });
    assert.equal(r.status, 2, `stdout=${r.stdout} stderr=${r.stderr}`);
    assert.match(r.stderr, /REFUSED — \.paper\/config\.toml is not valid TOML \(line 3, column \d+/);
    assert.match(r.stderr, /cost cap is unknown and nothing was sent/);
    assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
    assert.ok(!existsSync(path.join(dir, '.paper', 'INTAKE.json')), 'no intake was saved');
    assert.ok(!existsSync(path.join(dir, '.paper', 'EGRESS.log')) || !/anthropic|openai/i.test(readFileSync(path.join(dir, '.paper', 'EGRESS.log'), 'utf8')), 'no request went to a model provider');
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

/** Wait for `work`, and fail the test, naming `what`, when it has not settled by the deadline (a hold that was never given back would otherwise hang the file). */
async function within<T>(work: Promise<T>, what: string, ms = 30_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}: not settled after ${ms} ms`)), ms); });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** What `ASK` is expected to cost, and what it costs if it uses all of its output limit, on the default write model. */
async function askPrices(): Promise<{ estimate: number; limit: number }> {
  const call = await resolveCall({ role: ASK.role });
  const inputTokens = Math.ceil((ASK.system.length + ASK.messages[0]!.content.length) / CHARS_PER_TOKEN);
  return {
    estimate: callCost(call, { inputTokens, outputTokens: call.expectedOutputTokens }),
    limit: callCost(call, { inputTokens, outputTokens: call.maxTokens }),
  };
}

// A wave write drafts up to five sections at once. Each call used to compare
// the ledger with the cap on its own, and the ledger row is written only when
// a call returns, so every section of the wave passed against the same total
// and the wave spent well past the cap. Then each call running held what it
// was expected to cost, which still let every section use up to its output
// limit (six times what a write is expected to use), and the wave spent more
// than the cap by the number of sections running. Now each call running holds
// its output limit, and a call that would pass the cap with them waits for
// them to finish.
test('calls running at the same time each hold their output limit against the cap, so a call that would pass it waits and every call runs', async () => {
  const { estimate, limit } = await askPrices();
  assert.ok(estimate > 0 && limit > 2 * estimate, 'a write call may use much more than it is expected to');
  // Room for two calls at their limits (the second is checked at its estimate), not for a third.
  process.env['PENSMITH_COST_CAP_USD'] = String(limit * 2);

  const { generator, open, count } = gatedGenerator((model) => ({ model, inputTokens: 0, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }));
  _setGeneratorForTest(generator);
  const settled = Promise.allSettled(Array.from({ length: 5 }, () => complete(ASK)));
  await untilStarted(count, 2);
  assert.equal(count.started, 2, 'only two calls fit under the cap together, so the other three wait');
  open();
  const results = await within(settled, 'the five calls');
  assert.deepEqual(results.map((r) => r.status), Array(5).fill('fulfilled'), 'the calls that waited ran once there was room, and none was refused');
  assert.equal(count.started, 5);
  assert.equal(count.mostInFlight, 2, 'never more than two at once');
  assert.equal(costRows(root).length, 5, 'every call is in the ledger');
  const total = costTotal(root);
  assert.ok(total <= 2 * limit + (limit - estimate), `the ledger holds ${total}, more than the cap and one call's limit less its estimate`);

  // Once those calls are in the ledger, what they held is free again. A hold that was
  // never given back would make these calls wait for ever, so each is bounded.
  _setGeneratorForTest(echo);
  await within(complete(ASK), 'a call after the five');
  assert.equal(calls, 1);
  // A call that fails gives its share back too.
  _setGeneratorForTest({ async generate() { throw new GenerationError('LLM_EMPTY', 'no answer'); } });
  await assert.rejects(within(complete(ASK), 'a failing call'), GenerationError);
  await assert.rejects(within(complete(ASK), 'a second failing call'), GenerationError);
  _setGeneratorForTest(echo);
  await within(complete(ASK), 'a call after the failures');
  assert.equal(calls, 2);
});

test('calls that use all of their output limit take the paper at most one call\'s limit less its estimate past the cap, and the calls after that are refused', async () => {
  const { estimate, limit } = await askPrices();
  // The second call fits beside the first (a limit and an estimate under the cap), and the two end past it.
  const cap = limit * 1.5;
  process.env['PENSMITH_COST_CAP_USD'] = String(cap);

  const call = await resolveCall({ role: ASK.role });
  const { generator, open, count } = gatedGenerator((model) => ({ model, inputTokens: 0, outputTokens: call.maxTokens, cacheReadTokens: 0, cacheWriteTokens: 0 }));
  _setGeneratorForTest(generator);
  const runs = Array.from({ length: 5 }, () => complete(ASK).then(() => 'ran', (e: unknown) => {
    if (!(e instanceof CostCapExceededError)) throw e;
    assert.equal(e.byHolds, false, 'the paper is at its cap, not held back by calls that are running');
    return 'refused';
  }));
  await untilStarted(count, 2);
  assert.equal(count.started, 2, 'only two calls fit under the cap together, so the other three wait');
  open();
  assert.deepEqual((await within(Promise.all(runs), 'the five calls')).sort(), ['ran', 'ran', 'refused', 'refused', 'refused']);
  assert.equal(count.started, 2, 'the refused calls never reached the provider');
  const total = costTotal(root);
  assert.ok(total <= cap + (limit - estimate) + 1e-9, `the ledger holds ${total}, past the cap ${cap} by more than one call's limit less its estimate`);
});

// The review's repro, through the library: the paper had spent $4.00 of the
// default $5 cap, and five write calls each used 2,000 input and 40,000
// output tokens ($0.808). Four of them ran at once and the paper ended at
// $7.232. Only one call now fits under the cap while it runs, and once it is
// in the ledger the paper cannot take another.
test('five write calls started together on a paper with $4.00 spent of the $5 cap run one at a time, and the other four are refused as the paper is capped', async () => {
  spent(root, [['write-1', 4.00]]);
  const { generator, open, count } = gatedGenerator((model) => ({ model, inputTokens: 2_000, outputTokens: 40_000, cacheReadTokens: 0, cacheWriteTokens: 0 }));
  _setGeneratorForTest(generator);
  const settled = Promise.allSettled(Array.from({ length: 5 }, () => complete({ ...ASK, role: 'write' })));
  await untilStarted(count, 1);
  open();
  const results = await within(settled, 'the five calls');
  const ran = results.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof complete>>> => r.status === 'fulfilled');
  const refused = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  assert.equal(ran.length, 1, 'one call ran');
  assert.equal(refused.length, 4);
  for (const r of refused) {
    assert.ok(r.reason instanceof CostCapExceededError, `got ${String(r.reason)}`);
    assert.equal(r.reason.byHolds, false, 'the paper is capped: waiting for the running call would not help');
    assert.doesNotMatch(r.reason.message, /still running/, r.reason.message);
  }
  assert.equal(count.mostInFlight, 1, 'one call at a time');
  const rows = costRows(root);
  assert.equal(rows.length, 2, 'the seed row and the one call');
  assert.ok(Math.abs(costTotal(root) - (4 + ran[0]!.value.costUsd!)) < 1e-9);
  assert.ok(Math.abs(ran[0]!.value.costUsd! - 0.808) < 1e-9, `the call cost ${ran[0]!.value.costUsd}`);
});

test('a call is checked at its estimate alone, the calls beside it are held at their limit, and calls that wait go on in the order they were made as holds are given back', async () => {
  process.env['PENSMITH_COST_CAP_USD'] = '5';
  // A lone call is checked at its estimate: $1 of the $5 cap, though it may use $4.50.
  const first = await reserveWithinCostCap(1, root, 4.5);
  const admitted: string[] = [];
  const holds: CostCapHold[] = [];
  const second = reserveWithinCostCap(1, root, 4.5).then((hold) => { admitted.push('second'); holds.push(hold); });
  // A call that would fit beside the first does not go ahead of the one made before it.
  const third = reserveWithinCostCap(0.25, root, 0.25).then((hold) => { admitted.push('third'); holds.push(hold); });
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(admitted, [], 'beside a call that may use $4.50, no call that is expected to use $1 or more fits under $5, and the third waits its turn');
  first();
  await within(Promise.all([second, third]), 'the waiting calls');
  assert.deepEqual(admitted, ['second', 'third']);
  for (const hold of holds) hold();
});

// What the running calls hold is kept as running totals: each hold adds its
// limit and each release takes it off, in the order the calls came and went.
// A cap that a call just fits under is decided by those totals. Here the
// limits 0.66, 0.55 and 0.32 are held and the first is given back, which
// leaves 0.55 + 0.32 held, and a call of 0.1 beside them is 0.97 exactly,
// the cap. A sum of the same limits taken afresh from the three that are left
// is 0.8700000000000001 and would make the call wait for nothing.
test('a call that fits the cap exactly beside the calls still running is let through, with the holds kept as running totals', async () => {
  process.env['PENSMITH_COST_CAP_USD'] = '100';
  const first = await reserveWithinCostCap(0.66, root, 0.66);
  const second = await reserveWithinCostCap(0.55, root, 0.55);
  const third = await reserveWithinCostCap(0.32, root, 0.32);
  first();
  process.env['PENSMITH_COST_CAP_USD'] = '0.97';
  const fourth = reserveWithinCostCap(0.1, root, 0.1);
  const admitted = await Promise.race([fourth.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 500))]);
  // Whatever the verdict, give the others back so that the call is not left waiting.
  second();
  third();
  (await within(fourth, 'the fourth call, once the others are given back'))();
  assert.equal(admitted, true, 'the call fits the $0.97 cap beside $0.55 and $0.32 held, and was made to wait');
});

// The checks on a paper take turns, and one that waits keeps its turn: a call
// made behind a waiting one is checked, and refused if the paper has no room
// for it, only once the waiting one has been let through. This is the case
// with no call waiting ahead.
test('a call is refused at once, not made to wait, when the paper itself has no room, whatever is running and with no call waiting ahead of it', async () => {
  spent(root, [['write-1', 4.5]]);
  const running = await reserveWithinCostCap(0.25, root, 0.25);
  await assert.rejects(within(reserveWithinCostCap(1, root, 1), 'the refused call', 5_000), (e: unknown) => {
    assert.ok(e instanceof CostCapExceededError, `got ${String(e)}`);
    assert.equal(e.byHolds, false);
    assert.doesNotMatch(e.message, /still running/, e.message);
    return true;
  });
  running();
});

test('calls that wait are all let go when the cost cap becomes unreadable, none left behind', async () => {
  const { limit } = await askPrices();
  process.env['PENSMITH_COST_CAP_USD'] = String(limit * 1.1);
  const { generator, open, count } = gatedGenerator((model) => ({ model, inputTokens: 0, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }));
  _setGeneratorForTest(generator);
  const settled = Promise.allSettled(Array.from({ length: 4 }, () => complete(ASK)));
  await untilStarted(count, 1);
  assert.equal(count.started, 1, 'the others wait for the first');
  // A mistake in the file is reported by every check, and each call that waits makes one when it is let go.
  writeFileSync(path.join(root, '.paper', 'config.toml'), '[budget]\ncost_cap_usd = 1,50\n');
  open();
  const results = await within(settled, 'the four calls');
  // Whichever call took its turn first is the one that ran; the order the calls reach their turn in is not the order they were made in.
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected', 'rejected', 'rejected']);
  for (const r of results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')) assert.ok(r.reason instanceof CostCapConfigError, String(r.reason));
  assert.equal(count.started, 1, 'the refused calls never reached the provider');
});

// A call that costs nothing adds nothing to the total, so it has no room to
// wait for: it runs at once, whoever is running or waiting beside it.
test('a call that costs nothing does not wait for the calls running, nor behind a call that does', async () => {
  await withLocalModel(async (priceAt) => {
    // At $100 per million tokens one write call is expected to cost $1 and may cost $6.40, over the $5 cap.
    priceAt(100);
    const { generator, open, count } = gatedGenerator((model) => ({ model, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }));
    _setGeneratorForTest(generator);
    // One paid call runs, and a second waits for it: the cap allows no more beside a call that may use its whole limit.
    const running = complete(ASK);
    await untilStarted(count, 1);
    const waiting = complete(ASK);
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(count.started, 1, 'the second paid call waits for the first');
    priceAt(0);
    const free = complete(ASK);
    await untilStarted(count, 2);
    assert.equal(count.started, 2, 'the free call was sent at once, while the paid call waited');
    open();
    await within(Promise.all([running, waiting, free]), 'the three calls');
    assert.equal(count.started, 3);
  });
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

/** Which of the sections `slugs` name, in order, the draft files of `dir` hold. */
function draftedSections(dir: string, slugs: readonly string[]): string[] {
  return slugs.filter((slug, i) => existsSync(path.join(dir, '.paper', 'sections', `0${i + 1}-${slug}`, 'DRAFT.md')));
}

// A wave write of five sections ran them at once, each held at what a write is
// expected to use, and each then used its 40,000 output tokens: from $4.00
// spent of the $5 cap the paper ended at $7.232, five rows over, exit 2. Only
// one call fits beside nothing running, and the paper cannot take a second
// once it has been charged.
test('a wave write of five sections on a paper with $4.00 spent of the $5 cap drafts one section, and names the other four as refused over the cap', () => {
  const slugs = ['s1', 's2', 's3', 's4', 's5'] as const;
  const dir = wavePaper('pensmith-cap-wave-', slugs);
  spent(dir, [['write-1', 4.00]]);
  const run = costlyCli();
  const r = run(dir, ['write']);
  try {
    assert.equal(r.status, 2, `stdout=${r.stdout} stderr=${r.stderr}`);
    const rows = costRows(dir);
    assert.equal(rows.length, 2, `the seed row and one call: ${JSON.stringify(rows)}`);
    assert.ok(Math.abs(costTotal(dir) - 4.808) < 1e-9, 'the paper spent $4.808');
    const drafted = draftedSections(dir, slugs);
    assert.equal(drafted.length, 1, `one section was drafted: ${drafted.join(', ')}`);
    for (const slug of slugs.filter((s) => !drafted.includes(s))) {
      const n = slugs.indexOf(slug) + 1;
      // The sections all start at once, so each is refused in its own call; one that had not started is skipped.
      assert.match(r.stderr, new RegExp(`section ${n} \\(${slug}\\): (?:REFUSED — this step could take the paper past its cost cap|not drafted, because the paper is at its cost cap)`), `section ${n} is named\n${r.stderr}`);
    }
    assert.doesNotMatch(r.stderr, /still running/, 'no section is refused over the calls running beside it');
    assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// One section at a time the paper ended at the same $4.808 before, and still
// does: the first section is drafted, the second is refused over the cap, and
// the ones that have not started are skipped, each named.
test('a wave write one section at a time on a paper with $4.00 spent of the $5 cap drafts the first section, refuses the second and skips the rest', () => {
  const slugs = ['s1', 's2', 's3', 's4', 's5'] as const;
  const dir = wavePaper('pensmith-cap-wave-serial-', slugs);
  spent(dir, [['write-1', 4.00]]);
  const run = costlyCli();
  const r = run(dir, ['write', '--max-parallel', '1']);
  try {
    assert.equal(r.status, 2, `stdout=${r.stdout} stderr=${r.stderr}`);
    assert.equal(costRows(dir).length, 2, 'the seed row and one call');
    assert.deepEqual(draftedSections(dir, slugs), ['s1']);
    assert.match(r.stderr, /section 2 \(s2\): REFUSED — this step could take the paper past its cost cap/);
    for (const n of [3, 4, 5]) assert.match(r.stderr, new RegExp(`section ${n} \\(s${n}\\): not drafted, because the paper is at its cost cap\\.`), r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Holding each call at its output limit must not refuse a section of a fresh
// paper: five sections of $0.808 each fit the default cap once the calls take
// turns, and the fifth waits for one of the others instead of being refused.
test('a wave write of five sections on a fresh paper drafts all five under the default cap', () => {
  const slugs = ['s1', 's2', 's3', 's4', 's5'] as const;
  const dir = wavePaper('pensmith-cap-wave-fresh-', slugs);
  const run = costlyCli();
  const r = run(dir, ['write']);
  try {
    assert.equal(r.status, 0, `stdout=${r.stdout} stderr=${r.stderr}`);
    assert.deepEqual(draftedSections(dir, slugs), [...slugs], 'every section was drafted');
    const rows = costRows(dir);
    assert.equal(rows.length, 5);
    assert.ok(Math.abs(costTotal(dir) - 5 * 0.808) < 1e-9, 'five calls of $0.808');
    assert.doesNotMatch(r.stderr, /cost cap/, r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

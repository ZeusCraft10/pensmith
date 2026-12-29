// tests/ci-workflow.test.ts
//
// CI must gate on what Claude Code itself accepts, not on a home-made
// validator that approved invalid manifests: it installs the Claude Code CLI,
// validates the plugin and marketplace with `claude plugin validate --strict`,
// installs the plugin into a throwaway config dir, runs the shim through a
// symlink (scripts/plugin-smoke.mjs does all of that). The plugin bundle is
// never committed: CI builds it before the tests and the smoke, so both run
// against the bundle the sources produce. It runs on Node 22 and 24 on three
// OSes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { atLeast } from './lib/version-floor.js';

interface Step { name?: string; run?: string; uses?: string; shell?: string }
interface Workflow { jobs: Record<string, { strategy?: { matrix?: { os?: string[]; node?: string[] } }; steps: Step[] }> }

const ci = parseYaml(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')) as Workflow;
const job = ci.jobs['check']!;
const runs = job.steps.map((s) => s.run ?? '').join('\n');
/** Index of the first step whose `run` matches. */
const stepIndex = (re: RegExp): number => job.steps.findIndex((s) => re.test(s.run ?? ''));

test('CI runs on Node 22 and 24 on Linux, macOS and Windows', () => {
  const matrix = job.strategy?.matrix ?? {};
  assert.deepEqual([...(matrix.os ?? [])].sort(), ['macos-latest', 'ubuntu-latest', 'windows-latest']);
  assert.deepEqual([...(matrix.node ?? [])].map(String).sort(), ['22', '24']);
});

test('CI installs the Claude Code CLI and runs the plugin smoke', () => {
  // Pinned to an exact version known to pass the smoke, so a Claude Code
  // release cannot turn CI red (or green) on its own.
  assert.match(runs, /npm install -g @anthropic-ai\/claude-code@\d+\.\d+\.\d+(\s|$)/, 'pin the Claude Code CLI to an exact version');
  assert.match(runs, /node scripts\/plugin-smoke\.mjs/);
  const smoke = readFileSync(new URL('../scripts/plugin-smoke.mjs', import.meta.url), 'utf8');
  for (const needle of ["'validate', target, '--strict'", "'marketplace', 'add'", "'install', 'pensmith@pensmith'", "'details', 'pensmith@pensmith'", 'symlinkSync']) {
    assert.ok(smoke.includes(needle), `plugin-smoke.mjs must exercise ${needle}`);
  }
  // The real marketplace installs the release branch from GitHub, so the
  // smoke installs the same tree a release commits (release-tree.mjs) from a
  // throwaway local marketplace whose entry is "./plugin".
  for (const needle of ['payloadTree(', 'checkoutTree(', "source: './plugin'", 'assertBuilt(']) {
    assert.ok(smoke.includes(needle), `plugin-smoke.mjs must use ${needle}`);
  }
  // Claude Code installs the real entry with a git clone that follows the
  // user's git config, so the smoke also installs through a git source with
  // Windows' default core.autocrlf=true and compares every file.
  for (const needle of ["source: 'url'", 'autocrlf = true', 'byte for byte']) {
    assert.ok(smoke.includes(needle), `plugin-smoke.mjs must install through a git source (${needle})`);
  }
  assert.ok(!/'marketplace', 'add', repoRoot/.test(smoke), 'adding the checkout itself would install the published release, not this build');
});

test('CI builds the plugin bundle before the tests and the smoke, and never checks in a built one', () => {
  const bundle = stepIndex(/^npm run bundle\s*$/);
  assert.ok(bundle >= 0, 'CI must run `npm run bundle`');
  assert.ok(bundle < stepIndex(/npm run test(:coverage)?\b/), 'the bundle must be built before the tests');
  assert.ok(bundle < stepIndex(/node scripts\/plugin-smoke\.mjs/), 'the bundle must be built before the smoke');
  assert.ok(!/bundle:check|bundle\.mjs --check/.test(runs), 'there is no committed bundle to check');
});

test('the pinned Claude Code is one whose validator checks a plugin for files in bin/', () => {
  // claude.ai refuses a plugin with files in its bin/ folder, and
  // `claude plugin validate` says so from Claude Code 2.1.336 on, for the
  // folder in any letter case. 2.1.331 only listed `bin/` among what the
  // plugin provides, and listed nothing for `Bin/`. The smoke reads the
  // validator's report, so an older pin would pass a tree it never checked.
  const pin = /npm install -g @anthropic-ai\/claude-code@(\d+)\.(\d+)\.(\d+)(\s|$)/.exec(runs)?.slice(1, 4).map(Number);
  assert.ok(pin, 'ci.yml must install an exact Claude Code version');
  const oldest = [2, 1, 336];
  assert.ok(atLeast(pin, oldest), `ci.yml pins Claude Code ${pin.join('.')}; the bin/ check needs ${oldest.join('.')} or newer`);
});

test('npm run check builds the bundle before it runs the tests', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { scripts: Record<string, string> };
  const steps = (pkg.scripts['check'] ?? '').split('&&').map((s) => s.trim());
  assert.ok(steps.includes('npm run bundle'), `check must run npm run bundle: ${pkg.scripts['check']}`);
  assert.ok(steps.indexOf('npm run bundle') < steps.indexOf('npm test'), 'check must bundle before it tests');
  assert.ok(!('bundle:check' in pkg.scripts), 'the stale-committed-bundle check is gone');
});

test('CI runs every gate once and nothing that pins the old plugin format', () => {
  for (const cmd of ['npm run lint', 'npm run typecheck', 'npm run build']) {
    assert.equal(runs.split(cmd).length - 1, 1, `${cmd} must run exactly once`);
  }
  assert.ok(!/test:tier-contract/.test(runs), 'npm test already runs the tier-contract suite');
  assert.ok(!/validate-plugin-manifest/.test(runs), 'the legacy manifest validator is gone');
});

test('every test that needs Pandoc or TeX runs in the export lane, where a missing tool fails it', () => {
  // A test gated on needsTool skips wherever the tool is missing, and the
  // main matrix installs neither tool: outside the export lane it would only
  // ever skip.
  const lane = parseYaml(readFileSync(new URL('../.github/workflows/export.yml', import.meta.url), 'utf8')) as { jobs: Record<string, { steps: Array<Step & { env?: Record<string, string> }> }> };
  const step = Object.values(lane.jobs).flatMap((j) => j.steps).find((st) => st.env?.['PENSMITH_REQUIRE_EXPORT_TOOLS'] === '1');
  assert.ok(step?.run, 'the export lane runs its tests with PENSMITH_REQUIRE_EXPORT_TOOLS=1');
  const listed = new Set(step.run.match(/tests\/[\w.-]+\.test\.ts/g) ?? []);
  const gated = readdirSync(new URL('.', import.meta.url))
    .filter((f) => f.endsWith('.test.ts') && /needsTool\(['"]/.test(readFileSync(new URL(f, import.meta.url), 'utf8')))
    .map((f) => `tests/${f}`);
  assert.ok(gated.length > 0);
  assert.deepEqual(gated.filter((f) => !listed.has(f)), [], 'tests that need Pandoc or TeX but never run where it is required');
});

// ---- the nightly run of the plugin in a real session ----

interface NightlyStep extends Step { id?: string; if?: string; env?: Record<string, string>; with?: Record<string, string | number> }
interface Nightly {
  on: { schedule?: Array<{ cron: string }>; workflow_dispatch?: unknown; push?: unknown; pull_request?: unknown };
  permissions: Record<string, string>;
  env?: Record<string, string>;
  jobs: Record<string, { 'runs-on': string; 'timeout-minutes'?: number; env?: Record<string, string>; steps: NightlyStep[] }>;
}

const nightlyFile = (): { text: string; flow: Nightly; steps: NightlyStep[] } => {
  const text = readFileSync(new URL('../.github/workflows/nightly-tier1.yml', import.meta.url), 'utf8');
  const flow = parseYaml(text) as Nightly;
  return { text, flow, steps: Object.values(flow.jobs).flatMap((j) => j.steps) };
};
const SECRET = 'secrets.CLAUDE_CODE_OAUTH_TOKEN';

test('the nightly runs once a night off the hour, or by hand, as one time-limited job on Linux that may only read the repository', () => {
  const { flow } = nightlyFile();
  assert.deepEqual(Object.keys(flow.on).sort(), ['schedule', 'workflow_dispatch'], 'never on a push or a pull request: a run costs money');
  const [cron, ...more] = flow.on.schedule ?? [];
  assert.ok(cron && more.length === 0);
  const [minute, hour, ...rest] = cron.cron.split(' ');
  assert.match(minute!, /^[1-9]\d?$/, 'one minute, not the hour itself');
  assert.match(hour!, /^\d{1,2}$/, 'one hour: once a night');
  assert.deepEqual(rest, ['*', '*', '*']);
  assert.deepEqual(flow.permissions, { contents: 'read' });
  const [only, ...others] = Object.values(flow.jobs);
  assert.ok(only && others.length === 0);
  assert.match(only['runs-on'], /^ubuntu-/);
  assert.ok((only['timeout-minutes'] ?? 0) > 0 && only['timeout-minutes']! <= 180);
});

test('the nightly installs the pinned Claude Code, builds the bundle and runs the five cases', () => {
  const { steps } = nightlyFile();
  const all = steps.map((s) => s.run ?? '').join('\n');
  const pin = /npm install -g @anthropic-ai\/claude-code@(\d+\.\d+\.\d+)(\s|$)/.exec(all)?.[1];
  assert.equal(pin, /npm install -g @anthropic-ai\/claude-code@(\d+\.\d+\.\d+)(\s|$)/.exec(runs)?.[1], 'the version CI smokes with');
  const at = (re: RegExp): number => steps.findIndex((s) => re.test(s.run ?? ''));
  const script = at(/scripts\/tier1-e2e\.mjs/);
  for (const [before, re] of [['npm ci', /^npm ci\s*$/m], ['the derived sources', /npm run prebuild/], ['the bundle', /npm run bundle/]] as const) {
    assert.ok(at(re) >= 0 && at(re) < script, `${before} comes before the script`);
  }
  const step = steps[script]!;
  assert.match(step.run!, /for \w+ in loop journey approve-for-me write-outside-work no-trigger; do/);
  assert.match(step.run!, /--out /);
  assert.doesNotMatch(step.run!, /--with-bash|--accept-edits/, 'the cases run as a user\'s session would');
  assert.match(step.run!, /3\)[^\n]*::warning::/, 'an inconclusive case warns and does not fail the night');
  // Actions are pinned as the other workflows pin them.
  for (const use of steps.flatMap((s) => (s.uses ? [s.uses] : []))) assert.match(use, /^actions\/(checkout|setup-node|upload-artifact)@v\d+$/);
});

test('the sign-in token reaches the script\'s step and no other, and no provider key is named', () => {
  const { text, flow, steps } = nightlyFile();
  const holders = steps.filter((s) => s.env?.['CLAUDE_CODE_OAUTH_TOKEN'] !== undefined);
  assert.equal(holders.length, 1);
  assert.equal(holders[0]!.env!['CLAUDE_CODE_OAUTH_TOKEN'], `\${{ ${SECRET} }}`);
  assert.match(holders[0]!.run ?? '', /scripts\/tier1-e2e\.mjs/);
  assert.equal(flow.env, undefined);
  for (const job of Object.values(flow.jobs)) assert.equal(job.env, undefined);
  // The only other use of the secret asks whether it is set, and keeps a true or false.
  const uses = text.split(SECRET).length - 1;
  assert.equal(uses, 2);
  assert.ok(text.includes(`\${{ ${SECRET} != '' }}`));
  assert.doesNotMatch(text, /ANTHROPIC_API_KEY|OPENAI_API_KEY|API_KEY/);
});

test('with no token set the job ends green at a step that says so, and runs nothing else', () => {
  const { steps } = nightlyFile();
  const [asks, ...after] = steps;
  assert.ok(asks?.id, 'the first step answers whether there is a token');
  assert.match(asks.run ?? '', /::notice::/);
  assert.doesNotMatch(asks.run ?? '', /exit [1-9]/);
  const gate = `steps.${asks.id}.outputs.present == 'true'`;
  assert.ok(after.length > 0);
  for (const step of after) assert.ok(step.if?.includes(gate), `${step.name ?? step.uses} runs only with a token`);
});

test('the nightly keeps the saved recordings, which the script has cut the token out of', () => {
  const { steps } = nightlyFile();
  const upload = steps.find((s) => s.uses?.startsWith('actions/upload-artifact@'));
  assert.ok(upload, 'an artifact is uploaded');
  assert.match(upload.if ?? '', /always\(\)/, 'also when a case failed: that is when it is needed');
  const out = /--out "\$(\w+)\/\$\w+"/.exec(steps.map((s) => s.run ?? '').join('\n'))?.[1];
  assert.ok(out, 'the script saves under one folder');
  assert.match(String(upload.with?.['path']), /recordings/);
  const script = readFileSync(new URL('../scripts/tier1-e2e.mjs', import.meta.url), 'utf8');
  assert.match(script, /const keep = \(file, text, env\) => writeFileSync\(file, redact\(/);
});

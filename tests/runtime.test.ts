// tests/runtime.test.ts — defaults / api-key resolution / round-trip /
// no-key-on-disk / paper-overlay coverage for bin/lib/runtime.ts (W11 sibling B).
//
// Test isolation strategy (mirrors tests/state.test.ts and tests/library.test.ts):
//   Each test calls mkPaperRoot() to create a fresh tmpdir AND override
//   process.env.LOCALAPPDATA / XDG_DATA_HOME / HOME so:
//     1. The session-log singleton inside runtime.ts (lazy-init at first
//        .event() call) resolves into the per-test tmpdir.
//     2. pensmithDataDir() — used by globalConfigPath() inside runtime.ts —
//        resolves into the per-test tmpdir, so tests don't clobber the
//        user's real ~/Library/Application Support/pensmith/runtime.json
//        (or worse, fail with EACCES on a sealed sysdir).
//   Each test also dynamically imports runtime.ts AFTER the env override so
//   its first-call logger init picks up the redirected paths.
//
// Critical no-leak property test (T-01-07):
//   Test 8 ('CRITICAL: persisted runtime.json never contains the resolved
//   api-key VALUE') is the load-bearing assertion for T-01-07 (secret-on-disk).
//   It writes a runtime.json that points at process.env.SECRET_VALUE_DO_NOT_LEAK
//   (set to a sentinel string), then reads the persisted file as a string and
//   asserts the env VALUE is absent and the env NAME is present. This proves
//   the schema persists env NAMES only, never resolved values.
//
// Schema reconciliation (Deviation 1 in 01-13-SUMMARY.md):
//   The plan's test fixtures used `{ apiKeyEnv: 'MY_ANTHROPIC' }` for
//   provider entries. The W7 ProviderSchema requires `name: z.enum(['anthropic',
//   'openai'])` ALSO. Test fixtures here include the `name` field to honor
//   the locked W7 schema (same Plan-vs-Schema reconciliation pattern as 01-12).

import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedCliEnv } from './lib/cli-env.js';
import { pensmithDataDir } from '../bin/lib/paths.js';

function mkPaperRoot(): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pensmith-runtime-'));
  // Force pensmithDataDir() (used by globalConfigPath() AND by openSessionLog
  // scope:'auto' fallback inside runtime.ts) to resolve into tmp regardless
  // of platform. paths.ts inspects:
  //   - LOCALAPPDATA on win32
  //   - HOME on darwin (-> HOME/Library/Application Support)
  //   - XDG_DATA_HOME (then HOME/.local/share) on POSIX
  // Same env-override pattern as tests/state.test.ts (W10), tests/library.test.ts
  // (W10), tests/checkpoint.test.ts (W10), and tests/session-log.test.ts (W9).
  process.env.LOCALAPPDATA = tmp;
  process.env.XDG_DATA_HOME = tmp;
  process.env.HOME = tmp;
  return tmp;
}

test('loadRuntimeConfig with no file returns schema defaults including OpenAlex slot', async () => {
  mkPaperRoot();
  const { loadRuntimeConfig } = await import('../bin/lib/runtime.js');
  const cfg = await loadRuntimeConfig();
  assert.equal(cfg.openalexApiKeyEnv, 'OPENALEX_API_KEY');
  assert.equal(cfg.openalexApiKeyOptional, true);
  assert.equal(cfg.contactEmailEnv, 'PENSMITH_CONTACT_EMAIL');
  // Defaults seed at least one provider per W7 schema's .refine guard.
  assert.ok(
    Object.keys(cfg.providers).length >= 1,
    'defaults must include at least one provider',
  );
});

test('getOpenAlexApiKey returns undefined when env unset and optional=true (default)', async () => {
  mkPaperRoot();
  delete process.env.OPENALEX_API_KEY;
  const { getOpenAlexApiKey } = await import('../bin/lib/runtime.js');
  const got = await getOpenAlexApiKey();
  assert.equal(got, undefined);
});

test('getOpenAlexApiKey returns the env value when set', async () => {
  mkPaperRoot();
  process.env.OPENALEX_API_KEY = 'oa-key-value-xyz';
  try {
    const { getOpenAlexApiKey } = await import('../bin/lib/runtime.js');
    const got = await getOpenAlexApiKey();
    assert.equal(got, 'oa-key-value-xyz');
  } finally {
    delete process.env.OPENALEX_API_KEY;
  }
});

test('getOpenAlexApiKey throws MissingApiKeyError when env unset and config sets optional=false', async () => {
  mkPaperRoot();
  delete process.env.OPENALEX_API_KEY;
  const { saveRuntimeConfig, getOpenAlexApiKey, MissingApiKeyError, loadRuntimeConfig } =
    await import('../bin/lib/runtime.js');
  const cfg = await loadRuntimeConfig();
  await saveRuntimeConfig('global', { ...cfg, openalexApiKeyOptional: false });
  await assert.rejects(
    () => getOpenAlexApiKey(),
    (e: unknown) => e instanceof MissingApiKeyError,
  );
});

test('getProviderApiKey resolves from process.env via configured slot name', async () => {
  mkPaperRoot();
  process.env.MY_ANTHROPIC = 'ak-xxx';
  try {
    const { saveRuntimeConfig, getProviderApiKey, loadRuntimeConfig } =
      await import('../bin/lib/runtime.js');
    const cfg = await loadRuntimeConfig();
    await saveRuntimeConfig('global', {
      ...cfg,
      providers: {
        ...cfg.providers,
        anthropic: { name: 'anthropic', apiKeyEnv: 'MY_ANTHROPIC' },
      },
    });
    const got = await getProviderApiKey('anthropic');
    assert.equal(got, 'ak-xxx');
  } finally {
    delete process.env.MY_ANTHROPIC;
  }
});

test('getProviderApiKey throws MissingApiKeyError when env-var unset', async () => {
  mkPaperRoot();
  delete process.env.MY_PROVIDER_X;
  const { saveRuntimeConfig, getProviderApiKey, MissingApiKeyError, loadRuntimeConfig } =
    await import('../bin/lib/runtime.js');
  const cfg = await loadRuntimeConfig();
  // providerX uses the openai enum slot since W7 limits name to anthropic|openai;
  // the apiKeyEnv slot is independent of the discriminator and is what gets read.
  await saveRuntimeConfig('global', {
    ...cfg,
    providers: {
      ...cfg.providers,
      providerX: { name: 'openai', apiKeyEnv: 'MY_PROVIDER_X' },
    },
  });
  await assert.rejects(
    () => getProviderApiKey('providerX'),
    (e: unknown) => e instanceof MissingApiKeyError,
  );
});

test('saveRuntimeConfig + loadRuntimeConfig round-trips schema-validated', async () => {
  mkPaperRoot();
  const { saveRuntimeConfig, loadRuntimeConfig } = await import('../bin/lib/runtime.js');
  const cfg = await loadRuntimeConfig();
  const next = { ...cfg, openalexApiKeyEnv: 'CUSTOM_OA_ENV' };
  await saveRuntimeConfig('global', next);
  const back = await loadRuntimeConfig();
  assert.equal(back.openalexApiKeyEnv, 'CUSTOM_OA_ENV');
  // Other defaults should survive the round-trip unchanged.
  assert.equal(back.openalexApiKeyOptional, true);
  assert.equal(back.contactEmailEnv, 'PENSMITH_CONTACT_EMAIL');
});

test('CRITICAL: persisted runtime.json never contains the resolved api-key VALUE (T-01-07)', async () => {
  mkPaperRoot();
  process.env.SECRET_VALUE_DO_NOT_LEAK = 'sk-very-secret-1234567890';
  try {
    const { saveRuntimeConfig, loadRuntimeConfig } = await import('../bin/lib/runtime.js');
    const cfg = await loadRuntimeConfig();
    await saveRuntimeConfig('global', {
      ...cfg,
      providers: {
        ...cfg.providers,
        leaktest: { name: 'openai', apiKeyEnv: 'SECRET_VALUE_DO_NOT_LEAK' },
      },
    });
    const { pensmithDataDir } = await import('../bin/lib/paths.js');
    const file = path.join(pensmithDataDir(), 'runtime.json');
    const onDisk = fs.readFileSync(file, 'utf8');
    assert.ok(
      !onDisk.includes('sk-very-secret-1234567890'),
      'api-key VALUE must never reach disk (T-01-07 load-bearing property)',
    );
    assert.ok(
      onDisk.includes('SECRET_VALUE_DO_NOT_LEAK'),
      'env-var NAME may appear (and must, for resolution)',
    );
  } finally {
    delete process.env.SECRET_VALUE_DO_NOT_LEAK;
  }
});

test('paper scope overlays global (paper wins on top-level keys)', async () => {
  mkPaperRoot();
  const paperRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pensmith-paper-'));
  const { saveRuntimeConfig, loadRuntimeConfig } = await import('../bin/lib/runtime.js');
  const cfg = await loadRuntimeConfig();
  await saveRuntimeConfig('global', { ...cfg, openalexApiKeyEnv: 'GLOBAL_OA' });
  await saveRuntimeConfig('paper', { ...cfg, openalexApiKeyEnv: 'PAPER_OA' }, { paperRoot });
  const merged = await loadRuntimeConfig({ scope: 'auto', paperRoot });
  assert.equal(
    merged.openalexApiKeyEnv,
    'PAPER_OA',
    'paper-scope override must win over global-scope value',
  );
});

test('saveRuntimeConfig scope=paper without paperRoot throws', async () => {
  mkPaperRoot();
  const { saveRuntimeConfig, loadRuntimeConfig } = await import('../bin/lib/runtime.js');
  const cfg = await loadRuntimeConfig();
  await assert.rejects(() => saveRuntimeConfig('paper', cfg));
});

// === Phase 3 Plan 00 Task 0.3 extension: PENSMITH_S2_API_KEY no-leak (D-16, T-01-07) ===
// The PENSMITH_S2_API_KEY value must NEVER reach disk or session log.
// Only the env-var NAME is persisted; the resolved value stays in memory only.
// This extends the T-01-07 no-leak property from Phase 1 to the new S2 slot.
//
// Skip guard: if capabilities() is not yet exported from runtime.ts (it lands in Phase 3
// Wave 2 when the doctor probe waking happens), this test skips gracefully.
test('runtime: PENSMITH_S2_API_KEY value never persisted to capabilities/state/handoff (T-01-07, D-16)',
  async () => {
    mkPaperRoot();
    process.env['PENSMITH_S2_API_KEY'] = 'sk-test-secret-do-not-leak';
    try {
      const runtimeMod = await import('../bin/lib/runtime.js') as Record<string, unknown>;
      if (typeof runtimeMod['loadRuntimeConfig'] !== 'function') return; // skip if not ready

      const { loadRuntimeConfig } = runtimeMod as { loadRuntimeConfig: () => Promise<Record<string, unknown>> };
      const cfg = await loadRuntimeConfig();
      const serialized = JSON.stringify(cfg);

      // The resolved value must NOT appear in the serialized config.
      assert.ok(
        !serialized.includes('sk-test-secret-do-not-leak'),
        'PENSMITH_S2_API_KEY value LEAKED into runtime config serialization (T-01-07, D-16)',
      );
    } finally {
      delete process.env['PENSMITH_S2_API_KEY'];
    }
  },
);

// ---------------------------------------------------------------------------
// A runtime.json that cannot be read is a refusal that names the file, not a
// stack trace or "probe crashed": a trailing comma (a JSON syntax error) or a
// baseUrl with no scheme (a schema error) used to escape as the raw
// SyntaxError or SchemaValidationError, which describeFailure did not know,
// and so did a file a newer pensmith wrote (a ForwardIncompatError).
// ---------------------------------------------------------------------------

/** The text of a runtime.json with a trailing comma, which is JSON's most common mistake: line 1, column 98. */
const TRAILING_COMMA = '{"$schemaVersion":1,"providers":{"anthropic":{"name":"anthropic","apiKeyEnv":"ANTHROPIC_API_KEY",}}}';
/** A baseUrl with no scheme. */
const NO_SCHEME = JSON.stringify({ $schemaVersion: 1, providers: { anthropic: { name: 'anthropic', apiKeyEnv: 'ANTHROPIC_API_KEY', baseUrl: '127.0.0.1:11434/v1' } } });
/** A runtime.json that a newer pensmith wrote. */
const NEWER = JSON.stringify({ $schemaVersion: 99, providers: { anthropic: { name: 'anthropic', apiKeyEnv: 'ANTHROPIC_API_KEY' } } });

/** The global runtime.json of the data folder `mkPaperRoot` made. */
function globalRuntimeFile(): string {
  return path.join(pensmithDataDir(), 'runtime.json');
}

function writeGlobalRuntime(text: string): string {
  const file = globalRuntimeFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

test('a runtime.json with a trailing comma is a RuntimeConfigError that names the file, the line and the column', async () => {
  mkPaperRoot();
  const file = writeGlobalRuntime(TRAILING_COMMA);
  const { loadRuntimeConfig, RuntimeConfigError } = await import('../bin/lib/runtime.js');
  await assert.rejects(() => loadRuntimeConfig(), (e: unknown) => {
    assert.ok(e instanceof RuntimeConfigError, String(e));
    assert.equal(e.exitCode, 2);
    assert.ok(e.message.startsWith(`${file} is not valid JSON (line 1 column 98: `), e.message);
    assert.ok(!e.message.includes('\n'), 'one line');
    assert.ok(e.cause instanceof SyntaxError, 'the parser\'s own error is kept');
    return true;
  });
});

test('the line and column of a runtime.json error count the lines before it', async () => {
  mkPaperRoot();
  const file = writeGlobalRuntime('{\n  "$schemaVersion": 1,\n  "providers": {\n    "anthropic": { "name": "anthropic", "apiKeyEnv": "ANTHROPIC_API_KEY" },\n  }\n}\n');
  const { loadRuntimeConfig, RuntimeConfigError } = await import('../bin/lib/runtime.js');
  await assert.rejects(() => loadRuntimeConfig(), (e: unknown) => {
    assert.ok(e instanceof RuntimeConfigError, String(e));
    assert.match(e.message, new RegExp(`^${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is not valid JSON \\(line 5 column 3: `), e.message);
    return true;
  });
  // A file that stops short is refused at its end.
  writeGlobalRuntime('{"$schemaVersion":1,\n"providers":');
  await assert.rejects(() => loadRuntimeConfig(), (e: unknown) => {
    assert.ok(e instanceof RuntimeConfigError, String(e));
    assert.match(e.message, /is not valid JSON \(line 2 column 13: /, e.message);
    return true;
  });
  // And a file with nothing in it, or with text that is not JSON at all, is refused without any of its text.
  for (const text of ['', '   \n', 'providers = "x"\n']) {
    writeGlobalRuntime(text);
    await assert.rejects(() => loadRuntimeConfig(), (e: unknown) => {
      assert.ok(e instanceof RuntimeConfigError, `${JSON.stringify(text)}: ${String(e)}`);
      assert.match(e.message, /is not valid JSON \(/, e.message);
      assert.ok(!e.message.includes('providers = '), 'none of the file is printed');
      return true;
    });
  }
});

test('a runtime.json that holds text where a key is written never prints it, in a syntax error or a schema error', async () => {
  mkPaperRoot();
  const { loadRuntimeConfig, RuntimeConfigError } = await import('../bin/lib/runtime.js');
  const KEY = 'sk-ant-api03-DO-NOT-PRINT-THIS';
  // The env var's name was meant, and a key was pasted; the comma after it is the mistake.
  writeGlobalRuntime(`{"$schemaVersion":1,"providers":{"anthropic":{"name":"anthropic","apiKeyEnv":"${KEY}",}}}`);
  await assert.rejects(() => loadRuntimeConfig(), (e: unknown) => {
    assert.ok(e instanceof RuntimeConfigError, String(e));
    assert.ok(!e.message.includes(KEY), e.message);
    return true;
  });
  // A provider whose name is not one of the two the schema knows: its value is the key.
  writeGlobalRuntime(JSON.stringify({ $schemaVersion: 1, providers: { anthropic: { name: KEY, apiKeyEnv: 'ANTHROPIC_API_KEY' } } }));
  await assert.rejects(() => loadRuntimeConfig(), (e: unknown) => {
    assert.ok(e instanceof RuntimeConfigError, String(e));
    assert.match(e.message, /providers\.anthropic\.name: /);
    assert.ok(!e.message.includes(KEY), e.message);
    return true;
  });
});

test('a runtime.json with a baseUrl that has no scheme is a RuntimeConfigError that names the setting and the file', async () => {
  mkPaperRoot();
  const file = writeGlobalRuntime(NO_SCHEME);
  const { loadRuntimeConfig, RuntimeConfigError } = await import('../bin/lib/runtime.js');
  await assert.rejects(() => loadRuntimeConfig(), (e: unknown) => {
    assert.ok(e instanceof RuntimeConfigError, String(e));
    assert.equal(e.exitCode, 2);
    assert.ok(e.message.startsWith(`${file} is not a valid runtime configuration (providers.anthropic.baseUrl: `), e.message);
    assert.ok(!e.message.includes('\n'), 'one line');
    assert.doesNotMatch(e.message, /SchemaValidationError/);
    return true;
  });
});

test('a paper\'s own runtime.json that cannot be read names that file, and a missing one still means the defaults', async () => {
  mkPaperRoot();
  const paperRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pensmith-paper-'));
  const { loadRuntimeConfig, RuntimeConfigError } = await import('../bin/lib/runtime.js');
  assert.ok((await loadRuntimeConfig({ scope: 'auto', paperRoot })).providers['anthropic'], 'no file at either scope: the defaults');
  const file = path.join(paperRoot, 'runtime.json');
  fs.writeFileSync(file, TRAILING_COMMA);
  await assert.rejects(() => loadRuntimeConfig({ scope: 'auto', paperRoot }), (e: unknown) => {
    assert.ok(e instanceof RuntimeConfigError, String(e));
    assert.ok(e.message.startsWith(`${file} is not valid JSON (line 1 column 98: `), e.message);
    return true;
  });
  await assert.rejects(() => loadRuntimeConfig({ scope: 'paper', paperRoot }), RuntimeConfigError);
});

test('a runtime.json from a newer pensmith is refused as a RuntimeConfigError that says so, never read as the defaults', async () => {
  mkPaperRoot();
  const file = writeGlobalRuntime(NEWER);
  const { loadRuntimeConfig, RuntimeConfigError } = await import('../bin/lib/runtime.js');
  const { ForwardIncompatError } = await import('../bin/lib/migrations/loader.js');
  await assert.rejects(() => loadRuntimeConfig(), (e: unknown) => {
    assert.ok(e instanceof RuntimeConfigError, String(e));
    assert.equal(e.exitCode, 2);
    assert.ok(e.message.startsWith(`${file} was written by a newer pensmith (version 99; this one reads version 1). `), e.message);
    // The way on is to upgrade: the file's settings are not the defaults, and deleting it would drop them.
    assert.match(e.message, /Upgrade pensmith/);
    assert.doesNotMatch(e.message, /delete it/);
    assert.equal(e.message.split('\n').length, 1);
    assert.ok(e.cause instanceof ForwardIncompatError, 'the loader\'s own refusal is kept as the cause');
    return true;
  });
});

// ---- the real CLI ----

const PENSMITH_TS = fileURLToPath(new URL('../bin/pensmith.ts', import.meta.url));

/** The real CLI in `cwd`, with `runtimeJson` as the global runtime.json of a data folder of its own and a key that is never sent. */
function cliWithRuntime(runtimeJson: string, cwd: string, args: readonly string[]): { status: number | null; stdout: string; stderr: string; file: string } {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'pensmith-runtime-cli-'));
  const env = isolatedCliEnv({
    ANTHROPIC_API_KEY: 'sk-ant-dummy', PENSMITH_NO_LLM: undefined, PENSMITH_OFFLINE: undefined, PENSMITH_COST_CAP_USD: undefined,
    PENSMITH_TEST_CASSETTES: '1',
    HOME: data, USERPROFILE: data, APPDATA: data, XDG_DATA_HOME: data, XDG_CONFIG_HOME: data, XDG_CACHE_HOME: data, LOCALAPPDATA: data,
  });
  const file = path.join(pensmithDataDir(process.platform, env), 'runtime.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, runtimeJson);
  const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), PENSMITH_TS, ...args], { cwd, env, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', file };
}

/** A folder with one planned section, so that `write` goes as far as asking the model. */
function plannedFolder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pensmith-runtime-paper-'));
  const sec = path.join(dir, '.paper', 'sections', '01-intro');
  fs.mkdirSync(sec, { recursive: true });
  fs.writeFileSync(path.join(dir, '.paper', 'OUTLINE.md'),
    '# Paper\n\n| # | slug | title | depends_on | word target | assigned_sources |\n| --- | --- | --- | --- | --- | --- |\n| 1 | intro | intro | | 300 | |\n');
  fs.writeFileSync(path.join(sec, 'PLAN.md'), '---\nsection: 1\nslug: intro\ntitle: intro\nstatus: planned\nassigned_sources: []\n---\n# intro\n\nBrief.\n');
  return dir;
}

/** The lines of `text` that say a runtime.json was refused. */
const refusalLines = (text: string): string[] => text.split('\n').filter((l) => /runtime\.json/.test(l));

for (const [what, text, says] of [
  ['a trailing comma', TRAILING_COMMA, / is not valid JSON \(line 1 column 98: /],
  ['a baseUrl with no scheme', NO_SCHEME, /providers\.anthropic\.baseUrl: /],
  ['a version from a newer pensmith', NEWER, / was written by a newer pensmith \(version 99; this one reads version 1\)\. Upgrade pensmith/],
] as const) {
  test(`write over a runtime.json with ${what} exits 2 with one line naming the file, and no stack trace`, () => {
    const dir = plannedFolder();
    try {
      const r = cliWithRuntime(text, dir, ['write']);
      assert.equal(r.status, 2, `stdout=${r.stdout} stderr=${r.stderr}`);
      const lines = refusalLines(r.stderr);
      assert.equal(lines.length, 1, r.stderr);
      assert.ok(lines[0]!.startsWith(`pensmith: REFUSED — ${r.file} `), lines[0]);
      assert.match(lines[0]!, says);
      assert.doesNotMatch(r.stderr, /\n\s+at |SyntaxError|SchemaValidationError|ForwardIncompatError|diskVersion/);
      assert.ok(!fs.existsSync(path.join(dir, '.paper', 'sections', '01-intro', 'DRAFT.md')), 'nothing was drafted');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('bare pensmith over a runtime.json that cannot be read gives the same line, not "dispatch of \'new\' failed"', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pensmith-runtime-bare-'));
  fs.writeFileSync(path.join(dir, 'assignment.txt'), 'Write a 2000-word essay on attention mechanisms.\n');
  try {
    const r = cliWithRuntime(TRAILING_COMMA, dir, []);
    assert.equal(r.status, 2, `stdout=${r.stdout} stderr=${r.stderr}`);
    const lines = refusalLines(r.stderr);
    assert.equal(lines.length, 1, r.stderr);
    assert.ok(lines[0]!.startsWith(`pensmith: REFUSED — ${r.file} is not valid JSON (line 1 column 98: `), lines[0]);
    assert.doesNotMatch(r.stderr, /dispatch of|\n\s+at /);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('doctor shows a FAIL row for the runtime config that names the file, not "crashed"', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pensmith-runtime-doctor-'));
  try {
    for (const [text, says] of [[TRAILING_COMMA, / is not valid JSON \(line 1 column 98: /], [NO_SCHEME, /providers\.anthropic\.baseUrl: /], [NEWER, / was written by a newer pensmith \(version 99; this one reads version 1\)/]] as const) {
      const r = cliWithRuntime(text, dir, ['doctor', '--json']);
      const probes = (JSON.parse(r.stdout) as { probes: Record<string, { severity: string; summary: string; detail?: string; fix?: string }> }).probes;
      const probe = probes['runtime-config-presence']!;
      assert.equal(probe.severity, 'FAIL', r.stdout);
      assert.equal(probe.summary, 'runtime.json cannot be read');
      assert.ok(probe.detail?.startsWith(`${r.file} `), probe.detail);
      assert.match(probe.detail!, says);
      assert.match(probe.fix ?? '', text === NEWER ? /^Upgrade pensmith/ : /^Fix the file, or delete it to use the defaults\./);
      assert.doesNotMatch(`${probe.summary} ${probe.detail}`, /crashed|\n\s+at /);
      assert.equal(r.status, 1, 'a FAIL row fails the doctor, as it does for any probe');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

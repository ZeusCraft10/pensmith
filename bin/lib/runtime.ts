// bin/lib/runtime.ts — runtime SDK config loader (ARCH-14, D-61, D-65) +
// OPENALEX_API_KEY slot per RESEARCH §Key Finding #5.
//
// W11 sibling B — same architectural shape as bin/lib/state.ts (W10) and
// bin/lib/library.ts (W10), with two deliberate divergences:
//
//   1. Two-scope path resolution. Global config lives at
//      `pensmithDataDir()/runtime.json` (W1 platform-local data dir per
//      D-40 — NEVER inside .paper/, OneDrive non-negotiable). Paper config
//      overlay lives at `<paperRoot>/runtime.json` (paper-scope override).
//      `loadRuntimeConfig({scope:'auto', paperRoot?})` merges global ->
//      paper-overlay with paper winning on top-level keys (providers map
//      deep-merges by providerId).
//
//   2. ENOENT translation -> defaults, NOT NotFoundError. Runtime config is
//      OPTIONAL everywhere — first-run pensmith has no runtime.json and the
//      schema defaults are sufficient to operate. This differs from
//      state/library/checkpoint where the file is authoritative; for
//      runtime config, "absent" == "use defaults", not "error".
//
// W2 (atomic-write) + W3 (lock) chokepoint composition is unchanged — the
// write path validates via RuntimeConfigSchema.parse, takes withLock, and
// writes via atomicWriteFile. The read path uses W7 loadAndMigrate; missing
// files become schema defaults instead of throwing.
//
// Key Finding #5 / D-61 — OPENALEX_API_KEY slot semantics:
//   getOpenAlexApiKey() reads process.env[config.openalexApiKeyEnv ??
//   'OPENALEX_API_KEY']. When the env var is unset AND
//   config.openalexApiKeyOptional === true (default per W7 schema), returns
//   undefined — callers degrade gracefully. When openalexApiKeyOptional ===
//   false, throws MissingApiKeyError. This means the env-var slot SHIPS NOW
//   even though the OpenAlex client lands in a later phase, so post-Phase-1
//   callsites have one canonical accessor and don't need a schema migration
//   when they wire it to actual HTTP calls.
//
// Critical no-leak property (T-01-07):
//   - Resolved api-key VALUES never reach disk. Only env-var NAMES are
//     persisted (W7 schema enforces via z.string() on apiKeyEnv field, not
//     a discriminated union with the actual key — there's no field where a
//     key value could be stored).
//   - Resolved api-key VALUES never reach the session log. Every log()
//     event-kind call payload contains envName / providerId / present /
//     optional / scope / schemaVersion only — NEVER the resolved string.
//   - tests/runtime.test.ts has the load-bearing no-leak property test:
//     after saving a runtime.json that points at process.env.SECRET_VALUE,
//     reading the persisted file as a string asserts the env VALUE is
//     absent and the env NAME is present.
//
// Foundation-slice contract:
//   - The runtime config is read-only at start of pensmith — saves go
//     through saveRuntimeConfig only. We acquire withLock on:
//       (a) every saveRuntimeConfig (W10 pattern), AND
//       (b) every readOne call when writeBack:true is in effect (BLOCKER-02
//           fix). The loader's writeBack branch issues atomicWriteFile when
//           a forward migration runs; without the lock, two concurrent
//           loadRuntimeConfig callers each migrating a v(N-1) file to vN
//           would race tmp+rename writes against each other AND against
//           any concurrent saveRuntimeConfig.
//     There is no "load INSIDE the lock for updateConfig" pattern here
//     because Phase 1 ships no updateRuntimeConfig — saves are full
//     replacements (config edits go through `pensmith config <key>=<value>`
//     in Phase 7+, which is out-of-scope here).
//
//     Auto-mode (`scope:'auto'`) reads global first, then paper. Each is
//     wrapped in its OWN withLock — the locks are sequential (not nested);
//     the global lock is released before the paper lock is acquired.
//
// Forward-incompat contract (T-01-COMPAT-01 mitigation):
//   - ForwardIncompatError from loadAndMigrate is a refusal, never the
//     defaults — runtime config is AUTHORITATIVE persistence (vs.
//     checkpoint's append-only audit-log carve-out from D-39). A
//     newer-on-disk runtime.json from a future pensmith version, opened by
//     older code, MUST refuse-forward so we don't silently drop fields. It
//     leaves readOne as a RuntimeConfigError (exit 2, one line, the loader's
//     error as its cause) so that a step prints it as a refusal, where the
//     raw error ended in a stack trace.
//
// Imports limited to: node:fs, node:path, and the W2/W3/W7/W9 chokepoint
// modules. No third-party deps. No env var reads outside getProviderApiKey
// and getOpenAlexApiKey (those are the explicit, tested points where env ->
// runtime crosses the trust boundary).

import * as fs from 'node:fs';
import * as path from 'node:path';
import { atomicWriteFile, readFileGuarded } from './atomic-write.js';
import { EXIT_REFUSED } from './exit-codes.js';
import { withLock } from './lock.js';
import { ForwardIncompatError, loadAndMigrate, SchemaValidationError } from './migrations/loader.js';
import {
  Schema as RuntimeConfigSchema,
  CURRENT_RUNTIME_CONFIG_VERSION,
  type RuntimeConfig,
} from './schemas/runtime-config.js';
import { pensmithDataDir } from './paths.js';
import { printableLine, quotedText } from './printable.js';
import { openSessionLog, type SessionLogger } from './session-log.js';

// ---------------------------------------------------------------------------
// Types + Errors (per <interfaces> in 01-13-PLAN.md).
// ---------------------------------------------------------------------------

export type LoadScope = 'global' | 'paper' | 'auto';

export class MissingApiKeyError extends Error {
  code = 'MISSING_API_KEY' as const;
  constructor(message: string) {
    super(message);
    this.name = 'MissingApiKeyError';
  }
}

/**
 * A runtime.json that exists but cannot be read: it is not JSON, it is JSON
 * that is not a runtime configuration (a baseUrl with no scheme), or a newer
 * pensmith wrote it. Every step that asks the model needs it, so each is
 * refused (exit 2) until the file is fixed; the defaults are for a file that
 * is not there, not for one that is wrong. The message is one line that names
 * the file and where the mistake is, and holds none of the file's text: a key
 * pasted where an env var's name goes is not printed back.
 */
export class RuntimeConfigError extends Error {
  readonly exitCode = EXIT_REFUSED;
  /** What is wrong, with the file's path: the message without the way on. */
  readonly problem: string;
  /** The way on, for a file that is wrong. */
  static readonly REMEDY = 'Fix the file, or delete it to use the defaults';
  /** The way on, for a file a newer pensmith wrote: its settings are not wrong, and deleting the file would drop them. */
  static readonly REMEDY_NEWER = 'Upgrade pensmith, or restore a runtime.json this version can read';
  /** The way on, without the closing full stop. */
  readonly remedy: string;
  constructor(file: string, what: string, options?: { cause?: unknown; remedy?: string }) {
    const problem = printableLine(`${file} ${what}`, 600);
    const remedy = options?.remedy ?? RuntimeConfigError.REMEDY;
    super(`${problem}. ${remedy}, and run the step again.`, options);
    this.name = 'RuntimeConfigError';
    this.problem = problem;
    this.remedy = remedy;
  }
}

/** The 1-based line and column of the character at `position` of `text`. */
function lineAndColumn(text: string, position: number): { line: number; column: number } {
  const before = text.slice(0, position);
  const lastBreak = before.lastIndexOf('\n');
  return { line: before.split('\n').length, column: position - lastBreak };
}

/**
 * What JSON.parse said was wrong with `text`, in words that hold none of it.
 * V8's own message may quote a piece of the file ("Unexpected token ',',
 * "{…" is not valid JSON"), and a key pasted where an env var's name goes is
 * in that piece, so the reason is rebuilt: the token alone, or the message
 * before its position. The line and column come from the position V8 gives, or
 * the end of the text for a file that stops short; for a message with neither
 * they are left out rather than guessed.
 */
function jsonProblem(text: string, err: SyntaxError): string {
  const message = err.message;
  const at = /^(.*?)(?: in JSON)? at position (\d+)(?: \(line \d+ column \d+\))?$/s.exec(message);
  const token = /^Unexpected token '(.*?)',? /s.exec(message);
  const atEnd = /end of JSON input/.test(message);
  const reason = at ? at[1]! : token ? `Unexpected token ${quotedText(token[1])}` : atEnd ? 'The file ends before the JSON does' : 'Not JSON';
  const position = at ? Number(at[2]) : atEnd ? text.length : null;
  if (position === null) return `is not valid JSON (${reason})`;
  const { line, column } = lineAndColumn(text, position);
  return `is not valid JSON (line ${line} column ${column}: ${reason})`;
}

/** Where a runtime.json is not a runtime configuration, from zod's issues: each path and what is wrong at it, without the value found there. */
function schemaProblem(err: SchemaValidationError): string {
  const issues = err.zodIssue.map((i) => {
    // zod's message for an enum quotes the value it was given, which may be a key.
    const message = i.code === 'invalid_enum_value' ? i.message.replace(/, received .*$/s, '') : i.message;
    return `${i.path.length > 0 ? i.path.join('.') : 'the file'}: ${message}`;
  });
  const shown = issues.slice(0, 3).join('; ');
  return `is not a valid runtime configuration (${shown}${issues.length > 3 ? `; and ${issues.length - 3} more` : ''})`;
}

/**
 * What a step that asks the model prints in a terminal when no key is set,
 * before it exits 1.
 *
 * It names the variable the provider reads (from `err`, which never holds a
 * key's value). It is a terminal's message only: inside Claude Code a step
 * calls no model and refuses before it looks for a key (bin/lib/host.ts).
 * `also` is a further line a step can add, such as another way to give what
 * it needs.
 */
export function noKeyMessage(verb: string, err: MissingApiKeyError, also?: string): string {
  return (
    `pensmith ${verb}: ERROR — no LLM key configured: ${err.message}.\n` +
    `In a terminal this step asks the model, which needs a key. ` +
    `Set it, or name another provider in runtime.json, then run the step again.\n` +
    (also !== undefined ? `${also}\n` : '')
  );
}

// Re-export the RuntimeConfig type so callers can import it from this module
// (consistent with state.ts / library.ts / checkpoint.ts).
export type { RuntimeConfig };

// ---------------------------------------------------------------------------
// Internals.
// ---------------------------------------------------------------------------

/**
 * Resolve the absolute path to the GLOBAL runtime.json under pensmithDataDir().
 * Per D-40 / D-43 the global path lives in the platform-local data dir
 * (LOCALAPPDATA on Windows, ~/Library/Application Support on macOS,
 * XDG_DATA_HOME on Linux) — NEVER inside .paper/ (OneDrive non-negotiable).
 */
function globalConfigPath(): string {
  return path.join(pensmithDataDir(), 'runtime.json');
}

/**
 * Resolve the absolute path to the PAPER-SCOPE runtime.json overlay at
 * `<paperRoot>/runtime.json`. Paper-scope overlay is fine inside .paper/
 * since it's user-owned config (NOT lock state, NOT cache, NOT secrets) —
 * the overlay file at most contains env-var NAMES + boolean toggles, never
 * api-key VALUES.
 */
function paperConfigPath(paperRoot: string): string {
  return path.join(path.resolve(paperRoot), 'runtime.json');
}

/**
 * Module-level singleton SessionLogger child bound to `module: 'runtime'`.
 * Lazy-initialized so test files that mutate process.env (LOCALAPPDATA,
 * XDG_DATA_HOME, HOME) BEFORE dynamically importing this module observe the
 * mutated env. openSessionLog reads paths.ts at call-time, so this singleton
 * resolves the log destination at first use, not at import.
 *
 * IMPORTANT: every log call in this file emits ONLY safe fields (envName,
 * providerId, present, optional, scope, schemaVersion, event). NEVER the
 * resolved api-key VALUE. T-01-07 mitigation is partly load-bearing on this
 * invariant — see the no-leak test in tests/runtime.test.ts.
 */
let _log: SessionLogger | null = null;
function log(): SessionLogger {
  if (!_log) {
    _log = openSessionLog({ scope: 'auto' }).child({ module: 'runtime' });
  }
  return _log;
}

/**
 * Construct a default RuntimeConfig. The W7 RuntimeConfigSchema's `providers`
 * map has a `.refine` requiring at least one provider — a runtime config with
 * zero providers is non-functional, so the schema rejects empty maps. This
 * means we can't simply call `RuntimeConfigSchema.parse({})` to fill defaults
 * — we have to seed at least one provider entry.
 *
 * The default seed is `anthropic` with apiKeyEnv='ANTHROPIC_API_KEY'. This
 * is the production-typical first provider; pensmith without an Anthropic
 * key is operable but limited. Callers that prefer OpenAI as primary can
 * overwrite by saveRuntimeConfig with their own provider map.
 *
 * The other defaulted fields (openalexApiKeyEnv='OPENALEX_API_KEY',
 * openalexApiKeyOptional=true, contactEmailEnv='PENSMITH_CONTACT_EMAIL')
 * come from the schema's .default() calls.
 */
function defaults(): RuntimeConfig {
  return RuntimeConfigSchema.parse({
    $schemaVersion: CURRENT_RUNTIME_CONFIG_VERSION,
    providers: {
      anthropic: { name: 'anthropic', apiKeyEnv: 'ANTHROPIC_API_KEY' },
    },
  });
}

/**
 * Try to load a single runtime.json file via W7 loadAndMigrate. Returns
 * null on ENOENT (file absent), the parsed config on success. A file that is
 * not JSON, or is JSON that is not a runtime configuration, is a
 * RuntimeConfigError, and so is a file a newer pensmith wrote. All other
 * errors (permission) bubble up unchanged.
 *
 * `writeBack: true` so a future v1->v2 migration persists the upgraded
 * shape on disk. Today the migration registry is empty (we're at v1) so
 * no actual write occurs.
 */
async function readOne(file: string): Promise<RuntimeConfig | null> {
  try {
    // BLOCKER-02 fix: wrap the loadAndMigrate call inside withLock. The
    // loader's writeBack:true branch issues an atomicWriteFile when a
    // forward migration runs — without the lock, two concurrent
    // loadRuntimeConfig callers each migrating a v(N-1) file to vN would
    // race tmp+rename writes against each other AND against concurrent
    // saveRuntimeConfig. The race is dormant today (no v2 schema yet)
    // but the lock must be in place so it cannot activate the day a
    // real forward migration ships. The lock key is the file path — so
    // global and paper-overlay reads use distinct locks (no deadlock
    // when auto-mode reads both).
    //
    // T-01-07 no-leak property is unaffected: no log call is added here,
    // and the only payload that crosses this function is the parsed
    // RuntimeConfig (which holds env-var NAMES only — never resolved
    // api-key VALUES). The withLock wrap operates strictly on the file
    // path; it does not touch the loaded config or any env value.
    return await withLock(file, async () =>
      (await loadAndMigrate({
        file,
        schema: RuntimeConfigSchema,
        schemaName: 'runtime-config',
        currentVersion: CURRENT_RUNTIME_CONFIG_VERSION,
        writeBack: true,
      })) as RuntimeConfig,
    );
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { cause?: NodeJS.ErrnoException };
    if (err?.code === 'ENOENT' || err?.cause?.code === 'ENOENT') {
      return null;
    }
    if (e instanceof SyntaxError) {
      // The loader parsed the text and did not keep it; it is read again to say where the mistake is.
      const text = await readFileGuarded(file, 'utf8').catch(() => null);
      throw new RuntimeConfigError(file, text === null ? 'is not valid JSON' : jsonProblem(text, e), { cause: e });
    }
    if (e instanceof SchemaValidationError) throw new RuntimeConfigError(file, schemaProblem(e), { cause: e });
    if (e instanceof ForwardIncompatError) {
      throw new RuntimeConfigError(
        file,
        `was written by a newer pensmith (version ${e.diskVersion}; this one reads version ${e.codeVersion})`,
        { cause: e, remedy: RuntimeConfigError.REMEDY_NEWER },
      );
    }
    throw e;
  }
}

/**
 * Merge `overlay` on top of `base`. Top-level keys are shallow-merged
 * (overlay wins). The `providers` map is deep-merged by providerId
 * (overlay's providerId entries win, but base's other providerId entries
 * survive).
 *
 * Returns the merged result re-validated through RuntimeConfigSchema.parse —
 * this guarantees defense-in-depth even if a hand-edited overlay is malformed
 * in a way the per-file load missed (e.g. overlay missing $schemaVersion gets
 * defaulted by readVersion -> 1, then revalidated here).
 */
function mergeOverlay(
  base: RuntimeConfig,
  overlay: RuntimeConfig | null,
): RuntimeConfig {
  if (!overlay) return base;
  const providers = { ...base.providers, ...overlay.providers };
  return RuntimeConfigSchema.parse({
    ...base,
    ...overlay,
    providers,
  });
}

// ---------------------------------------------------------------------------
// Public API (D-61 + D-65 + Key Finding #5 OpenAlex slot).
// ---------------------------------------------------------------------------

/**
 * Load runtime config according to `opts.scope`.
 *
 *   scope='global' (explicit)
 *     Read pensmithDataDir()/runtime.json. Missing file -> defaults().
 *
 *   scope='paper' (explicit)
 *     Read <paperRoot>/runtime.json. Missing file -> defaults().
 *     Throws if opts.paperRoot is not provided.
 *
 *   scope='auto' (default, no scope passed)
 *     Read global first; if opts.paperRoot is provided, also read paper and
 *     overlay it on top (paper wins on each top-level key; providers
 *     deep-merge by providerId). Missing files at either scope contribute
 *     defaults (no error).
 *
 * Per D-61, runtime config is OPTIONAL everywhere — first-run pensmith with
 * no runtime.json operates with schema defaults. This is why ENOENT is
 * translated to defaults instead of NotFoundError (cf. state.ts which throws
 * StateNotFoundError for the same condition).
 *
 * A newer-on-disk runtime.json from a future pensmith version, opened by
 * older code, MUST refuse-forward so we don't silently drop fields
 * (T-01-COMPAT-01 mitigation): it is a RuntimeConfigError, never the defaults.
 *
 * Emits exactly one event-kind log record per call (event:'runtime.load',
 * scope, schemaVersion). NEVER logs api-key values.
 */
export async function loadRuntimeConfig(
  opts: { scope?: LoadScope; paperRoot?: string } = {},
): Promise<RuntimeConfig> {
  const scope = opts.scope ?? 'auto';
  let result: RuntimeConfig;

  if (scope === 'global') {
    result = (await readOne(globalConfigPath())) ?? defaults();
  } else if (scope === 'paper') {
    if (!opts.paperRoot) {
      throw new Error('loadRuntimeConfig: paperRoot is required when scope="paper"');
    }
    result = (await readOne(paperConfigPath(opts.paperRoot))) ?? defaults();
  } else {
    // auto: global first, then paper-overlay if paperRoot is provided.
    const global_ = (await readOne(globalConfigPath())) ?? defaults();
    if (opts.paperRoot) {
      const paper = await readOne(paperConfigPath(opts.paperRoot));
      result = mergeOverlay(global_, paper);
    } else {
      result = global_;
    }
  }

  log().event({
    event: 'runtime.load',
    scope,
    schemaVersion: result.$schemaVersion,
  });

  return result;
}

/**
 * Atomically write `config` to the global or paper-scope runtime.json.
 *
 * Refuses scope='auto' — the caller must explicitly pick a destination
 * because auto-merge has no inverse (we don't know which keys came from
 * global vs. paper). Throws if scope='paper' and opts.paperRoot is not
 * provided.
 *
 * RuntimeConfigSchema.parse runs BEFORE the lock — refuses to write
 * malformed config regardless of caller discipline (T-01-08 mitigation).
 * The schema's `providers` .refine guard ensures at least one provider is
 * present; bare `{...cfg, providers: {}}` will reject before disk is
 * touched.
 *
 * mkdir -p on the parent directory before atomicWriteFile so first-run
 * (no pensmithDataDir() yet) succeeds without requiring a separate init.
 *
 * Emits exactly one event-kind log record per call (event:'runtime.save',
 * scope, schemaVersion). NEVER logs api-key values.
 */
export async function saveRuntimeConfig(
  scope: 'global' | 'paper',
  config: RuntimeConfig,
  opts: { paperRoot?: string } = {},
): Promise<void> {
  let file: string;
  if (scope === 'global') {
    file = globalConfigPath();
  } else {
    if (!opts.paperRoot) {
      throw new Error('saveRuntimeConfig: paperRoot is required when scope="paper"');
    }
    file = paperConfigPath(opts.paperRoot);
  }

  // Defense-in-depth: parse BEFORE the lock so caller-side garbage fails
  // fast without contending the per-file critical section.
  const validated = RuntimeConfigSchema.parse(config);

  await withLock(file, async () => {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await atomicWriteFile(file, JSON.stringify(validated, null, 2) + '\n');
  });

  log().event({
    event: 'runtime.save',
    scope,
    schemaVersion: validated.$schemaVersion,
  });
}

/**
 * Resolve the api key for `providerId` by reading process.env at the env-var
 * NAME stored in the runtime config's providers map.
 *
 * The provider entry MUST exist in the loaded config — throws
 * MissingApiKeyError(`no provider config for "${providerId}"`) otherwise.
 * The env var MUST be set to a non-empty string — throws
 * MissingApiKeyError(`env var ${envName} is not set ...`) otherwise.
 *
 * Critical no-leak property (T-01-07): the resolved value is RETURNED to the
 * caller but NEVER logged. The session-log call carries envName + providerId
 * only. Callers that subsequently log the return value are responsible for
 * routing it through the W8 redactor (Authorization-header style ctx); that
 * is a downstream concern.
 *
 * Emits exactly one event-kind log record per call (event:'runtime.apiKey',
 * providerId, envName). NEVER logs the value.
 */
export async function getProviderApiKey(
  providerId: string,
  opts: { scope?: LoadScope; paperRoot?: string } = {},
): Promise<string> {
  const cfg = await loadRuntimeConfig(opts);
  const provider = cfg.providers?.[providerId];
  if (!provider) {
    throw new MissingApiKeyError(
      `no provider config for "${providerId}"`,
    );
  }
  const envName = provider.apiKeyEnv;
  const value = process.env[envName];
  if (!value || value.length === 0) {
    throw new MissingApiKeyError(
      `env var ${envName} is not set (required for provider "${providerId}")`,
    );
  }

  // NEVER log the value — only the env-var name + providerId. T-01-07.
  log().event({
    event: 'runtime.apiKey',
    providerId,
    envName,
  });

  return value;
}

/**
 * Resolve the OpenAlex api key per Key Finding #5 / D-61.
 *
 * Reads process.env[config.openalexApiKeyEnv ?? 'OPENALEX_API_KEY']. When the
 * env var is unset AND config.openalexApiKeyOptional === true (default per
 * W7 schema), returns undefined — callers degrade gracefully. When
 * openalexApiKeyOptional === false (caller has explicitly opted into hard-
 * required), throws MissingApiKeyError.
 *
 * The default optional=true semantics are deliberate:
 *   - OpenAlex's polite pool works with email-only authentication; no key
 *     is strictly required for Phase 1.
 *   - The slot SHIPS NOW so post-Phase-1 callsites have one canonical
 *     accessor and don't need a schema migration when wiring real HTTP.
 *   - Callers MUST handle undefined gracefully — see the carry-forward note
 *     in the SUMMARY.
 *
 * Critical no-leak property (T-01-07): if a value is found, it is RETURNED
 * to the caller but NEVER logged. The session-log call carries envName +
 * present:boolean + optional:boolean only. NEVER the resolved value.
 *
 * Emits exactly one event-kind log record per call (event:'runtime.openalex',
 * envName, optional, present). NEVER logs the value.
 */
export async function getOpenAlexApiKey(
  opts: { scope?: LoadScope; paperRoot?: string } = {},
): Promise<string | undefined> {
  const cfg = await loadRuntimeConfig(opts);
  const envName = cfg.openalexApiKeyEnv ?? 'OPENALEX_API_KEY';
  const optional = cfg.openalexApiKeyOptional ?? true;
  const resolved = process.env[envName];
  const present = !!(resolved && resolved.length > 0);

  // NEVER log the resolved string — only the env-var name + presence boolean.
  // T-01-07. The pre-computed `present` boolean is what's logged; the resolved
  // value lives only in the local variable until it's returned to the caller.
  log().event({
    event: 'runtime.openalex',
    envName,
    optional,
    present,
  });

  if (present) return resolved;
  if (optional) return undefined;
  throw new MissingApiKeyError(
    `env var ${envName} is not set (OpenAlex API key is required by current config)`,
  );
}

// ---------------------------------------------------------------------------
// Semantic Scholar API key — Phase 3 Plan 03-03 Task 3.3 (D-16, T-01-07).
//
// getS2ApiKey returns a PRESENCE-ONLY descriptor: { present, name }. The
// resolved env value is NEVER returned, never logged, never persisted —
// the no-leak invariant (T-01-07) is enforced by the shape of the return
// type, not by caller discipline. Callers that need the actual key value
// MUST read process.env.PENSMITH_S2_API_KEY themselves at the HTTP-call
// boundary (analogous to getProviderApiKey but with a no-leak result type).
//
// On first call when the env var is unset, emits a single WARN log
// breadcrumb so the operator sees the keyless-mode degradation once.
// Subsequent calls are silent (the _s2WarnedOnce flag is module-scoped).
// ---------------------------------------------------------------------------

let _s2WarnedOnce = false;

/**
 * Presence-only accessor for PENSMITH_S2_API_KEY (D-16).
 *
 * Returns `{ present: boolean, name: 'PENSMITH_S2_API_KEY' }`. The env
 * VALUE is never in the returned object — T-01-07 no-leak invariant
 * enforced by return type (the literal-typed `name` field is the only
 * string ever surfaced).
 *
 * On first call with the env var missing, emits ONE WARN log:
 * `'pensmith: PENSMITH_S2_API_KEY not set — Semantic Scholar adapter will
 *  use keyless mode (lower rate limit). Set PENSMITH_S2_API_KEY to enable.'`
 * Subsequent calls are silent (memoized via module-level _s2WarnedOnce).
 *
 * Synchronous because: (a) presence-check is process.env read, (b) the log
 * write is fire-and-forget via the session-log's emit(), (c) callers chain
 * it inside capabilities() which is sync.
 */
export function getS2ApiKey(): { present: boolean; name: 'PENSMITH_S2_API_KEY' } {
  const raw = process.env['PENSMITH_S2_API_KEY'];
  const present = !!(raw && raw.length > 0);
  if (!present && !_s2WarnedOnce) {
    _s2WarnedOnce = true;
    log().warn({
      event: 'runtime.s2.keyless',
      envName: 'PENSMITH_S2_API_KEY',
      // present:false is implicit by virtue of being a 'keyless' breadcrumb;
      // we do NOT log the raw value (which is undefined here anyway). The
      // event-kind is 'warn' so doctor probes can surface it to the user.
    });
  }
  return { present, name: 'PENSMITH_S2_API_KEY' };
}

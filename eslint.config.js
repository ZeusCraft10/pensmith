// eslint.config.js — ESLint 9 flat config for pensmith
// Locks the two architectural chokepoints (D-06, D-07) per REPO-05.
//
// Why this shape (do not simplify):
//   - D-06: HTTP imports (fetch/http/https/node:http/node:https/undici) are
//     forbidden everywhere by default; bin/lib/http.ts is exempted by a
//     per-file override. The chokepoint exists BEFORE the module it
//     protects (Pitfall 7).
//   - D-07: The literal regex /^10\./ is forbidden by no-restricted-syntax
//     with an AST selector matching Literal[regex.pattern=/^\^10\\\\\\./].
//     bin/lib/doi.ts is exempted by a per-file override. The escape level
//     here is FOUR levels deep (regex literal -> string in selector ->
//     JSON-ish in config -> ESLint Selectors esquery syntax). One missed
//     backslash silently breaks the rule (Pitfall B). The red-team fixture
//     in tests/fixtures/lint-chokepoint-fixture.ts is the regression gate.
//
// The fixture is INTENTIONALLY ignored by the project config so that
// `npm run lint` over the project does not flag it. The chokepoint test
// (tests/lint-chokepoint.test.ts) runs ESLint programmatically against
// the fixture with overrideConfigFile:true and asserts both rules fire.
//
// Note: this config relies ONLY on built-in ESLint rules + typescript-eslint.
// No third-party import plugin is required at Phase 0 — the built-in
// no-restricted-imports rule plus a per-file override on bin/lib/http.ts
// is sufficient to encode D-06.

import { builtinRules } from 'eslint/use-at-your-own-risk';
import tseslint from 'typescript-eslint';
import { MODEL_CALL_FILES, MODEL_CALL_IMPORT_NAMES, MODEL_CALL_NAMES } from './scripts/model-call-sites.mjs';

// bin/lib/http-mock.ts reads tests/fixtures. Production code must never import
// it; bin/lib/http.ts loads it lazily, and only under PENSMITH_TEST_CASSETTES=1.
const HTTP_MOCK_PATTERN = {
  group: ['**/http-mock', '**/http-mock.js', '**/http-mock.ts'],
  message: 'http-mock is test-only (cassette replay). Production code must not import it; http.ts loads it lazily in test runs.',
};

// Restricted import paths, shared by the base block and each per-file block
// that exempts one chokepoint module from its own entry.
const HTTP_PATHS = ['undici', 'http', 'node:http', 'https', 'node:https'].map((name) => ({
  name,
  message: 'Import HTTP only via bin/lib/http.ts',
}));
const PDF_PARSE_PATHS = [
  {
    name: 'pdf-parse',
    message: 'pdf-parse must only be imported from bin/lib/pdf-text.ts (D-06, T-3-11 chokepoint). All PDF text extraction routes through that single wrapper.',
  },
  {
    name: 'pdf-parse/lib/pdf-parse.js',
    message: 'Direct sub-path import is exempt only inside bin/lib/pdf-text.ts (D-06 ENOENT workaround). Other code MUST go through bin/lib/pdf-text.ts.',
  },
];
const CITATION_JS_PATH = {
  name: 'citation-js',
  message: 'citation-js must only be imported from bin/lib/citations.ts (D-19 chokepoint). All BibTeX parsing and APA rendering routes through that single wrapper.',
};
// citations.ts imports citation-js's core and the plugins it uses; no other file may.
const CITATION_JS_PATTERN = {
  group: ['@citation-js/*'],
  message: CITATION_JS_PATH.message,
};

// The no-restricted-syntax chokepoints every file shares (see the comments
// where the base block uses them).
const DOI_REGEX_SYNTAX = {
  selector: 'Literal[regex.pattern=/^\\^10\\\\\\./]',
  message: 'DOI regex /^10\\./ is a chokepoint — use bin/lib/doi.ts only',
};
const CHOKEPOINT_SYNTAX = [
  DOI_REGEX_SYNTAX,
  {
    selector: "CallExpression[callee.property.name='writeFile']",
    message: 'Direct fs.writeFile is forbidden (ARCH-05 / D-07) — use bin/lib/atomic-write.ts',
  },
  {
    selector: "MemberExpression[object.name='os'][property.name='homedir']",
    message: 'os.homedir() is a chokepoint (D-41) — use bin/lib/paths.ts',
  },
  // A named `import { homedir } from 'node:os'` and its bare call slip past
  // the member selector above, so ban both forms too.
  {
    selector: "ImportSpecifier[imported.name='homedir']",
    message: 'homedir is a chokepoint (D-41) — import home-directory paths from bin/lib/paths.ts',
  },
  {
    selector: "CallExpression[callee.type='Identifier'][callee.name='homedir']",
    message: 'homedir() is a chokepoint (D-41) — use bin/lib/paths.ts',
  },
  {
    selector: "MemberExpression[object.object.name='process'][object.property.name='env'][property.name='LOCALAPPDATA']",
    message: 'process.env.LOCALAPPDATA is a chokepoint (D-41) — use bin/lib/paths.ts',
  },
  {
    selector: "MemberExpression[object.object.name='process'][object.property.name='env'][property.name='APPDATA']",
    message: 'process.env.APPDATA is a chokepoint (D-41) — use bin/lib/paths.ts (use LOCALAPPDATA, not APPDATA — Pitfall 4)',
  },
  {
    selector: "MemberExpression[object.object.name='process'][object.property.name='env'][property.name='XDG_DATA_HOME']",
    message: 'process.env.XDG_DATA_HOME is a chokepoint (D-41) — use bin/lib/paths.ts',
  },
];

// Production code reads files only through bin/lib/atomic-write.ts's readers,
// which refuse a path under .paper/ whose real path leaves the paper folder:
// a shared paper can link .paper/sections/01-x/DRAFT.md to ~/.netrc, and what
// pensmith reads goes to the model or into an export. Every node:fs function
// that reads a file's bytes is banned: the readers, opening a file (whose
// handle reads it), reading from a descriptor, and copying (which reads the
// source through any link). A named import of one is banned (FS_READ_IMPORT),
// and so is every property access by a reader's name (fs.readFileSync,
// fsp.readFile, fs.promises.readdir, fs.copyFileSync, and
// `const { readFileSync } = fs`, which no-restricted-properties also checks).
// `open` and `cp` are also ordinary property names (`block.open`), so for them
// only a call (`fsp.open(…)`, `fs.promises.cp(…)`) is banned (FS_CALLS).
const FS_READ_NAMES = [
  'readFile', 'readFileSync', 'readdir', 'readdirSync', 'createReadStream', 'opendir', 'opendirSync',
  'openSync', 'readSync', 'copyFile', 'copyFileSync', 'cpSync',
];
const FS_CALL_NAMES = ['open', 'cp'];
const FS_READ_MESSAGE =
  'Read files only through bin/lib/atomic-write.ts (readFileGuarded, readFileGuardedSync, readdirGuarded, readdirGuardedSync), ' +
  'which never follow a link out of .paper/';
// esquery regexes cannot hold a forward slash, so `.` stands for the one in fs/promises.
const FS_READ_IMPORT = {
  selector: `ImportDeclaration[source.value=/^(node:)?fs(.promises)?$/] > ImportSpecifier[imported.name=/^(${[...FS_READ_NAMES, ...FS_CALL_NAMES].join('|')})$/]`,
  message: FS_READ_MESSAGE,
};
const FS_CALLS = Object.fromEntries(FS_CALL_NAMES.map((name) => [name, {
  selector: `CallExpression[callee.type='MemberExpression'][callee.property.name='${name}']`,
  message: FS_READ_MESSAGE,
}]));
// The no-restricted-syntax half of the read ban.
const FS_READ_SYNTAX = [FS_READ_IMPORT, ...Object.values(FS_CALLS)];
const FS_READ_PROPERTIES = FS_READ_NAMES.map((property) => ({ property, message: FS_READ_MESSAGE }));

// A model's text reaches a paper by one path, runAgentAction (bin/lib/actions/run-agent.ts),
// so production code does not call complete() or a generator's
// generate() on its own. The call sites that have not moved onto the path are
// listed in scripts/model-call-sites.mjs, and the block below the production one
// leaves those files out of this rule alone. The rule reaches a call by its name
// however it is spelled: called, read off an object without being called
// (`g.generate`, `g['generate']`), taken out of one (`const { generate } = g`),
// imported or exported under another name. Importing a provider is restricted
// too (PROVIDER_IMPORTS below), which is what holds when a spelling is missed.
// The names come from that list, so a name added there is refused here. No
// slash in a regex: esquery cannot read one.
const MODEL_CALL_MESSAGE =
  'A model call goes through runAgentAction (bin/lib/actions/run-agent.ts). ' +
  'A call site that has not moved onto it yet is listed in scripts/model-call-sites.mjs.';
const namesPattern = (names) => `/^(${names.join('|')})$/`;
const MODEL_CALL_NAME = namesPattern(MODEL_CALL_NAMES);
const MODEL_CALL_SYNTAX = [
  `CallExpression[callee.type='Identifier'][callee.name=${MODEL_CALL_NAME}]`,
  `MemberExpression[computed=false][property.name=${MODEL_CALL_NAME}]`,
  `MemberExpression[computed=true][property.type='Literal'][property.value=${MODEL_CALL_NAME}]`,
  `MemberExpression[computed=true][property.type='TemplateLiteral'][property.expressions.length=0][property.quasis.0.value.cooked=${MODEL_CALL_NAME}]`,
  `ObjectPattern > Property[key.name=${MODEL_CALL_NAME}]`,
  `ObjectPattern > Property[key.type='Literal'][key.value=${MODEL_CALL_NAME}]`,
  `ImportSpecifier[imported.name=${namesPattern(MODEL_CALL_IMPORT_NAMES)}]`,
  `ExportSpecifier[local.name=${MODEL_CALL_NAME}]`,
].map((selector) => ({ selector, message: MODEL_CALL_MESSAGE }));

// Who may import a provider. The Anthropic SDK is imported by its generator
// alone (bin/lib/generators/anthropic.ts), and a generator by the provider door
// alone (bin/lib/anthropic.ts), so a second route to a provider needs an import
// that is refused here, whatever name it then calls. llm-config.ts reads one
// constant from the OpenAI generator, the default address of an
// OpenAI-compatible server. A type-only import cannot call anything.
// It is a rule of its own, so that no block's restatement of no-restricted-imports drops it.
const SDK_IMPORT_PATTERN = {
  group: ['@anthropic-ai/sdk', '@anthropic-ai/sdk/**'],
  allowTypeImports: true,
  message: 'Only bin/lib/generators/anthropic.ts imports the Anthropic SDK: it builds the client on the http.ts chokepoint. Every model call reaches it through runAgentAction.',
};
const GENERATOR_IMPORT_PATTERN = {
  group: ['**/generators/*'],
  allowTypeImports: true,
  message: "Only bin/lib/anthropic.ts imports a provider's generator (complete() hands it the request). Every model call goes through runAgentAction.",
};
const PROVIDER_IMPORTS = (...patterns) => ['error', { patterns }];
// The import rule sees static imports only; a lazy import of either is refused
// here, wherever it is (nobody imports a provider lazily today).
const PROVIDER_IMPORT_SYNTAX = [
  { selector: 'ImportExpression[source.value=/^@anthropic-ai/]', message: SDK_IMPORT_PATTERN.message },
  { selector: 'ImportExpression[source.value=/generators/]', message: GENERATOR_IMPORT_PATTERN.message },
];

// A block that sets no-restricted-syntax replaces the whole list the block
// before it set, so a ban kept there is dropped by every block that restates the
// list (the home-folder, DOI and read exemptions below do). These two bans are
// therefore ESLint's own no-restricted-syntax under ids of their own, which no
// block's restatement reaches: the whole of a file's exemption from one is
// naming its id (MODEL_CALL_FILES). tests/one-path.test.ts lints every shipped
// file for both.
const restrictedSyntax = builtinRules.get('no-restricted-syntax');
const ONE_PATH_PLUGIN = { rules: { 'no-model-call': restrictedSyntax, 'no-provider-import': restrictedSyntax } };

export default [
  ...tseslint.configs.recommended,

  {
    files: ['bin/**/*.ts', 'hooks/**/*.ts', 'scripts/**/*.ts', 'tests/**/*.ts'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
    },
    rules: {
      // === D-06: HTTP chokepoint — applies EVERYWHERE by default ===
      // === D-06/T-3-11 (Phase 3): pdf-parse chokepoint — applies EVERYWHERE by default ===
      // === D-19 (Phase 3): citation-js chokepoint — applies EVERYWHERE by default ===
      'no-restricted-imports': ['error', {
        paths: [...HTTP_PATHS, ...PDF_PARSE_PATHS, CITATION_JS_PATH],
        patterns: [CITATION_JS_PATTERN],
      }],

      // === D-07 (Phase 0): DOI regex chokepoint ===
      // AST selector for a regex literal whose pattern starts with "^10."
      // The pattern /^10\./ contains no forward slash so the ESLint
      // Selectors esquery forward-slash workaround does not apply here.
      // DO NOT simplify the escapes — see Pitfall B.
      // === D-07 (Phase 1): atomic-write chokepoint — bans direct fs.writeFile / fs.promises.writeFile outside bin/lib/atomic-write.ts ===
      // === D-41 (Phase 1): paths chokepoint — bans os.homedir(), a bare homedir import/call, and process.env.{LOCALAPPDATA,APPDATA,XDG_DATA_HOME} outside bin/lib/paths.ts ===
      // NOTE (Pitfall B5): D-41 is enforced via no-restricted-syntax MemberExpression
      // selectors, NOT no-restricted-globals — the latter cannot ban member access
      // patterns like process.env.X (it only bans bare global identifiers).
      'no-restricted-syntax': ['error', ...CHOKEPOINT_SYNTAX],
    },
  },

  // === Test-fixture isolation for production code ===
  // Same restricted paths as above, plus the cassette module. Production code
  // also reads files only through atomic-write.ts (FS_READ_IMPORT and
  // FS_READ_PROPERTIES).
  {
    files: ['bin/**/*.ts', 'mcp/**/*.ts', 'hooks/**/*.ts'],
    plugins: { pensmith: ONE_PATH_PLUGIN },
    rules: {
      'no-restricted-imports': ['error', {
        paths: [...HTTP_PATHS, ...PDF_PARSE_PATHS, CITATION_JS_PATH],
        patterns: [HTTP_MOCK_PATTERN, CITATION_JS_PATTERN],
      }],
      'no-restricted-syntax': ['error', ...CHOKEPOINT_SYNTAX, ...FS_READ_SYNTAX],
      'no-restricted-properties': ['error', ...FS_READ_PROPERTIES],
      '@typescript-eslint/no-restricted-imports': PROVIDER_IMPORTS(SDK_IMPORT_PATTERN, GENERATOR_IMPORT_PATTERN),
      'pensmith/no-model-call': ['error', ...MODEL_CALL_SYNTAX],
      'pensmith/no-provider-import': ['error', ...PROVIDER_IMPORT_SYNTAX],
    },
  },

  // === One path for a model's text: the files that may still call a model ===
  // The list is scripts/model-call-sites.mjs. A file here keeps every other
  // chokepoint of the block above and loses only the model-call rule.
  { files: MODEL_CALL_FILES, rules: { 'pensmith/no-model-call': 'off' } },

  // === One path for a model's text: the files that may import a provider ===
  { files: ['bin/lib/generators/anthropic.ts'], rules: { '@typescript-eslint/no-restricted-imports': PROVIDER_IMPORTS(GENERATOR_IMPORT_PATTERN) } },
  { files: ['bin/lib/anthropic.ts'], rules: { '@typescript-eslint/no-restricted-imports': PROVIDER_IMPORTS(SDK_IMPORT_PATTERN) } },
  {
    files: ['bin/lib/llm-config.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': PROVIDER_IMPORTS(SDK_IMPORT_PATTERN, { ...GENERATOR_IMPORT_PATTERN, importNamePattern: '^(?!OPENAI_DEFAULT_BASE_URL$)' }),
    },
  },

  // === HTTP chokepoint EXEMPTION for bin/lib/http.ts (lands Phase 1) ===
  {
    files: ['bin/lib/http.ts'],
    rules: { 'no-restricted-imports': 'off' },
  },

  // === pdf-parse chokepoint EXEMPTION for bin/lib/pdf-text.ts (Phase 3, D-06/T-3-11) ===
  // bin/lib/pdf-text.ts is the ONLY file allowed to import pdf-parse.
  // It is still subject to: HTTP imports (undici/http/https/node:http/node:https),
  // citation-js chokepoint, and all other project-wide restrictions.
  {
    files: ['bin/lib/pdf-text.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        // pdf-parse is ALLOWED in this file only (exempted by omission from the list).
        paths: [...HTTP_PATHS, CITATION_JS_PATH],
        patterns: [HTTP_MOCK_PATTERN, CITATION_JS_PATTERN],
      }],
    },
  },

  // === citation-js chokepoint EXEMPTION for bin/lib/citations.ts (Phase 3, D-19) ===
  // bin/lib/citations.ts is the ONLY file allowed to import citation-js.
  // It is still subject to: HTTP imports, pdf-parse chokepoint, and all other
  // project-wide restrictions.
  {
    files: ['bin/lib/citations.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        // citation-js is ALLOWED in this file only (exempted by omission from the list).
        paths: [...HTTP_PATHS, ...PDF_PARSE_PATHS],
        patterns: [HTTP_MOCK_PATTERN],
      }],
    },
  },

  // === DOI chokepoint EXEMPTION for bin/lib/doi.ts (lands Phase 1) ===
  // It may hold the DOI regex; every other chokepoint, the read ban among
  // them, still applies.
  {
    files: ['bin/lib/doi.ts'],
    rules: { 'no-restricted-syntax': ['error', ...CHOKEPOINT_SYNTAX.filter((s) => s !== DOI_REGEX_SYNTAX), ...FS_READ_SYNTAX] },
  },

  // === atomic-write chokepoint EXEMPTION for bin/lib/atomic-write.ts (lands Phase 1, Wave 2) ===
  // It holds the writers and the guarded readers, so it alone may call
  // fs.writeFile and the node:fs readers.
  {
    files: ['bin/lib/atomic-write.ts'],
    rules: { 'no-restricted-syntax': 'off', 'no-restricted-properties': 'off' },
  },

  // === paths chokepoint EXEMPTION for bin/lib/paths.ts (lands Phase 1, Wave 1) ===
  // It still reads files only through atomic-write.ts.
  {
    files: ['bin/lib/paths.ts'],
    rules: { 'no-restricted-syntax': ['error', ...FS_READ_SYNTAX] },
  },

  // === lock.ts may open (create) its lock stub ===
  // It opens an empty stub file in pensmith's own lock folder for appending,
  // to create it; it reads nothing. Every other read form stays banned.
  {
    files: ['bin/lib/lock.ts'],
    rules: { 'no-restricted-syntax': ['error', ...CHOKEPOINT_SYNTAX, ...FS_READ_SYNTAX.filter((s) => s !== FS_CALLS.open)] },
  },

  // === HTTP/path chokepoint EXEMPTIONS for HTTP test files (Wave 5) ===
  // tests/http.test.ts and tests/http-cache.test.ts MUST import undici
  // (MockAgent / setGlobalDispatcher) to install cassette interceptors —
  // there is no other way to test bin/lib/http.ts without live network.
  // They MUST also override process.env.LOCALAPPDATA / XDG_DATA_HOME / HOME
  // to redirect pensmithHttpCacheDir() into a per-test tmpdir for isolation.
  // Both exemptions are scoped to these test files only.
  {
    files: [
      'tests/http.test.ts',
      'tests/http-cache.test.ts',
      'tests/http-cache-no-header-leak.test.ts',
      'tests/retry.test.ts',
      // audit #29: must import undici MockAgent to reply with binary bytes and
      // assert http.ts exposes byte-faithful bodyBytes (no other way to test it).
      'tests/http-binary-body.test.ts',
      // Counts requests with a MockAgent to prove offline and cassette modes
      // never reach the network and live mode does.
      'tests/network-mode.test.ts',
      // Counts the Crossref requests `add <doi>` sends with a MockAgent, and
      // points the HTTP cache at a folder that cannot be written.
      'tests/add-doi-single-fetch.test.ts',
      // Must import undici MockAgent to prove the arXiv adapter only talks
      // https, and redirect the HTTP cache into a per-test tmpdir.
      'tests/sources/arxiv-https.test.ts',
      // Fails the first Unpaywall lookup or PDF fetch with a MockAgent to
      // prove Pass 3 asks again for the next quotation of the same source.
      'tests/pass3-source-lookup.test.ts',
      // Serves a real PDF, redirects and private addresses with a MockAgent to
      // prove Pass 3 reads PDF bytes, never caches them and keeps the SSRF guard.
      'tests/pass3-pdf-fetch.test.ts',
      // Answers Pass 1's registry lookups with a MockAgent to check the live
      // request path: mailto, retries, doi.org redirects, Open Library gaps.
      'tests/sources/registry-lookups.test.ts',
      // Answers Crossref, DataCite and OpenAlex with a MockAgent to check which
      // registry answers make a citation RETRACTED on the live request path.
      'tests/sources/retraction-signals.test.ts',
      // The MockAgent harness the two files above share: installs the agent
      // and points the HTTP cache at a per-test tmpdir.
      'tests/lib/mock-registries.ts',
      // Runs a local node:http server that counts requests, to prove Pandoc
      // and TeX fetch nothing for an export.
      'tests/export-sandbox.test.ts',
      // Counts the POSTs a failing model server or GPTZero gets, with a local
      // node:http server and a MockAgent, to prove a billed request is sent
      // once, and the connections a server that refuses the handshake gets
      // from the real CLI, to prove a request that never left is not charged.
      'tests/model-post-once.test.ts',
      // Runs a loopback server, a CONNECT proxy and a MockAgent, with DNS
      // stubbed, to prove the SSRF guard checks the address it connects to.
      'tests/ssrf-pinned.test.ts',
      // Answers the Anthropic API with a MockAgent and other requests with a
      // local node:http server that counts them, to prove each request the
      // chokepoint makes or refuses leaves its line in EGRESS.log.
      'tests/egress-log.test.ts',
      // Drives the pacing of registry requests on a mocked clock, and the
      // simulated registries (a MockAgent) the CLI tests of it run against.
      'tests/http-pacing.test.ts',
      'tests/lib/registry-sim.ts',
      'tests/lib/registry-sim-preload.ts',
    ],
    rules: {
      'no-restricted-imports': 'off',
      'no-restricted-syntax': 'off',
    },
  },

  // === Path chokepoint EXEMPTION for tests/session-log.test.ts (Wave 9) +
  //     tests/state.test.ts (Wave 10) + tests/library.test.ts (Wave 10) +
  //     tests/checkpoint.test.ts (Wave 10) + tests/runtime.test.ts (Wave 11) ===
  // All five files MUST override process.env.LOCALAPPDATA / XDG_DATA_HOME /
  // HOME to redirect pensmithDataDir() into a per-test tmpdir for isolation —
  // same pattern as tests/http.test.ts and tests/http-cache.test.ts.
  // tests/state.test.ts, tests/library.test.ts, tests/checkpoint.test.ts, and
  // tests/runtime.test.ts all use the override so the session-log singleton
  // inside bin/lib/state.ts, bin/lib/library.ts, bin/lib/checkpoint.ts, and
  // bin/lib/runtime.ts (lazy-init at first .event() call) resolves into the
  // per-test tmpdir instead of the host's real pensmithDataDir.
  // tests/runtime.test.ts ALSO needs the override because runtime.ts persists
  // its global runtime.json under pensmithDataDir() — without redirecting
  // LOCALAPPDATA the test would clobber the user's real runtime.json (or
  // worse, fail with EACCES on a sealed sysdir).
  // Scoped to these five files only.
  {
    files: [
      'tests/session-log.test.ts',
      'tests/state.test.ts',
      'tests/library.test.ts',
      'tests/checkpoint.test.ts',
      'tests/runtime.test.ts',
      // audit M3: overrides LOCALAPPDATA/XDG_DATA_HOME to isolate the global
      // registry into a per-test tmpdir while exercising the dead-entry GC.
      'tests/registry-gc.test.ts',
    ],
    rules: {
      'no-restricted-syntax': 'off',
    },
  },

  // === Path chokepoint EXEMPTION for Phase 8 Wave-0 RED-by-skip env-override tests ===
  // tests/global-library.test.ts, tests/style-match.test.ts,
  // tests/intake-style-producer.test.ts, and tests/write-style-integration.test.ts
  // all override process.env.LOCALAPPDATA / XDG_DATA_HOME / HOME to redirect
  // pensmithDataDir() (where the global library index + the style-fingerprint
  // registry live) into a per-test tmpdir — the IDENTICAL isolation pattern as
  // tests/library.test.ts / tests/state.test.ts above. Scoped to these four
  // files only. (tests/pymupdf-shellout.test.ts is NOT listed: it overrides only
  // PENSMITH_PYTHON, which is not a D-41 chokepoint env var.)
  {
    files: [
      'tests/global-library.test.ts',
      'tests/style-match.test.ts',
      'tests/intake-style-producer.test.ts',
      'tests/write-style-integration.test.ts',
    ],
    rules: {
      'no-restricted-syntax': 'off',
    },
  },

  // === Path chokepoint EXEMPTION for Phase 9 educator/tutorial + PII tests ===
  // These four suites override process.env.LOCALAPPDATA / XDG_DATA_HOME / HOME
  // to redirect pensmithDataDir() / paperDir() into a per-test tmpdir — the
  // IDENTICAL isolation pattern as the Phase-8 group above (and library/state).
  // intake-pii-{ordering,egress} drive the live intake verb (PII redaction +
  // config.toml persistence) in a tmp root; tutorial-provenance + goal-routing
  // seed a tmp paper. Scoped to these four files only.
  {
    files: [
      'tests/intake-pii-ordering.test.ts',
      'tests/intake-pii-egress.test.ts',
      'tests/tutorial-provenance.test.ts',
      'tests/tutorial-observer.test.ts',
      'tests/goal-routing.test.ts',
      'tests/goal-learning-endstate.test.ts',
    ],
    rules: {
      'no-restricted-syntax': 'off',
    },
  },

  // === Path chokepoint EXEMPTION for Phase 12 live-research / intake-bootstrap / humanizer-task tests ===
  // These three suites override process.env.LOCALAPPDATA / XDG_DATA_HOME / HOME to
  // redirect pensmithDataDir() / paperDir() into a per-test tmpdir — the IDENTICAL
  // isolation pattern as the Phase-8/9 groups above. research-discovery drives the
  // live adapter fan-out (cassette-backed) + intake STATE.json bootstrap + humanizer
  // Task seam in a tmp root. Scoped to these three files only.
  {
    files: [
      'tests/research-discovery.test.ts',
      'tests/intake-bootstrap.test.ts',
      'tests/humanizer-task.test.ts',
    ],
    rules: {
      'no-restricted-syntax': 'off',
    },
  },

  // === D-12 — doctor-probe scope extension (plan-checker iter 2, B5) ===
  // Forbids computed process.env access in ALL doctor probes except
  // runtime-config-presence.ts (which legitimately does the bound-plus-discard
  // pattern). The discard-discipline inside runtime-config-presence.ts is
  // enforced by 02-05's sentinel-value leak test (T-02-05-01).
  {
    files: ['bin/lib/doctor/probes/**/*.ts'],
    ignores: ['bin/lib/doctor/probes/runtime-config-presence.ts'],
    rules: {
      'no-restricted-syntax': ['error',
        ...FS_READ_SYNTAX,
        {
          selector: "MemberExpression[object.object.name='process'][object.property.name='env'][computed=true]",
          message: 'D-12 (doctor-probe scope): computed process.env[…] reads are forbidden in doctor probes other than runtime-config-presence.ts. Only the runtime-config-presence probe is permitted to bind process.env[provider.apiKeyEnv] (with immediate length-test discard, T-02-05-01 sentinel-tested).',
        },
      ],
    },
  },

  // === D-12 — runtime-config-presence no-leak backstop ===
  // The bound-plus-discard pattern in runtime-config-presence.ts is allowed by
  // the doctor-probe block above. This block adds a STATIC backstop: identifiers
  // named v/value/secret/token/apiKey/providerKey must NEVER be JSON.stringify'd
  // or interpolated into a template literal inside that probe. The 02-05 sentinel
  // test (T-02-05-01) is the dynamic backstop; this lint rule is the static one.
  {
    files: ['bin/lib/doctor/probes/runtime-config-presence.ts'],
    rules: {
      'no-restricted-syntax': ['error',
        ...FS_READ_SYNTAX,
        {
          selector: "CallExpression[callee.object.name='JSON'][callee.property.name='stringify'] Identifier[name=/^(v|value|secret|token|apiKey|providerKey)$/]",
          message: 'D-12: runtime-config-presence.ts must NEVER JSON.stringify a resolved-key identifier. Serialise only the {name, apiKeyEnv, present} shape.',
        },
        {
          selector: "TemplateLiteral > TemplateElement + Identifier[name=/^(v|value|secret|token|apiKey|providerKey)$/]",
          message: 'D-12: runtime-config-presence.ts must NEVER interpolate a resolved-key identifier into a result string. Use the boolean `present` flag only.',
        },
      ],
    },
  },

  // === Red-team fixture exemption ===
  // Each fixture INTENTIONALLY violates a chokepoint. Fixtures are executed
  // by their corresponding lint-*.test.ts files which run ESLint
  // programmatically and assert the errors are flagged. Project lint must
  // NOT see them.
  {
    ignores: [
      'tests/fixtures/lint-chokepoint-fixture.ts',
      'tests/fixtures/lint-atomic-write-chokepoint-fixture.ts',
      'tests/fixtures/lint-paths-chokepoint-fixture.ts',
      'dist/**',
      // Generated esbuild bundles (scripts/bundle.mjs); lint their sources instead.
      'plugin/dist/**',
      'node_modules/**',
    ],
  },

  // === HTTP/path chokepoint EXEMPTION for the LLM transport tests ===
  // tests/llm-transport.test.ts and tests/llm-generator.test.ts MUST import undici
  // (MockAgent / setGlobalDispatcher) to answer model calls routed through
  // bin/lib/http.ts (same as http.test.ts), and write runtime.json fixtures.
  // tests/write-truncated.test.ts runs a local node:http server that speaks the
  // Messages API for a spawned CLI, which a MockAgent cannot reach.
  // It also MUST use fsp.writeFile directly to seed COSTS.jsonl for the budget-gate
  // test (T-11-02) — this is test-only setup code, not production artifact I/O.
  // Scoped to this test file only.
  {
    files: ['tests/llm-transport.test.ts', 'tests/llm-generator.test.ts', 'tests/write-truncated.test.ts'],
    rules: {
      'no-restricted-imports': 'off',
      'no-restricted-syntax': 'off',
    },
  },

  // === CommonJS validator script + test-helper exemption (D-17) ===
  // scripts/validate-plugin-manifest.cjs is intentionally CommonJS (uses require())
  // because package.json has "type":"module" — the .cjs extension is mandatory so
  // Node loads it as CJS. The @typescript-eslint/no-require-imports rule must be
  // disabled for this file only.
  //
  // tests/lock-conflict.cjs (W3, lock conflict spawn helper) is also intentionally
  // .cjs — it is spawned by node directly with no tsx loader and must `require()`
  // proper-lockfile (which is itself CJS-only). See tests/lock-conflict.cjs header.
  {
    files: ['scripts/**/*.cjs', 'tests/**/*.cjs'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
];

# Contributing to Pensmith

Pensmith is in alpha (0.3.0-alpha.1) and in the middle of a planned rebuild;
the current phase plan lives in `docs/plans/`. You need Node.js 22.12 or
newer.

```bash
npm ci
npm run check    # prebuild · lint · typecheck · build · bundle · tests
```

## What CI runs

`.github/workflows/ci.yml` runs on Node 22 and 24, on Linux, macOS and
Windows. Every step must pass:

1. `npm run lint` and `npm run typecheck`.
2. `npm run build` (tsc with `tsconfig.build.json`, which leaves tests out).
3. `npm run bundle`: builds the plugin bundle the tests and the smoke run
   against. It is never committed (see [The plugin payload](#the-plugin-payload)).
4. `npm run test:coverage`: the test suite, with coverage thresholds from
   `.c8rc.json`, and stdin closed so nothing waits on a TTY.
5. `node scripts/plugin-smoke.mjs`, with the Claude Code CLI installed:
   `claude plugin validate plugin --strict`, `claude plugin validate . --strict`,
   a marketplace add + install into a throwaway `CLAUDE_CONFIG_DIR` that must
   list 1 skill, 1 agent, a hook on each event of `hooks.json` and no MCP
   servers, a second install of the same tree
   through a git source with `core.autocrlf=true` that must keep every file
   byte for byte, no file in the release tree's `bin/`, and `--version` run
   with the installed skill's command, through the installed
   `scripts/pensmith`, through a symlink and through `npm link`.
6. The working tree is still clean afterwards.

Run `npm run smoke:plugin` locally if you have `claude` on your `PATH`.

## The plugin payload

`plugin/` is the only thing a plugin install copies, and Claude Code runs no
build or `npm install` for it. So:

- `plugin/dist/pensmith.mjs` and `plugin/dist/hook.mjs` are minified esbuild
  bundles with every dependency inlined, `plugin/dist/guard.mjs` and
  `plugin/dist/capture.mjs` are built the same way but not minified (they
  decide what Claude's tools may do and which answer counts as yours, so they
  ship readable), `plugin/THIRD-PARTY-NOTICES` holds
  the licence and notices of each package inlined into them
  (`scripts/third-party-notices.mjs`), and `plugin/templates/`,
  `plugin/references/` and `plugin/LICENSE` are copies. `npm run bundle`
  generates all of them. They are gitignored and never committed: a release
  publishes the built `plugin/` on the `release` branch, which is what users
  install. Tests that need the bundle fail with "run `npm run bundle`" when
  it is missing; `npm run check` builds it before the tests. A new
  dependency that ships no licence file stops the bundle until its declared
  licence's text is in `scripts/licenses/`.
- The rest is written by hand: `.claude-plugin/plugin.json`, the one skill
  (`skills/pensmith/SKILL.md`) with its reference files
  (`skills/pensmith/reference/`), the one agent (`agents/worker.md`),
  `hooks/hooks.json`, the `scripts/` shims, and `README.md`. On the release branch `plugin/` is the whole repository, so its
  README is the one people (and the plugin directory) see there.
- Keep `plugin/` free of `package.json` and lockfiles.
- Keep `plugin/` free of a `bin/` folder. claude.ai and Cowork refuse a plugin
  with files in one, and a release refuses to publish it. The skill runs the
  CLI by its path, `node "${CLAUDE_PLUGIN_ROOT}/dist/pensmith.mjs" <verb>`:
  Claude Code puts the install path in for the variable in the skill's text
  and in its `allowed-tools` rules, and does not set the variable for the
  commands Claude runs. Every command the skill shows is written out in that
  one spelling, so the rules approve the loop's own commands while the skill is
  active, and no other (`allowed-tools` is a list, one rule for each command: a
  rule ends in ` *` only where the command takes arguments, and none is the
  command with `*` alone). In a live session that was the turn that
  invoked the skill: after the user's next message the same command asked for
  permission again. The skill says so.
- `plugin.json` lists under `network.hosts` the hosts the code names in a
  request, and tests/plugin-package.test.ts reads that list from the code. A
  new registry or service goes in the manifest and in PRIVACY.md's table.
- Code that locates `templates/` or `references/` must treat a directory with
  `.claude-plugin/plugin.json` as the package root, because the payload has no
  `package.json` (tests/plugin-package.test.ts checks this).

The SessionStart hook (`hooks/session-start.ts`) runs in every project where
the plugin is enabled. It must stay silent unless the session's directory has
a paper, and outside one it writes nothing but its small record of the session
in pensmith's data folder.

## Releasing

Users install the plugin from the `release` branch: the entry in
`.claude-plugin/marketplace.json` points there. That branch holds only the
built `plugin/` payload, one commit per release, and its history is kept. To
cut a release:

1. Set the new version in `package.json` (`npm version --no-git-tag-version
   <version>` also updates the lockfile) and in
   `plugin/.claude-plugin/plugin.json`. The two must match. Run
   `npm run check`: it names any other file that still carries the old
   version, such as the README's status line. Commit the bump on `main` and
   push `main`.
2. Tag that commit with `v` and the version, and push the tag:

   ```bash
   git tag v0.3.0-alpha.2
   git push origin v0.3.0-alpha.2
   ```

3. `.github/workflows/release.yml` runs on the tag. It fails unless the tag
   matches both versions and its commit is on `origin/main`: a tag on a
   branch that was never merged is refused. It installs the Pandoc and TeX
   that `export.yml` pins, then runs `npm ci`, `npm run check`, the Export
   workflow's tests with `PENSMITH_REQUIRE_EXPORT_TOOLS=1`
   (`node scripts/export-lane.mjs`, which reads the file list from
   `export.yml`, so a missing tool fails instead of skipping) and the plugin
   smoke. Then `node scripts/release.mjs publish <tag>` commits the built
   `plugin/` as `release <tag>` on top of the previous release commit and
   pushes the `release` branch as a fast-forward, never forced. It refuses a
   version that is not newer than the last release, so a late or re-created
   tag cannot move installs back. Last, it creates a GitHub Release for the
   tag.

The release job is one runner and one Node version. The OS and Node matrix
and the coverage floor run in `ci.yml` on pushes and pull requests to `main`,
which is why only a commit on `main` is released.

To rehearse the publish step without touching GitHub, run it in a scratch
clone whose `origin` is a scratch bare repository: `npm ci && npm run bundle`,
push `main` to that origin, tag the checked-out commit, run
`node scripts/release.mjs publish <tag>`, and check out the bare repository's
`release` branch.

## Architectural chokepoints (Phase 0+)

Lint-enforced chokepoints. Violating them fails CI; add rules rather than
disabling them.

1. **HTTP**: `fetch`, `http`, `https`, `node:http`, `node:https` and `undici`
   may only be imported from `bin/lib/http.ts`. Every request goes through it.
2. **DOI regex**: the literal regex `/^10\./` may only appear in
   `bin/lib/doi.ts`.
3. **State writes** go through `bin/lib/atomic-write.ts`.
4. **User data paths** (home directory, `LOCALAPPDATA`, `XDG_DATA_HOME`) go
   through `bin/lib/paths.ts`.

See `eslint.config.js` for the rules and `tests/lint-chokepoint.test.ts` for
the regression gate.

## Docs that are checked

- The README is kept short; the detail is in the pages under `docs/guide/`.
  `tests/docs.test.ts` holds the README's length, every relative link and
  anchor, and the sentences that must match the code.
- The command table in [docs/guide/commands.md](docs/guide/commands.md) is
  generated from each command's own CLI definition. After changing a command's
  description or arguments, run `npm run docs:verbs`; `tests/docs.test.ts`
  fails when the table is stale.
- `PRIVACY.md` must name every host the shipped code sends requests to.
  Adding a source adapter or endpoint means adding a row to its table.

## Locked copy files (SHA-256 byte-pinned)

Some `references/*.md` files are the SINGLE source of truth for user-facing prose
that production code renders verbatim. Each is byte-pinned by SHA-256 in
`tests/repo-files.test.ts`. Editing one without re-pinning the hash fails CI.

### Honesty framing copy is LOCKED

`references/honesty-framing.md` is the single source of the GPTZero honest-framing
prose. `bin/lib/honesty.ts` reads and renders it VERBATIM — the copy is never
inlined in code. This file is byte-pinned in `tests/repo-files.test.ts`.

Any wording change is a deliberate PR that MUST also re-pin the SHA-256 in
`tests/repo-files.test.ts` (the test message prints the new hash to paste). The
framing MUST remain transparency-only: it states what the GPTZero score means and
that the humanizer "improves prose" — it NEVER claims to make output undetectable
and is NEVER framed as a detection-avoidance tool. This is the CLAUDE.md
non-negotiable ("improves prose, does not evade detection"); a PR that turns the
framing into an undetectability claim must not be merged.

The committed zero-trace negative-control fixtures
(`tests/fixtures/sample-zero-trace.docx` and `.pdf`) are likewise SHA-256
byte-pinned in `tests/repo-files.test.ts`. They are regenerated via
`node scripts/make-zero-trace-fixture.mjs` / `node scripts/make-zero-trace-pdf-fixture.mjs`;
re-pin the hash in the same PR if a regeneration is intentional. A silently
changed fixture could mask a real zero-trace regression, so drift is a CI failure.

## Tier contract — do not skip

Pensmith runs in two places: as a Claude Code plugin (Tier 1) and as a
command-line tool (Tier 2). Both run the same CLI, so there is one
implementation of every step.

### What the tier contract guarantees

- The plugin's skill only sends Claude to commands the CLI registers
  (`tests/nl-triggers.test.ts`), and the plugin's `pensmith` is the bundled
  CLI built from the same sources (`npm run bundle`, before the tests).
- Each command produces its declared artifacts when run through the built CLI
  in a temporary paper folder (`tests/tier-contract.test.ts`).
- The two tiers take the same steps: a simulator of the skill and the
  terminal's loop run one paper over one scripted model, and their action
  traces, approvals, registry requests and paper are compared
  (`tests/tier-contract.test.ts`, `tests/tier-trace.test.ts`).

### The merge gates

1. **CI step:** every step listed under [What CI runs](#what-ci-runs), on all
   six OS and Node combinations.
2. **Branch protection:** in the GitHub repository settings, require those
   checks to pass before merging into `main`. If you fork pensmith, set up the
   same protection.
3. **Preflight:** `claude plugin validate` and the isolated install in
   `scripts/plugin-smoke.mjs`, which check what Claude Code itself accepts.
4. **Prose:** this section. `tests/repo-files.test.ts` keeps it in place.

### Discipline rule: fix the code, don't loosen the test

When a contract test or a lint chokepoint fails, the default fix is to change
the shipped code so it does the right thing. Not acceptable:

- a "normalizer" that reshapes output so a check passes;
- loosening an assertion, or skipping or todo-marking a test;
- an `// eslint-disable-next-line` to silence a chokepoint.

If a test pins behaviour that is genuinely wrong, fix the test in the same
change and say why in the commit message.

## Recorded HTTP cassettes

Tests run against recorded responses under `tests/fixtures/cassettes/`, so
CI makes no live requests. Two tests guard the recordings:

- `cassette-size`: every cassette file is at most 51200 bytes. Narrow a
  recording (drop irrelevant fields) rather than raising the cap.
- `cassette-no-leak`: no cassette may carry `Authorization`, `Cookie`,
  `Set-Cookie` or `X-Api-Key` headers, or a contact address or key in a
  recorded query string (`mailto=`, `email=`, `api_key=`).

Cassettes are recorded by hand: make the request against the live registry,
save it in the shape `bin/lib/http-mock.ts` describes, drop the contact
address and any key from the path (`scrubRecordedPath` does it), and review
the diff for personal data before committing. Nothing re-records them on a
schedule, and production never reads them, so a registry that changes its
answers shows up in a test only when someone records that request again.

## Network modes

Pensmith talks to the real registries by default. Two switches change that:

| Mode | How it is set | What `bin/lib/http.ts` does |
|---|---|---|
| live | nothing set (every user) | real requests; honours `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY` |
| offline | `--offline`, `--dry-run`, or `PENSMITH_OFFLINE=1` | refuses every request; lookups report "skipped (offline)" and citations `UNRESOLVED` |
| cassette | `PENSMITH_TEST_CASSETTES=1`, set by `scripts/run-tests.mjs` | answers from `tests/fixtures/cassettes/`, matched by request; an unrecorded request fails, it never borrows another record |

`npm test` always runs in cassette mode, so a test that needs a registry
response needs a recording of that exact request. `PENSMITH_NETWORK_TESTS=1`
opts the runner out of cassettes for a live lane.

`PENSMITH_NO_LLM=1` is a stub mode for tests, not a way to run pensmith
without a model. Every model call returns `[PENSMITH_NO_LLM placeholder — …]`,
and the files saved from it carry `placeholder: true` frontmatter. verify,
compile and done refuse placeholder text with exit 2, so a stub run can drive
the pipeline in a test but can never produce an export.

## Export tests and external tools

The export tests that drive real Pandoc and pdflatex
(`tests/export-pandoc-trace.test.ts` and the LaTeX compile checks) skip when
the tool is not installed. `.github/workflows/export.yml` installs both and
sets `PENSMITH_REQUIRE_EXPORT_TOOLS=1`, which turns a missing tool into a
failure. Set it locally when you change the exporter, so a skipped test is not
mistaken for a pass.

## The journey test

`tests/journey.test.ts` runs the whole pipeline from an empty folder holding
`assignment.txt`, through bare `pensmith` only, which takes step after step
until it has a question: before each run a `pensmith --dry-run` must leave
`.paper/` unchanged, and each question the CLI stops for (exit 3) is answered
as a user accepting its suggestion. The
model is scripted (`tests/lib/journey-generator.ts`, loaded into the CLI
process with `node --import`, so every call still goes through
`complete()`), and every registry answer is a real recording. It checks the
router's steps, that the assignment is kept, that each section sees and
cites only its assigned works, the export, and that a hand edit of the
compiled draft or a swapped bibliography entry makes `pensmith done` exit 2.

The main CI matrix has no Pandoc, so there the journey exports Markdown, with
Pandoc taken off `PATH`. The export lane runs the same journey with
`PENSMITH_REQUIRE_EXPORT_TOOLS=1`, which exports a `.docx` and fails when
Pandoc is missing. Neither run skips.

When a change to a step's prompt or answer contract breaks the journey,
update the script's answer for that step; when research or verify asks a
registry something new, record that request (see the cassette rules above).


# Map: the plugin payload and its build (for the Phase 2 plan)

Repo `<repo>`, branch `akhil/intelligent-franklin-vvn8rx`, HEAD `98fa94b`, tree clean before and after. Line numbers are at that commit. Nothing in the repo was changed.

How to read this file:

- **[V]** = verified by reading the file or by running something on 2026-12-10.
- **[I]** = my inference from verified facts. Not a finding.
- **[U]** = not verified; the source is named.

Checks I ran are listed in section 9. I did not run `npm run check`, `npm run bundle` or `scripts/plugin-smoke.mjs` (each writes in the repo).

---

## 1. What the installed plugin contains today

### 1.1 Shape, as Claude Code reports it [V]

I built the release tree from HEAD into a throwaway object store, installed it from a throwaway marketplace with Claude Code 2.1.341, and ran `claude plugin details pensmith@pensmith`:

- `Skills (1) pensmith`, `Agents (0)`, `Hooks (1) SessionStart (harness-only — no model context cost)`, `MCP servers (0)`, `LSP servers (0)`.
- Always-on context cost about 127 tokens. The skill costs about 3.2k tokens when invoked.
- `claude plugin validate plugin --strict` passed with one plugin-directory warning, `ICON_MISSING`.

### 1.2 File by file [V]

41 entries in the release tree, 5,140,309 bytes. `plugin/` on disk holds 40 of them (the `.gitattributes` exists only in the release tree).

| Path in the installed plugin | Bytes | Kind | What makes it |
| --- | ---: | --- | --- |
| `.claude-plugin/plugin.json` | 1,286 | hand-written, tracked | edited by hand; version must equal `package.json` and the tag (`scripts/release.mjs`) |
| `README.md` | 1,478 | hand-written, tracked | by hand |
| `hooks/hooks.json` | 291 | hand-written, tracked | by hand |
| `scripts/pensmith` (mode 100755) | 844 | hand-written, tracked | by hand; mode forced by `EXECUTABLES`, `scripts/release-tree.mjs:40` |
| `scripts/pensmith.cmd` | 109 | hand-written, tracked | by hand (CRLF kept byte for byte) |
| `skills/pensmith/SKILL.md` | 8,704 | hand-written, tracked | by hand |
| `dist/pensmith.mjs` (mode 100755) | 4,336,577 | generated | esbuild from `bin/pensmith.ts` (`scripts/release-tree.mjs:20`, options `scripts/bundle-options.mjs:129-155`) |
| `dist/hook.mjs` | 385,091 | generated | esbuild from `hooks/session-start.ts` (`scripts/release-tree.mjs:21`) |
| `THIRD-PARTY-NOTICES` | 110,253 | generated | `scripts/bundle.mjs:38`, from the packages esbuild inlined |
| `LICENSE` | 34,523 | copied | from repo root, `ASSET_FILES` (`scripts/release-tree.mjs:33`, `scripts/bundle.mjs:39-44`) |
| `templates/prompts/` (14 prompts + `.gitkeep`) | — | copied | from root `templates/`, `ASSET_DIRS` (`scripts/release-tree.mjs:32`) |
| `templates/citation-styles/` (8 CSL + `.gitkeep`; largest `apa.csl` 86,108) | — | copied | same |
| `templates/presets/disciplines.json` | 3,229 | copied | same |
| `templates/.gitkeep` | 0 | copied | same |
| `references/` (`doctor-output.md` 4,381, `honesty-framing.md` 1,889, `http-warnings.md` 820, `.gitkeep` 0) | — | copied | from root `references/`, `ASSET_DIRS` |
| `.gitattributes` (`* -text`) | 109 | release tree only | written by `payloadTree`, `scripts/release-tree.mjs:48-53,144` |

The 14 shipped prompt templates: claim-support, intake-clarifier, orphan-label, outline-author, pass1-fuzzy-judge, pass3-quote-checker, revise-swap, section-drafter, section-planner, smoother, source-evaluator, topic-disambiguator, tutorial-research-rationale, tutorial-section-provenance.

Four zero-byte `.gitkeep` files ship in the payload.

### 1.3 The build, in order [V]

1. `npm run bundle` runs `scripts/bundle.mjs` (65 lines): builds `BUNDLES`, writes the notices (line 38), copies `ASSET_DIRS` and `ASSET_FILES` (39-44), clears the generated top-level entries and writes the new ones (53-60), sets the executable bits (61-63).
2. Bundle settings (`scripts/bundle-options.mjs:129-155`): ESM, `target node22`, `minify: true`, `keepNames: true`, `legalComments: 'eof'`.
3. Generated paths are gitignored (`.gitignore:53-57`): `/plugin/dist/`, `/plugin/templates/`, `/plugin/references/`, `/plugin/LICENSE`, `/plugin/THIRD-PARTY-NOTICES`.
4. `scripts/release-tree.mjs` `payloadFiles` (100-125) = `git ls-files plugin templates references LICENSE` plus `BUILT_FILES` (line 29). It refuses any `.gitattributes` in the payload (111-114) and any top-level `bin/` in any letter case (116-119).
5. `scripts/release.mjs publish` commits that tree as `release <tag>` on the `release` branch, fast-forward only. The marketplace entry installs `ref: release` (`.claude-plugin/marketplace.json`).

### 1.4 What that means for a new file [I]

- A new **hand-written** file tracked under `plugin/` (a reference file, a hand-written agent, a new `hooks.json` entry) ships with no build change. It only fails the `HAND_WRITTEN` test (section 5).
- A new **generated** file (an agent generated from a template, a second hook bundle) needs all of: an entry in `BUNDLES` or a new list in `scripts/release-tree.mjs:18-33`, a line in `.gitignore`, a write step in `scripts/bundle.mjs`, and the matching test lists.

---

## 2. SKILL.md as it stands

`plugin/skills/pensmith/SKILL.md`: 140 lines, 8,704 bytes, body about 1,300 words. [V]

### 2.1 Frontmatter (lines 1-5) [V]

Three keys only: `name: pensmith`, `description` (358 characters), `allowed-tools`.

- Line 4: `allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/dist/pensmith.mjs" *)`
- There is no `<capability_check>` block. `CLAUDE.md:27` says it "lives in the plugin's SKILL.md"; today it exists only in `workflows/*.md`.
- No `disable-model-invocation`, no `context`, no `agent`, no `hooks` key.

### 2.2 Instructions, in file order [V]

| Lines | What it tells Claude |
| --- | --- |
| 9-12 | What pensmith is; "This is an alpha release." |
| 16-26 | Run the CLI with Bash from the paper's folder "always in this exact spelling". Approval covers that spelling only, and "ends with the turn that invoked the skill, so after the user's next message the same command may ask them to approve it." |
| 28-29 | "Do not run a bare pensmith command. This plugin puts none on PATH, and one found there belongs to another install." |
| 30-32 | The CLI's own messages say "pensmith research"; run it as the by-path command plus that verb. |
| 33 | "Do not reimplement pensmith's steps yourself." |
| 37-40 | The API-key statement (quoted below). |
| 41-44 | On an unexpected failure run `doctor --json` and read `probes`. |
| 46-56 | The loop: `status`, then `next`, report, repeat. "Run one step at a time and report between steps." |
| 58-74 | Command table, 15 rows. |
| 76-77 | Prefer `--json`. |
| 79-120 | Exit codes 0, 1, 2, 3. |
| 122-132 | Flags: `--yolo`, `--score`, `--dry-run`, `--estimate`. |
| 134-139 | Honesty: detection score, humanizer, no marker in exports. |

### 2.3 Every CLI command the skill names [V]

All are written as `node "${CLAUDE_PLUGIN_ROOT}/dist/pensmith.mjs" <verb …>`. The string occurs 21 times (once in frontmatter, 20 in the body).

`doctor --json` (42), `status` (48), `next` (49), `new` (60), `research` (61), `outline` (62), `plan N` (63), `plan N --revise` (64), `write N` (65), `verify N` (66), `compile` (67), `done` (68), `add <source>` (69), `gate answer <ref> <option>` (70), `gate list` (71), `list` (72), `resume` (73), `sketch` (74), `ack N <citekey> --reason "…"` (109).

Not in the skill: `open` (line 72 says it "does not switch papers yet").

### 2.4 What it says about generation and the key [V]

Lines 37-40, quoted in full:

> Drafting, planning and outlining currently run through the pensmith CLI's own model calls, so they need `ANTHROPIC_API_KEY` set in the environment Claude Code was started from. Without a key those steps stop with an error. Tell the user this plainly instead of writing the sections yourself.

This is the sentence Phase 2 reverses. Two tests require it today (section 5.4).

### 2.5 Other passages a planner will touch [V]

- Gates, lines 111-120: exit 3 prints "one line of JSON describing what it is waiting for: the gate, a `ref`, a summary, the options, and what to show". Claude asks "with AskUserQuestion, offering exactly those options; then run the gate answer command with that `ref`". "Never choose for the user, and never use `--yolo` to get past a gate."
- Integrity, lines 97-100: "Never edit `DRAFT.md`, `VERIFICATION.md`, `VERIFICATION.json`, the compiled `.paper/DRAFT.md` or the bibliography to make a check pass".
- Retraction, line 110: "Never acknowledge a retraction on your own."
- `--yolo`, lines 124-127: only "if the user typed it in this conversation". `tests/help-says-what-it-does.test.ts:97` matches this bullet by regex.

---

## 3. The SessionStart hook

### 3.1 When it fires [V]

`plugin/hooks/hooks.json` (16 lines) declares one event, `SessionStart`, matcher `startup|resume|compact`, one command hook, `timeout: 15`:

`node "${CLAUDE_PLUGIN_ROOT}/dist/hook.mjs"` (line 9)

It does not fire on `clear`. There is no PreToolUse, PostToolUse, PreCompact or Stop hook.

### 3.2 What it reads [V]

Source `hooks/session-start.ts` (87 lines) and `hooks/session-context.ts` (109 lines).

- Stdin: the hook JSON, with a 1 s read timeout (`session-start.ts:18`).
- Project folder: the input's `cwd`, else `CLAUDE_PROJECT_DIR`, else `process.cwd()` (`session-start.ts:42-55`). It does not read the input's `source`, so `compact` is handled exactly like `startup`.
- Inside a paper: `.paper/STATE.json` and whatever the router reads, through `routeNext` (`bin/cli/goal-config.ts:36-39`), with a 3 s limit (`session-context.ts:20`).

### 3.3 How it decides a folder is a pensmith project [V]

`hooks/session-start.ts:70`:

`const root = findPaperRoot(projectDir) ?? (isDirectory(paperDir(projectDir)) ? projectDir : null);`

- `findPaperRoot` (`bin/lib/paths.ts:389-400`): the nearest folder at or above the project folder whose `.paper/` is pensmith's (it holds `STATE.json` or intake-in-progress files). It stops at the home folder.
- The fallback: any directory named `.paper` right in the project folder counts, with nothing in it.
- If neither matches, the hook returns with no output.

**Checked by running the built hook**: a folder holding only an empty `.paper/` directory got the full context frame ("…next step is to start the paper with intake (the `new` step)…"). Outside a paper: empty stdout, exit 0.

### 3.4 What it prints [V]

One line of JSON: `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"…"}}` (`session-start.ts:75-79`). It always exits 0 (line 87); errors go to stderr.

The context is four sentences (`session-context.ts:101-108`):

1. "This project contains a pensmith academic-paper workspace (.paper/)."
2. "Pensmith's next step is to …" (from `describeNextStep`, 45-79), or "The `status` step shows the next step."
3. "When the user wants to work on the paper, use the pensmith skill: it gives the command that runs each step (the plugin puts no pensmith command on PATH) and relays the approval questions."
4. "Change paper files through pensmith rather than editing .paper/ by hand, so citation verification stays valid."

Steps are named by verb only, never as a bare command (`session-context.ts:9-12,30-39`). A test holds the context under 1,500 bytes for a 40-section paper (`tests/hooks/session-start.test.ts`).

### 3.5 Things a planner should know about it

- **[V]** The hook writes outside the project: running it left a 0-byte lock target at `<data dir>/pensmith/locks/<12-hex project hash>`.
- **[V]** The Phase 2 scope line "SessionStart(compact) injects the next step" (`docs/audit/2026-11-24/REPORT.md:202`) is already true in this sense: on `compact` the hook prints the router's next step. What Phase 2 has to add is the action-stream form of that step.
- **[V]** Size: 385,091 bytes minified, 760,361 unminified. 146 inputs, 42 of them the project's own. The router is what makes it large; the biggest inputs are `zod/v3/types.js` (51,908), `bin/lib/citation-grammar.ts` (44,961), `bin/lib/tex-math-names.ts` (31,208), `bin/lib/html-entities.ts` (26,985).
- **[V]** A hook that imports only `findPaperRoot` and `paperDir` bundles to 4,260 bytes minified, 7,260 unminified. With `bin/lib/gates.ts` added: 73,699 / 148,006.
- **[I]** So a guard-write hook that only resolves paths can be a few KiB and ship unminified. One that calls the router costs about as much as the SessionStart hook again.
- **[V]** `bin/lib/capabilities.ts` (115 lines) has no Claude Code or tier detection, and nothing in `bin/`, `hooks/` or `scripts/` reads `CLAUDECODE`.

---

## 4. `workflows/*.md`

### 4.1 Status today [V]

- 18 files, 1,379 lines, 94,687 bytes, about 13,500 words. One per verb.
- **Not shipped.** `workflows` is not in `ASSET_DIRS` (`scripts/release-tree.mjs:32`) and is absent from the release tree I built.
- **Not read at run time.** `README-DEV.md:21-22`: "the older per-verb workflow notes; nothing at run time reads them". `docs/audit/2026-11-24/REPORT.md:53`: "Today neither tier reads `workflows/*.md` at runtime".
- **Read only by tests** (eight test files, section 5.3).
- Each has a `<capability_check>` block with a closed `required:` vocabulary (`tests/workflows-keyequal.test.ts`).
- The owner decision that moves them: `REPORT.md:388-390` (option B) and scope line `REPORT.md:201`.

### 4.2 File by file

"Carry" and "Drop" are my reading [I]. The line references are [V].

| File | Lines / bytes | What it is for | `required:` | Phase 2 |
| --- | ---: | --- | --- | --- |
| `ack.md` | 60 / 2,597 | Acknowledge a retracted source or an unsupported claim | none | **Carry** "In Tier 1" (56-60): only the user's words go in `--reason`. Becomes the `ack` action's procedure. |
| `add.md` | 100 / 5,521 | Add a source; remap gate | AskUserQuestion (19) | **Carry** the remap gate (17-22, 35). Drop the hydration detail (55 on): engine. |
| `compile.md` | 94 / 4,831 | Assemble verified sections | Task, optional (15) | **Drop.** Engine. Lines 15 and 80 are stale (4.3). |
| `doctor.md` | 46 / 2,842 | Health probes | none | **Drop.** SKILL.md:41-44 covers it. |
| `done.md` | 130 / 7,837 | Final audit and export | (15-24) | **Carry** step 6 (105-114): the export confirmation at exit 3. Rest is engine. |
| `gate.md` | 72 / 3,672 | Answer a waiting decision | AskUserQuestion (10) | **Carry nearly all**: gate table 28-34, steps 40-61, "In Tier 1" 67-72. It is the base text for the `gate` action. |
| `list.md` | 71 / 3,530 | List papers | none | **Drop.** Read-only output. |
| `new.md` | 60 / 5,022 | Intake | AskUserQuestion (15) | **Carry** step 5 (56): ask all six questions, then `new --answers`. Maps to `converse`. Lines 6-11 are a stale naming note. |
| `next.md` | 51 / 4,481 | Router: run the next step | none | **Replace.** `next --json` is the action stream itself. |
| `open.md` | 60 / 2,499 | Switch paper | none | **Drop.** Not offered as working (`tests/docs.test.ts:163-181`). |
| `outline.md` | 48 / 4,061 | Outline and approval | AskUserQuestion (9) | **Carry** step 4 (44): the approval gate. Generation becomes an `agent` action. |
| `plan.md` | 108 / 8,004 | Section plan; `--revise` | AskUserQuestion (8) | **Carry** the revise body (50-108): show the swap, ask, apply. Planning becomes an `agent` action. |
| `research.md` | 65 / 7,273 | Find and screen sources | Task (10) | **Carry** the scope and source gates (step 2, line 44). Line 49 is stale (4.3). |
| `resume.md` | 42 / 2,209 | Same as `next` | none | **Drop.** |
| `sketch.md` | 77 / 4,181 | Thesis exploration | AskUserQuestion (15) | **Carry** the conversation rules (33-37, 58). Maps to `converse`. |
| `status.md` | 38 / 1,903 | Show state | none | **Drop.** |
| `verify.md` | 177 / 17,843 | Citation and quote checks | Task (11) | **Mostly drop** (59-177 describe the engine, with stale lines). Carry only what Claude does with a verdict, which SKILL.md:89-110 already holds. |
| `write.md` | 80 / 6,381 | Draft a section; wave mode | Task, for waves (12) | **Carry** the wave rule: how sections in one wave run in parallel. Drafting becomes an `agent` action. |

### 4.3 Stale statements that must not be copied into reference files [V]

Each was checked against the code by grep.

- `verify.md:166` footer "No LLM was invoked…": no such string in `bin/`.
- `verify.md:72,163` heading `## Pass 1 — Citation Integrity`: the code writes `## Pass-1 (citation integrity, deterministic)` (`bin/lib/verify/verification-record.ts:255`).
- `verify.md:70` describes table rows: the code writes bullet rows (`bin/lib/verify/verdict-rows.ts:82`).
- `research.md:49` says Tier 1 wires Zotero through `setZoteroClientForTest`: there is no production caller.
- `compile.md:15,80` say boundary smoothing is Task-parallel in Tier 1: `smoothBoundary` has no caller outside `bin/lib/compile.ts`.
- `new.md:6-11`: a stale naming note.

### 4.4 What the action stream makes unnecessary [I]

- The `<capability_check>` blocks as 18 copies. One block in SKILL.md is the owner's decision (`REPORT.md:388-390`).
- Step ordering, preconditions and outputs: `next --json` gives them per action.
- "Tier 1 does X, Tier 2 does Y" prose: both tiers consume the same actions.
- Prompt wording: it stays in `templates/prompts/` and reaches the agents from there.

What it does **not** make unnecessary: how to ask the user (AskUserQuestion with exactly the listed options), what never to do (answer a gate, write an acknowledgement reason, edit a verified file), and how to fan a wave out to agents.

`docs/audit/2026-11-24/PROMPT-REWRITES.md` section 3b (about lines 358-380) already proposes splitting the model-facing text from the maintainer spec. [V that the section exists; I did not re-read it for this map.]

### 4.5 Two constraints on reference files

- **[V, from the Claude Code skills doc copy at `…/scratchpad/phase2/spikes/docs/skills.md:525-528`]** `${CLAUDE_PLUGIN_ROOT}` is substituted "in two places: the skill's markdown content, and Bash rules in the `allowed-tools` frontmatter".
- **[I]** A reference file that Claude opens with Read is neither, so a by-path command written there would reach Claude unsubstituted. Reference files should name a step by its verb and leave the spelling to SKILL.md, as the hook does today. A spike should confirm this before any reference file carries a command.
- **[V, same doc, line 587]** The doc's tip is to keep SKILL.md under 500 lines. It is at 140.

---

## 5. Tests and CI that pin the plugin's shape

All [V] unless marked. Grouped by the Phase 2 change that breaks them.

### 5.1 Adding agents

| Where | Test or line | What it pins |
| --- | --- | --- |
| `tests/plugin-package.test.ts:306-320` | "git tracks only the hand-written payload; built output stays out of source history" | Tracked files under `plugin/` equal `HAND_WRITTEN` (44-51), exactly six. A tracked `agents/*.md` fails it. |
| `tests/plugin-package.test.ts:291-304` | "the bundles and runtime assets are built into plugin/" | Mirrors four directories. A generated `agents/` needs a line here. |
| `tests/plugin-package.test.ts:89-109` | "plugin.json carries the required metadata and nothing that overrides discovery" | No `skills`, `hooks`, `mcpServers`, `commands` or `agents` key (103-105). Agents must load by default discovery from `agents/`. Version pin `0.3.0-alpha.1` (92). |
| `scripts/plugin-smoke.mjs:167-169` | checks "exactly 1 skill", "exactly 1 hook (SessionStart)", "no MCP servers" | There is no agents check. Claude Code prints `Agents (0)` today. |
| `tests/plugin-smoke.test.ts` | 2 tests with a stand-in `claude` | The stand-in's `details` output has to grow with the real one. |
| `tests/repo-files.test.ts:126-134` | "directory contract from D-21" | Requires root dirs `plugin/skills`, `agents`, `workflows`. Root `agents/` holds only `.gitkeep`. |
| `tests/repo-files.test.ts:299-336` and `bin/lib/prompt-loader.ts:64` | prompt hash pins | Any template edit made so it can serve as an agent body means re-pinning both. |
| `tests/prompts-never-name-the-tool.test.ts` | — | No template may contain "pensmith" outside the data fence. Agent frontmatter must be added at generation, not in the template. |

Also **[V, sub-agents doc copy at `…/spikes/docs/sub-agents.md:231`]**: plugin subagents ignore the `hooks`, `mcpServers` and `permissionMode` frontmatter fields. Enforcement must sit in the plugin's `hooks/hooks.json`.

### 5.2 Adding hooks

| Where | Test or line | What it pins |
| --- | --- | --- |
| `tests/plugin-package.test.ts:200-211` | helper `sessionStartHook()` | Line 205: `Object.keys(hooks.hooks)` equals `['SessionStart']`, message "only SessionStart: no PreCompact, PostToolUse or Stop". One group, one hook, matcher `startup\|resume\|compact`. |
| `tests/plugin-package.test.ts:213-223` | "hooks.json declares one SessionStart hook in the spec format, with only fields every Claude Code keeps" | Hook fields limited to `type`, `command`, `timeout` (198). A hook needing `if`, `args` or `async` fails. |
| `tests/plugin-package.test.ts:322-345` | "the bundles are minified, keep their names and carry the bundled licence notices" | `BUNDLES` (42) is two files. Budgets: `dist/pensmith.mjs` ≤ 7 MiB, `dist/hook.mjs` ≤ 0.5 MiB (330). |
| `tests/plugin-package.test.ts:347-422` | "THIRD-PARTY-NOTICES holds the licence of every package esbuild inlines into the bundles" | A new bundle's inputs must be covered. |
| `tests/plugin-package.test.ts:638-656, 658, 665` | `assertHookContract`; "the installed hook is silent outside a paper and gives context inside one"; "the hooks.json command runs the installed hook as Claude Code runs it, from a plugin directory with a space" | Written for one hook command. |
| `scripts/plugin-smoke.mjs:168` | `/Hooks \(1\)\s+SessionStart/` | Fails as soon as a second event is declared. |
| `scripts/release-tree.mjs:18-22, 29, 40` | `BUNDLES`, `BUILT_FILES`, `EXECUTABLES` | A second hook bundle is added here. |
| `tests/hooks/session-start.test.ts` | 10 tests; header line 3 "The plugin's only hook" | The contract tests stay valid; the header and any "compact handled like startup" expectation change if compact gets action text. |
| `tests/repo-files.test.ts:34-35` | "root config files exist" | Names `hooks/session-start.ts` and `hooks/session-context.ts`. |
| `.c8rc.json`, `tsconfig.build.json`, `eslint.config.js:139,172` | — | `hooks/**` is inside coverage (80 / 66 / 66 / 80), the build and lint. New hook code counts at once. |
| `.github/workflows/ci.yml:61,64` | Claude Code pinned to 2.1.336; comment "1 skill and 1 hook" | A hook feature newer than 2.1.336 moves the pin, and `tests/ci-workflow.test.ts` and `tests/docs.test.ts:82-92` with it. |

### 5.3 Adding reference files and retiring `workflows/`

| Where | Test | What it pins |
| --- | --- | --- |
| `tests/plugin-package.test.ts:306-320` | (as 5.1) | Each tracked `reference/*.md` must be listed in `HAND_WRITTEN`. |
| `tests/plugin-package.test.ts:154-159` | "there is exactly one skill, at skills/pensmith/SKILL.md" | Only lists `skills/`. A `reference/` folder inside `skills/pensmith/` passes. |
| `tests/plugin-package.test.ts:225-257` | "the skill runs the CLI by its path in one spelling, and allowed-tools approves that command and nothing wider" | Reads SKILL.md only. Commands in reference files are outside the pin until the test is widened. |
| `tests/workflows-keyequal.test.ts` | 4 tests | `workflows/` is bijective with `UX02_VERBS` (18) and the dispatcher; `<capability_check>` required; closed vocabulary. |
| `tests/workflow-bodies.test.ts` | 3 tests | Bodies of doctor, status, next, resume. |
| `tests/cli-verbs.test.ts:60` | "TIER-04 preflight: workflows/*.md keys match dispatcher verbs" | — |
| `tests/section-status-stub.test.ts:89-100` | "the workflow bodies name only statuses the schema has" | — |
| `tests/source-evaluator.test.ts:184` | reads `workflows/research.md` | — |
| `tests/lint-tutorial-no-branch.test.ts:121` | scans `workflows/**/*.md` | — |
| `tests/tier-contract.test.ts:829` | requires `workflows/done.md` | — |
| `tests/docs.test.ts:163-181` | "README, the skill and the workflow docs do not offer open or resume as working" | Reads `workflows/open.md`, `workflows/resume.md`. |
| `tests/repo-files.test.ts:126-134` | "directory contract from D-21" | Requires the root `workflows` directory. |
| `bin/lib/verbs.ts` | comment | "Keep the list in step with the workflows/*.md filenames". |

### 5.4 The no-key wording

These force "needs an API key" text today and flip in Phase 2.

| Where | Test | Pin |
| --- | --- | --- |
| `tests/plugin-package.test.ts:148` | "the payload carries its own README…" | `plugin/README.md` must contain `ANTHROPIC_API_KEY`. |
| `tests/plugin-package.test.ts:188` | "the skill body drives the CLI, its exit codes and the pending-decision protocol honestly" | The skill body must contain `ANTHROPIC_API_KEY`. |
| `tests/docs.test.ts:38-43` | "README states the alpha status, the version and the Phase-1 API-key need" | Root README must contain `ANTHROPIC_API_KEY`. |
| `tests/docs.test.ts:149-161` | "README makes none of the claims the code does not back" | Line 151 bans `/no (separate )?API key (is )?(required\|needed)/i`. |
| `tests/no-key-message.test.ts` | 6 cases | Exit 1, `no LLM key configured`, and the message must not say `key-free`, `Tier 1` or `without a key`. |
| `plugin/.claude-plugin/plugin.json:4` | (description) | "Drafting currently needs an Anthropic API key." |
| `plugin/README.md:16` | — | "set `ANTHROPIC_API_KEY` in the environment you start Claude Code from". |
| `tests/plugin-package.test.ts:111-132` | "plugin.json lists under network.hosts the hosts the code names in a request, and no other" | `api.anthropic.com` and `api.openai.com` stay listed while the bundle still names them. |

### 5.5 A new verb (`submit`)

- `bin/lib/verbs.ts`: 18 verbs.
- `tests/nl-triggers.test.ts:22,62`: `UX02_VERBS.length === 18`.
- `tests/tier-contract.test.ts:1133,1147,1173,1221,1222`.
- `tests/workflows-keyequal.test.ts:24`.
- `tests/docs.test.ts:32`: "README command table matches the CLI verb definitions" (generated from `scripts/verb-table.ts`).
- `tests/plugin-package.test.ts:513-551`: "the skill's commands run the installed CLI once the install path is substituted…" runs `--help` for every verb the skill names.

### 5.6 CI

- `.github/workflows/ci.yml`: 3 OS × Node 22 and 24; `npm run bundle` before the tests; Claude Code 2.1.336 (61); `node scripts/plugin-smoke.mjs`; clean-tree check.
- `.github/workflows/release.yml`: tag check, Pandoc and TeX, `npm ci`, `npm run check`, `scripts/export-lane.mjs`, Claude Code 2.1.336, smoke, publish.
- `tests/ci-workflow.test.ts` (7 tests) and `tests/release-workflow.test.ts` (9 tests) pin those steps.
- No CI step runs `claude plugin eval`, and no nightly headless job exists. Phase 2's exit criterion 1 (`REPORT.md:210`) needs a new one.

### 5.7 Prose that states the shape

`README.md:38,254`, `plugin/README.md:5`, `CLAUDE.md:75`, `README-DEV.md:7`, `CONTRIBUTING.md:26,51`, `.github/workflows/ci.yml:64`, `scripts/plugin-smoke.mjs:14`. Each says "one skill" and "one hook" in some form.

---

## 6. Directory size and review limits

### 6.1 Source [V]

I fetched Anthropic's public "Plugin pre-submission checklist" (`https://claude.com/docs/plugins/pre-submission-checklist`) and "Plugin feature support across platforms" (`https://claude.com/docs/plugins/platform-support.md`) on 2026-12-10. The rules below are quoted from them. The repo's only record is `docs/plans/2026-11-25-phase-1-installable-honest-core.md:666`, which names three of them; it misses the 5 MiB rule.

The local `claude plugin validate` checks none of these. The checklist says so, and the directory check codes in the 2.1.341 binary contain no size, minification or hook-file rule.

Result words: **Validation stops** (no report at all), **Blocks** (cannot submit), **Held** (a reviewer reads the version; "A hold isn't a rejection"; "The scan can raise the same hold again on each new version").

### 6.2 Rules the payload strains today

| Rule (quoted) | Result | Payload today | State |
| --- | --- | --- | --- |
| "keep every file in the plugin folder under 5 MiB" | Validation stops | `dist/pensmith.mjs` is 4,336,577 bytes, 82.7% of 5,242,880. Headroom about 885 KiB. | **Close.** The repo's own budget allows 7 MiB (`tests/plugin-package.test.ts:330`), so the test would pass a bundle the directory cannot validate. |
| "Keep every file that isn't an image or font under 256 KiB" | Held | `dist/pensmith.mjs` (16.5×) and `dist/hook.mjs` (385,091 bytes, 1.47×) | **Over, twice.** |
| "Commit readable source instead of compiled, packed, or minified code. Code that the security scan can't read is held for a reviewer" | Held | Both bundles are minified (`scripts/bundle-options.mjs:129-155`) | **Over.** |
| "When a hook … runs a non-shell file from the plugin … or runs a shell script that itself runs another file, that file is held." | Held | The SessionStart hook runs `dist/hook.mjs` with node | **Over.** |
| "Keep the plugin to 512 files or fewer" | Held | 41 | Fine. |
| Icon | local warning `ICON_MISSING` | none | Open; the owner supplies the art (plan line 666). |

Three consequences [I]:

- Turning minification off does not clear the holds. Unminified, the CLI is 9,292,043 bytes (8.86 MiB), over the 5 MiB stop, and the hook is 760,361 bytes, still over 256 KiB.
- Every Phase 2 hook that runs node is held again under the non-shell rule, whatever its size. A shell wrapper does not help ("a shell script that itself runs another file" is also held). Only a hook written wholly in shell avoids it.
- A CLI that SKILL.md only tells Claude to run is outside the non-shell rule ("A script that `SKILL.md` only tells Claude to run isn't part of this check"). The CLI is held for size and minification, not for how it is started.

### 6.3 Rules Phase 2 must not walk into

| Rule (quoted or summarised from the checklist) | Result | Relevance |
| --- | --- | --- |
| "In the command of a hook … write each path in full from `${CLAUDE_PLUGIN_ROOT}`, with no other variable, command substitution, wildcard, or inline program" | Blocks | New hook commands must look like the current one. No `$CLAUDE_PROJECT_DIR`, no `node -e`. |
| "Write valid YAML front matter in each skill, command, and agent file, with `description` as a single text value" | Blocks | Applies to the five agents. |
| "Name component folders and files with the exact spelling and capitalization Claude Code expects" | Blocks | `agents/`, `hooks/`, `SKILL.md`. |
| "Leave `hooks/hooks.json` out of the `hooks` field in `plugin.json`" | Warning | Already true (test 89-109). |
| "Don't read a credential that is already set in the user's environment … and send it to a server, even in a README example. Ask for it through `userConfig` instead." | Held | **[I]** `plugin/README.md:16` tells the user to set `ANTHROPIC_API_KEY`, and the bundled CLI sends it to `api.anthropic.com`. Phase 2 removes the README line for Tier 1; the bundle keeps the provider path. |
| "Keep `export-ignore` and `export-subst` out of every `.gitattributes` file. Keep `filter` … and other attributes that rewrite file contents out" | Validation stops | **[U]** The release tree's `.gitattributes` is `* -text` (`scripts/release-tree.mjs:48-53`). It turns conversion off, so I read it as allowed; only the portal can confirm. |
| Remove `.DS_Store`, `Thumbs.db`, `desktop.ini`, `__MACOSX` | Blocks | Nothing in the release tree today. |

### 6.4 What loads where [V, platform-support page]

| Component | Chat (claude.ai) | Cowork | Claude Code |
| --- | --- | --- | --- |
| Skills | Loads | Loads | Loads |
| Agents (`agents/*.md`) | "Ignored, except in a conversation with the unified Claude experience" | Loads | Loads |
| Hooks (`hooks/hooks.json`) | same as agents | Loads | Loads |
| Executables in a top-level `bin/` | "Can't be installed" | "Can't be installed" | Loads |

**[I]** In plain claude.ai chat, the Phase 2 agents and both enforcement hooks would be skipped and only the skill would load. The guard-write and gate-capture protections would not exist there. The plan should say which surfaces Phase 2 supports. Whether the skill's `node` command can run at all in chat or Cowork is **[U]**; I found no statement.

---

## 7. How the CLI command is spelled, and every repeat

### 7.1 The spelling today [V]

`node "${CLAUDE_PLUGIN_ROOT}/dist/pensmith.mjs" <verb>`

- Claude Code substitutes the variable in the skill text and in `allowed-tools`; it is not set in the Bash tool's environment (`CLAUDE.md:73`).
- The approval lasts for the turn that invoked the skill (SKILL.md:22-26; observed on 2.1.341 per `CLAUDE.md:73`). **[I]** A Phase 2 loop of `next --json` and `submit` calls over several user turns will prompt again each turn unless the user allows the command.

### 7.2 Where the by-path spelling is repeated [V]

| Place | Lines |
| --- | --- |
| `plugin/skills/pensmith/SKILL.md` | 21 occurrences: 4, 19, 42, 48, 49, 60-74, 109 |
| `tests/lib/skill.ts` | 26 (`SKILL_COMMAND`) |
| `tests/plugin-package.test.ts` | 225-257 (exact `allowed-tools`; counts of the variable and of `pensmith.mjs` must equal the count of `SKILL_COMMAND`; at least 10 commands) |
| `scripts/plugin-smoke.mjs` | 88-95 (regex `/^allowed-tools: Bash\((.+) \*\)$/m`, then runs the command) |
| `tests/skill-command-env.test.ts` | re-runs the skill-command test by name |
| `CLAUDE.md` | 73 |
| `README-DEV.md` | 15 |
| `CONTRIBUTING.md` | 58 |
| `docs/plans/2026-11-25-phase-1-installable-honest-core.md` | 662 |
| `tests/docs.test.ts` | 101-120 ("…no bin/ folder, and the CLI run by its path") |

The hook command is a second by-path string: `plugin/hooks/hooks.json:9`, pinned at `tests/plugin-package.test.ts:221`.

The bundle's file name is also pinned by the doctor probe `bin/lib/doctor/probes/build-artifact-resolves.ts:24-30`.

### 7.3 Where the CLI itself prints a bare `pensmith <verb>` [V]

368 matches across 66 files in `bin/` and `hooks/`. The skill bridges them with lines 30-32. Most by file: `bin/cli/done.ts` 27, `intake.ts` 25, `write.ts` 22, `research.ts` 21, `verify.ts` 20, `outline.ts` 20, `add.ts` 19, `bin/lib/router.ts` 17, `bin/cli/plan.ts` 16.

The central spellers:

- `bin/lib/router.ts:629-636`: `decisionStep` (verb only) and `decisionCommand` (`pensmith` + the step).
- `bin/lib/gates.ts:204-209`: `howToAnswer`, "run `pensmith gate answer <ref> <pick>`".
- `bin/cli/intake.ts:734-736, 807-810` and `bin/cli/sketch.ts:88,117`: `how_to_answer` strings.
- `bin/pensmith.ts:391,402,436`.

**[I]** These strings go into the exit-3 JSON that Claude reads. A `next --json` action of type `run` will carry a command too. If it carries a bare `pensmith …` string, the mismatch with the by-path spelling is built into the protocol. An action should carry the verb and an argument array and let the consumer spell it.

### 7.4 The choice still open

`CLAUDE.md:38` names two options: by path (the default taken on 2026-12-10), or keep `bin/` for Claude Code only and stop validating with `--strict`. The task brief names a third: a PATH entry written by the SessionStart hook.

| Option | What changes | Cost |
| --- | --- | --- |
| By path (today) | Nothing. | Long command, 21 repeats, re-approval each turn, 368 CLI strings that do not match. |
| `bin/` folder | `scripts/release-tree.mjs:116-119` refusal, `tests/plugin-package.test.ts:259-279`, `scripts/plugin-smoke.mjs:155-160`, `tests/docs.test.ts:101-120`. | **[V]** chat and Cowork refuse the whole plugin (6.4). |
| PATH from the SessionStart hook | The hook appends an `export PATH=…` line to the file named by `CLAUDE_ENV_FILE`. **[V, hooks doc copy `…/spikes/docs/hooks.md:1416-1426`]** that the mechanism exists for SessionStart hooks. | **[I]** The hook starts writing session state; a bare `pensmith` may be another install (SKILL.md:28-29 warns of exactly that); `allowed-tools` would need the bare form; behaviour on Windows, on `resume` and outside Claude Code is **[U]**. Needs a spike. |

Whatever is chosen, these move together: SKILL.md (frontmatter and body), `tests/lib/skill.ts:26`, `tests/plugin-package.test.ts:225-257`, `scripts/plugin-smoke.mjs:88-95`, `hooks/session-context.ts:106`, and the four doc lines in 7.2.

---

## 8. Surprises

1. **[V]** The test budget for the CLI bundle (7 MiB) is above the directory's 5 MiB per-file stop. The bundle is at 4.14 MiB. Phase 2 adds code to it.
2. **[V]** Unminified, the CLI bundle is 8.86 MiB. "Ship readable code" and "stay under 5 MiB" cannot both hold for a single-file CLI.
3. **[V]** Any folder with an empty `.paper/` directory triggers the hook. Phase 2's eval "'continue' in a folder without `.paper/` does not trigger the skill" (`REPORT.md:214`) is about the skill, but the hook's looser gate feeds the same context.
4. **[V]** The hook leaves a lock file in the user's data directory.
5. **[V]** SKILL.md has no `<capability_check>`, though `CLAUDE.md:27` says it lives there.
6. **[V]** Nothing reads `CLAUDECODE` yet. The refusal of generative commands inside Claude Code is all new code.
7. **[V]** `workflows/*.md` contain statements the code contradicts (4.3). They are a source to mine, not to copy.
8. **[V]** In plain claude.ai chat, agents and hooks are ignored.
9. **[V]** `plugin/dist` on disk was built before the last commits; its sizes differ from a HEAD build by a few hundred bytes. Sizes in this file come from a fresh build of HEAD.
10. **[V]** `templates/prompts/` ships 14 templates; the Phase 2 scope says "5 agents". Which templates become agents is not decided in any file I read.

---

## 9. Checks run

| Check | Result |
| --- | --- |
| `git rev-parse`, `git status --short` before and after | `98fa94b`, clean |
| `claude plugin validate plugin --strict` (2.1.341, throwaway config and home) | Passed, exit 0; one warning, `ICON_MISSING` |
| Directory check codes in the 2.1.341 binary | No size, minification or hook-file check |
| esbuild of both entries from HEAD, in memory | CLI 4,336,243 min / 9,292,043 unmin; hook 385,022 min / 760,361 unmin |
| esbuild of a paths-only hook | 4,260 min / 7,260 unmin |
| `payloadTree` into a throwaway object store | 41 entries, as in 1.2 |
| Install of that tree, then `claude plugin details` | Skills 1, Agents 0, Hooks 1, MCP 0 |
| Built hook, outside a paper | Silent, exit 0 |
| Built hook, empty `.paper/`, source `compact` | Context frame printed, exit 0, lock file left in the data dir |
| Greps: `CLAUDECODE`, readers of `workflows/`, `<capability_check>`, workflow claims against code | As stated in 3.5, 4.1, 4.3 |
| Fetch of the two public Anthropic pages | Rules quoted in section 6 |

Not run: `npm run check`, `npm run bundle`, `node scripts/plugin-smoke.mjs`. `CLAUDE.md` records them as passing; I did not re-verify.

My scratch files are under `<scratch>/plugin-map-work/`.

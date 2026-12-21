# Pensmith — Claude project memory

This file orients any Claude session opened against this folder. Read it first before answering questions about pensmith.

## What this is

Pensmith is a Claude Code plugin (Tier 1) + portable Node CLI (Tier 2) that helps with academic paper writing. Structured workflow: intake → research → outline → for each section { plan → write → verify } → compile → done. Modeled architecturally on the [Get Shit Done](https://github.com/gsd-build/get-shit-done) plugin and the [gsd-plugin](https://github.com/jnuyens/gsd-plugin) repackaging.

The full spec lives in `PRD.md` — that's the source of truth. When asked anything specific, check the PRD first. Where the owner decisions below change the PRD, the decisions win until the PRD is edited to match. The audit behind them is `docs/audit/2026-11-24/REPORT.md`, and the PRD edits it implies are in §5 of that report.

**Current status (2026-12-21):** a full audit on 2026-11-25 found the v0.2.0 build not shippable, and a hybrid rebuild is under way (`docs/plans/`). Phase 1 (installable, honest core) is built on `akhil/intelligent-franklin-vvn8rx`. At `dff2149` strict plugin validation, the plugin smoke, `npm run check` and the export lane pass, and live probes against the real registries give the right verdicts. It is an alpha:
- Phase 2 (no-key Tier 1) was confirmed by the owner on 2026-12-11 and is being built from `docs/plans/2026-12-10-phase-2-no-key-tier-1.md` (inputs in `docs/plans/phase-2-inputs/`). Seventeen of its tasks are merged: the two spikes (T01 on the hooks, T02 on answer files and the question dialog), the refusal of every model call inside Claude Code (T03), `EGRESS.log` (T04), the first form of the action stream (T05a: `next --json` prints the paper's next step as one action and records it in `ACTIONS.log`), decisions waiting for the user handed out as questions, with `APPROVALS.log` recording how each approval was given (T05b), the dry run that names its step from the same code (T05c), the guard hook with the worker agent (T06), the action store with `pensmith submit`, the one door for a model's text (T07a), the small fixes the reviews of T03 to T06 left open (P2-M1), and the drafter on both tiers (T07b: the drafter's work is handed out from `next --json`, and `write <n>` in a terminal drafts a section through the same issue, run and submit), the one path for a model's call with a test that the two tiers write the same trace (T07c), the section planner as an action of its own (T08: `next --json` hands out the plan's work, and `plan <n>` in a terminal plans through the same issue, run and submit), the outline as one (T09: the outline author's work is handed out, a hand-written outline table that is not approved yet is put to the user as a question, and `outline` in a terminal proposes through the same path), research as steps of its own (T14: `next --json` hands out the search scopes and the screening of what the search found as `agent` actions and the rest of research as `run research`, and `research` in a terminal takes the same steps through the same issue, run and submit), the start of a paper as a conversation (T15: see below), and the skill that follows the actions (T10: see below);
- since T03 the engine makes no model call inside Claude Code: every step that would call one refuses there. Since T10 the plugin drafts anyway, through the user's own session, with no key: SKILL.md is the action loop. It asks `next --json` for the step and does what the action says. A `run` action is run. An `agent` action, which is a model's work (the intake clarifier's suggestions, research's search scopes and its screening of the sources found, the outline, a section's plan or draft), starts the worker agent with the action's `task` and no model of its own, and `submit <id>` takes the answer in once the worker has written it, with a bound of two refusals. A `converse` action asks the user (T15: the assignment first, then the six questions about the paper) and Claude writes the user's own answers to the file the action names and runs `submit`, which checks them as `new --answers` does and keeps the intake. A `gate` action is put to Claude Code's question dialog (the outline, research's search scope, the sources research keeps, a citation repair), and Claude relays the answer, which `gate answer` records as relayed. An `ack` action is in the protocol and is not issued yet. The notice is shown before a new paper's first question. Steps that stay in a terminal: the export confirmation (`done` run there makes its checks, keeps the confirmation for a terminal and exits 2, and the stream then prints a stop that sends the user there); the repair of a flagged citation (`plan <n> --revise`, a model's proposal that the user approves, which is not handed out as an action, so inside Claude Code it is refused with words that send the user to a terminal, and the stream prints a stop that does the same); keeping a retracted source (`pensmith ack`, which is not a model step: it records the user's own typed reason, so it refuses inside Claude Code before it reads or writes anything, and the stream prints a stop that sends the user to a terminal); and a paper that needs one of the options `new` takes as flags (`--pii-redact`, `--goal`, `--thesis`, `--style-samples`), which the user starts in a terminal and then types `/pensmith`. That terminal run needs no key only when `--answers` holds all six answers (the assignment is the folder's `assignment.*` file, `--from`, or the JSON's `assignment`); with fewer it asks the clarifier, which needs a key, and the options are not kept. The skill never runs `new`. Typed inside Claude Code, `new` is refused only where it would ask the clarifier; otherwise it runs and keeps its options (with no answers it prints the notice and the pending line of the intake questions and exits 3). The hook that takes the user's own answer in the dialog is plan task T12a and no code writes the hooks' session record yet, so every answer in the dialog is relayed by Claude. Inside Claude Code the write of the intake answers file is decided by Claude Code's own permissions, since the owner has not answered whether the hook may approve it (question 9, below). The real session check `node scripts/tier1-e2e.mjs --case loop` (a nested headless `claude -p` on a small model; it refuses to start when a provider key is set) ran on 2026-12-21: the drafter was issued, its answer accepted, then `run verify`, `compile` and `done` ran and the stream stopped at the export confirmation, with 10 engine calls, one agent started in the background, no refused call, nine turns and about two US cents. That run was headless, so the question dialog, the terminal UI and a user's own answer were not exercised in a real session. In a terminal, drafting needs an API key as before. Nothing is tagged for release before Phase 2 is finished;
- since T06 the plugin's guard hook runs before Claude's Write, Edit, NotebookEdit and Read tools in every project where the plugin is enabled. It refuses a change to a file under `.paper/`, so Claude can no longer hand-edit a draft there, and if `node` is missing Claude Code blocks those tools. It lets the worker write its answer only in a work folder that holds a regular file named `BRIEF.md`; it does not check that the engine wrote it, and `submit` refuses an answer to any brief but the one the engine recorded. The worker agent ships, and since T10 the skill starts it for an `agent` action;
- the guard and the engine do not agree on which folder is the paper's in three unusual layouts: a paper kept beneath another folder named `.paper`, beneath a folder such as `.Paper`, or in a folder whose name holds a backslash. The guard's rule is the safer one and stays: there the guard would refuse the worker its brief and its output, so inside Claude Code `next --json` gives a stop of its own for a model's work (the clarifier's, research's two steps, the outline, a plan or a draft) and for a new paper's questions in such a paper, whose ways on are to move the paper or do the step in a terminal, and issues no action. In a terminal nothing changes;
- a second review left 146 findings in `docs/audit/2026-12-10/`. Plan tasks H13 and H14 fixed the 19 integrity-critical ones. The other 127 were checked again on 2026-12-14 on `eb5ccbd`: 107 reproduce, 19 wait on the owner's decision about how far the citation and quotation readers go, and 1 is not a bug. Without duplicates that is 88 defects to fix (4 critical, 36 important, 48 minor) and 6 for the owner. Their fixes are planned as 46 tasks in 17 waves in `docs/plans/2026-12-14-second-review-fixes.md`, six questions for the owner among them. Sixteen of them are built and merged: R-router-2 (which folder is the paper: a paper at the home folder or another user's is not the paper of the folders below it, and a first `new` that stopped early counts), R-verifier-2 (a quotation is checked against the work its sentence credits, and against neither when the sentence may have changed subject), R-sources-1 (a `.bib` that gives one key to two works is refused, a book's chapters keep their own identities, and a DOI an arXiv submitter typed joins records only when they agree), R-grammar-1 (quotation marks typed as character references are read, and a quotation in the suffix of a citation inside a quotation is checked), R-drafting-5 (the wave numbers sections carry build the waves, and `--max-parallel` takes a whole number from 1 to 99), R-drafting-4 (an assignment file that links out of the project or is not text is refused), R-router-1 (a pipe, socket or device in `.paper/` is refused instead of waited on), R-drafting-3 (a planned or half-drafted section that already has a draft is verified, and drafted again only when asked: `write --force` or `next --json --redo`; a first draft whose saving was cut short is not one, and the terminal's `write` takes its answer), R-verifier-1 (a minus sign set against a number that starts with a digit is one whatever dash prints it, and a word a PDF splits after an fi, fl, ffi or ffl ligature is read whole), R-sources-3 (a registry's subtitle is part of the title stored, character references in Crossref's titles, journal names and publisher are decoded, an arXiv entry's affiliation lines are not kept as authors, and a null abstract no longer drops a candidate) and R-verifier-3 (a title Crossref hands over with its sub- and superscripts set on lines of their own by XML indentation, which used to read `C 4 F 7 N`, matches the entry that types `C4F7N`; a two-part `CO 2` typed plainly matches `CO2`; a changed number or a dropped subscript is still a mismatch), R-router-3 (the command line means what was typed: a word a command does not take is refused by name instead of ignored, a flag typed with a dash that only looks like a hyphen is refused where it would be a word, `--version` beside a command or flag is read as typed, `plan`, `verify` or `write` typed with an option that goes with a section's number (`--slug`, and `plan`'s `--revise`, `--force` and `--research`) and no number is refused with exit 2, naming the number, instead of running with the option dropped; a pipe at a paper's root `STATE.json` is no longer waited on, and is read as no state; and a file where `.paper/work` belongs, a folder at a section's `DRAFT.md`, and, before a new paper's questions are handed out, a file at `.paper/work` or a pipe, or a link out of `.paper/`, at `.paper/INTAKE.pending.json` or `.paper/.gitignore` are refused with exit 2 and one line), R-drafting-1 (a DOI typed as a link is blocked on every host: `https://www.doi.org/...`, `doi.org/...` with no scheme, a DOI in a publisher's own address, with a doubled slash or the slash after the registrant typed as `%2F`; backticks clear a name that only looks like one), R-sources-4 (research asks the registry that holds each DOI for its record and stores that record's title, authors and journal in place of the search's spelling, but only where the first author and the year agree with the search's; a DOI no registry holds is not printed, and a work with no other identifier verify can look up is left out with a warning that names the DOI), R-verifier-6 (an entry whose record lists no authors is compared with OpenAlex's people, and says so when none are listed; an entry that names only "others" has no author score; a first author who is a collaboration is waived only against a record of groups alone; `ı` and `ȷ` are folded for names) and R-sources-8 (a quotation from a PDF whose words run together is matched letter for letter and the verdict says so, while a negation, an ellipsis or a bracket that the run-together text hides is refused); the rest are not yet merged. That folder's README has the table, and `reverify-2026-12-14.json` the evidence;
- eight choices are waiting for the owner:
  - how far the reader of citations typed as text should go;
  - whether `done` needs Pandoc for every format;
  - how long a typed `--yolo` lasts, and the nightly run's sign-in token (questions 5 and 6 of the Phase 2 plan);
  - what an editor's integrated terminal sets in the environment, and how the skill's reads of its own reference files are approved (questions 7 and 8, added by T01);
  - whether the hook may also approve the main session's write of the intake answers file (question 9, added by T06). The guard gives that write no decision until the owner answers, so Claude Code's own permissions decide it: a question in default mode and a refusal in plain `-p` are expected, and neither was observed. Since T15 the skill has Claude write that file (the user's own answers to a new paper's questions), so the question can come up for every new paper;
  - whether a request whose `EGRESS.log` line cannot be written should be refused, as T04 built it, or sent with a warning.

## The one mental model that drives everything

**A paper is a project. A section is a phase. The outline is the roadmap. Compile is milestone completion.** GSD's primitives map 1:1 onto academic writing.

Every section gets its own `.paper/sections/<N>/` folder with its own PLAN.md, DRAFT.md, VERIFICATION.md. State isolation is enforced by directory structure, not careful prompting. Re-doing section 3 never touches sections 1, 2, 4, 5. The verifier runs bounded per-section.

**This is the load-bearing design choice.** If a question or change request would weaken it, push back before agreeing.

## Things that are non-negotiable (per PRD §14, §19)

- **Section-as-phase.** See above.
- **Two-tier architecture.** Both the Claude Code plugin AND the portable Node CLI must work from one source of truth. *Mechanism (owner decision 2026-11-25):* the engine's step graph (`pensmith next --json` action stream) plus shared prompt templates. The plugin skill and its subagents consume the actions with the user's own Claude session doing the generation (no API key). The Tier-2 runner consumes the same actions through a provider. `<capability_check>` lives in the plugin's SKILL.md, and tier parity is tested as action-trace equivalence. The old `workflows/*.md` bodies are replaced by `skills/pensmith/reference/*.md` in Phase 2.
- **Single-command UX.** `/pensmith` is the only command in the README quick start. Everything else is a power-user fallback.
- **Verifier blocks compile and export.** No FABRICATED, MIS-CITED, or quote-NOT_FOUND citation ever escapes a section. Author/title fuzzy match is part of Pass 1 (DOI integrity is necessary but not sufficient).
- **No exported-document trace.** Zero metadata stamp, zero footer, zero pensmith fingerprint in exported docs. The README disclaimer (PRD §3) is the only disclosure mechanism.
- **Honest framing on detection.** GPTZero score is shown as transparency, never as "we make it undetectable." The humanizer "improves prose," it does not "evade detection."
- **Approval gates default-on.** Outline approval and export confirmation only skip with `--yolo`, and only when the user typed it. `--yolo` never waives an integrity verdict.
- **Live sources, honest verdicts.** Production always talks to the real registries. Test cassettes are reachable only from the test runner (`PENSMITH_TEST_CASSETTES=1`). A registry that can't be reached gives `UNRESOLVED`, never `OK` and never `FABRICATED`.

## Owner decisions (2026-11-25)

- **Path:** hybrid rebuild in 7 phases (`docs/audit/2026-11-24/REPORT.md` §3). Keep the deterministic core; replace the integration layer.
- **No MCP server in v0.x.** Claude reaches the engine through the bundled `pensmith` CLI. The decision had it as a bare command from the plugin's `bin/` folder. It is run by path since 2026-12-10 because claude.ai refuses a plugin with a `bin/` folder. The owner confirmed running it by path on 2026-12-11 (see below).
- **Claim support:** auto-repair up to 2 rounds, then a per-claim acknowledgement bound to the claim's text hash blocks export. Compile is still allowed, and `--yolo` can't waive it. Hard blocks are unchanged: FABRICATED, MIS-CITED, quote NOT_FOUND, plus RETRACTED (acknowledgeable) and UNRESOLVED.
- **Defaults the owner may revise:**
  - GPTZero runs only with a configured key, after one-time consent that defaults to no.
  - Plagiarism: a local source-overlap check first, DuckDuckGo best-effort, and a blocked check reads "incomplete", never "clean".
  - Direct quotes only from sources with accessible text.
  - Approvals are captured from real user answers.
  - Humanize runs after compile on protected text, followed by a re-verify.
  - Tier 2: the Anthropic SDK plus an OpenAI-compatible adapter (Ollama).
  - Distribution: own marketplace, then npm, then the Anthropic directory.
  - `.planning/` is archived in Phase 7.

## Owner decisions (2026-12-11, Phase 2)

- **Scope:** build the whole Phase 2 plan, part 2a and then part 2b.
- **Claim support inside Claude Code waits for Phase 3.** Pensmith makes no model call there, so the two advisory judges (claim support, orphan labels) do not run in Tier 1 during Phase 2. `status` and the README say "not judged". The hard blocks are unchanged.
- **What the plugin's hook may allow without a prompt:** the worker agent's write of its one answer file inside `.paper/work/`, and the loop's own engine commands (`next --json`, `submit`, `gate answer`, `status`, and the step the engine just issued). Nothing else is pre-approved.
- **The skill runs the CLI by path.** No PATH shim and no plugin `bin/` folder.

## Things that are deliberate user-facing choices (don't second-guess)

- No metadata in exports (user explicitly chose zero trace, against my recommendation — we honor it)
- Style-match to past writing IS shipped (opt-in, with honest dual-use disclosure in README)
- Free-only plagiarism check (distinctive phrases via DuckDuckGo); paid services were rejected
- `--yolo` flag exists but defaults off
- The user's installed `humanizer` skill (at `~/.claude/skills/humanizer/`) is the humanize backend; pensmith wraps it

## Build approach

v0.1.0 and v0.2.0 were built with GSD; `.planning/` is that history and is frozen. **Since 2026-11-25 the owner has chosen direct commits from the phase plans in `docs/plans/`, not GSD.** Practices:
- test first: every fix starts with a failing regression test that drives real behaviour, not structure or hash pins;
- one implementer per task, followed by a task review and a bounded fix loop;
- verification before completion: `npm run check` and `claude plugin validate --strict` are run and read before anything is called done.

When asked development questions:
1. Conceptual ("why did we decide X?") → answer from the PRD and the owner decisions above.
2. "Is this drifting from the design?" → check against the non-negotiables and owner decisions above.

## Repo layout (v0.3)

- `bin/` is the engine and CLI (TypeScript). `bin/lib/paths.ts` is the only place that resolves the package root (`packageRoot()`) and home directories. `bin/lib/http.ts` is the only egress, and `bin/lib/network-mode.ts` decides live, offline or cassette.
- `plugin/` is the only installed payload. Git tracks only its hand-written files: the manifest, `skills/pensmith/SKILL.md`, `agents/worker.md`, `hooks/hooks.json`, the `scripts/` shims and README. It has no `bin/` folder, and a release refuses to publish one. The manifest lists the hosts the code names in a request under `network.hosts`. `npm run bundle` writes `plugin/dist/` (minified esbuild bundles of the CLI and the SessionStart hook, and a readable bundle of the guard hook) and copies `templates/`, `references/` and `LICENSE` in. All of that is gitignored. `npm run check` and CI build it before the tests.
- There is no MCP server. Claude reaches the engine through the bundled `pensmith` CLI, which the skill runs by path: `node "${CLAUDE_PLUGIN_ROOT}/dist/pensmith.mjs" <verb>`. Claude Code puts the install path in for the variable in the skill's text and in its `allowed-tools` rule, and does not set the variable for the commands Claude runs. The rule approves that one command while the skill is active: in a live session (Claude Code 2.1.341) the approval ended with the turn that invoked the skill, and the same command asked for permission again after the user's next message. Nothing is put on PATH, and the `scripts/` shims are for a terminal only.
- The root `.claude-plugin/marketplace.json` installs `{"source":"github","repo":"ZeusCraft10/pensmith","ref":"release"}`. A `v*` tag runs `.github/workflows/release.yml`, which checks that tag, package.json and plugin.json versions are equal and that the tag's commit is on `main`, runs `npm run check`, the Export workflow's tests with Pandoc and TeX required (`scripts/export-lane.mjs`) and the plugin smoke, and then `scripts/release.mjs publish` commits the built `plugin/` as `release <tag>` on the `release` branch (fast-forward only). Until the first tag is pushed, install from a checkout: `npm ci && npm run bundle && claude --plugin-dir plugin`.
- `npm run smoke:plugin` runs `claude plugin validate --strict` on `plugin/` and the marketplace, installs the exact release tree from a throwaway local marketplace (1 skill, 1 agent, hooks on SessionStart and PreToolUse and on no other event, 0 MCP servers, nothing in `bin/`), checks that the installed guard denies a write under `.paper/`, and runs `--version` with the installed skill's command, through the installed `scripts/pensmith`, through a symlink and through `npm link`.

## Reference repos to clone if needed

```bash
git clone --depth 1 https://github.com/gsd-build/get-shit-done /tmp/refs/gsd-original
git clone --depth 1 https://github.com/jnuyens/gsd-plugin     /tmp/refs/gsd-plugin
```

Already studied: their plugin manifest, skill format, agent format, MCP server pattern, hooks (SessionStart/PreCompact/PostToolUse), workflow body delegation pattern, and HANDOFF.json schema. Pensmith adapts these patterns; doesn't copy code.

## PRD §17 open questions — status

- Resolved:
  - MCP: none in v0.x.
  - Dependency syntax: a `depends_on` list.
  - Waves: Kahn layering (`bin/lib/scheduler.ts`).
  - Citation styles: CSL + citeproc.
  - Library index: a JSON pointer index with lazy status.
  - Style-match: deterministic stylometrics.
  - Renumbering: stable folder names.
- Still open, decided per phase:
  - verifier and drafter prompt wording, tuned against an eval set in Phase 3;
  - PDF extraction (pdf.js in a worker is the Phase 3 plan).

## Style for answering during development

- Be direct. The user appreciates "no, that conflicts with X" over diplomatic hedging.
- Cite the PRD section when you reference a decision: "per §7.6, the section drafter only sees its mapped sources."
- If a question reveals a real ambiguity in the PRD, say so and propose an edit rather than papering over it.
- Don't drift the architecture in conversation — if a request would, surface that explicitly and ask.

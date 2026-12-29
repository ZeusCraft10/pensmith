# Pensmith — Claude project memory

This file orients any Claude session opened against this folder. Read it first before answering questions about pensmith.

## What this is

Pensmith is a Claude Code plugin (Tier 1) + portable Node CLI (Tier 2) that helps with academic paper writing. Structured workflow: intake → research → outline → for each section { plan → write → verify } → compile → done. Modeled architecturally on the [Get Shit Done](https://github.com/gsd-build/get-shit-done) plugin and the [gsd-plugin](https://github.com/jnuyens/gsd-plugin) repackaging.

The full spec lives in `PRD.md` — that's the source of truth. When asked anything specific, check the PRD first. Where the owner decisions below change the PRD, the decisions win until the PRD is edited to match. The audit behind them is `docs/audit/2026-11-24/REPORT.md`, and the PRD edits it implies are in §5 of that report.

**Current status (2026-12-29):** version 0.3.0-alpha.1, an alpha, on `akhil/intelligent-franklin-vvn8rx`. A full audit on 2026-11-25 found the v0.2.0 build not shippable, and a hybrid rebuild in seven phases is under way (`docs/plans/`, `docs/audit/2026-11-24/REPORT.md` §3).

- **Built:** Phase 1 (an installable, honest core), Phase 2 (Tier 1 with no key, parts 2a and 2b) and the 46 tasks that fix the second review's findings (`docs/audit/2026-12-10/`). [`docs/plans/task-log.md`](docs/plans/task-log.md) says what each task changed and its limits; a plan's "As built" lists hold the rulings. Read them before you change a part they cover, and add an entry when a task lands.
- **Not built:** Phase 3 (claim support inside Claude Code, prompts tuned against an eval set, drafting from more than abstracts, a density of citations that fits the paper), Phase 4 (the humanizer and the rest of the done pipeline), Phase 5 (hardening), Phase 6 (Zotero and other breadth), Phase 7 (publishing v1.0).
- **Nothing is tagged or released.** Ask the owner before the first `v*` tag. GitHub's CI has not run since October 2026, so what is verified was verified locally, from clean checkouts.
- **Tried in real Claude Code sessions** on Linux only, versions 2.1.341 and 2.1.358, mostly with a small model (`node scripts/tier1-e2e.mjs --case <name>`; it refuses to start when a provider key is set). Windows and macOS were not tried.
- **Waiting for the owner:** the line that an editor's integrated terminal prints (question 7 of the Phase 2 plan; until then both variables refuse a model call), and the `CLAUDE_CODE_OAUTH_TOKEN` secret for the nightly.

## How it works now

[`docs/guide/`](docs/guide/how-it-works.md) is the full account. What a change most easily breaks:

- **One stream of steps.** `pensmith next --json` prints the paper's next step as one action (`run`, `agent`, `converse`, `gate`, `ack` or `stop`) and records it in `ACTIONS.log`. SKILL.md follows it inside Claude Code; a bare `pensmith` follows the same stream in a terminal. A model's text enters only through `submit`, which checks it, and refuses it at most twice.
- **No model call inside Claude Code.** The engine refuses one there, with or without a key. The user's own session writes, through the plugin's worker agent, up to five sections of a wave side by side. In a terminal pensmith calls a provider with the user's key, up to the cost cap.
- **Approvals are the user's.** A hook on the question dialog keeps the option the user picks, and `gate answer <ref>` takes only that. A typed `--yolo` is kept the same way and is the only thing that skips a gate. Typed words, a dismissed dialog and a relayed answer do not confirm an export, consent to GPTZero or keep a retracted source. In a terminal an `OUTLINE.md` table the user wrote is taken as approved.
- **What a hook does not stop:** a shell command the user allowed can write the record of an answer, or `ACTIONS.log`. The hooks guard against ordinary mistakes, not against a session that sets out to forge.
- **A paper's folder.** `.paper/` changes only through the engine, and the guard refuses Claude's file tools there. A paper kept beneath a folder named `.paper` or `.Paper`, or in one with a backslash in its name, gets a `stop` inside Claude Code, because the guard's rule is the safer one.
- **A registry that does not answer** gives `UNRESOLVED`, never `OK` and never `FABRICATED`. Requests are paced by each registry's published limits (`bin/lib/pacing.ts`).

## The one mental model that drives everything

**A paper is a project. A section is a phase. The outline is the roadmap. Compile is milestone completion.** GSD's primitives map 1:1 onto academic writing.

Every section gets its own `.paper/sections/<N>/` folder with its own PLAN.md, DRAFT.md, VERIFICATION.md. State isolation is enforced by directory structure, not careful prompting. Re-doing section 3 never touches sections 1, 2, 4, 5. The verifier runs bounded per-section.

**This is the load-bearing design choice.** If a question or change request would weaken it, push back before agreeing.

## Things that are non-negotiable (per PRD §14, §19)

- **Section-as-phase.** See above.
- **Two-tier architecture.** Both the Claude Code plugin AND the portable Node CLI must work from one source of truth. *Mechanism (owner decision 2026-11-25):* the engine's step graph (`pensmith next --json` action stream) plus shared prompt templates. The plugin skill and its subagents consume the actions with the user's own Claude session doing the generation (no API key). The Tier-2 runner consumes the same actions through a provider. `<capability_check>` lives in the plugin's SKILL.md, and tier parity is tested as action-trace equivalence. The old `workflows/*.md` bodies are gone: SKILL.md is the action loop, and the detail is in `plugin/skills/pensmith/reference/*.md`, which Claude reads when it needs it.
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
- **What the plugin's hook may allow without a prompt:** the worker agent's write of its one answer file inside `.paper/work/`, and the loop's own engine commands (`next --json`, `submit`, `gate answer`, `status`, and the step the engine just issued). Two more were added on 2026-12-28 (below). Nothing else is pre-approved.
- **The skill runs the CLI by path.** No PATH shim and no plugin `bin/` folder.

## Owner decisions (2026-12-28, the open questions)

The owner's words were "go with your recommendations and start Phase 2b". The tasks named here build each answer.

- **A typed `--yolo`** lasts until the user types `/pensmith` without it, or the session starts again (startup, resume or clear). It survives a compaction (question 5, P2-T13). A branched session is a new one and does not inherit it (P2-M2).
- **The nightly's sign-in** is a `CLAUDE_CODE_OAUTH_TOKEN` repository secret that the owner adds when ready. The workflow file and the script are built either way, and until the secret exists the script is run by hand before a release (question 6, P2-T22).
- **Two more things the plugin's hook may allow without a prompt,** beside the two of 2026-12-11: the main session's Read of a file whose real path is in the plugin's own `skills/pensmith/reference/` folder (question 8, P2-T21), and the main session's write of the intake answers file in a work folder, which another agent's write does not get (question 9, P2-T06b). Nothing else is pre-approved.
- **Citations typed as text** (fix-plan Q1, Q2, Q4): every bracket group is scanned for author and year, with MLA author-page forms and a literal `\cite`; numeric markers with a locator, a lead or a list block under every style, and superscripts and `(n)` under numeric styles only; typed notes and lists under more kinds of heading are read with the shapes the reader has.
- **Quotations** (fix-plan Q3, Q5, Q6): one credited through a footnote, a dash line or a comma introduction is checked against that work, and blocks when a citation stands beside it that the reader cannot attribute; more quotation-mark styles are read, with Pandoc's reading behind them; an ellipsis or a bracket may not remove or stand in for a fixed list of words that reverse a claim.
- **Unchanged, because no recommendation was made:** `done` does not need Pandoc for a Markdown or a LaTeX export, and a request whose `EGRESS.log` line cannot be written is refused, as built.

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

- `bin/` is the engine and CLI (TypeScript). `bin/lib/paths.ts` is the only place that resolves the package root (`packageRoot()`) and home directories; the guard hook alone takes its own plugin's folder from where it runs, so that it approves a Read only in the copy that is running. `bin/lib/http.ts` is the only egress, and `bin/lib/network-mode.ts` decides live, offline or cassette.
- `plugin/` is the only installed payload. Git tracks only its hand-written files: the manifest, `skills/pensmith/SKILL.md` and its five `reference/*.md` files, `agents/worker.md`, `hooks/hooks.json`, the `scripts/` shims and README. It has no `bin/` folder, and a release refuses to publish one. The manifest lists the hosts the code names in a request under `network.hosts`. `npm run bundle` writes `plugin/dist/` (minified esbuild bundles of the CLI and the SessionStart hook, and readable bundles of the guard hook and of the hook on the question dialog) and copies `templates/`, `references/` and `LICENSE` in. All of that is gitignored. `npm run check` and CI build it before the tests.
- There is no MCP server. Claude reaches the engine through the bundled `pensmith` CLI, which the skill runs by path: `node "${CLAUDE_PLUGIN_ROOT}/dist/pensmith.mjs" <verb>`. Claude Code puts the install path in for the variable in the skill's text and in its `allowed-tools` rules, and does not set the variable for the commands Claude runs. The skill's `allowed-tools` is a list of seven rules, one for each of the loop's own commands (`next --json`, `status`, `--version`, `submit`, `verify`, `compile`, `done`), and no wider one: any other pensmith command asks the user first, unless the guard hook approves it (`gate answer <ref>` with no option, or the step the engine just issued, since T19). The rules approve those commands while the skill is active: in a live session (Claude Code 2.1.341) the approval ended with the turn that invoked the skill, and the same command asked for permission again after the user's next message. Nothing is put on PATH, and the `scripts/` shims are for a terminal only.
- The root `.claude-plugin/marketplace.json` installs `{"source":"github","repo":"ZeusCraft10/pensmith","ref":"release"}`. A `v*` tag runs `.github/workflows/release.yml`, which checks that tag, package.json and plugin.json versions are equal and that the tag's commit is on `main`, runs `npm run check`, the Export workflow's tests with Pandoc and TeX required (`scripts/export-lane.mjs`) and the plugin smoke, and then `scripts/release.mjs publish` commits the built `plugin/` as `release <tag>` on the `release` branch (fast-forward only). Until the first tag is pushed, install from a checkout: `npm ci && npm run bundle && claude --plugin-dir plugin`.
- `npm run smoke:plugin` runs `claude plugin validate --strict` on `plugin/` and the marketplace, installs the exact release tree from a throwaway local marketplace (1 skill, 1 agent, hooks on SessionStart, PreToolUse, PostToolUse and UserPromptExpansion and on no other event, 0 MCP servers, nothing in `bin/`), checks that the installed guard denies a write under `.paper/` and approves the read of a reference file, and runs `--version` with the installed skill's command, through the installed `scripts/pensmith`, through the installed `scripts/pensmith` by a relative path from the installed tree with `CDPATH` naming another tree (a decoy whose `dist/pensmith.mjs` prints "decoy"; POSIX only; the smoke fails if the shim lands there), through a symlink and through `npm link`.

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

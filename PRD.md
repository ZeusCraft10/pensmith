# `pensmith` — Product Requirements Document

**Intended use:** the specification of the product. The work is planned phase by phase in `docs/plans/` (§19).

**Project type:** greenfield Claude Code plugin + portable Node CLI.
**Inspiration:** [Get Shit Done](https://github.com/gsd-build/get-shit-done) and [gsd-plugin](https://github.com/jnuyens/gsd-plugin) — the same architectural patterns (skills, agents, hooks), academic-paper domain instead of code. There is no MCP server in v0.x.
**License:** AGPL-3.0-or-later.
**Name:** `pensmith`.

---

## 1. What we're building

A structured research-and-drafting assistant for academic papers. Given an assignment prompt, it runs an opinionated workflow:

```
intake → research → outline → for each section { plan → write → verify } → compile → done (humanize + honesty + export)
```

It ships in two tiers from one source of truth, the engine:
- **Tier 1 — Claude Code plugin.** The user types `/pensmith`. The plugin has one skill, a worker agent and hooks. The user's own Claude session and the worker write every outline, plan and draft, so no API key is needed; the engine makes no model call there. Best UX.
- **Tier 2 — portable Node CLI.** `pensmith` runs the same steps and calls a model itself, with the user's key: the Anthropic SDK, or an OpenAI-compatible adapter (OpenAI, Ollama, vLLM, llama.cpp). No subagents.

The engine is the CLI the plugin bundles. It is deterministic: it decides the next step, checks every answer a model gives and writes every file under `.paper/`. The shared source of truth is its step graph (the action stream of `pensmith next --json`), the prompt templates (`templates/prompts/`) and, for Tier 1, `SKILL.md` and its reference files. There are no `workflows/*.md` bodies. `<capability_check>` lives in `SKILL.md`.

---

## 2. Why now / who is this for

For students, grad students, and researchers who already use LLMs to help with academic writing and want a structured workflow that (a) only pulls from real, citable academic sources, (b) verifies every citation against the live source, and (c) doesn't pollute their writing with obvious AI tells. Existing options: ad-hoc ChatGPT/Claude prompting (no verification, frequent fabricated citations), or paid tools like Elicit and SciSpace (closed source, narrow workflows). Open-source gap is real.

---

## 3. Disclaimer (load-bearing — appears in README and intake step)

> `pensmith` is a structured research-and-drafting assistant for academic writing. It helps you turn an assignment prompt into a sourced outline or, optionally, a full draft, using only verifiable peer-reviewed and configurable academic sources. It includes a citation verifier that re-fetches every cited DOI and flags unsupported claims for human review, and a humanizer pass that improves readability.
>
> This tool is for your own writing, research, and learning. It is not a guarantee against AI detectors and it is not a substitute for doing the reading. Submitting fully tool-generated work as your own is, in many institutions, a violation of academic integrity policy. You are responsible for the work you submit.

(No metadata stamp or visible disclosure is added to exported documents — see §7.9.)

---


## 4. The core mental model — paper as project, section as phase

The single most important architectural insight: **a paper is a project, a section is a phase, the outline is the roadmap, and compile is milestone completion.** GSD's structured-workflow primitives map directly onto academic writing if you let them.

| GSD primitive | Pensmith primitive |
|---|---|
| Project | Paper |
| Roadmap | Outline |
| Phase | Section |
| Plan-phase | Plan-section (which claims, which sources, what argument structure) |
| Execute-phase | Write-section (drafts the section using only its mapped sources) |
| Verify-work | Verify-section (DOI integrity + claim support + quote check + orphan-claim audit, *bounded to that section*) |
| Complete-milestone | Compile (assemble sections, smooth transitions, run cross-section checks) |
| Ship | Done (final whole-paper verify + humanize + honesty + export) |
| `.planning/` | `.paper/` |
| `.planning/<phase>/PLAN.md` | `.paper/sections/<N>/PLAN.md` |
| Wave-based parallel phase execution | Wave-based parallel section writing |
| HANDOFF.json | HANDOFF.json (section-granular) |

**Why this matters:** every section gets its own `.paper/sections/<N>/` folder with its own plan, draft, verification report. Section state is isolated by directory structure, not by careful prompting. You can completely re-do section 3 without disturbing 1, 2, 4, 5. The verifier runs bounded against one section at a time (~20–40 LLM calls) instead of the whole paper at once (~200 calls). Inline corrections become trivial: "re-do section 3" is a literal command, not a state-machine splice.

This is the **load-bearing design choice** for the entire project. Everything else flows from it.

---

## 5. Command UX — the single-command philosophy

The single most important UX rule: **a user should only have to remember one thing: `/pensmith`.**

GSD's command set is operationally well-named but cognitively heavy — it forces the user to internalize the workflow stages. Pensmith inverts this. The tool tracks state; the user just talks to it.

### 5.1 The primary command

```
/pensmith
```

Behavior depends on state (like `git status` knowing what to suggest). Section-aware:

| Situation | What happens |
|---|---|
| No active paper in this folder + no library entry | Starts new-paper intake |
| Intake done, no research | Runs research |
| Research done, no outline | Runs outline (approval gate) |
| Outline approved, sections incomplete | Plans → writes → verifies the next incomplete section (or the next wave of independent sections in Tier 1) |
| All sections verified, not compiled | Runs compile (smooths transitions, cross-section claim consistency) |
| Compiled, not exported | Runs done (verify pass + plagiarism + humanize + honesty + export) |
| After `/compact` or a resume | The session-start hook tells Claude where the paper stands and the command for the next step (§7.14) |

This is the only command anyone needs to learn. The plugin has one skill, `pensmith`; there is no command per verb.

In a terminal a bare `pensmith` (or `pensmith next`) takes step after step until it needs the user; a named verb takes that one step.

### 5.2 Optional verb shortcuts (for explicit control)

In a terminal each is `pensmith <verb>`. In Claude Code the user says what they want after `/pensmith` or in plain words.

```
pensmith new                start a new paper
pensmith next               do the next thing (same as bare /pensmith)
pensmith status             where am I, what's done, what's next, per-section status
pensmith research           re-run research or first time (a `--refresh` that re-pulls is not built)
pensmith outline            re-run outline; opens approval gate
pensmith plan <N>           plan section N (or --revise an existing plan)
pensmith write <N>          write section N
pensmith verify <N>         verify section N (bounded scope)
pensmith compile            assemble sections + smooth transitions
pensmith done               final whole-paper verify + humanize + honesty + export
pensmith resume             after /compact (mostly auto via hook anyway)
pensmith list               list papers in your library (across folders/classes)
pensmith open <name>        record a paper as the active one and say where it is
pensmith sketch             thinking-partner mode for finding a thesis
pensmith add <doi|pdf|url>  add a source manually
```

Most users only ever use the bare command. Section-targeted commands (`plan 3`, `write 3`, `verify 3`) exist for iteration and re-do, not initial run.

### 5.3 Folded actions

Several actions that the user might think of as standalone are **folded into the common commands** so the user never has to remember them:

- **`humanize`** is part of `done`. Default-on. Disable with `--raw`.
- **`verify-citations`** at the section level runs automatically after each `write <N>`. The whole-paper verify is part of `done`. User never needs to manually invoke either in the happy path.
- **Detection-aware honesty pass** runs as part of humanize.
- **Plagiarism check** runs as part of `done` (after verify, before humanize).

`pensmith verify` exists as a command of its own. Separate `pensmith humanize`, `pensmith score` and `pensmith plagiarism` commands are not built. No power-user path is in the README's quick start.

### 5.4 Natural-language skill triggering

The skill's description is written so users can talk normally. The names in the right column are the steps the one `pensmith` skill takes, not separate skills:

| You say... | Routes to |
|---|---|
| "I have an essay to write on X" | `pensmith-new` |
| "research my topic" / "find sources" | `pensmith-research` |
| "outline the paper" | `pensmith-outline` |
| "write the next section" / "continue" | `pensmith-next` (which does plan→write→verify of the next incomplete section) |
| "redo section 3" / "section 3 needs work" | `pensmith-plan` then `pensmith-write` for section 3 |
| "check the citations in section 3" | `pensmith-verify` scoped to 3 |
| "make it sound less AI" | `pensmith-humanize` |
| "compile" / "put it all together" | `pensmith-compile` |
| "export to Word" | `pensmith-export` |
| "where am I?" / "what's next?" | `pensmith-status` |
| "what papers do I have?" | `pensmith-list` |

The slash command is the *fallback* for explicit control, not the primary UX.

### 5.5 Scripting

There is no hidden set of slash commands. Automation and scripts use the CLI (`pensmith plan 3`, `pensmith next --json`). Like `git` plumbing vs. porcelain.

### 5.6 Inline conversational corrections

Section isolation makes most corrections trivial. The user can issue these in plain English at any point:

- "Make it 1500 words instead of 2500" → updates target, re-trims existing sections proportionally
- "Add a section about counterexamples" → inserts new section folder (e.g., `sections/3.5/`), runs plan→write→verify on it, integrates in next compile
- "Drop the section about X" → archives that section folder, re-runs adjacent sections' transition paragraphs
- "Re-do section 3" → `plan 3 --revise` → `write 3` → `verify 3`. No state-machine splice required — section directories are independent.
- "Use a different source for the claim about X in section 4" → swaps source mapping in `sections/4/PLAN.md`, re-writes only the affected paragraph

The state isolation by directory structure makes this work; the workflow doesn't need a special "splice" mode for most corrections.

---

## 6. Library mode — multi-paper management

Pensmith maintains a global library of all your papers across folders, with optional grouping by class.

- `~/.pensmith/library/index.json` (or platform equivalent — see §13) maps name → folder path → status → class
- `pensmith list` shows all papers, grouped by class, with status
- `pensmith list --class "PHIL 101"` filters by class (not built)
- `pensmith open <name>` records the paper as the active one and prints its folder; a command cannot change the shell's or the session's working folder, and no other command reads the record yet
- `pensmith new` prompts for class assignment at intake (optional; "Unfiled" if skipped)
- Class names are free-form strings (`PHIL 101`, `ENGL-250`, `Senior Thesis`, etc.)
- Per-paper folders still hold `.paper/` state; library is just an index over them

Status values: `intake`, `research`, `outline`, `sectioning` (with section count progress like `3/7`), `compile`, `done`, `archived`.

---

## 7. Functional requirements

Each subsection below describes a workflow stage. Most are invoked transparently by `/pensmith`; the verb shown is the explicit-shortcut form.

### 7.1 Intake (`pensmith new`)

- Accepts the assignment as a file (`--from`, or an `assignment.{txt,md,pdf}` found in the folder), pasted text or piped input, and keeps it word for word under `## Assignment` in `PROJECT.md`. Answers are recorded as structured fields in `INTAKE.json`.
- Asks six questions (topic, discipline, length, citation style, audience, counterargument): in Claude Code's conversation (Tier 1), or at the terminal. Goal, style samples, PII redaction and a starting thesis are options of `pensmith new`. The list below is what intake records or can be told:
  1. **Discipline preset** (see §8) — CS / Bio / History / Lit / Psych / Econ / Other / Custom. Pre-fills sensible defaults for the rest.
  2. **Mode** — `draft` (full paper through compile) or `outline-only` (stops after outline approval; produces sourced outline + annotated bibliography).
  3. **Goal** — `producing a draft` / `learning the topic` / `both` (see §7.13 educator mode).
  4. **Class** for library grouping (optional; defaults to "Unfiled").
  5. **Counterargument & rebuttal section?** — yes/no/auto-by-paper-type (§7.4).
  6. **Style-match to past writing?** — opt-in; if yes, prompt for path to writing samples (§7.17).
  7. **PII redaction?** — opt-in (`--pii-redact`), off by default. It is best effort: it redacts the kinds of personal detail it recognises in the assignment and the saved answers before they are stored or sent to a model by pensmith. In Claude Code a file the user attaches is already in the session, so pass pensmith a path to redact.
- Discipline preset's defaults can be overridden inline ("use MLA instead of APA" in plain English; pensmith parses).
- Writes `.paper/PROJECT.md` and `.paper/config.toml`.
- Prints the disclaimer.
- Routes to `pensmith research`.

### 7.2 Research (`pensmith research`)

- Reads PROJECT.md + config.toml.
- **Topic disambiguation gate**: spawns a tiny disambiguation subagent that scans the assignment for ambiguous terms (e.g., "transformer" could be ML or EE). If ambiguous, asks the user before searching. Saves wasted research passes.
- Generates 5–10 focused search queries from the assignment.
- The searches run in the engine. A model writes the search scopes and queries and screens what the search found (the worker agent in Tier 1, a provider call in Tier 2); there is no agent per query.
- **If user provided BYO PDFs** (§9): also ingests, parses, and merges them into the candidate pool, tagged `bring-your-own`.
- **If Zotero MCP is detected** (§11): also pulls relevant items from the user's Zotero library, tagged `zotero`.
- `pensmith-source-evaluator` scores candidates for relevance, recency, policy compliance; dedupes; tiers (peer-reviewed / preprint / book / gov-report / other).
- **Approval gates**: the user chooses the search scope, then which sources to keep.
- Writes `.paper/RESEARCH.md` (curated source list with abstracts + why-relevant notes) and `.paper/CITATIONS.bib` (BibTeX seed).
- Each citation gets a `last_verified` ISO timestamp (§7.12).

### 7.3 Outline (`pensmith outline`)

This is the equivalent of GSD's `roadmap` step — it produces the section structure that the rest of the workflow iterates over.

- Produces section structure with thesis, target word count per section, and a `sections/` plan: each section gets an entry naming it, declaring its purpose, listing its mapped sources from the source pool, and declaring its dependencies on other sections (e.g., "Discussion depends on Results").
- **If counterargument enabled** (§7.4): refuses to proceed unless the outline contains a counterargument + rebuttal section.
- **Approval gate** before any section gets written.
- Writes `.paper/OUTLINE.md` AND creates `.paper/sections/<N>/` folders, each pre-populated with a stub `PLAN.md` containing that section's outline entry. Section folders are numbered (`01-introduction/`, `02-background/`, etc.) so they sort cleanly.

### 7.4 Counterargument enforcement

- For papers tagged `argumentative` or `persuasive` in the discipline preset (or auto-detected from the assignment prompt), the outline approval gate refuses unless the outline contains a counterargument + rebuttal section.
- User can disable per-paper at intake or via `--no-counter` on the outline command.
- Skipped for non-argumentative paper types (lab reports, summaries, primers).

### 7.5 Plan section (`pensmith plan <N>` — equivalent to `/gsd:plan-phase`)

- Reads the section's stub PLAN.md from outline.
- For each claim the section will make: identifies which sources support it, what evidence is required, what counterexamples should be addressed.
- Optional `--revise` flag: re-plans an existing section based on new feedback (e.g., from a verification gap).
- Optional `--research <query>` flag: triggers a section-scoped research pass for additional sources if the outline allocation is insufficient.
- Writes `.paper/sections/<N>/PLAN.md` (claim-source mapping, paragraph-level structure, target word count, voice hints).

### 7.6 Write section (`pensmith write <N>` — equivalent to `/gsd:execute-phase`)

- Reads `sections/<N>/PLAN.md`.
- The write subagent's prompt receives ONLY the sources mapped to this section (source-isolation enforced by directory structure, not just prompt convention).
- Drafts the section.
- Writes `.paper/sections/<N>/DRAFT.md`.
- **Style-match (§7.18)** is applied per-section if enabled.
- After writing, automatically chains to verify (§7.7). A `--no-verify` flag that skips this is not built.

### 7.7 Verify section (`pensmith verify <N>` — equivalent to `/gsd:verify-work`)

Bounded to a single section. Four passes, all scoped to this section's draft:

**Citation grammar.** Drafts cite only through Pandoc citation keys (`[@key]`, `@key`). A citation typed any other way (a DOI, arXiv ID or PMID written out, a numeric marker, an author and a year, a typed reference list, a LaTeX `\cite`) is `RAW_CITATION`, and a broken bracket is `UNPARSEABLE`. Both block. Decided for citations typed as text: every bracket group is read for an author and a year, with MLA author-page forms; numeric markers with a locator, a lead or a list block under every style, and superscripts and `(n)` under numeric styles only; typed notes and lists are read under the headings they appear under.

**Pass 1 — identifier integrity (deterministic):**
- Every cited work is looked up by its identifier where it is registered: a DOI at Crossref, then DataCite, then doi.org; an arXiv ID at arXiv; a PMID at NCBI E-utilities; an ISBN at Open Library.
- DOI normalization (`bin/lib/doi.ts` — strips prefixes, normalizes case) before lookup.
- `FABRICATED` (hard fail; blocks compile) only when the registry definitely has no such record.
- A registry that cannot be reached gives `UNRESOLVED`, which blocks until a later run gets an answer. It is never `OK` and never `FABRICATED`.
- Title, authors and year (within one) are compared with the registry's record; a mismatch is `MIS-CITED`. *Author/title verification is part of Pass 1, not optional.*
- A retracted work is `RETRACTED` (§7.12).

**Pass 2 — Claim support (LLM-judged):**
- For each in-text citation in this section, find the supported sentence(s).
- Pull cited paper's abstract; if open-access via Unpaywall, also pull the relevant section.
- Spawn `pensmith-claim-verifier` per citation, in waves of 5.
- Verdict ∈ {SUPPORTED, PARTIAL, UNSUPPORTED, UNCLEAR}, with rationale + quoted evidence.
- Prompt calibrated to err toward UNCLEAR rather than false-confident SUPPORTED.
- Evidence must appear in the cited source's text; code may only downgrade a verdict.
- An unsupported claim is repaired automatically, up to two rounds; after that the user acknowledges it claim by claim, bound to a hash of the claim's text. Until then it blocks export; compile is still allowed, and `--yolo` cannot waive it.
- In Tier 1 this pass does not run until the claim-support work is built: the report says "not judged".

**Pass 3 — Quotation verification (deterministic):**
- Every direct quote is looked for in the cited source's accessible full text. Direct quotes come only from sources with accessible text; a quote whose source has none cannot be checked, is reported as unverified and is named in the export confirmation.
- `NOT_FOUND` blocks compile.
- An ellipsis or a bracketed insertion may not remove or stand in for a fixed list of words that reverse a claim.
- A quote credited through a footnote, a dash line or a comma introduction is checked against that work, and blocks when a citation stands beside it that cannot be attributed. A quote that cites nothing is reported as unattributed.

**Pass 4 — Per-paragraph claim audit:**
- For each paragraph, list claims it makes and which sources support each.
- Flag orphan claims (asserted but uncited).

Output `.paper/sections/<N>/VERIFICATION.md` with summary table. A section is `verified` only when Passes 1 and 3 have no blocking verdict: `FABRICATED`, `MIS-CITED`, `RETRACTED` not acknowledged, `UNRESOLVED`, `RAW_CITATION`, `UNPARSEABLE` and quote `NOT_FOUND`.

### 7.8 Compile (`pensmith compile` — equivalent to `/gsd:complete-milestone`)

This is the equivalent of GSD's milestone completion. It assembles the verified sections into a coherent paper.

- Refuses if any section has a blocking verdict (§7.7).
- Concatenates sections in outline order.
- **Cross-section smoothing pass**: reads the assembled draft and edits *only* the last paragraph of each section + first paragraph of the next, integrating transitions. Does not touch citations or claims.
- **Cross-section claim consistency check**: flags contradictions between sections (e.g., section 2 claims X, section 4 claims not-X).
- **Citation density check**: per-discipline density target (§8); flags out-of-range paragraphs.
- Writes `.paper/DRAFT.md` (the compiled paper) and `.paper/COMPILE-REPORT.md` (transitions changed, contradictions flagged, density stats).

### 7.9 Done (`pensmith done` or `pensmith export`)

The umbrella for finishing. Equivalent to GSD's `/gsd:ship`.

- Refuses to run if any section's verification is unclean.
- Runs **whole-paper verify pass** (Pass 4 — per-paragraph audit across the compiled draft, catches issues that emerged at section boundaries).
- Runs **plagiarism check** (§7.16).
- Runs **humanizer** (§7.10), which itself runs the **detection-aware honesty score** (§7.11).
- Confirms with user if any UNSUPPORTED, orphan claims, or plagiarism hits.
- Exports to `.docx` / `.pdf` / `.tex` / `.md` (via pandoc if present, else markdown for docx).
- **No metadata stamp. No visible footer. No trace of pensmith in the exported document.** This is a deliberate user-facing design choice. The README disclaimer (§3) is the project's only integrity-disclosure mechanism.
- Bundles `.paper/CITATIONS.bib` formatted in the configured citation style.
- Flags: `--raw` skips humanize. There is no flag that skips verification on the way to an export.

### 7.10 Humanize (folded into `done`)

- Invokes the user's installed `humanizer` skill on `.paper/DRAFT.md`, with citations, quotes and other fixed text protected, and verifies the result again. (Built in a later phase; until then `done` exports the compiled draft as it is.)
- If `humanizer` skill not present, prints a clear note and skips with no error.
- Output `.paper/FINAL.md`.
- Calls the honesty score (§7.11) before and after; reports both numbers.

### 7.11 Detection-aware honesty (folded into humanize)

- Runs the draft through GPTZero's free endpoint (or another configured detector) and shows the actual AI-detection score:

```
Pensmith honesty check (before humanize): reads as 73% AI-generated (GPTZero).
Pensmith honesty check (after humanize):  reads as 41% AI-generated (GPTZero).
Note: this score reflects prose patterns. The humanizer improves readability;
it does not promise to make output undetectable.
```

- Runs only with a configured GPTZero key, after a consent asked once per paper that defaults to no. `--yolo` never gives it. Disable with `--no-score`.
- Multiple backends supported (GPTZero, Originality, Sapling); user picks via config.
- Framing is non-negotiable: "improves prose," not "evades detection."
- Score reported in `.paper/VERIFICATION.md` with timestamp.

### 7.12 Last-verified timestamps + auto-recheck

Each citation in CITATIONS.bib gets a `last_verified` ISO timestamp.

- On every `verify <N>` or `done` run, citations older than `recheck_after_days` (default: 30) are auto-rechecked.
- Retraction is read from the registries' own records: Crossref `updated-by`, OpenAlex `is_retracted` and PubMed's publication type. A retracted work is `RETRACTED` and blocks until the user acknowledges it with their own reason; an expression of concern warns.
- Configurable per-project in config.toml.

### 7.13 Educator / tutorial mode

At intake, the user picks: `producing a draft` / `learning the topic` / `both`.

In `learning` or `both` mode, every step adds an "explain" wrapping:
- Research step: "Here's why I picked these three sources: X, Y, Z."
- Outline step: "Here's the structure I'm proposing and why this organizes the argument."
- Section plan step: "I mapped Smith here because their paper makes exactly this claim."
- Section write step: brief inline notes on rhetorical choices.
- Section verify step: walks the user through each verification verdict and what it means.
- Compile step: explains transition smoothing decisions and any flagged contradictions.

In `learning` mode (no draft), pensmith generates a tutorial-style summary of the topic from the curated sources after research, then stops.

In `producing a draft` mode (default), the explain wrapping is silent unless the user asks.

### 7.14 Resume / pause / status

- Where a paper stands is derived from the files in `.paper/`; a step interrupted part-way is taken again from them.
- The session-start hook adds context to the session: where the paper stands, and after a compaction, a resume or a branch the command for the next step. It cannot make a skill run. It also writes a small record of the session in pensmith's data folder.
- There is no PreCompact hook and no PostToolUse checkpoint.
- `pensmith status` shows: current paper, current section, per-section status (✓ written/verified, ⌛ in progress, ⌽ pending), running cost meter.

### 7.15 Add source manually (`pensmith add`)

For when the researcher misses something the user knows about. Accepts a DOI / arXiv ID / URL / local PDF path; verifies it; adds to RESEARCH.md. **Surfaces a "should I remap sections to use this?" prompt** so the user doesn't end up with a stranded source not mapped to any section.

### 7.16 Sketch / thinking-partner mode (`pensmith sketch`)

Entry point for users who haven't found their angle yet.

- "I want to write about LLM-assisted education but I don't know my angle."
- Pensmith asks 4–5 Socratic questions: "What about it interests you?" "What position have you heard that you disagree with?" "Who's the audience?" "What's the one sentence you want them to walk away believing?"
- Synthesizes a candidate thesis statement.
- User refines or accepts.
- Drops into regular `pensmith new` intake with the thesis pre-filled.

### 7.17 Plagiarism check (free-only)

A free-only plagiarism check runs as part of `done` (after compile, before humanize):

- Extract distinctive phrases (5+ word n-grams that are unusual / low-frequency) from the compiled draft.
- A local check of overlap with the paper's own sources runs first; the web search (DuckDuckGo) is best effort. A search that is blocked or not answered reads "incomplete", never "clean".
- Limited recall vs. paid services; free, no API key, demonstrably about catching real plagiarism rather than enabling evasion.
- Output added to `.paper/VERIFICATION.md`.
- Disable with `--no-plagiarism-check`.
- README is clear: this is a basic check, not a substitute for institutional plagiarism tools.

### 7.18 Style-match to past writing (opt-in at intake)

If user provides a folder of their past writing samples at intake:

- Pensmith analyzes voice, sentence-length distribution, vocabulary level, opening/closing patterns.
- Stores a style profile in `.paper/STYLE.json`.
- Section drafter (§7.6) consumes the style profile to bias its output toward the user's voice. Per-section voice hints (terse for methods, expository for intros — set in OUTLINE.md) override style-match where they conflict.
- README explicitly addresses dual-use: legitimate uses (consistency across a thesis or dissertation; matching established voice for a multi-part project) AND can be misused for detection evasion. Gated behind opt-in intake. The user takes responsibility.

### 7.19 Dry-run + cost estimator + cost cap

- `pensmith --dry-run` says what the step would do, sends nothing and writes over nothing.
- `pensmith --estimate` reports projected token counts and dollar cost without executing.
- **Cost cap.** `cost_cap_usd` in config (default $5) is a cap for each paper on the model calls a terminal makes with the user's provider key. A step it has no room for is refused. Inside Claude Code pensmith makes no provider call and runs no cost pre-flight. Running cost meter shown in `pensmith status`.
- All three are critical for budget-conscious users.

### 7.20 `--yolo` flag (autonomous mode, default off)

For power users / batch processing / CI testing:

- `--yolo` skips the approval gates: the outline, research's search scope and sources, a citation repair and the export confirmation.
- It counts only when the user typed it: on a command line in a terminal, or after `/pensmith` in Claude Code. In Claude Code it holds until the user types `/pensmith` without it, or the session starts again, is resumed or cleared, or is branched; it survives a compaction.
- It never waives a citation verdict, never sends the paper's text to GPTZero and never keeps a retracted source.
- Approvals are otherwise taken from the user's real answer: in Claude Code's question dialog, or at a terminal's prompt.
- Default-off. README documents this as deliberately gated behavior.

### 7.21 Health check (`pensmith doctor`)

Run before the user's first paper or any time something feels off:

- API connectivity check: OpenAlex, Crossref, configured LLM endpoint, optional GPTZero.
- API key presence and validity (where applicable).
- Detection of Zotero MCP, Pandoc, humanizer skill.
- Write permissions on `~/.pensmith/` (or platform equivalent).
- Disk space sanity check.
- Tiny end-to-end test against `tests/fixtures/`.
- Reports a clean PASS/WARN/FAIL summary.

### 7.22 Replayable session log

Every workflow step writes its inputs and outputs to `.paper/SESSION.log` (jsonl format). Each entry: timestamp, step name, section number (if applicable), inputs (prompt, context files), outputs (response, tool calls), token counts, cost.

- Used for debugging, reproducibility, and replay-from-checkpoint when something goes wrong.
- `--show-prompts` flag lets the user see what's about to be sent to any external service (LLM, source API, detector) before it leaves the box. Trust + debugging.

---

## 8. Discipline presets

Pensmith ships with discipline presets at intake. Each preset configures source preferences, default citation style, sectioning conventions, reading-level defaults, counterargument-default behavior, and citation-density target. All preset values are overridable per-paper.

| Preset | Default citation | Source preference | Sections | Counter | Citation density (per ¶) |
|---|---|---|---|---|---|
| Computer Science | IEEE | arXiv → Semantic Scholar → OpenAlex | Abstract / Intro / Related Work / Methods / Results / Conclusion | off | 1–3 |
| Biology / Life Sci | AMA or Vancouver | PubMed → OpenAlex → Crossref | Abstract / Intro / Methods / Results / Discussion / Conclusion | off | 2–4 |
| History | Chicago Notes-Bibliography | OpenAlex → JSTOR (if configured) → books | Thesis / Body / Counter / Conclusion | **on** | 0.5–2 |
| Literature | MLA | OpenAlex → JSTOR → books | Thesis / Body / Counter / Conclusion | **on** | 0.5–2 |
| Psychology | APA 7 | PubMed → APA PsycNET (if configured) → OpenAlex | Abstract / Intro / Method / Results / Discussion | mixed (asks at intake) | 2–4 |
| Economics | APA or Chicago Author-Date | NBER (if configured) → OpenAlex → Crossref | Abstract / Intro / Lit Review / Model / Results / Conclusion | off | 1–3 |
| Philosophy | Chicago Author-Date | OpenAlex → PhilPapers (if configured) → books | Thesis / Argument / Objections / Reply / Conclusion | **on** | 0.5–2 |
| Other / Custom | APA 7 (default) | OpenAlex → Crossref → arXiv | (free-form) | off | 1–3 |

Override examples:
- "Use MLA for this paper" at intake → swaps citation style; everything else stays preset.
- "I need a literature review section before methods" at intake → modifies sectioning.
- Edit `.paper/config.toml` directly for power users.

---

## 9. Bring-your-own sources (BYO PDFs)

At intake, the user can specify a folder of PDFs they've already read:

```
pensmith new --pdfs ~/Documents/cs101-readings/     (not built; `pensmith add <file.pdf>` takes one at a time)
```

Or interactively: "I have a folder of assigned readings — want me to use those?" → pasted path.

Pensmith then:
1. Parses each PDF (text + structure) using `pdf-parse` (pure JS), falling back to shell-out to `pymupdf` if installed for higher fidelity.
2. Attempts metadata extraction:
   - First pass: GROBID if installed locally OR a regex/heuristic extractor for title, authors, year, DOI.
   - Second pass: cross-reference extracted title against Crossref/OpenAlex; if found, hydrate full canonical metadata.
3. Tags each ingested source as `bring-your-own` in RESEARCH.md.
4. BYO sources participate in the section source-mapping like any other source.
5. Verification works on them: if the PDF text is locally available, claim-support and quote-verify can read it directly (no need to re-fetch).

Edge cases documented in PRIVACY.md: PDF contents stay local; only Crossref/OpenAlex hydration calls leave the box (and only the title — not the full text).

---

## 10. Per-project config (`.paper/config.toml`)

`config.toml` and `STATE.json` live inside `.paper/`, each with a `schema_version`. The provider, model, endpoint and key variable of Tier 2 are not in this file: they are in `runtime.json` in pensmith's data folder. The contact email is the environment variable `PENSMITH_CONTACT_EMAIL`.

v0.x reads `[budget]`, `citation_style`, `goal`, `title`, `class` and `pii_redaction` under `[project]`, and the GPTZero consent. The other keys below are the design's and are not read yet.

```toml
schema_version = 1                   # MANDATORY — see §14 NFRs

[project]
title = "..."
class = "PHIL 101"
assignment_prompt = "@./assignment.pdf"
mode = "draft"                       # draft | outline
goal = "producing a draft"           # producing a draft | learning the topic | both
length_target_words = 2500
citation_style = "APA"               # APA | MLA | Chicago | IEEE | AMA | Vancouver
discipline_preset = "psychology"
due_date = "2026-05-20"
counterargument_required = true
pii_redaction = false                # opt-in, best effort: replaces the kinds of personal detail it recognises in the assignment and the saved answers

[sources]
require_doi = true
allow_preprints = true
allow_books = true
allow_gov_reports = true
allow_news = false
allowed_databases = ["openalex", "semanticscholar", "crossref", "arxiv", "pubmed"]
byo_pdf_dir = ""                     # path to user-provided PDFs, optional
zotero_collection = ""               # optional Zotero collection name, if Zotero MCP connected
min_year = 2010
peer_reviewed_only = false

[verification]
fetch_full_text = true
flag_threshold = "low"               # low | medium | high
verify_quotes = true
recheck_after_days = 30
plagiarism_check = true              # free distinctive-phrase check
citation_density_min = 1             # per ¶
citation_density_max = 3             # per ¶

[humanizer]
enabled = true
preserve_voice = "academic"          # academic | formal | casual
honesty_score = true                 # show GPTZero score
honesty_backend = "gptzero"          # gptzero | originality | sapling

[style]
match_past_writing = false
samples_dir = ""

[budget]
cost_cap_usd = 5.00                  # per paper; a step it has no room for is refused
warn_at_usd = 2.00                   # show running total + warning past this point

[network]
contact_email_env = "PENSMITH_CONTACT_EMAIL"
http_cache_ttl_seconds = 86400       # 24h for DOI lookups
http_search_cache_ttl_seconds = 3600 # 1h for search queries
http_max_retries = 5
http_backoff_base_ms = 250           # exponential, with jitter
```

---

## 11. Ecosystem composition

At startup, pensmith probes for and adapts to other installed tools:

- **Zotero MCP** (if installed AND authenticated): exposes a `pull-from-zotero` source provider. Auth status check, not just presence.
- **Pandoc** (if installed): enables `.pdf` and richer `.docx` exports. Else degrades to markdown-based `.docx`, skips PDF with a clear note.
- **The user's installed humanizer skill**: pensmith auto-detects and uses it. If absent, prints a clear note and skips with no error.

Detection cached in `.paper/CAPABILITIES.json` for the run.

---

## 12. External dependencies (the source clients)

All free, no keys required for the basics. The contact email (`PENSMITH_CONTACT_EMAIL`) is opt-in and is sent only to Crossref, OpenAlex, Unpaywall and NCBI, which ask for one; Unpaywall requires it. arXiv is asked over https, at most once every 3 seconds.

| Source | Endpoint | Use |
|---|---|---|
| OpenAlex | `api.openalex.org` | Primary search backend |
| Crossref | `api.crossref.org` | DOI verification + canonical metadata for fuzzy match; retraction notices (§7.12) |
| DataCite, doi.org | `api.datacite.org`, `doi.org` | DOIs Crossref does not hold |
| Open Library | `openlibrary.org` | Books cited by ISBN |
| arXiv | `export.arxiv.org/api` | STEM preprints |
| PubMed | NCBI E-utilities | Biomedical |
| Semantic Scholar | `api.semanticscholar.org` | Citation graph (optional, rate-limited) |
| Unpaywall | `api.unpaywall.org` | OA full-text PDF discovery |
| GPTZero | `api.gptzero.me` (free tier) | Honesty score (§7.11) |
| DuckDuckGo HTML | (no formal API) | Free distinctive-phrase plagiarism check (§7.17) |

All HTTP traffic goes through `bin/lib/http.ts` which provides: response cache (TTL per source), exponential backoff with jitter, retry on transient errors, polite User-Agent. PRIVACY.md lists every host and what is sent.

---

## 13. Repo layout

```
pensmith/
├── .claude-plugin/marketplace.json   # installs the built plugin/ from the release branch
├── README.md  PRIVACY.md  LICENSE  CONTRIBUTING.md  README-DEV.md
├── package.json                      # Node only
├── bin/          # the engine and CLI (TypeScript): pensmith.ts, cli/ (verbs), lib/
├── hooks/        # source of the plugin's hooks
├── plugin/       # the installed payload
│   ├── .claude-plugin/plugin.json
│   ├── skills/pensmith/{SKILL.md, reference/}
│   ├── agents/worker.md
│   ├── hooks/hooks.json
│   ├── scripts/  # terminal shims
│   └── dist/     # built bundles (generated; committed only on the release branch)
├── templates/    # prompt templates, CSL styles, discipline presets
├── references/   # locked user-facing copy
├── docs/         # guide pages, plans, audits
├── scripts/      # bundle, release, test runner, smoke
├── schema/
└── tests/
```

The plugin ships runnable bundles with no install-time build. There is no `bin/` folder in `plugin/` (claude.ai refuses one) and no MCP server. CI runs `claude plugin validate --strict` and a clean install smoke.

The `.paper/` directory layout per project:

```
.paper/
├── PROJECT.md   INTAKE.json
├── config.toml  STATE.json
├── RESEARCH.md  LIBRARY.json  CITATIONS.bib  CITATIONS.ris
├── OUTLINE.md   OUTLINE.json
├── sections/<N>-<slug>/{PLAN.md, DRAFT.md, VERIFICATION.md}
├── DRAFT.md     COMPILE-REPORT.md   # written by compile
├── FINAL.md     VERIFICATION.md     # written by done
├── export/                          # the exported files
├── gates/       APPROVALS.log       # decisions waiting, and how each was given
├── ACTIONS.log  EGRESS.log  SESSION.log  COSTS.jsonl
└── sources/  work/  actions/        # ignored by .paper/.gitignore
```

---

## 14. Non-functional requirements (must-haves baked into v0.1.0)

These are the operational guarantees. Each maps to a specific common pitfall.

- **Section-as-phase is the load-bearing model.** All state is section-scoped via `.paper/sections/<N>/`. Verifier runs bounded per-section. Re-doing one section never disturbs another.
- **One thing to remember.** `/pensmith` is the only command in the README quick-start. Everything else is fallback.
- **Two-tier source-of-truth.** One engine for both tiers: the step graph (action stream), the prompt templates, and `SKILL.md` with its reference files. No logic is duplicated in the skill that belongs in the engine.
- **Two-tier contract testing.** The tier contract is action-trace equivalence: one paper run through the skill's loop and the terminal's over a scripted model takes the same steps, approvals and registry requests (`tests/tier-contract.test.ts`), beside `claude plugin validate` and checks in a real session.
- **Graceful degradation.** `<capability_check>` in `SKILL.md` covers what the session lacks; the engine detects Pandoc, Zotero MCP and the humanizer.
- **Determinism where it counts.** DOI integrity, DOI normalization, distinctive-phrase plagiarism, quote-verify, per-paragraph claim extraction are pure-Bash/Node, not LLM-judged.
- **DOI / arXiv ID / PMID normalization.** All identifier reads and writes go through `bin/lib/doi.ts`. `10.1145/foo`, `https://doi.org/10.1145/foo`, `doi:10.1145/foo` all normalize to the same canonical form.
- **Author/title verification is part of Pass 1.** DOI existence is necessary but not sufficient; cited authors/year/title must fuzzy-match the canonical metadata or the citation is `MIS-CITED`.
- **Atomic state writes.** Every state file uses write-then-rename. State transitions are single rename operations.
- **Concurrent-run lock.** `bin/lib/lock.ts` lets one run at a time work on a paper; a second one is refused with a message, and a stale lock clears itself.
- **Schema versioning from day one.** Every state file has a schema version. Migrations live in `bin/lib/migrations/`.
- **Cross-platform paths.** `bin/lib/paths.ts` resolves the data directory: `%LOCALAPPDATA%\pensmith\` on Windows, `~/Library/Application Support/pensmith/` on macOS, `$XDG_DATA_HOME/pensmith` (default `~/.local/share/pensmith`) on Linux.
- **Cost cap.** As §7.19: per paper, on the provider-billed calls of a terminal.
- **HTTP caching + backoff.** All source-API calls go through `bin/lib/http.ts`: response cache (TTL per source — 24h for DOI, 1h for search), exponential backoff with jitter, retry on transient errors, polite User-Agent.
- **Cassette-based source tests.** `tests/fixtures/cassettes/` records registry responses; tests replay them. Replay is reachable only from the test runner (`PENSMITH_TEST_CASSETTES=1`), never from a user's run: production always talks to the real registries. Live-network tests gated behind `PENSMITH_NETWORK_TESTS=1`.
- **Replayable session log.** Every workflow step appends an entry to `.paper/SESSION.log` (jsonl): inputs, outputs, token counts, cost. Used for debugging and regression-fixture extraction.
- **Show-prompts flag.** `--show-prompts` displays exactly what's about to be sent to any external service (LLM, source API, detector) before it leaves the box.
- **PII redaction option at intake.** Opt-in and off by default. It is best effort: it redacts the kinds of names, dates and identifiers it recognises from the assignment and the saved answers, and it is not a promise that no personal detail reaches a model (PRIVACY.md lists what each kind covers).
- **No paywall bypass.** Full-text via Unpaywall (legitimate OA only) and arXiv/PubMed Central. Paywalled → fall back to abstract-only with note.
- **All citation IDs are real.** Anywhere the system writes a DOI/arXiv ID/PMID into a file, the verifier MUST be able to re-fetch it.
- **Verifier blocks compile and export.** No FABRICATED, MIS-CITED, or quote-NOT_FOUND ever escapes a section, let alone reaches a final document; nor do unacknowledged RETRACTED, UNRESOLVED, RAW_CITATION or UNPARSEABLE.
- **No telemetry.** Documented in PRIVACY.md.
- **No exported-document trace.** Per §7.9: no metadata stamp, no visible footer, no trace of pensmith in the exported file.
- **Honest framing.** §7.11 honesty score shows real numbers; nothing in pensmith claims to evade detection.
- **Approval gates are non-negotiable by default.** Outline approval and export confirmation only skip with `--yolo`, and only one the user typed (§7.20).
- **Tests cover the verifier.** `tests/fixtures/known-bad-citations.json` has 10+ plausibly-formatted but fabricated DOIs; verifier must flag all 10 as FABRICATED. Same for known-bad-quotes (NOT_FOUND in cited source). Network-required tests gated.
- **Documentation generated from the CLI.** The command table (`docs/guide/commands.md`) is generated from each command's own help text; tests fail when it is stale.
- **`pensmith doctor` ships in v0.1.0** so users can self-diagnose before reporting issues.

---

## 15. Success criteria (v0.1.0 done)

End-to-end smoke test in a fresh directory:

```bash
mkdir /tmp/test-paper && cd /tmp/test-paper
echo "Write a 1500-word literature review on attention mechanisms in transformers, APA style." > assignment.txt

# Tier 1 (in a Claude Code session in /tmp/test-paper):
pensmith doctor                          # health check passes
/pensmith                                 # starts intake automatically
# answer questions, approve research, approve outline
# /pensmith plans, writes, and verifies each section automatically
# you can interject "redo section 3" at any point and it works
pensmith done --format docx              # compile + final verify + plagiarism + humanize + honesty + export
```

Pass conditions:
1. A `.docx` exists in the directory.
2. Each `.paper/sections/<N>/VERIFICATION.md` shows zero FABRICATED, zero MIS-CITED, zero quote NOT_FOUND. UNSUPPORTED claims (if any) carry evidence and a user confirmation.
3. `.paper/COMPILE-REPORT.md` shows transitions changed, contradictions flagged (target: 0), citation density per section in range.
4. The exported `.docx` has zero pensmith metadata, zero visible footer, zero trace.
5. Honesty score appears before AND after humanize in `.paper/VERIFICATION.md`; framed as "improves prose, not evades detection."
6. `pensmith list` (run from any directory) shows the test paper with class and status.
7. The same workflow runs through Tier 2 against an Ollama model (`pensmith` CLI with `--runtime ollama`) with same correctness guarantees, lower prose quality acceptable.
8. `pensmith --dry-run` from a fresh project completes without making any external calls.
9. `pensmith --estimate` reports a projected cost before any LLM calls happen.
10. `tests/tier-contract.test.ts` is green: Tier 1 and Tier 2 take the same action trace against fixtures (§14).
11. Re-doing a single section (`pensmith plan 3 --revise && pensmith write 3 && pensmith verify 3`) never modifies any other section's files.
12. Killing the process mid-section and resuming completes the section correctly from the last checkpoint.

---

## 16. Out of scope for v0.1.0

- Inline LaTeX equation rendering (export to .tex; user runs LaTeX).
- Paywalled full-text parsing.
- Automatic Turnitin / GPTZero submission for certification (we score with GPTZero for honesty display only; we don't submit work to certification services).
- Cross-paper "literature comparison" mode.
- Multi-author / collaboration features.
- Cloud-hosted state (everything is local-only).
- Paid plagiarism services.
- Voice/speech UI.
- Per-section research (research is whole-paper; sections can request *additional* sources via `plan <N> --research <query>` but the primary research pass is upfront).

---

## 17. Open questions

Resolved:
- MCP server: none in v0.x.
- Section dependencies: a `depends_on` list per section.
- Waves: Kahn layering over `depends_on`, by default at most 5 sections side by side.
- Citation styles: CSL files with citeproc.
- Library index: a JSON pointer index with lazy status.
- Style-match: deterministic stylometrics.
- Renumbering: stable folder names with letter suffixes.
- Tier 2 language: Node only.

Still open, decided in the phase that builds it:
- prompt wording for the verifier and the drafter, tuned against an eval set (Phase 3);
- the PDF extraction library (pdf.js in a worker is the Phase 3 plan);
- how hard compile flags contradictions between sections.

---

## 18. Architectural inspiration credit (must appear in README)

> `pensmith` is heavily inspired by [Get Shit Done](https://github.com/gsd-build/get-shit-done) by TÂCHES (Lex Christopherson) and the [gsd-plugin](https://github.com/jnuyens/gsd-plugin) repackaging by Jasper Nuyens. The skill / agent / MCP / workflow-body / HANDOFF.json patterns are theirs, and the section-as-phase mental model is a direct application of GSD's structured-workflow philosophy to academic writing. Domain (academic writing instead of code), command UX (single-command vs. per-stage), and implementation are independent.

---

## 19. How to use this PRD

The work is planned phase by phase in `docs/plans/` and committed directly: one implementer per task, a test that fails first and drives real behaviour, a review of each task, and `npm run check` and `claude plugin validate --strict` run and read before anything is called done. v0.1.0 and v0.2.0 were built with GSD; `.planning/` is that history and is frozen.

Things that hold in every phase:

1. **Section-as-phase is the load-bearing model.** §4 spells this out. Every architectural choice — state layout, verifier scope, resume granularity, parallelization, inline corrections — flows from it.
2. **The two-tier requirement is non-negotiable.** Both the Claude Code plugin and the portable CLI must work from one engine. The tier-contract test gates this.
3. **The single-command UX is non-negotiable.** §5 is the contract. The README's quick start teaches `/pensmith` and only `/pensmith`.
4. **The verifier acceptance test gates a release.** Don't ship if `tests/fixtures/known-bad-citations.json` doesn't 10/10 flag as FABRICATED, or if `tests/fixtures/known-bad-quotes.json` doesn't 10/10 flag as NOT_FOUND.
5. **The pitfall-mitigation NFRs in §14 are not optional.** Cost cap, HTTP cache, atomic writes, concurrent-run lock, DOI normalization, schema versioning, cross-platform paths, replayable session log, two-tier contract tests.

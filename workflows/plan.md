# pensmith plan

> Plan one section's content + sources. Per-section verb — touches ONLY
> `.paper/sections/<NN>-<slug>/` (TEST-09 section-isolation invariant).

<capability_check>
required:
  - AskUserQuestion

degrade_if_missing:
  - if no AskUserQuestion: render the --revise citation-swap diff via @clack/prompts in a TTY; with no terminal, keep the proposed change and exit 3 with the pending decision as JSON, answered through `pensmith gate answer <ref> approve|reject` (PRD §19 approval gate stays default-on; never suggest --yolo)
</capability_check>

## Overview

`pensmith plan <N>` is the first of the three per-section verbs (plan → write → verify).
It reads the global OUTLINE.md + LIBRARY.json, runs the section-planner prompt, and
writes a single `PLAN.md` inside the target section directory.

**Section-isolation invariant (TEST-09 / ARCH-02 / SC-4 — locked)**: this verb MUST NOT
mutate any file outside `.paper/sections/<NN>-<slug>/`. The `tests/section-isolation.test.ts`
mtime invariant gate enforces this — any cross-section write is a CI-blocking failure.

The implementation lives in `bin/cli/plan.ts` (created by Plan 07).

## Steps

1. (see Body below)

## Outputs

- `.paper/sections/<NN>-<slug>/PLAN.md` — frontmatter (D-08-AMENDED status enum, validated by `PlanFrontmatterSchema`) + `## Brief` body

## Body

1. **Parse args**: `pensmith plan <N>` — `N` is the 1-based section number. Its slug comes from the outline (`.paper/OUTLINE.json`, read through `bin/lib/outline-read.ts`; while a hand edit of OUTLINE.md waits for `pensmith outline` to check it, the list as last checked).

2. **Read inputs** (read-only): section `N` of the outline (`bin/lib/outline-read.ts`: its title, purpose, `depends_on`, word target and the outline's assigned sources), the topic and discipline from `.paper/INTAKE.json`, the briefs of the planned sections it depends on, and the works in `.paper/LIBRARY.json` (citekey, title, year, first author).

3. **Run the planner** with `templates/prompts/section-planner.md` as structured output (`SectionPlanSchema` in `bin/cli/plan.ts`): `{assigned_sources, claims: [{claim, sources}], brief, voice}`.

4. **Check it, and the status contract** (`SectionStateSchema` in `bin/lib/schemas/state.ts`): every assigned source is a citekey LIBRARY.json holds, every claim's sources are among them, and the brief is not empty; a failing plan is sent back once with the problems, then refused with exit 2 and nothing written. An outline entry not planned yet is `stub`, and a finished plan is `planned`, which the router sends on to `write` (once a model is configured, a placeholder plan written under `PENSMITH_NO_LLM` goes to `pensmith plan <N> --force` instead, since write refuses to draft from it). A PLAN.md with no status counts as `stub`. Plan only a `stub` (or a missing PLAN.md); a section with any other status already has a plan, and `pensmith plan <N>` refuses it with exit 2 unless `--force` is given. A PLAN.md whose frontmatter cannot be read (a YAML error, an unclosed block) is refused the same way. When `.paper/LIBRARY.json` cannot be read, plan refuses before asking the planner.

5. **Write `<sectionPlan(n, slug)>`** = `.paper/sections/<NN>-<slug>/PLAN.md` via `bin/lib/atomic-write.ts`. Code writes the frontmatter (`section`, `slug`, `title` and `depends_on` from the outline, the checked `assigned_sources`, `status: 'planned'`, `verified_against_draft_hash: null`); the body is `## Brief`, a `Voice:` line and `## Claims`.

6. **Section-isolation invariant** (TEST-09): this verb MUST NOT touch any file outside `.paper/sections/<NN>-<slug>/`. Use `bin/lib/paths.ts sectionDir(n, slug)` (Plan 03 Wave 2) as the only filesystem-write target. The `tests/section-isolation.test.ts` mtime gate enforces this in CI.

7. **Shell fallback** (TIER-06 equivalence path): `pensmith plan <N> [--force] [--revise] [--yolo]`. `<N>` that is not a positive integer, and a `--slug` that is not a bare slug, are refused with exit 2.

## Revise body (PLAN-02 / D-05 / D-06 — citation repair behind the approval gate)

> **Surface note**: `revise` is NOT a separate UX-02 verb (the 18 verbs
> are bijective with `workflows/*.md`). The canonical revise surface is
> `pensmith plan <N> --revise`; both it and the thin `bin/cli/revise.ts`
> CommandDef delegate to the SAME `bin/lib/revise.ts::runRevise` chokepoint
> (D-06 — no divergent Tier-1/Tier-2 path). WRTE-02 is satisfied here.

When invoked with `--revise`, `pensmith plan <N>`
repairs ONE verifier-flagged citation rather than authoring a fresh PLAN.md:

1. **Parse the verdict** — read `<sectionVerification(n, slug)>` and take the
   FIRST `FABRICATED` / `MIS-CITED` / `NOT_FOUND` / `RETRACTED` citation in
   order of appearance (one-at-a-time; re-run until clean). A work that also
   holds a misquotation (quote `NOT_FOUND`) is repaired for the misquotation
   first.
2. **Load `assigned_sources` + voice hint** from `<sectionPlan(n, slug)>`
   frontmatter and `## Brief` (WRTE-02 per-section voice consume point — the
   voice line is threaded into the swap prompt vars).
3. **Propose a swap** — invoke the hash-pinned `revise-swap` prompt (D-05)
   with the works LIBRARY.json holds for `assigned_sources` (title, authors,
   year, venue, abstract; `bin/lib/source-context.ts`), the citing sentence
   and the verifier's reason (which quotes the registry's title and journal),
   each inside the untrusted-data fence, and `ReviseSwapSchema` as
   the answer's JSON Schema. REJECT the answer if `action ∉ {swap, remove}`,
   if `replacement_citekey ∉ assigned_sources` (no new citekeys ever reach
   DRAFT.md), or if the replacement is a work this VERIFICATION.md itself
   fails (FABRICATED, MIS-CITED or RETRACTED), so revise never swaps back and
   forth; the model is told which assigned works failed.
4. **Approval gate (default-on, PRD §19)** — render the real before and after
   of every passage the change touches (taken from DRAFT.md, never the
   model's own excerpt), with the replacement's title and abstract so the
   author can judge whether it supports the sentence, and ask via
   `AskUserQuestion`; degrade to `@clack/prompts` in a TTY.
   `--yolo` skips the gate and auto-loops the SAME path up to 2 retries, then
   writes a `RETRY_EXHAUSTED` verdict to VERIFICATION.md (D-06). With no
   terminal and no `--yolo`, the checked change is kept in
   `.paper/gates/revise-<N>.json`, bound to the DRAFT.md and VERIFICATION.md
   it was made from, and printed as one JSON line (`change`: before, after and
   the replacement work) with exit 3. `pensmith gate answer <ref> approve`
   applies exactly that change with no new model call; `reject` leaves
   DRAFT.md unchanged and exits 2. A change kept for a draft that changed
   since is never applied.
5. **On accept** — `swap` substitutes the flagged `[@k]` in the one sentence
   the model was shown, keeping prefix and locator; the key's other citations
   make other claims and stay, for verify to flag again and revise to judge
   one by one. A misquotation (quote `NOT_FOUND`) is never swapped, only
   removed, and neither is a sentence that quotes the flagged key, whatever
   Pass 3 said of the quotation: the words were quoted from that work, and
   under another key they would pass unchecked wherever it has no text to
   read. `remove` mechanically deletes the bracketed citation clause (NO
   LLM prose rewrite), with every quotation the key alone supports. The patched DRAFT.md is written via
   `bin/lib/atomic-write.ts` and `verified_against_draft_hash` is reset to
   `null` (D-05), so the next `pensmith verify <N>` re-runs from scratch.
6. **`--research <query>`** is refused with exit 2 in this version: no
   section-scoped search is wired, so it searches nothing and writes nothing
   (no RESEARCH.md, no RESEARCH-LOG.md), rather than report a search that did
   not run. Use `pensmith research`, or `pensmith add` a work, then
   `pensmith plan <N> --force`.

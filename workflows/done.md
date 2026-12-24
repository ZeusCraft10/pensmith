# pensmith done

> Finalize the paper — whole-paper audit, optional humanize, and a trace-free
> export (DOCX / PDF / LaTeX / MD).
>
> **NON-NEGOTIABLE (CLAUDE.md / PRD §3, §14): no exported document carries a
> pensmith metadata trace, in ANY format** — not the .docx ZIP entries
> (`docProps/core.xml` + `app.xml` + every non-binary part), not the .pdf
> `/Info` dictionary or its XMP stream, not the .tex preamble, not the .md body.
> Exports are written to a DISTINCT export dir (default `.paper/export/`),
> separate from the source artifacts — the source `.paper/DRAFT.md` is never
> overwritten and is never the file a downstream reader receives.

<capability_check>
required:
  - Pandoc
  - humanizer skill

degrade_if_missing:
  - if no Pandoc: with no --format the export is Markdown (and done says so); latex uses the offline writer; an explicit --format docx or pdf is refused with exit 2, naming Pandoc — never swapped for a Markdown file
  - if no PDF engine: --format pdf is refused with exit 2, naming the missing TeX engine
  - the humanizer does not run in this version (no runner is wired, with or without the skill): done says so, skips the humanize step and the 'after' honesty score (the report says why) — the export proceeds on DRAFT.md, never fails
  - if no GPTZERO_API_KEY: skip the honesty score (the report emits the skip banner, never a fabricated percent)
</capability_check>

## Overview

`pensmith done` is the milestone-completion verb (intake → research → outline →
for each section { plan → write → verify } → compile → **done**). It assembles
the Wave-1 export modules into one pipeline over the compiled `.paper/DRAFT.md`,
runs the DONE-09 export-confirmation gate, and emits a trace-free deliverable.

The implementation lives in `bin/lib/*` (`runPass4`, `runPlagiarism`,
`scoreHonesty` / `renderHonestyReport`, `runHumanizer`, `exportDraft`); the verb
is `bin/cli/done.ts` — a thin delegate. Both Tier 1 (plugin) and Tier 2 (CLI)
run the SAME `bin/cli/done.ts` → `bin/lib` path; there is no `pensmith_done` MCP
tool (the Tier-1 surface is THIS workflow body delegating to the same code, the
compile precedent — a documented asymmetry that keeps one workflow body per verb).

**LOCKED INVARIANT — the DONE-09 gate is the SOLE escape valve.** Pass 2 (claim
support) and Pass 4 (orphan claims) are advisory and NEVER auto-block (VRFY-07);
the Core Value ("every citation supports its claim") is honored by REQUIRING an
explicit confirmation before export when any UNSUPPORTED claim, orphan claim, or
plagiarism hit is present — only `--yolo` skips the gate. The Pass-2 UNSUPPORTED
feed is read from each section's recorded verdicts (`VERIFICATION.json`;
`VERIFICATION.md` is only their rendering) and FAILS SAFE: a record, or a
`## Pass-2` table, that cannot be read is treated as issues-present, never a
silent clean. What passed but was not fully checked (a quotation whose source
has no readable text, the notice that Pandoc is missing) is not a block either:
the question names it.

## Outputs

- The exported deliverable in the DISTINCT export dir (default `.paper/export/`):
  `DRAFT.docx` / `DRAFT.pdf` / `DRAFT.tex` / `DRAFT.md` per `--format` (default:
  docx when Pandoc is installed, otherwise md) — carrying ZERO pensmith trace.
  Each run replaces the previous export; nothing from an earlier run stays.
- `.paper/export/CITATIONS.bib` and `CITATIONS.ris` — the works the paper
  cites, and only those.
- `.paper/VERIFICATION.md` — a SOURCE artifact (not in the export dir) carrying
  the honesty report (DONE-04, framed verbatim), the plagiarism section
  (DONE-02), and the whole-paper Pass-4 orphan summary (DONE-01).

## Body

> **LOCKED INVARIANT — zero exported trace + always-confirm gate.** Every
> per-format export ends with the MANDATORY scrub (`zeroTracePatch` for docx,
> `zeroTracePdf` for pdf). The export-confirmation gate ALWAYS prompts (generic
> confirm even on a clean paper); only `--yolo` skips it.

0. **Blocking gate and re-check** (first, on every run; `--raw` and `--yolo`
   skip neither): the compiled draft must be the one a gated compile wrote,
   and every citation and quotation of the exact text being exported is
   checked again (`bin/lib/export-gate.ts`). Where Pandoc is installed (always
   for docx and pdf), that includes Pandoc's own reading of the text: a
   quotation Pandoc prints that the verifier did not read blocks as
   `UNPARSEABLE`, and a key only Pandoc reads is checked. Without Pandoc, done
   warns that the comparison did not run. The citation style is then read from
   `.paper/config.toml`; a file that does not parse (or that links out of the
   paper) is refused with exit 2, `--raw` and `--yolo` included, and nothing is
   exported; it is not read as "no style set". With `--yolo` the cost cap's
   pre-flight reads the file first and refuses with the line about the cap. The export is then made once and
   thrown away, so a refusal that only the finished file shows (a character the PDF's TeX
   cannot set, a path the file carries) comes before the audit and the question.

1. **Whole-paper Pass 4** (DONE-01): run `runPass4` over `.paper/DRAFT.md`. The
   per-paragraph orphan counts (HIGH-confidence, R8) feed the DONE-09 gate. A
   missing draft → error out and stop (run `pensmith compile` first).

2. **Plagiarism check** (DONE-02, advisory): run `runPlagiarism` over the draft
   (distinctive 5+-word phrases via the DuckDuckGo HTML endpoint, offline
   cassette in CI). Any phrase with web matches feeds the gate; it never blocks. Quotations are
   left out of the phrases, and a paper whose only text is quotation reads "the
   plagiarism check searched nothing", never clean.

3. **Honesty score — before** (DONE-04, framed VERBATIM from
   `references/honesty-framing.md`): `scoreHonesty(draft)`. Skip cleanly (banner,
   no fabricated percent) when `GPTZERO_API_KEY` is absent.

4. **Humanize** (DONE-03): `runHumanizer(draft)`. This version wires no
   humanizer runner, so it prints that the humanizer does not run in this
   version, returns null, and the export proceeds on `DRAFT.md` — NEVER fail
   the export. With a runner wired it stages the text for `.paper/FINAL.md`.
   `--raw` skips this step entirely.

5. **Honesty score — after**: `scoreHonesty(FINAL.md)` when a humanized artifact
   was produced; otherwise the 'after' score is N/A in the report, with why
   (--raw, not run in this version, or not scored).

6. **DONE-09 export-confirmation gate** (`runDoneGate`): collect the gate issue
   set — UNSUPPORTED Pass-2 rows (read from each section's recorded verdicts,
   FAIL SAFE on an unreadable record), the claims Pass 2 did not judge (no model
   answered, or compile re-checked the section because it, its sources, an
   acknowledgement or pensmith changed after verify: compile re-checks citations and quotations,
   not claims, so each claim of such a section counts as not judged and its
   recorded rows are not read), Pass-4 orphans, plagiarism hits, and what passed
   but must not look clean (the `warnings`: a quotation no source text could
   check, an unattributed quotation, an acknowledged retraction, an expression of
   concern, the notice that Pandoc is not installed). When any exist, print a
   PER-ISSUE summary FIRST (the warnings under their own heading, before the
   advisory list); then ALWAYS require an explicit confirm (generic confirm even
   when clean — PRD §7.9). The summary never says "No advisory issues were found"
   while a warning or an unchecked quotation stands. `--yolo` skips the gate.
   A declined gate cancels the export, writes no deliverable and exits 2.

   With no terminal (Claude Code's Bash tool, CI, a pipe) the CLI cannot ask.
   It keeps the audit (Pass 4, plagiarism, honesty, the staged humanized text)
   in `.paper/gates/export.json`, prints the pending decision as one JSON line
   (`{pending, gate: "export", ref, summary, options: ["export","cancel"],
   default: "cancel", needs_confirmation, issues, warnings, how_to_answer}`;
   `issues.quotations_not_checked` counts the quotations no source text could
   check), exports nothing and exits 3. Running done again shows the same
   decision without auditing again, unless what the question says has changed
   since it was kept (a warning or a count more or fewer than this run finds): it is then asked
   again with the kept audit and a new `ref`, and an `export` answered under
   the old one is not taken.
   On exit 3, show the user the summary, the issues and every item of
   `warnings`, never call the paper clean while one stands, and ask with
   AskUserQuestion; then run `pensmith gate answer <ref> export` (or `cancel`,
   which exits 2). The answering run checks the export again on the same bytes
   and exports them. Never add `--yolo` yourself: only the user may type it.

   Inside Claude Code, while pensmith's hooks keep no record of the session
   (no code writes one yet), `done` does not print that line: it makes its checks,
   keeps the confirmation for a terminal, says to confirm the export there and
   exits 2. The warnings are then on stderr, and in full at that terminal's
   prompt.

7. **Export + mandatory scrub + trace scan** (DONE-06/07/08): `exportDraft`
   builds the files in a staging folder inside `.paper/`, then moves them into
   the DISTINCT export dir. Citations render in the user's chosen style
   (config.toml `[project] citation_style`, else a "Citation style:" answer in
   INTAKE.md, else the discipline preset in disciplines.json; a config.toml that
   cannot be read was refused at step 0, it does not fall through to the next).
   docx/pdf/latex run Pandoc with relative paths (latex with `--standalone`); docx →
   `zeroTracePatch` (docProps rebuilt from an allowlist, custom.xml dropped);
   pdf → `zeroTracePdf` (info dictionary, XMP and TeX banners removed); md →
   one document-level citeproc session (in a note style, a citation that stands
   in a footnote the author wrote is written into that note, in parentheses, or
   bare when it is the whole note, with no note of its own; a citation of the
   body gets a numbered note; works are numbered in the order Pandoc reads them,
   a note's citations at its first mark). The trace scanner then reads every
   file that would ship; a finding refuses the export (exit 2) and nothing is
   written. A character pdflatex cannot set is refused with exit 2, naming it and where
   it stands; any other Pandoc failure prints Pandoc's own message and exits 1. Only
   after a successful export is the source `.paper/VERIFICATION.md` written.

8. **Shell fallback** (TIER-06 equivalence path): `pensmith done [--yolo]
   [--format docx|pdf|latex|md] [--raw]`.

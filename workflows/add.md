# pensmith add

> Ingest ONE new source mid-paper — by DOI, arXiv ID, a local PDF, a URL, or a
> .bib / CSL-JSON file — find its own registry record, merge it into
> `.paper/LIBRARY.json` (which writes `.paper/CITATIONS.bib` from it), then
> (behind an approval gate) remap it onto sections by touching ONLY
> `assigned_sources[]`.
>
> **NON-NEGOTIABLE (CLAUDE.md / PRD §14): add cannot smuggle a source past the
> verifier.** add only ever stores a work's own record (a record for another
> DOI, or a PDF whose identity cannot be confirmed, is refused with exit 2),
> and Pass 1 still checks the source when a section that cites it is verified:
> a FABRICATED / MIS-CITED verdict STILL blocks compile and export. The remap
> NEVER touches `status` or `verified_against_draft_hash` — a verified section
> STAYS verified (ERGO-06).

<capability_check>
required:
  - AskUserQuestion

degrade_if_missing:
  - if no AskUserQuestion: run the remap approval gate via @clack/prompts over stdin (the bin/cli/add.ts CLI path); --remap / --yolo bypass the prompt entirely
</capability_check>

## Overview

`pensmith add <doi|pdf|url>` is the third library/ergonomics verb (list / open /
sketch / **add**). It is the mid-paper ingestion path: detect the input type,
hydrate a `SourceCandidate`, append it to the canonical bibliography, and
optionally remap it onto the existing sections.

The implementation lives in `bin/cli/add.ts` (`addCommand`) composing existing
chokepoints only — no business logic in the verb beyond input-type detection.
Both Tier 1 (plugin) and Tier 2 (CLI) run the SAME `bin/cli/add.ts` path: Tier 1
surfaces the remap gate via `AskUserQuestion`; Tier 2 degrades to
`@clack/prompts` at a terminal. With no terminal nothing is asked: the
source is not remapped, and add says to run it again with `--remap` (the
source is not added twice). There is no `pensmith_add` MCP tool (the Tier-1
surface is THIS workflow body delegating to the same code — the compile/done
asymmetry precedent, keeping one workflow body per verb).

## Outputs

- `.paper/LIBRARY.json` — the new work merged by identifier (a work already
  held is not added again; a new work whose key is taken gets the next free
  one). `.paper/CITATIONS.bib` and `.ris` are written from it in the same
  update, with every other entry kept as it was.
- `.paper/sources/<key>.txt` — a PDF's text, kept beside the work (no step reads
  it yet: Pass 3 reads the open-access PDF a registry lists, not this file).
- On remap: each targeted section `PLAN.md` gains the citekey in
  `assigned_sources[]` (via `updateFrontmatter` inside `withLock` +
  `atomicWriteFile`). `status` and `verified_against_draft_hash` are byte-
  untouched (Pitfall 3 / A6).
- stdout — `added <citekey>` (and the remap count when sections were remapped).

## Body

> **LOCKED INVARIANT — assigned_sources-only remap (Pitfall 3 / A6).** The remap
> appends the citekey to each section's `assigned_sources[]` ONLY. It NEVER
> mutates `status` or `verified_against_draft_hash`. To rebuild the claim→source
> mapping for a section, the user runs `plan <N> --revise` — add does not touch a
> verified section's verdict.

1. **Detect input type + find the work's own record** (`bin/lib/source-hydrate.ts`):
   - **DOI** → the registry record for exactly that DOI, looked up as verify
     looks it up: Crossref, then DataCite, then doi.org content negotiation
     (arXiv's own DOIs from arXiv). A record for another DOI is refused
     (exit 2), and so is a DOI no registry holds, one registered with an
     agency that gives no metadata, or one no registry answered for, each
     saying which. An edited volume whose record names only editors is filed
     under them.
   - **arXiv ID** → the arXiv record.
   - **PDF** → bytes-only `extractPdfText`, then a DOI or arXiv ID printed in
     its opening (before any reference list) whose work's title and byline
     head the PDF (the byline next to the title, and nothing above it that
     could be another work's title: only page furniture such as a running
     head, a label or a permission notice, or prose, may be; a title that the
     extraction ran together is read by its letters, and a DOI that no
     registry holds is asked for again in up to two shorter forms, cut where
     a web address, a date or a word ran into it), else a Crossref title
     search (up to three lines chosen by their shape, never an e-mail
     address, a sidebar's field or a line under the title's byline) whose
     hit's whole title heads the PDF the same way and an author the opening
     names; two hits named alike are refused. A PDF whose identity is in
     doubt, a notice about a work (an erratum, a correction, a comment, a
     book review, a withdrawal), or a supplement, an appendix or a peer
     review file that reprints the work's title (a label such as
     "Supplementary Material" or "Peer Review File", its words run together
     or not, on a line of its own between the title and the abstract, above
     the title, or after the title on its line) is refused (exit 2). The
     reason names the label only where it stands on a line of its own between
     the title and the abstract. Add the work by its DOI instead,
     `pensmith add <doi>`, or, when the PDF prints no DOI or arXiv ID, from a
     `.bib` entry, `pensmith add refs.bib`.
   - **URL** → `httpFetch` (the http.ts chokepoint, with its SSRF guard) →
     PDF bytes go the PDF path; an HTML page's citation `<meta>` DOI goes the
     DOI path.
   - **.bib / .json** → each entry, by identifier, as it is written in the file.
   - Nothing found → the source is NOT added, and add exits 2.

2. **Merge into the library** (`bin/lib/library.ts`): by identifier (DOI,
   arXiv ID, PMID or ISBN), with the retraction cross-check on the work's own
   record; CITATIONS.bib and .ris are written from LIBRARY.json in the same
   update.

3. **Remap approval gate** (ERGO-06, approval-gates-default-on): remap when
   `--remap` is set OR (not `--yolo` AND the user confirms via the gate). When
   `--section`/`--slug` are supplied, remap that one section; otherwise iterate
   every section of the outline (`.paper/OUTLINE.json`). The remap is idempotent (a citekey already
   present is skipped) and touches ONLY `assigned_sources[]`.

4. **Shell fallback** (TIER-06 equivalence path): `pensmith add <doi|pdf|url>
   [--section <n> --slug <slug>] [--remap] [--yolo]`.

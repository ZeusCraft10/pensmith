# pensmith verify

> Verify citations + claims in one section. Per-section verb — touches ONLY
> `.paper/sections/<NN>-<slug>/` (TEST-09 section-isolation invariant).
>
> **D-13 LOCKED INVARIANT — Phase 3 verify path is 100% deterministic.**
> Zero LLM calls between Pass-1 fetch and `<sectionVerification>` write.

<capability_check>
required:
  - Task

degrade_if_missing:
  - if no Task: run sequentially (slower)
</capability_check>

## Overview

`pensmith verify <N>` is the third of the three per-section verbs (plan → write → **verify**).
It is the most safety-critical verb in the workflow: a single FABRICATED / MIS-CITED /
NOT_FOUND verdict escaping verify means a fabricated citation lands in the exported paper.

**Phase 3 stance (D-13 LOCKED)**: the verify path is 100% deterministic. The verdict is
produced by registry lookups and a word-by-word metadata comparison (Pass 1, step 4)
and a word-for-word quotation match (Pass-3 quote integrity, `bin/lib/verify/quote-match.ts`) alone. The dormant fuzzy-judge and quote-checker prompts
(Plan 05 hash-pins them) are calibrated for Phase 8 ambiguous-case tie-break only;
they MUST NOT be referenced, loaded, or executed from this body in Phase 3.

The implementation lives in `bin/cli/verify.ts` (created by Plan 07).

## Steps

1. (see Body below)

## Outputs

- `.paper/sections/<NN>-<slug>/VERIFICATION.md` — Pass-1 + Pass-3 narratives + overall verdict
- `.paper/sections/<NN>-<slug>/PLAN.md` — frontmatter status updated to `'verifying'` → `'verified'` | `'failed'` | `'unverifiable'` (D-08-AMENDED)

## Body

> **D-13 LOCKED INVARIANT — Phase 3 verify path is 100% deterministic.**
> NO LLM call SHALL be made between the Pass-1 fetch and the `sectionVerification` write.
> The dormant fuzzy-judge and quote-checker prompts exist (Plan 05 hash-pins them) but are
> DORMANT — calibrated for Phase 8 ambiguous-case tie-break only.
> Narration in VERIFICATION.md is built from template literals embedded in this body, NOT
> from any model call.
> Audit gate (BL-2): a CI-side regex grep on this file matches zero LLM-invocation patterns inside the `## Body` section. The exact regex lives in `.planning/phases/03-vertical-slice-one-section/03-06-PLAN.md` (verification block) and is enforced by the merge gate, not duplicated here (to keep this file inert under its own grep).

1. **Parse args**: `pensmith verify <N>` — `N` is the 1-based section number. Read `.paper/OUTLINE.md` to resolve the slug.

2. **Set status to `'verifying'`** (D-08-AMENDED LOCKED enum value): update the section's PlanFrontmatter `status: 'verifying'` via `bin/lib/frontmatter.ts updateFrontmatter()` (round-trip-safe per D-08).

3. **Read inputs**:
   - `<sectionDraft(n, slug)>` = `.paper/sections/<NN>-<slug>/DRAFT.md` — Markdown body with Pandoc `[@citekey]` tokens (D-21).
   - `<sectionPlan(n, slug)>` = `.paper/sections/<NN>-<slug>/PLAN.md` — for `assigned_sources` and the `verified_against_draft_hash` invalidation check.
   - **`.paper/CITATIONS.bib`** — canonical BibTeX (D-20), parsed through `bin/lib/citations.ts parseBibtex` (D-19 citation-js chokepoint). This file is the **single source of truth** for citation metadata at verify time; `LIBRARY.json` is NOT consulted at verify time.

4. **PASS 1 — Citation Integrity (DETERMINISTIC, VRFY-01)** — `bin/lib/verify/pass1.ts`, no LLM:
   - Extract every citation from DRAFT.md through `bin/lib/citation-grammar.ts` (Pandoc clusters, narrative `@key`, suppress-author `-@key`).
   - Where Pandoc is installed, read DRAFT.md with Pandoc too (`bin/lib/verify/pandoc-reading.ts`: `pandoc --sandbox --from markdown --to json`) and compare: a key Pandoc cites that the grammar missed is checked like any other; a quotation Pandoc prints (three or more words) that no grammar quotation holds where Pandoc prints it (found by its words running on in order, beside the words Pandoc prints around it; each place needs its own grammar quotation) → `UNPARSEABLE`, with the quotation and its line; a Pandoc that cannot read the draft → `UNPARSEABLE`. Without Pandoc, verify warns once that the cross-check did not run.
   - A citekey absent from `.paper/CITATIONS.bib` → `FABRICATED`. An entry with an empty title or no authors → `MIS-CITED`. A retraction recorded in the bib (`note = {RETRACTED}`) → `RETRACTED`, offline too.
   - Read the entry's identifiers, most reliable first: DOI (or a doi.org link in `url`), arXiv ID, PMID, ISBN (`bin/lib/verify/resolve.ts`). The ISBN of a chapter or a conference paper is its book's, so it is not looked up: such an entry with no other identifier is `UNRESOLVED`, saying so. An arxiv.org link in `url` that ends in a slash is read as the ID. An entry with none of these identifiers that prints exactly one arXiv ID in its `journal`, `note` or `howpublished` field (Google Scholar's `arXiv preprint arXiv:1412.6980`) is looked up by it, and the reason says which field it was read from; text that names two IDs gives none. Ask the registries that hold each: Crossref, then DataCite, then doi.org content negotiation for a DOI; the arXiv API; PubMed esummary; Open Library.
   - `FABRICATED` only when every registry asked answers "no such work" authoritatively. A registry that gives no answer (offline, timeout, 429, 5xx) → `UNRESOLVED`, which blocks and is retried on the next verify. An entry with no identifier, a book Open Library does not list, or a DOI registered with an agency that gives no metadata pensmith can read → `UNRESOLVED`, which verify again would not change. A malformed identifier → `MIS-CITED`.
   - Compare the entry with the record found (`bin/lib/verify/work-match.ts`): the title word by word (markup, case, spelling and a missing subtitle set aside, and, for a book Open Library lists, a series after the title and a subtitle worded otherwise unless that text may name a volume or an edition, as long as the main title, of two words or more, matches, and an entry that adds a volume or an edition to the title of a record that ends in a series, the series left out, is refused; a sub- or superscript in markup or TeX is part of its word; numbers must match; a PubMed record's own-language title, with its English translation as an alternative), the first author and every other named author (an organisation only against an organisation, or a name split into given and family that reads the same in full; a consortium the record lists only by its people counts when it calls itself one and the title prints its name in capitals, spells out its acronym, or prints its name whole as a name of two words or more, every word but the collective words at its end, backed by two capitals of its own in a sentence-case title (more of its other words in lower case than capitalised, articles, conjunctions and prepositions aside) or by a record of 50 people or more, as "at Daya Bay" with 271; otherwise the reason says to cite the people the record lists), the year within one (for a DataCite concept DOI, any year up to its latest version's, as the record does not date the first; for an Open Library book, any year up to one after the record's, with a note when it is more than one before it, as that date may be a later printing's), and a journal article's journal. Any mismatch → `MIS-CITED`, with each problem in the reason.
   - Retraction (`bin/lib/verify/retraction.ts`), read from the same record: a Crossref `updated-by` notice of type retraction, partial retraction, withdrawal or removal (or an `update-to` naming the work's own DOI, a retraction in place), PubMed's "Retracted Publication" type, or a "RETRACTED:" / "WITHDRAWN:" title label (which is not part of the title for the comparison above). When the record says nothing, OpenAlex `is_retracted` is asked about each DOI of the work until one is listed as retracted: the work's own DOI, then every other version the record names (the published version's DOI arXiv gives for a preprint, a DataCite record's `IsVersionOf`, `IsPreviousVersionOf` and same-work relations, or a Crossref record's `is-preprint-of`), and, for a record found by arXiv ID, the preprint's arXiv DOI. When the record of a work cited by its arXiv DOI names no other version (DataCite's may not yet, and doi.org's, read when DataCite does not answer, never does), arXiv's own record is asked for the published version's DOI, and OpenAlex about that. A DOI OpenAlex holds as not retracted does not end the asking, since it can hold a preprint apart from its retracted published version. No answer from OpenAlex, or from arXiv about the published version, never blocks, and the reason says which could not be asked. A retracted work → `RETRACTED` (blocking), unless the section's `ACKNOWLEDGEMENTS.json` holds an acknowledgement for that citekey and that work (`pensmith ack`, `workflows/ack.md`) → `RETRACTED_ACKNOWLEDGED` (not blocking; verify, compile and done warn). An expression of concern → `EXPRESSION_OF_CONCERN` (not blocking; they warn). Otherwise `OK`.

5. **Narrate Pass-1 results into VERIFICATION.md** via TEMPLATE LITERAL (no LLM): for each `pass1Result`, format as a Markdown table row:
   ```text
   | ${citekey} | ${verdict} | titleJW=${titleJW.toFixed(2)} authorJW=${authorJW.toFixed(2)} | ${reason} |
   ```
   The narration is mechanical string interpolation — no model call is issued. The table is appended to `VERIFICATION.md` under `## Pass 1 — Citation Integrity`.

6. **PASS 3 — Quote Integrity (DETERMINISTIC, VRFY-04 / VRFY-05)**:

   Quote extraction uses `bin/lib/quote-extractor.ts extractQuotes(draftMd)` (Plan 07 amendment — Codex HIGH #4 / OpenCode HIGH consensus #4) with these rules:
   - Block quotes (lines beginning with `> `): always included if word count >= 10.
   - Inline quotes (text wrapped in `"…"` or `"…"` or `'…'`): included only if the quote contains >= 10 words AND >= 60 characters.
   - Multi-paragraph block quotes: treated as one quote, word count = total.
   - Pandoc citation tokens (`[@citekey]`) stripped BEFORE counting words.
   - Quotes with fewer than 10 words are NOT extracted (the writer is responsible for inline-cite integrity at Pass-1 level for short attribution).

   For each extracted quote with an associated citekey:
   - **(a)** Read the entry's DOI as Pass 1 reads it (`workIdentifiers`, normalized through
     `bin/lib/doi.ts`: a doi.org link or a `doi:` prefix is the same DOI, and a DOI given only as a
     doi.org link in the `url` field counts). Find its open-access PDF links
     (`bin/lib/verify/source-text.ts`): OpenAlex's best open-access location and its other
     open-access locations first. When none of them gives text, Unpaywall's links not tried yet,
     when `PENSMITH_CONTACT_EMAIL` is set. A work with an arXiv ID (an `eprint` with
     `archiveprefix = {arXiv}`, an `arxiv` field, an arxiv.org link, or arXiv's own DOI) is then
     read from its arXiv PDF, `https://arxiv.org/pdf/<id>`: a work kept under its arXiv record
     (the computer-science preference) prints no DOI. If none gives the cited work's text →
     `verdict = 'PDF_UNAVAILABLE'`, with a reason that names what each source said (and says to
     set the email when it is unset).
   - **(b)** Fetch the first link that serves a PDF: bytes (`bodyBytes`, never the text body or the
     HTTP cache), through the SSRF guard, following redirects. A page served as HTML is not a PDF,
     and a damaged PDF that pdf.js cannot read is skipped; either way the next link is tried.
   - **(c)** Extract text: `extractPdfText(bytes)` (the `bin/lib/pdf-text.ts` chokepoint).
     If `text.replace(/\s/g, '').length < 50` → `verdict = 'TEXT_UNAVAILABLE'` (a scanned PDF).
     The PDF's opening is read for the cited work (`pdfIdentity`): it is the work when it prints the
     entry's title (as letters, run-together words aside) as a title of its own, with one of its
     authors named next to it and no other work's text or byline above it, nor a line that prints
     the title within longer text other than its running head or its own citation line. Another
     work's byline is two or more names or a name with initials anywhere above the title, or one
     name under another title: in sentence case, with a subtitle, or of three words or more in
     title case or capitals ("Rhythmic Attention Revisited" / "John Smith"). A title of two
     capitalised words ("Timing Matters") reads as a name, so the name under it is not caught.
     "By John Smith and Ann Other", or names with an email or an affiliation after them on their
     line, count too. Names listed under "Edited by:", "Reviewed by:" or "Academic Editor:" are a
     journal's editors and reviewers, not a byline: one name right under the label alone on its
     line, in any of those forms, and lower in the list one name with its affiliation or email on
     its line when each name above it, and a name the label gives on its line, has one too (two
     names on a line, or lower in the list a name with initials set otherwise, still read as a
     byline). A commentary's one-name byline set just as a listed name is reads as one, so that
     commentary is not caught. The citation line names only the work's authors before the
     title, as a reference names them, after a citation label ("Citation:", "To cite this
     article:") with no title (a short one in title case or capitals too, but for one that reads
     only as names, with no word such as "Why", "Beyond" or "Not": as two names, "Doe and Roe
     Revisited", or as one with initials, or of four words at most ending in a full stop, "Doe
     Revisited.") or heading such as "Evaluation of:", "Source:" or "Research Highlight" right
     above (its sidebar's dates, keywords, "Correspondence to:" line or a field's label alone on
     its line, such as "DOI:", may be, and so may editors and reviewers listed under "Edited
     by:" or "Reviewed by:", though a list with a name of three words or more, or one that reads
     as a byline as above, may leave the PDF unconfirmed), or with initials and only page
     furniture, no such heading, above. A reference to the work under another title or label is
     another work's. A PDF that does not print the title, or prints it under or within a
     supplement's, a peer review file's or a notice's heading ("A commentary on", "Discussion of",
     "Authors' reply to", "Re:", "Commentary: <title>", "Online Appendix to" over the title, or over
     the work's authors, a citation that names them, or "the article" or "the paper" ("the article
     entitled") and then its title, "Supplement to: <citation>"), or prints a supplement's, an
     appendix's or a peer review file's label alone on its line between the title and the abstract
     (or the first line of running text, where there is no abstract label or it comes after the
     first 30 lines of the opening), or after the title on its line after a colon or a dash
     ("Supplementary Material", "Online Appendix", "Supporting Information", "Peer Review File",
     "Response to Reviewers"; a bare "Appendix", "Supplement" or "Supporting data" under the title
     is no label; the same labels with their words run together, "SupplementaryInformation",
     count above, under or after the title when it is one word, and the abstract's label may stand
     past the first 30 lines of the opening; a line with white space or a mark between its words
     is read as it is spaced), is passed over and the next link is tried. A first page's footnote
     that its supplement is online ("... can be found online"), whole or broken after "to", a
     footnote's bold label (a marker alone on the line above it, or a line
     after it that goes on with "accompanies", "this article", a link or a DOI), and a contents
     entry whose page number follows it under a contents heading are no such heading. One that
     prints the title but not clearly as its own is kept, and read only when no link is confirmed.
   - **(d)** Else match: `matchQuote(quote, prepareSource(text))`. Every quoted word must appear in
     order; an ellipsis, a bracketed insertion, a left-out reference marker and PDF extraction
     noise are allowed. No spacing difference is taken at a negation, next to a listed word that
     makes another word with its neighbour, or where the quote joins two words the source spaces;
     any other run-together or split word is read as noise. A bracket at the quote's edge or by an
     ellipsis holds a negation only where the source words beside the quoted ones do. A marker the
     quotation keeps must stand at the same place in the source. Found → `'OK'`; else
     `'NOT_FOUND'`. In a PDF that could not be confirmed as the work, found → `'PDF_UNAVAILABLE'`
     (not verified), not found → `'NOT_FOUND'`.

   **Per-source Pass-3 status** (DETERMINISTIC, OpenCode HIGH #2 / Codex HIGH consensus #2 — 4-way discrimination):
   - If any quote has `verdict = 'NOT_FOUND'` → section Pass-3 FAILS for this source.
   - Else if all quotes are `'OK'` → section Pass-3 PASSES for this source.
   - Else if all quotes are `'PDF_UNAVAILABLE'` or `'TEXT_UNAVAILABLE'` → section Pass-3 is **UNVERIFIABLE** for this source (D-08-AMENDED `status: 'unverifiable'`).
   - Mixed (some `'OK'`, some `'PDF_UNAVAILABLE'`): per-source Pass-3 is **UNVERIFIABLE** overall (do NOT auto-promote to PASS — surface to writer so they can substitute a quote with available OA PDF backing).

7. **Narrate Pass-3 results into VERIFICATION.md** via TEMPLATE LITERAL (no LLM): for each `pass3Result`, format as a Markdown table row:
   ```text
   | ${quote.slice(0,40)}... | ${verdict} | levRatio=${ratio.toFixed(3)} |
   ```
   Appended under `## Pass 3 — Quote Integrity`.

8. **Compute overall verdict** (DETERMINISTIC, no LLM):
   - **PASS** iff every Pass-1 verdict is `'OK'` AND every Pass-3 verdict is `'OK'` (NO `'unverifiable'`, NO `'NOT_FOUND'`).
   - **UNVERIFIABLE** iff Pass-1 all `'OK'` AND Pass-3 has >= 1 `'unverifiable'` verdict AND zero `'NOT_FOUND'` verdicts → overall `status = 'unverifiable'` (D-08-AMENDED).
     **Phase 3 policy (CYCLE-3 MEDIUM REVIEWS CONVERGENCE)**: `'unverifiable'` does NOT block compile in Phase 3 (the README disclaimer per PRD §3 covers this), but DOES surface loudly in VERIFICATION.md so the writer knows. A future approval-gate phase (DEFERRED to Phase 7 'compile + export polish' per ROADMAP.md, when `pensmith compile` lands) will optionally add a `--strict` flag that escalates `'unverifiable'` to a compile-blocking error.
   - **FAIL** otherwise (any `'FABRICATED'` / `'MIS-CITED'` / `'NOT_FOUND'`).

9. **Write `<sectionVerification(n, slug)>`** = `.paper/sections/<NN>-<slug>/VERIFICATION.md` via `bin/lib/atomic-write.ts` (D-07 chokepoint) with:
   - `## Pass 1 — Citation Integrity` table (step 5 narration).
   - `## Pass 3 — Quote Integrity` table (step 7 narration).
   - `## Overall Verdict` line (step 8).
   - **D-13 LOCKED INVARIANT footer**: literal block `> This verification was produced by the deterministic Pass-1/Pass-3 algorithms. No LLM was invoked at verify time per D-13.`

10. **Update PlanFrontmatter** per D-08-AMENDED LOCKED enum:
    - **PASS** → `status: 'verified'`.
    - **UNVERIFIABLE** → `status: 'unverifiable'`.
    - **FAIL** → `status: 'failed'`.

    Set `verified_against_draft_hash = sha256(DRAFT.md)`. If the drafter is re-run, the hash changes, automatically invalidating this verification — the cycle-break between write and verify (D-08-AMENDED).

11. **Section-isolation invariant** (TEST-09): this verb MUST NOT touch any file outside `.paper/sections/<NN>-<slug>/`.

12. **Shell fallback** (TIER-06 equivalence path): `pensmith verify <N> [--yolo]`.

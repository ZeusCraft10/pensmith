# Second review, 2026-12-10: raw findings

`second-review-raw.json` holds 146 findings from a second independent review of the Phase 1 rebuild, frozen at commit `dcbd477`. Twenty-six finders ran (eight areas, each read for fail-open, fail-closed, security and regression); each finding carries the finder's own repro and evidence from the real CLI.

**These findings are unverified.** The review's dedup, adversarial verification and critic stages did not run. Many findings are duplicates of one another, the severities are the finders' own, and some may not reproduce on the current head. The finders rated 17 critical, 67 important and 62 minor.

Two kinds of finding are mixed in the file:

- Bugs with one clear fix (for example: `compile` merges footnote labels across sections; a retracted work cited by its arXiv DOI verifies OK). Tasks H13 and H14 of the Phase 1 plan take the integrity-critical ones, and each fix starts with a failing test that reproduces the finding.
- Gaps in what the citation and quotation readers recognise (more spellings of a citation typed as text, more quotation-mark styles, more negation words). These have no end, and how far the reader should go is an open owner decision.

Not run at all: the `tests` area, the regression lens for `packaging-docs`, and the three realistic-draft corpora (STEM, humanities, full journey).

The repro paths in the file point into a scratch folder of the review session and no longer exist; the commands and drafts quoted next to them are what to re-run.

## What tasks H13 and H14 took (2026-12-10)

Nineteen of the 146 findings were reproduced with a failing test and fixed. The numbers are 0-based indexes into `second-review-raw.json`.

| Task | Findings | What changed |
| --- | --- | --- |
| H13 | 70, 87, 94 | `compile` gives a footnote or link label that two sections share its own form in each section. Where it cannot do that safely (a shared label on a table row indented as code, or a table with no room in its columns) it refuses and names the section, label and line. The export refuses on Pandoc's duplicate-label warnings. |
| H13 | 60 | A work cited by its arXiv DOI is also asked about under its published version's DOI (from DataCite's related identifiers, or arXiv's own record when DataCite cannot be asked). A preprint that Crossref registers is asked about under the DOI its record names as `is-preprint-of`. |
| H13 | 68 | A `#refs` container in a draft blocks at `verify`, `compile` and `done`. |
| H13 | 88, 93, 105 | pensmith's own marks are read on the text an export is made from, before any format is produced, so a PDF is refused where the other formats were. |
| H13 | 21 | A second key inside one citation's brackets (`[@a, @b]`) is refused at `verify` with the advice to write `[@a; @b]`. |
| H13 | 69, 95 | The exported `.bib` and `.ris` keep each entry's own citekey. |
| H14 | 30, 67, 79, 104, 114, 139, 142, 143 | `revise` never swaps a sentence that quotes the flagged work. The verifier's reason is fenced in the revise prompt. A release runs the export tests with Pandoc and TeX required and refuses a tag that is not on `main`. `--help` lists every gate `--yolo` settles. |

The other 127 findings are still unverified and unfixed.

## Carried from the reviews of H13 and H14

The task reviews found these and left them open. None lets a FABRICATED, MIS-CITED or NOT_FOUND citation through `verify`; where a row says "fails closed" the paper is refused, not exported wrong.

- **Quotation cited through a footnote.** The reader does not attribute a quotation to a citation that stands in its footnote. `revise --yolo` can therefore swap that footnote's key, which leaves an invented quotation footnoted to a real work. This belongs to the open decision on how far the reader goes.
- **Label rewriting.**
  - A shared label on an indented row of a table that opens directly under another block (a fenced div opener, an HTML comment, a rule) is not refused. The Pandoc formats refuse the export afterwards; Markdown exports the mark as typed.
  - `--format md` runs no Pandoc, so it has no check for one label defined twice.
  - A note definition that opens a lettered, roman, `#.` or `(1)` list item is not read as one. A label in indented code inside a block quote is rewritten.
- **Own-mark scan.** The tool's name split by an HTML comment or across math `\text{}` still prints in a PDF or docx. It takes a deliberate construction.
- **Citekeys.** Keys with `#`, `%`, `~`, `<` or `>` pass `verify`, and Pandoc then cannot read them from the exported `.bib`, so docx, PDF and LaTeX exports are refused late (fails closed).
- **Crossref preprints.** The `is-preprint-of` check is tested against mock registries only. No live preprint and article pair that OpenAlex keeps apart was found to record.
- **`revise`.**
  - It still asks the model when only a removal can pass, which costs three calls under `--yolo` before it gives up (fails closed).
  - One refusal message advises a swap that is now always refused.
- **`done`.** It reads `.paper/EXPORT.json` only after the audit and the export confirmation. The new test for reading `config.toml` first does not prove "before the audit" in its `--yolo` case.
- **Reader shapes that block with an untrue reason (fail closed):** `![@a and @b]`, `^^[note]`, and an inline note directly after emphasis.

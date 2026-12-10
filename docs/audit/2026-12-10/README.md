# Second review, 2026-12-10: raw findings

`second-review-raw.json` holds 146 findings from a second independent review of the Phase 1 rebuild, frozen at commit `dcbd477`. Twenty-six finders ran (eight areas, each read for fail-open, fail-closed, security and regression); each finding carries the finder's own repro and evidence from the real CLI.

**These findings are unverified.** The review's dedup, adversarial verification and critic stages did not run. Many findings are duplicates of one another, the severities are the finders' own, and some may not reproduce on the current head. The finders rated 17 critical, 67 important and 62 minor.

Two kinds of finding are mixed in the file:

- Bugs with one clear fix (for example: `compile` merges footnote labels across sections; a retracted work cited by its arXiv DOI verifies OK). Tasks H13 and H14 of the Phase 1 plan take the integrity-critical ones, and each fix starts with a failing test that reproduces the finding.
- Gaps in what the citation and quotation readers recognise (more spellings of a citation typed as text, more quotation-mark styles, more negation words). These have no end, and how far the reader should go is an open owner decision.

Not run at all: the `tests` area, the regression lens for `packaging-docs`, and the three realistic-draft corpora (STEM, humanities, full journey).

The repro paths in the file point into a scratch folder of the review session and no longer exist; the commands and drafts quoted next to them are what to re-run.

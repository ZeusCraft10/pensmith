# Repairing a flagged citation

For a section whose verification failed on a citation: FABRICATED, MIS-CITED,
RETRACTED, or a quotation that is NOT_FOUND.

The stream hands out the repair as it does a plan: an `agent` action whose
worker proposes the change, then a `gate` action that puts it to the user. You
follow both as SKILL.md says. In a terminal the same step is `plan` with its
repair option, where it asks a model and needs an API key.

What it does:

- It takes one flagged citation at a time and proposes either another of the
  section's assigned sources or removing the citation. It never brings in a
  source the section was not assigned, or one that failed verification.
- The user sees the text before and after, with the verdict, and approves it or
  rejects it. Nothing in the draft changes without that, and words typed in the
  chat answer nothing.
- A misquotation is only removed, never moved to another source, and so is a
  sentence that quotes the flagged work.
- A removal leaves what is around the quotation: the rest of a note, the other
  rows of a table, the other items of a list. Where it cannot (a table's heading
  row is one case) the proposal is refused. The stop that follows says which line
  of the draft and what the quotation stands in there. Tell the user that: they
  edit that passage in the draft themselves. A terminal's refusal also quotes
  the start of the line.
- A repaired draft has to be verified again.
- One proposal is asked for, or up to three under a yolo the user typed, which
  also applies it unasked. It passes no verdict and keeps no retracted source.
- A repair that was rejected, or could not be used, is not proposed again for
  the same draft and verdicts until the user asks to try again.

The other ways on are the user's: change the citation in the draft in their own
editor, ask for the section to be drafted again (the row "redo section N" of
SKILL.md's table), or, for a retracted work the paper has to cite, ask to keep
it with their own reason. Never change the draft yourself to make a check pass.

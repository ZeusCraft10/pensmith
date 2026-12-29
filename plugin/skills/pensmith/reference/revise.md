# Repairing a flagged citation

For a section whose verification failed on a citation: FABRICATED, MIS-CITED,
RETRACTED, or a quotation that is NOT_FOUND.

In this alpha the repair is done in a terminal that Claude Code did not start.
You cannot run it here: the stream stops, and the stop's `user_can` entry names
the step, which is `plan` with its repair option. It asks a model, so in a
terminal it needs an API key. Tell the user the step and let them run it.

What it does there:

- It takes one flagged citation at a time and proposes either another of the
  section's assigned sources or removing the citation. It never brings in a
  source the section was not assigned.
- The user sees the text before and after and approves it, or rejects it.
  Nothing in the draft changes without that.
- A misquotation is only removed, never moved to another source, and so is a
  sentence that quotes the flagged work.
- A repaired draft has to be verified again.
- A repair that was rejected, or could not be used, is not proposed again for
  the same draft and verdicts.

The other ways on are the user's: change the citation in the draft in their own
editor, ask for the section to be drafted again (the row "redo section N" of
SKILL.md's table), or, for a retracted work the paper has to cite, ask to keep
it with their own reason. Never change the draft yourself to make a check pass.

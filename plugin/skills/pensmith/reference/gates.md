# Gates: the decisions only the user makes

For a `gate` or `ack` action, and for a stop that sends the user to a terminal
to decide something. The steps you follow are in SKILL.md; this says what each
decision is. The user answers it. You never do, and silence is not an answer.

| Gate | Asked in the step | Options in the dialog | What the user decides |
| --- | --- | --- | --- |
| `outline` | `outline` | Approve, Revise | The proposed sections, or a table they wrote in OUTLINE.md. Approve writes it. Revise writes nothing. |
| `research-scope` | `research` | Scope 1, Scope 2, Scope 3 (as many as there are) | Which search scope to search. |
| `research-candidates` | `research` | Keep recommended, Keep all, Keep none | Which found sources go into the library. Keep recommended is missing when none was recommended. |
| `revise` | `plan` | Apply, Reject | A citation repair, asked after the worker proposed it (see revise.md). |
| `export` | `done` | Export, Not yet | Whether to export the paper. |
| `gptzero-consent` | `done` | Do not send, Send | Whether the paper's text may be sent to GPTZero. |
| `ack` | `ack` | Do not keep it, Ask me later | Whether to keep a retracted source. Only a reason the user types keeps it. |

## Who can answer, and where

- Words typed in the chat answer nothing. In the dialog, typed words count only
  for the two research choices (naming scopes or sources) and as the reason of
  an `ack`. For every other gate, only an option counts.
- When pensmith's hooks keep a record of the session, the dialog's answer is
  taken from it (`capture` is `hook`).
- When they keep none (hooks switched off, for one), your report of the answer
  is taken for `outline`, `research-scope`, `research-candidates` and `revise`
  only (`capture` is `model_attested`), and Claude Code asks the user to allow
  that command. The `export`, `gptzero-consent` and `ack` decisions are then
  answered in a terminal that Claude Code did not start.
- A decision whose files changed since it was made is not applied. The step
  works it out again, or asks again with a new `ref`.

## Where no hook recorded the answer

Only where `capture` is `model_attested`: the option the user chose (their own
words, if they chose another answer) goes after the words of `then`, as one
argument in single quotes whatever it holds, as in `<then> 'Keep recommended'`.
The labels have spaces, and without the quotes the command takes the first word
and refuses it. An apostrophe inside the quotes is written `'\''`.

With an option in it, the command is not one of the commands that run without
asking: Claude Code asks the user to allow it, and shows it to them with the
option in it. Their yes there is theirs, so wait for it. A session with no one
to ask (plain `claude -p`) denies the command, and the question stays open: tell
the user so, and end the turn.

If it exited 2 and printed "not an option here" or "no option given", nothing
was recorded and the question is still open: the answer did not reach pensmith
as the option. Tell the user in one sentence that it did not, write the command
again with the label exactly as one of the action's `ask` options words it, and
run it once more. If that exits 2 as well, tell them what it printed and stop.
Never end the turn by saying the answer settled nothing when the command was
refused.

## What to show

- Show what the files in `show` say before you ask, as they are.
- A source marked retracted stays in the list of candidates so that the user
  sees it. Say so; do not drop it or choose for them.
- For `export`, show every warning and count before you ask: a quotation no
  source text could check, an acknowledged retraction, an expression of concern,
  that Pandoc is not installed. Never call the paper clean while one stands. The
  question is asked every time, also when nothing was found.
- Never acknowledge a retraction for the user or suggest a reason. When they ask
  to keep a retracted source, SKILL.md's table of what the user can ask for has
  the row, and the engine asks them for their own words.

## Related

- The questions about a new paper are not a gate: they come as a `converse`
  action, asked in conversation. A suggestion is only an offer, and an answer
  `submit` refuses is asked again.
- Adding a source part way through is the `add` step, which the user runs in
  their own terminal; you do not run it. It asks there whether to assign the
  source to sections, only adds to a section's assigned sources, and leaves a
  verified section's verdicts as they are.

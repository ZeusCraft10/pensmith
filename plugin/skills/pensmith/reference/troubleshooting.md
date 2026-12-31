# Troubleshooting

For an exit status or a stop you want explained, a permission dialog nobody
expected, or hooks that are off. What to do about an exit status or a stop is in
SKILL.md.

## Exit statuses

- 0: the step finished.
- 1: something unexpected failed. One exception: a refused answer at `submit`
  also exits 1, with a line of JSON.
- 2: blocked or refused: a verdict, a declined approval, bad input.
- 3: a decision is waiting for the user.

A registry that could not be reached gives UNRESOLVED, never OK.

In their own terminal, pensmith run with no command (or with the `next` verb)
takes step after step until it needs them, and its exit status is the last
step's. Inside Claude Code it is refused: the loop there is yours, one action at
a time.

## Stops

A stop's `reason` is `done` (nothing is left), `blocked` (something stands in
the way), `needs_user` (a file or a choice is theirs to fix), `needs_terminal`
(the step runs in their terminal) or `failed` (every answer the model gave was
refused). Its `message` says it in words, and `code` names it. These are the
stops of the loop:

| Code | What stopped |
| --- | --- |
| `exported` | The current draft is exported. |
| `stopped_after_research` | This paper's mode ends after research. |
| `state_unreadable` | The paper's state file cannot be read. |
| `library_unreadable` | The library file cannot be read. |
| `outline_invalid` | The list of sections has a problem. |
| `outline_table_unusable` | A table the user wrote in OUTLINE.md cannot be taken in. |
| `plan_unreadable` | A section's plan cannot be read. |
| `plan_status_unknown` | A section's plan has a status this version does not know. |
| `no_plan` | The plan of a section whose work was handed out is gone. |
| `plan_unusable` | The plan of a section whose work was handed out can no longer be read. |
| `plan_placeholder` | The plan of a section whose work was handed out is placeholder text now. |
| `no_source_in_library` | A section's work was handed out, and the library no longer holds its sources. |
| `placeholder_draft_no_model` | Placeholder text stands where a draft belongs, under a test setting. |
| `verify_could_not_check` | Verification stopped before it checked a citation. |
| `draft_cites_no_assigned_source` | A draft cites none of its sources. |
| `citation_typed_as_text` | A citation is typed as plain text and cannot be checked. |
| `revise_left_draft_unchanged` | The last repair changed nothing. |
| `unresolved_entry` | An entry no registry can confirm. |
| `unresolved_offline` | The network is off, so nothing was checked. |
| `compiled_draft_edited` | The compiled draft was edited by hand. |
| `section_not_in_outline` | The section asked for is not in the outline. |
| `nothing_to_retry` | No work had failed. |
| `nothing_to_acknowledge` | No retracted citation of that key. |
| `reason_no_longer_applies` | The paper changed after the user typed their reason to keep a retracted source, so it was not recorded. |
| `gate_needs_terminal` | A decision no answer in this session can settle. |
| `work_folder_refused` | The paper's folder is one the guard refuses (beneath a `.paper`-like folder, or a name with a backslash). |
| `action_failed` | Every answer to a piece of work was refused. |
| `router_error` | The next step could not be worked out. |

A step asked for by name can also stop because it is not due (the section is
already planned or drafted, or has no plan yet), with a `code` that is not in the
table; the `message` says which, and `user_can` what the user can do.

## Hooks switched off

With hooks off (`disableAllHooks`, or a bare session) nothing guards `.paper/`,
nothing is approved by the hook, so Claude Code may ask before commands and file
reads, and the dialog's answers are not recorded (see gates.md for what is then
taken). Do not write under `.paper/` because nothing stops you.

## The user's own permission rules on Write

Their rules come before the hook's approvals.

- With an `ask` rule on Write, Claude Code shows "Create file" for the worker's
  answer at every `agent` step ("from the pensmith:worker agent", OUTPUT.json),
  and for ANSWERS.json at the intake questions. Accepting edits for the session
  does not stop it. Their rule is the cause: without it the worker's file is
  saved with no question. After No, the step is not done, and the same agent is
  started again when the loop goes on. Tell them; do not write the file another
  way.
- With a `deny` rule on Write, neither the worker nor you has a Write tool: a new
  paper stops at intake, and a later one at its first `agent` step.
- A session with no one to ask (`claude -p`) denies what would have asked.

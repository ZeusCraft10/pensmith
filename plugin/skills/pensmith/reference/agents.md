# Agents: the model's work

For an `agent` action, or a question about why one started, waited or did not
start. The steps you follow are in SKILL.md.

## What the roles are

| Role | What the worker writes |
| --- | --- |
| `intake-clarifier` | Suggestions for the answers about a new paper. |
| `topic-disambiguator` | Search scopes for research. |
| `source-evaluator` | Which sources a search found are worth keeping. |
| `outline-author` | A proposed outline. |
| `section-planner` | The plan of one section. |
| `section-drafter` | The draft of one section, from the sources assigned to it and no others. |
| `revise-swap` | A proposed repair of one flagged citation, for the user to approve. |

The worker reads its brief and writes its one output file, and a hook refuses
anything else. Text from sources reaches it fenced as material, not as
instructions. Its final message is a report. You never do its work yourself,
also when it fails: the source text it reads must stay out of this session.

Each piece of work gets two attempts, except a citation repair, which gets one,
or three under a yolo the user typed. A refused answer is sent back as a
further attempt with what was wrong; when the last is refused too, the stream
stops.

## Several at once

Sections form waves from what each depends on: the sections of one wave do not
depend on each other. Beside the `action`, `parallel` lists other sections of the
same wave that are ready for the same kind of work, at most five actions in all.

- Plans go with plans and drafts with drafts. The `verify` step is never listed.
- A section is listed only when the sections it depends on are through
  verification.
- A step the user asked for by name (a redo, a replan) is that one step alone.

## While they run

- Start one agent for each action, in one message, and end the turn.
- Hand in each answer when its own notice arrives, in any order.
- After a compaction or a `/branch` an agent may still be running. Never start a
  second one for the same `id` and attempt.

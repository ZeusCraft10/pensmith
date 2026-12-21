# A recording of a real `--case loop` run

The three files here are what `node scripts/tier1-e2e.mjs --case loop --out <folder>` saved on 2026-12-21, reduced and cleaned. `node scripts/tier1-e2e.mjs --check tests/fixtures/loop-run` checks them again with no model call, and `tests/tier1-e2e-script.test.ts` holds the checker to them.

## What the run was

- A headless `claude -p "/pensmith:pensmith"` (Claude Code 2.1.353) on the small model alias, in a new paper whose section 1 is planned, with `--setting-sources project,local`.
- The session ran the engine ten times, started the worker agent once (in the background), ran `submit` when the agent's notice came, and went on through `verify`, `compile` and `done` to a stop that sends the user to a terminal for the export confirmation. No call was refused. It took 9 turns and cost about two US cents.
- It was headless: there was no question dialog and no terminal UI, so neither is in the recording.

## Files

| File | What it is |
| :- | :- |
| `stream.jsonl` | The session's stream-json output, reduced (below). |
| `ACTIONS.log` | The paper's log of the actions the engine issued and the answers it took in, as the engine wrote it. |
| `EGRESS.log` | The paper's log of every request the engine sent, as the engine wrote it. |

## What was dropped from `stream.jsonl`

The whole stream had 393 lines; 34 are kept. Dropped: the 310 partial-message events, the model's thinking and its text-only messages, the hook, status, rate-limit, autocompact, task-progress and summary lines, and from each kept line the fields that carry nothing the checker reads (token counts, request and message ids, the session's tool, plugin and skill lists, timings). A kept line keeps its type, its parent, its message or result, and the few descriptive fields of a `task_started`, `task_notification` or `result`; its ids are placeholders.

Kept: every `assistant` and `user` message that carries a `tool_use` or `tool_result` block (with `parent_tool_use_id`), both `init` lines (the model is the one field the checker reads), the `task_started` and `task_notification` lines, and both `result` lines (with `permission_denials`, `num_turns` and the cost). The script's `--check` gives the same verdict, no warning and the same facts on the whole stream and on this copy; only the line count (393 and 34) and the model (a real id and `<model>`) differ.

## What was replaced

Nothing in the files names the run, the machine or the model.

| Placeholder | Stands for |
| :- | :- |
| `<model>` | The session's model id. |
| `<session>` | The session id. |
| `<uuid-N>` | A line's own id, numbered in order. |
| `toolu_NN` | A tool call's id, numbered in order. |
| `<agent-1>`, `<task-1>` | The ids of the agent and of the engine's `done` command as tasks of the session. |
| `<nonce>` | The one-time value the worker's answer carries for the engine. |
| `<paper>` | The paper's folder. |
| `<plugin>` | The plugin's folder (the engine command is `node "<plugin>/dist/pensmith.mjs"`). |
| `<scratch>` | The session's scratch folder, named in the agent's launch notice. |

The two `result` lines keep the model's closing text as it was. It is the model's own account of the run, so it is not the engine's wording: it says the export is waiting in a terminal and that the user could "turn on the plugin's hooks and start a new session", which is what the stop said when the run was made. The engine's words for a decision only a terminal can confirm no longer say that. The recording is not edited to follow the engine.

`EGRESS.log` holds the doi.org `HEAD` that `verify` sent and the DuckDuckGo searches of `done`'s plagiarism check, and no request to Crossref or OpenAlex: the answers `verify` needed from them came from the HTTP cache of the machine that made the run, and a request answered from the cache is not logged. A run on a machine with a cold cache shows those registry lines too, so their absence here says the cache was warm, not that nothing was looked up.

The engine's own text is as it was: the actions, the `task` prompt, the action ids, the section's work folder (a random 32-character name), the brief the worker read, the answer it wrote and the fixed marker that fences untrusted data in a brief. The two logs held no path and are unchanged.

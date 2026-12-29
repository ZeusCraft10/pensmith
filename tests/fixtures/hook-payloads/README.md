# Recorded hook inputs

Each `.json` file here is the JSON that Claude Code gave one hook call on stdin. The hook tests feed these to the built hook scripts. Nothing here was written by hand or from memory, but for the two `sessionstart-fork` files (see "A branched session").

## How they were recorded

- **When and where:** on Linux, by two Phase 2 plan tasks. T01 recorded the first table below on 2026-12-11. T02 recorded the AskUserQuestion files of the second table on 2026-12-11, and the six whose name ends in `.cc346.json` on 2026-12-13. Three PreToolUse files of run M1 (acceptEdits, plan and multi-select) were cut from that run's log on 2026-12-13, after the task's review asked for them; the session itself is the one of 2026-12-11.
- **Claude Code version:** 2.1.341 for every recording whose name has no `.cc<version>` part. A name that ends in `.cc345.json` was recorded on 2.1.345, and one that ends in `.cc346.json` on 2.1.346.
- **How the session was driven:** a file with `.ui` in its name (`.ui.json`, `.ui.cc345.json`, `.ui.cc346.json`) comes from the real terminal UI, driven through tmux. Every other file comes from a headless run (`claude -p`).
- **The plugin:** a throwaway plugin named `pensmith`, with a `pensmith` skill that runs the loop, two small probe skills, one `worker` agent, a fake engine and hooks that write their stdin to a log. It is described in `docs/plans/phase-2-inputs/README.md`, and what T01 changed in it is in `spike-t01-hook-facts.md` beside that file. It is not pensmith's code. The fake engine names its work folders the way the plan does (`.paper/work/sections/<NN-slug>/<32 hex>/`).
- **The AskUserQuestion files** come from a session with that plugin in which a typed prompt told Claude to call AskUserQuestion with a question read from a file. Pensmith's engine did not issue those questions: see "The AskUserQuestion files" below.
- **Model:** the small model alias. No file holds a model id.

## What was changed after recording

Only the values below were replaced. Key order, key names and every other value are as recorded.

| Placeholder | Stands for |
| :- | :- |
| `{{PROJECT}}` | The project folder: the folder the session was started in. |
| `{{PLUGIN_ROOT}}` | The plugin's root folder. It appears only inside a Bash command. |
| `{{HOME}}` | The user's home folder. The Claude config folder is written `{{HOME}}/.claude`, also where the recording used a scratch config folder. |
| `{{PROJECT_SLUG}}` | The folder name Claude Code makes from the project path, under `projects/` in its config folder. |
| `{{SCRATCHPAD}}` | The value of `scratchpad_dir`, which only the terminal UI sends. |
| `{{SESSION_ID}}` | The session id. |
| `{{PROMPT_ID}}` | The id of the user prompt the call belongs to. |
| `{{TOOL_USE_ID}}` | The id of the tool call. |
| `{{AGENT_ID}}` | The id of the subagent run. |
| `{{MODEL}}` | The exact model id, where a payload carries one. |

- A path is a placeholder followed by a suffix with `/` separators, as Linux recorded it. A test that runs on Windows must turn the whole path into that system's form after it fills the placeholder.
- **Fill a placeholder in the parsed values, not in the file's text.** Parse the file first, then replace the placeholder inside each string value. A Windows path holds backslashes, and put into the raw text it would break the JSON or be read as an escape. `{{PROJECT}}` and `{{PLUGIN_ROOT}}` also sit inside longer strings: a Bash `command`, the Agent call's `prompt`, and the worker's `content`.
- The worker's `content` is itself JSON text, kept as one string. No hook parses it. A test that does must escape the path once more for that inner level.
- The action ids and the nonce inside the worker's `content` are the fake engine's, and so are the 32-character folder names under `.paper/work/sections/`. The folder name `0123456789abcdef0123456789abcdef` in `pretooluse-write-main-answers.json` was given in that run's prompt, which asked the main session to write that path. None of them opens anything.
- The text a model wrote (a draft, a tool call's `description`) is as recorded.

## Files recorded by T01

"Mode" is the session's permission mode, which the payload carries in `permission_mode`. "Run" is the name of the T01 run the file was cut from.

| File | Event | Tool, source or command | Caller | Mode | Run | Case |
| :- | :- | :- | :- | :- | :- | :- |
| `pretooluse-write-worker-output.json` | PreToolUse | Write | `pensmith:worker` | default | R1 | The worker agent writes its output file in its work folder. |
| `pretooluse-read-worker-brief.json` | PreToolUse | Read | `pensmith:worker` | default | R1 | The worker agent reads its brief. |
| `pretooluse-read-worker-outside.json` | PreToolUse | Read | `pensmith:worker` | default | R1 | The worker agent reads a file in the project root, because the brief told it to. |
| `pretooluse-read-main.json` | PreToolUse | Read | main | acceptEdits | G1 | The main session reads a paper file. |
| `pretooluse-write-main-draft.json` | PreToolUse | Write | main | acceptEdits | G1 | The main session writes a section draft with the Write tool. |
| `pretooluse-edit-main-outline.json` | PreToolUse | Edit | main | acceptEdits | G1 | The main session edits a paper file with the Edit tool. |
| `pretooluse-notebookedit-main.json` | PreToolUse | NotebookEdit | main | acceptEdits | G1 | The main session edits a notebook under `.paper/`. The path is in `notebook_path`. |
| `pretooluse-write-main-answers.json` | PreToolUse | Write | main | acceptEdits | G1 | The main session writes `ANSWERS.json` in a paper-level work folder. |
| `pretooluse-write-main-outside-paper.json` | PreToolUse | Write | main | acceptEdits | G1 | The main session writes a file outside `.paper/`. |
| `pretooluse-bash-next.json` | PreToolUse | Bash | main | default | R1 | The engine command with `next --json`, spelled as the skill gives it. |
| `pretooluse-bash-submit.json` | PreToolUse | Bash | main | default | R1 | The engine command with `submit <action id>`. |
| `pretooluse-bash-run-verify.json` | PreToolUse | Bash | main | default | R1 | The engine command with the verb and argument of a `run` action. |
| `pretooluse-bash-cd-prefix.json` | PreToolUse | Bash | main | default | M2a | Claude put `cd "<project>" &&` in front of the engine command. |
| `pretooluse-bash-two-chained.json` | PreToolUse | Bash | main | default | H1 | Claude chained two engine commands with `&&`. |
| `pretooluse-agent-worker.json` | PreToolUse | Agent | main | default | R1 | The main session starts `pensmith:worker` with the action's task text. |
| `sessionstart-startup.json` | SessionStart | startup | main | - | C2 | A new headless session. |
| `sessionstart-resume.json` | SessionStart | resume | main | - | C3 | `claude -p --resume <id>`. |
| `sessionstart-compact.json` | SessionStart | compact | main | - | C4 | `claude -p "/compact" --resume <id>`. |
| `sessionstart-startup.ui.json` | SessionStart | startup | main | - | C1 | A new session in the terminal UI. |
| `sessionstart-compact.ui.json` | SessionStart | compact | main | - | C1 | `/compact` typed in the terminal UI. |
| `sessionstart-clear.ui.json` | SessionStart | clear | main | - | C1 | `/clear` typed in the terminal UI. The session id was a new one. |
| `sessionstart-resume.ui.json` | SessionStart | resume | main | - | C1 | `claude --resume <id>` in the terminal UI. |
| `userpromptexpansion-slash-no-args.json` | UserPromptExpansion | `pensmith:pensmith` | main | default | R1 | `/pensmith:pensmith` with nothing after it. |
| `userpromptexpansion-slash-yolo-leading.json` | UserPromptExpansion | `pensmith:pensmith` | main | default | Y1 | `/pensmith --yolo <text>`. The bare name became `pensmith:pensmith`, and `--yolo` is the first word of `command_args`. |
| `userpromptexpansion-slash-other-skill.ui.json` | UserPromptExpansion | `pensmith:whoami` | main | default | C1 | Another skill of the same plugin, typed in the terminal UI. |
| `pretooluse-write-worker-output.cc345.json` | PreToolUse | Write | `pensmith:worker` | default | R1-345 | The first row again, on 2.1.345. |
| `pretooluse-read-worker-outside.cc345.json` | PreToolUse | Read | `pensmith:worker` | default | R1-345 | The third row again, on 2.1.345. |
| `pretooluse-write-worker-output.ui.json` | PreToolUse | Write | `pensmith:worker` | default | F4 | The first row again, from the terminal UI. It has `scratchpad_dir`. |
| `pretooluse-bash-next.ui.json` | PreToolUse | Bash | main | default | F4 | The `next --json` row again, from the terminal UI. It has `scratchpad_dir`. |

## The AskUserQuestion files, recorded by T02

Every file is from the terminal UI, where the dialog was on screen and the keys were sent through tmux. The caller is the main session in every file. "Run" is the name of the T02 run, which is not the T01 run of the same name. "Answer" is the value in `tool_response.answers`.

| File | Event | Mode | Run | Version | Answer | Case |
| :- | :- | :- | :- | :- | :- | :- |
| `pretooluse-askuserquestion-gate.ui.json` | PreToolUse | default | B1 | 2.1.341 | - | A question shaped like a gate: two options, single-select, and the question ends with a reference. The dialog was then shown. |
| `posttooluse-askuserquestion-gate-label.ui.json` | PostToolUse | default | B1 | 2.1.341 | `Approve` | The same call after Enter on the first option. The answer is that option's label. |
| `posttooluse-askuserquestion-gate-typed.ui.json` | PostToolUse | default | B1 | 2.1.341 | `Move section 4 before section 3` | The same question asked again. The user typed text in the row the dialog adds, and the typed text is the answer. |
| `pretooluse-askuserquestion-gate-acceptedits.ui.json` | PreToolUse | acceptEdits | M1 | 2.1.341 | - | The gate question in acceptEdits mode. The dialog was then shown. |
| `posttooluse-askuserquestion-gate-acceptedits.ui.json` | PostToolUse | acceptEdits | M1 | 2.1.341 | `Approve` | The same call after Enter on the first option, 25 seconds later. |
| `pretooluse-askuserquestion-gate-plan.ui.json` | PreToolUse | plan | M1 | 2.1.341 | - | The gate question in plan mode. The dialog was shown and waited 89 seconds. |
| `posttooluse-askuserquestion-gate-plan.ui.json` | PostToolUse | plan | M1 | 2.1.341 | `Approve` | The same call after Enter on the first option. |
| `pretooluse-askuserquestion-gate-bypasspermissions.ui.json` | PreToolUse | bypassPermissions | C1 | 2.1.341 | - | The gate question in bypassPermissions mode. The dialog was shown and waited 115 seconds. |
| `posttooluse-askuserquestion-gate-bypasspermissions.ui.json` | PostToolUse | bypassPermissions | C1 | 2.1.341 | `Revise` | The same call after the user chose the second option. |
| `pretooluse-askuserquestion-gate-auto.ui.json` | PreToolUse | auto | C2 | 2.1.341 | - | The gate question in auto mode. The dialog was shown and waited 109 seconds. |
| `posttooluse-askuserquestion-gate-auto.ui.json` | PostToolUse | auto | C2 | 2.1.341 | `Revise` | The same call after the user chose the second option. |
| `pretooluse-askuserquestion-multiselect.ui.json` | PreToolUse | acceptEdits | M1 | 2.1.341 | - | A multi-select question with three options. Its text ends with the same hand-written reference as the gate question. The dialog was then shown. |
| `posttooluse-askuserquestion-multiselect.ui.json` | PostToolUse | acceptEdits | M1 | 2.1.341 | `Section 1, Section 3` | The same call with two of the three options ticked. The answer is one string: the labels joined with a comma and a space. |
| `posttooluse-askuserquestion-gate-no-answers.ui.json` | PostToolUse | default | M3 | 2.1.341 | none: `answers` is `{}` | Another plugin's PreToolUse hook answered `allow` with an `updatedInput` that held the same questions and no answers. No dialog was shown. `tool_input` has no `answers` key and `tool_response` has no `annotations` key. Its PreToolUse half is the first row's file (see below). |
| `pretooluse-askuserquestion-gate.ui.cc345.json` | PreToolUse | default | V345 | 2.1.345 | - | The first row again, on 2.1.345. |
| `posttooluse-askuserquestion-gate-label.ui.cc345.json` | PostToolUse | default | V345 | 2.1.345 | `Approve` | The second row again, on 2.1.345. |
| `pretooluse-askuserquestion-gate.ui.cc346.json` | PreToolUse | default | V346 | 2.1.346 | - | The first row again, on 2.1.346. |
| `posttooluse-askuserquestion-gate-label.ui.cc346.json` | PostToolUse | default | V346 | 2.1.346 | `Approve` | The second row again, on 2.1.346. |
| `pretooluse-askuserquestion-gate-bypasspermissions.ui.cc346.json` | PreToolUse | bypassPermissions | C1-346 | 2.1.346 | - | The bypassPermissions row again, on 2.1.346. The dialog waited 100 seconds. |
| `posttooluse-askuserquestion-gate-bypasspermissions.ui.cc346.json` | PostToolUse | bypassPermissions | C1-346 | 2.1.346 | `Revise` | The same call after the user chose the second option. |
| `pretooluse-askuserquestion-gate-auto.ui.cc346.json` | PreToolUse | auto | C2-346 | 2.1.346 | - | The auto row again, on 2.1.346. The dialog waited 116 seconds. |
| `posttooluse-askuserquestion-gate-auto.ui.cc346.json` | PostToolUse | auto | C2-346 | 2.1.346 | `Revise` | The same call after the user chose the second option. |

What a test needs to know about these files:

- **The question is not a real gate's.** A prompt typed in the session told Claude to call AskUserQuestion with the JSON of a question file. The reference in it, `outline-3f9c2ab41d07`, was written by hand and opens nothing, and the section titles in the first description are made up. A test that needs a waiting gate builds the gate record so that its issued question, labels and descriptions equal the fixture's, or fills the fixture's question from its own gate and says so.
- **A PreToolUse file and the PostToolUse file listed after it are one tool call.** Both had the same tool-use id before it became the placeholder. A hook that records an answer only for a tool-use id it noted at PreToolUse must be fed the PreToolUse half first. Otherwise a case that expects nothing to be recorded passes for want of a noted id, whatever else is in the payload.
- **Two PostToolUse files share the first row's PreToolUse file.** The typed-text file and the no-answers file are each a call of their own, and their own PreToolUse inputs are not saved, because each one, with its placeholders in, is byte for byte `pretooluse-askuserquestion-gate.ui.json`. Both were built from the raw logs and compared with `cmp`. Feed that file before either of them.
- **A PreToolUse half can also be had from its PostToolUse file:** drop `tool_response`, `duration_ms`, `tool_input.answers` and `tool_input.annotations`, and set `hook_event_name` to `PreToolUse`. For the acceptEdits, plan and multi-select calls that gave the saved recording byte for byte. The saved files are the recordings, not this derivation.
- **Where the answer is.** `tool_response.answers` is an object keyed by the exact question text. In PostToolUse, `tool_input` carries the same `answers` object and an `annotations` object, which PreToolUse does not have. The no-answers file is the exception, as its row says.
- **No file exists for a call the tool refused.** A call with one option or with five was answered "Invalid tool parameters" with no dialog, and no hook was called for it. A question the user dismissed with Esc gave PreToolUse and no PostToolUse.
- **The sessions in bypassPermissions and auto mode** that these files come from were started with `--tools AskUserQuestion`, so no other tool existed in them. Two later sessions with every tool showed the same dialog and the same wait; no file was cut from those.
- **Runs M1 and M3 had that one tool as well.** So did M2, from which no file was cut. The acceptEdits, plan and multi-select files (M1) and the no-answers file (M3) therefore come from sessions in which AskUserQuestion was the only tool. Plan mode was seen in that one session only, on 2.1.341.

## A branched session

`/branch` in the terminal UI, and `--fork-session` with `--resume` or `--continue`, start a session with a new id whose SessionStart input has `source: "fork"`. The controller of the plan saw this four times on 2.1.358 on 2026-12-29 (three headless, one in the terminal UI), with a hook that has no matcher. No payload of those runs was saved. `sessionstart-fork.json` (headless) and `sessionstart-fork.ui.json` (terminal UI) were written by hand with the keys that were seen; their values are made up, and the order of their keys is not a recording's.

## What differs between the versions

On 2.1.345 a tool event has two more top-level keys than on 2.1.341: `model` and `context_window`. Nothing else differed in the one run that was repeated. On 2.1.346 the key set of an AskUserQuestion event equals that of 2.1.345. A hook must ignore keys it does not know.

The terminal UI adds `scratchpad_dir` to every event, and `model` to SessionStart for `startup`, `compact` and `fork` (which also has `session_title` there). A headless run sends `model` only for `compact`.

For a tool event that is the whole difference. The key sets of a worker's Write, a worker's Read, a Bash call and the Agent call were compared between a headless run (R1) and a terminal UI session (F4): the terminal UI has `scratchpad_dir` and nothing else differs.

## Files no hook reads

`pretooluse-agent-worker.json` is kept for reference. Pensmith's `hooks.json` has no row for the Agent tool, so no hook script is fed this file. It shows what the Agent call looks like when Claude follows the skill: `subagent_type` is `pensmith:worker`, `prompt` is the action's task text and nothing else, and there is no `model`.

## Adding a file

- Record it: run the throwaway plugin, take the hook's stdin from its log, and replace only the values in the table above.
- Name it `<event>-<tool or source>-<case>.json`, in lower case. Add `.ui` before `.json` for a recording from the terminal UI, and `.cc<version>` after that for one from another Claude Code version (`.ui.cc346.json`).
- A case with a Windows-shaped path is built from one of these files and labelled `synthetic` in the test that builds it. It is not saved here as a recording.
- Before committing, search the folder for an at sign, for the temporary, root and home folder prefixes of the recording machine, and for a model id. None may be left.

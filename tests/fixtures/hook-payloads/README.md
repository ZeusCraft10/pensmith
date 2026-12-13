# Recorded hook inputs

Each `.json` file here is the JSON that Claude Code gave one hook call on stdin. The hook tests feed these to the built hook scripts. Nothing here was written by hand or from memory.

## How they were recorded

- **When and where:** 2026-12-11, Linux, by Phase 2 plan task T01.
- **Claude Code version:** 2.1.341 for every file, except the two files whose name ends in `.cc345.json`, which were recorded on 2.1.345.
- **How the session was driven:** a file whose name ends in `.ui.json` comes from the real terminal UI, driven through tmux. Every other file comes from a headless run (`claude -p`).
- **The plugin:** a throwaway plugin named `pensmith`, with a `pensmith` skill that runs the loop, two small probe skills, one `worker` agent, a fake engine and hooks that write their stdin to a log. It is described in `docs/plans/phase-2-inputs/README.md`, and what T01 changed in it is in `spike-t01-hook-facts.md` beside that file. It is not pensmith's code. The fake engine names its work folders the way the plan does (`.paper/work/sections/<NN-slug>/<32 hex>/`).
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

## Files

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

## What differs between the two versions

On 2.1.345 a tool event has two more top-level keys than on 2.1.341: `model` and `context_window`. Nothing else differed in the one run that was repeated. A hook must ignore keys it does not know.

The terminal UI adds `scratchpad_dir` to every event, and `model` to SessionStart for `startup` and `compact`. A headless run sends `model` only for `compact`.

For a tool event that is the whole difference. The key sets of a worker's Write, a worker's Read, a Bash call and the Agent call were compared between a headless run (R1) and a terminal UI session (F4): the terminal UI has `scratchpad_dir` and nothing else differs.

## Files no hook reads

`pretooluse-agent-worker.json` is kept for reference. Pensmith's `hooks.json` has no row for the Agent tool, so no hook script is fed this file. It shows what the Agent call looks like when Claude follows the skill: `subagent_type` is `pensmith:worker`, `prompt` is the action's task text and nothing else, and there is no `model`.

## Adding a file

- Record it: run the throwaway plugin, take the hook's stdin from its log, and replace only the values in the table above.
- Name it `<event>-<tool or source>-<case>.json`, in lower case. Add `.ui` before `.json` for a recording from the terminal UI, and `.cc<version>` for one from another Claude Code version.
- A case with a Windows-shaped path is built from one of these files and labelled `synthetic` in the test that builds it. It is not saved here as a recording.
- Before committing, search the folder for an at sign, for the temporary, root and home folder prefixes of the recording machine, and for a model id. None may be left.

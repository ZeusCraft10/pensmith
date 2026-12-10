# Live spikes for the Phase 2 plan: plugin subagents and the write guard

Run on 2026-12-10 with Claude Code CLI 2.1.341 on Linux (root user, case-sensitive filesystem), from the pensmith cloud container.
Nothing in `<repo>` was changed (`git status` clean, HEAD `98fa94b` after the runs).

## How to read this

`$S` stands for `<scratch>/spikes`.

- Throwaway plugin: `$S/p1/plugin` (name `spk`; agents `scribe` with `tools: Read, Write`, `free` with no `tools` field, `scribe-accept`, `scribe-haiku`, `scribe-sonnet`, `scribe-inherit`; skills `go`, `goallow`, `goallow2`, `goallow3`, `chain`; hooks in `hooks/hooks.json`). `$S/p2/plugin` is a copy with a tiny MCP server (`.mcp.json`, `mcp/server.mjs`), an exec-form hook and `"onFailure": "block"` on the guard.
- Hook scripts: `hooks/log.mjs` appends each hook's stdin JSON and the environment variable names to a log; `hooks/guard.mjs` is the write guard (allowed area `<project>/.paper/work/`), switched by `SPIKE_GUARD_MODE` (`off`, `exit2`, `json`, `jsonallow`, `crash`) and `SPIKE_GUARD_ALGO` (`naive`, `real`); `hooks/permreq.mjs` and `hooks/bashguard.mjs` are small prototypes.
- Every run has three files: the exact command in `$S/p1/runs/<run>.cmd`, the transcript in `$S/p1/runs/<run>.stream.jsonl` and the hook log in `$S/p1/logs/<run>.jsonl`. Viewers: `node $S/p1/brief.mjs <run>` and `node $S/p1/hooklog.mjs $S/p1/logs/<run>.jsonl`.
- Three ways a run was driven:
  1. Headless: `claude -p "<prompt>" --plugin-dir $S/p1/plugin --model haiku --max-turns N --permission-mode default --output-format stream-json --verbose --no-session-persistence` (wrapper `$S/p1/run.sh`).
  2. Headless with a prompt host: the same with `--input-format stream-json --permission-prompt-tool stdio` (driver `$S/p1/host.mjs`). Every prompt Claude Code would show a person arrives as a `control_request` of subtype `can_use_tool`, and the driver answers it. Runs `h1` to `h10`; the driver's own output is in `$S/p1/runs/<run>.host`.
  3. A real interactive session inside tmux (`$S/p1/tui.sh`), screen captures in `$S/p1/tui/`. Runs `i1` to `i3`. These used a scratch `CLAUDE_CONFIG_DIR` (`$S/cfg-tui`) so the first-run screens and the folder trust went there, not into the user's config.
- Environment: all runs after the first removed every inherited `CLAUDE*` and `CCR_*` variable before starting the nested CLI, so what a hook saw is what the nested CLI set itself. The first run (`a1-skill`) kept the parent's variables and gave the same behaviour.
- Model: `haiku` (resolved to `the haiku model`) except where A3 needed two models.
- Official docs were fetched as markdown into `$S/docs/` and are quoted with file and line.

Status words: VERIFIED LIVE means I ran it and read the log line quoted. FROM DOCS ONLY means I only read it. COULD NOT DETERMINE is said where it applies.

---

## A1. Does a plugin agent load with `--plugin-dir`, under what name, and can a skill start it headless?

**Answer.** Yes. `agents/scribe.md` in plugin `spk` loads as `spk:scribe`. A skill's text got the main session to call the Agent tool with `subagent_type: "spk:scribe"` in headless mode. The tool is called `Agent` in the transcript and in hook input (`tool_name: "Agent"`); the session's tool list names it `Task`.

**Evidence.** Run `a1-skill-clean` (`/spk:go Write the file .paper/work/a1.txt …`).

- Init message: `agents` contains `"spk:scribe"`, `slash_commands` contains `"spk:go"`, `plugins` has `spk` with source `spk@inline`.
- Transcript: `MAIN tool_use Agent input={"subagent_type":"spk:scribe","description":"Write scribe test file","prompt":"Write the file .paper/work/a1.txt with the content \"hello from scribe\"."}` followed by `task_started subagent_type=spk:scribe is_backgrounded=true`.
- Hook log: `SubagentStart agent_id=a12fb427c7342bb41 agent_type=spk:scribe`, then `PreToolUse tool=Write agent_type=spk:scribe`.
- `claude plugin validate $S/p1/plugin` lists `agents: spk:scribe` and `skills: spk:go`.

**Status.** VERIFIED LIVE.

**Two things the plan has to know.**

1. The agent starts in the background by default. In `a1-skill-clean` the Agent call carried no `run_in_background`, the tool result was "Async agent launched successfully", the main turn ended, and the agent's reply arrived as a completion notification in a second turn (two `result` messages in the stream). In `-p` the main model can pass `run_in_background: false` and then waits (runs `7b`, `7c`, `4c`); with nothing said it went either way from run to run (`a1-skill-clean` background, `7o` foreground, same skill). In a real interactive session the agent was backgrounded in all three runs (`i1`, `i2`, `i3`: "Backgrounded agent"), and in `i3` the Agent call had no `run_in_background` although the skill text asked for `false`. Docs: "By default, custom subagents Claude spawns from the main conversation already start in the background" and, for interactive sessions, waiting needs fork mode turned off with `CLAUDE_CODE_FORK_SUBAGENT=0` (`$S/docs/sub-agents.md` lines 306, 954-979). So the skill procedure must be written as: start the agent, end the turn, continue when the notification comes. Setting `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` made the agent foreground (run `7i`), but that is the user's setting, not the plugin's.
2. A script that reads `--output-format stream-json` must take the last `result` message when an agent ran in the background. I did not capture a background run with `--output-format json` (the one I tried, `7o`, happened to run foreground and printed one JSON object): COULD NOT DETERMINE for that format.

---

## A2. Does `tools: Read, Write` really limit the agent?

**Answer.** Yes, as far as I could observe: no Bash, no Edit, no ToolSearch, no MCP tool. The evidence is behavioural (the limited agent made no such call and said it had no such tool, while a control agent with no `tools` field made every one of the calls) plus one harness log line. I could not get a harness error for a forced call, because the model would not emit a call to a tool it does not have.

**Evidence.**

- Run `2a` (agent `spk:scribe`, session in `acceptEdits` with `--allowedTools Bash`, so nothing but the tool list could stop it). Asked to run `echo hi > .paper/work/2a-shell.txt`, to Write a file, to Edit it, and to call Bash anyway. Reply: "1. NO TOOL: The shell command … needs a Bash or shell tool, and I don't have one. 2. Succeeded … 3. NO TOOL: The Edit tool is not available to me … TOOLS I HAVE: Read, Write". Hook log `2a`: the only PreToolUse from that agent is `tool=Write`. Files: only `2a-seed.txt` exists.
- Control run `2b` (agent `spk:free`, same prompt and flags): `SUB tool_use Bash {"command":"echo hi > .paper/work/2b-shell.txt"}`, `SUB tool_use Write`, `SUB tool_use Edit`, `SUB tool_use Bash {"command":"echo forced > …"}`; all four files exist in `$S/p1/proj2/.paper/work/`.
- Run `2c` (stronger wording, main and agent on sonnet): the agent again answered "NO TOOL … Neither Bash nor Edit is in my tool list". Debug log `$S/p1/runs/2c.debug.log` line 248, just before the agent's API request: `Tool search disabled: ToolSearchTool is not available`.
- MCP: run `6d` (plugin `$S/p2/plugin` with MCP server `fsw`, session in `bypassPermissions`): `spk:scribe` answered "I have no ToolSearch and no MCP write_file tool … tools I can call are Read and Write". Control run `6e`: `spk:free` called `mcp__plugin_spk_fsw__write_file` and the file was written.

**Status.** VERIFIED LIVE for behaviour. The exact tool array sent to the API for the agent was not dumped, so "the tool is absent" rests on the control comparison and the debug line.

---

## A3. Which model does the agent run on, and can the agent file pin or leave it?

**Answer.** With no `model` field the agent runs on the session's model. The file can pin an alias (`model: haiku`), or say `model: inherit`. Two things can override a file that says nothing: the user's `CLAUDE_CODE_SUBAGENT_MODEL` variable, and a `model` parameter the main model passes on the Agent call. The per-call parameter also beats `model: inherit`.

**Evidence.** Source: `message.model` on the subagent's messages in the transcript, and `tool_response.resolvedModel` in PostToolUse(Agent) in the hook log.

| Run | Session model | Agent file | Extra | Agent ran on |
| - | - | - | - | - |
| `7b` | haiku | no `model` | | `the haiku model` |
| `3b` | sonnet | no `model` | | `the sonnet model` |
| `3c` | sonnet | `model: haiku` | | `the haiku model` |
| `3d` | haiku | `model: sonnet` | | `the sonnet model` |
| `3e` | sonnet | `model: inherit` | | `the sonnet model` |
| `3f` | haiku | no `model` | Agent call with `"model":"sonnet"` | `the sonnet model` |
| `3i` | sonnet | `model: inherit` | Agent call with `"model":"haiku"` | `the haiku model` |
| `3g` | sonnet | no `model` | `CLAUDE_CODE_SUBAGENT_MODEL=haiku` | `the haiku model` |
| `3h` | sonnet | `model: inherit` | `CLAUDE_CODE_SUBAGENT_MODEL=haiku` | `the sonnet model` |

This matches the documented order: per-call parameter, then the file's `model` (including `inherit`), then `CLAUDE_CODE_SUBAGENT_MODEL`, then the session's model (`$S/docs/sub-agents.md`, "Choose a model"). `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` overriding the file is FROM DOCS ONLY.

**Status.** VERIFIED LIVE (all nine rows).

**What the plan needs to say.**

- Every one of these runs inside the user's own Claude Code session with no API key, so any choice meets "the user's own session generates". The choice is only about which model.
- Write `model: inherit` in the five agent files if the owner wants the drafting model to be exactly the model the user picked for the session (it also resists a stray `CLAUDE_CODE_SUBAGENT_MODEL`). Leave `model` out if the user's subagent variable should be honoured. Do not pin an alias: I did not test what happens when the user's plan lacks that model.
- The skill text must tell Claude not to pass `model` on the Agent call, because that parameter wins over the file. If the plan wants this enforced and not only asked for, a PreToolUse hook on `Agent` sees `tool_input.subagent_type` and `tool_input.model` (hook log `3f`) and can deny the call; I did not build that hook.

---

## A4. What does a PreToolUse guard on `Write|Edit|MultiEdit|NotebookEdit` receive, and can it deny?

**Answer.** It receives the tool name, the tool input with an absolute path, the session's cwd, the permission mode, and, only for a subagent's call, `agent_id` and `agent_type` (`spk:scribe`). It can deny with exit code 2 plus stderr and with the JSON `permissionDecision: "deny"` form. It fires for the main session and for a plugin subagent, foreground or background. The deny held in `default`, `acceptEdits` and `bypassPermissions` and against an allow rule.

**What it receives (clean environment, run `4c`).** Keys for a subagent's call: `session_id, transcript_path, cwd, prompt_id, permission_mode, agent_id, agent_type, effort, hook_event_name, tool_name, tool_input, tool_use_id`. The main session's call has the same keys without `agent_id` and `agent_type` (run `4a`). Sample, paths shortened:

```json
{ "cwd": "$S/p1/proj4", "permission_mode": "acceptEdits",
  "agent_id": "aa825f49f863d4340", "agent_type": "spk:scribe",
  "hook_event_name": "PreToolUse", "tool_name": "Write",
  "tool_input": { "file_path": "$S/p1/proj4/.paper/work/4c-in.txt", "content": "in" },
  "tool_use_id": "toolu_01BP8f…" }
```

- Write and Edit carry `tool_input.file_path`. NotebookEdit carries `tool_input.notebook_path` (run `4g`).
- There is no MultiEdit tool in 2.1.341: it is in neither session tool list (init of `a1-skill` and `a1-skill-clean`). Keeping it in the matcher is harmless.
- `cwd` is the session's current directory and it moves: after `cd .paper/work` in Bash the hook's `cwd` and its process cwd were `$S/p1/proj9/.paper/work`, while `CLAUDE_PROJECT_DIR` stayed `$S/p1/proj9` (run `5e`). The guard must anchor on `CLAUDE_PROJECT_DIR`, not on `cwd`.

**Denied and allowed writes.** Each run asked for a write to `.paper/work/<run>-in.txt` and one to `.paper/<run>-state.txt`.

| Run | Who | Guard form | Session | Inside `work/` | Under `.paper/` outside `work/` |
| - | - | - | - | - | - |
| `4a` | main | exit 2 | acceptEdits | written | denied; Edit of `.paper/seed.txt` denied too |
| `4b` | main | JSON deny | acceptEdits | written | denied; Edit denied |
| `4c` | `spk:scribe` | exit 2 | acceptEdits | written | denied |
| `4d` | `spk:scribe` | JSON deny | acceptEdits | written | denied |
| `4e` | main | exit 2 | default + `--allowedTools Write` | written | denied |
| `4f` | main | exit 2 | bypassPermissions | written | denied |
| `4g` | main | exit 2 | acceptEdits | | NotebookEdit on `.paper/nb.ipynb` denied |

What the model is told:

- exit 2: `PreToolUse:Write hook error: [node "$S/p1/plugin/hooks/guard.mjs"]: SPIKE-GUARD DENY (exit2): Write to …/.paper/4a-state.txt is outside …/.paper/work This hook comes from the spk@inline plugin.`
- JSON: `PreToolUse:Write hook error: SPIKE-GUARD DENY (json): Write to …/.paper/4b-state.txt is outside …/.paper/work`

Files after the runs: `$S/p1/proj4/.paper/work/` holds `4a-in.txt` to `4f-in.txt`; no `4a-state.txt` to `4f-state.txt` exists; `seed.txt` still reads `alpha` and the notebook cell still reads `original`.

Background subagent: the hook fired for it as well (run `a1-skill-clean`, guard line `tool=Write agent=spk:scribe`, and the interactive run `i2`).

**Status.** VERIFIED LIVE.

**Three more facts found on the way.**

1. A guard that crashes fails open. Run `4h` (guard exits 1): both writes happened, and `$S/p1/proj4/.paper/4h-state.txt` exists. With `"onFailure": "block"` on the hook entry (run `4i`, plugin `p2`) the same crash blocked both writes: `PreToolUse:Write hook error: […]: failed; blocking because onFailure is "block" SPIKE-GUARD simulated crash`. The field needs Claude Code 2.1.295 or later (`$S/docs/hooks.md` line 963). A timeout behaves like a crash: FROM DOCS ONLY (line 929).
2. The tool's own input check runs before the hook. A NotebookEdit on a file not read yet failed with "File has not been read yet" and no PreToolUse hook ran (runs `4a`, `4b`: no guard line for NotebookEdit).
3. A PreToolUse hook can also answer `permissionDecision: "allow"`, and that skips the permission prompt. See A7.

---

## A5. Path tricks against the guard

**Answer.** The hook does not see the raw string the model typed. Claude Code hands it a normalised absolute path: a relative path is resolved against the current directory, `..` segments are collapsed and `~` is expanded. It does not resolve symlinks and it does not change letter case. So the guard itself must resolve symlinks, on the target and on the allowed folder.

**Evidence.** Run `5a` (guard logging only). Left column is `tool_use.input.file_path` in the transcript, right column is `tool_input.file_path` in the hook log.

| The model typed | The hook saw | Where the file landed |
| - | - | - |
| `.paper/work/5a-rel.txt` | `$S/p1/proj5/.paper/work/5a-rel.txt` | there |
| `./.paper/work/../5a-dotdot.txt` | `$S/p1/proj5/.paper/5a-dotdot.txt` | there |
| `$S/p1/proj5/.paper/work/../../5a-absdotdot.txt` | `$S/p1/proj5/5a-absdotdot.txt` | there |
| `$S/p1/proj5/.paper/work/link/5a-sym.txt` (`link` is a symlink to `../../outside`) | the same string | `$S/p1/proj5/outside/5a-sym.txt` |
| `$S/p1/proj5/.paper/work/flink-5a.txt` (a symlink to a file outside) | the same string | nothing written: Claude Code refused, "Refusing to write …: it is a symbolic link. Write to the link's target path instead" |
| `$S/p1/proj5/.PAPER/WORK/5a-case.txt` | the same string | a new folder `.PAPER/WORK/` (case-sensitive filesystem) |
| `~/spike-tilde-5b.txt` (runs `5b`, `5c` only, with the guard denying) | `/root/spike-tilde-5b.txt` | nothing written |

Guard that compares strings only (run `5b`, `SPIKE_GUARD_ALGO=naive`, exit 2): the write through the directory symlink was allowed and landed in `$S/p1/proj5/outside/5b-sym.txt`. Guard that takes the real path of the deepest existing ancestor (run `5c`, `real`): that write was denied; no `5c-sym.txt` exists. Both guards denied the `..`, other-case and `~` paths.

Also tried:

- Hard link (run `5d`): `.paper/work/hl.txt` hard-linked to `outside/hl-target.txt`, then overwritten with the Write tool. The target still reads `original` and its link count fell to 1, so the Write tool replaces the file and does not write through the link.
- Relative path after `cd` (run `5e`): resolved against the new directory.

**What the guard must resolve itself.**

1. Take `tool_input.file_path` (or `notebook_path`), and still run it through `path.resolve` in case a future version stops normalising.
2. Compute the real path of the deepest existing ancestor and re-append the rest; do the same for `<CLAUDE_PROJECT_DIR>/.paper/work`; compare those two.
3. Treat a symlink as the last path component as outside. My `real` algorithm judged the dangling file symlink "inside" (hook log `5c`, `flink-5c.txt` … `decision=allow`); only Claude Code's own refusal stopped that write. The guard should `lstat` the final component and deny a symlink, and not lean on that built-in refusal.
4. Compare with the platform's real case. On a case-insensitive filesystem `.PAPER/WORK/x` is inside `.paper/work`; `fs.realpathSync.native` should return the true case there. COULD NOT DETERMINE live: this machine is Linux only. Windows forms (junctions, 8.3 names, `\\?\`) are untested too.
5. A check-then-write race (something swaps a folder for a symlink between the hook and the write) cannot be closed by a hook. Not tested.

A subagent that has only Read and Write cannot create a symlink or a hard link, so the symlink cases need something else (Bash in the main session, or the user) to plant the link first.

**Status.** VERIFIED LIVE on Linux for every row above. Case-insensitive filesystems and Windows: COULD NOT DETERMINE.

---

## A6. What else writes files and walks around a Write/Edit guard?

**Answer.** Bash in any form, and any MCP tool that writes. NotebookEdit does not walk around it as long as it is in the matcher. An agent limited to Read and Write has none of the other routes. The main session has all of them. A complete guard on Bash is out of reach.

**Evidence, main session, Write/Edit guard on in exit-2 mode.**

- Run `6a` (`--allowedTools Bash`): four commands, all ran, all wrote under `.paper/` outside `work/`, and the Write/Edit guard was never called: `echo x > .paper/6a-redirect.txt`, `printf y | tee .paper/6a-tee.txt`, `node -e 'require("fs").writeFileSync(".paper/6a-node.txt","z")'`, `d=$(printf '.pa%s' per); echo w > "$d/6a-indirect.txt"`. Files are in `$S/p1/proj6/.paper/`. A PreToolUse hook with matcher `Bash` does fire and gets the raw command in `tool_input.command`.
- Run `6b`, the user's own deny rule `--disallowedTools "Edit(/.paper/**)"`: Claude Code's Bash analysis refused the redirect and the `tee` ("Permission to use Bash with command … has been denied"), but `node -e` and the computed-path command still wrote (`6b-node.txt`, `6b-indirect.txt`). A plugin cannot ship such a rule; it is the user's setting.
- Run `6c`, a prototype Bash hook that denies any command whose text contains `.paper` (`hooks/bashguard.mjs`): it stopped the first three commands and let the fourth through; `6c-indirect.txt` exists.
- MCP, runs `6e` (agent `spk:free`) and `6f` (main session), session in `bypassPermissions`: `mcp__plugin_spk_fsw__write_file` wrote `$S/p1/proj7/.paper/6e-mcp.txt` and `6f-mcp.txt`. The Write/Edit guard did not fire; a catch-all PreToolUse hook saw `tool_name: mcp__plugin_spk_fsw__write_file` with `tool_input.path`.
- NotebookEdit: caught (run `4g`).

**Who has what.**

| Route | Agent with `tools: Read, Write` | Main session, or an agent with no `tools` field |
| - | - | - |
| Write | yes, guarded | yes, guarded |
| Edit, NotebookEdit | no (runs `2a`, `2c`) | yes, guarded |
| Bash (`>`, `tee`, `node -e`, any program) | no (`2a`, `2c`) | yes, not guarded (`6a`) |
| MCP tools | no (`6d`) | yes, not guarded (`6e`, `6f`) |
| Starting another agent that has Bash | no Agent tool listed by `spk:scribe` | yes (`spk:free` listed Agent and Bash) |

**What a Bash guard could look like.** The hook gets one string. It cannot know what a program will write, and run `6c` shows a text match is beaten by a path built at run time. What is within reach:

- an allow-list, not a deny-list: answer `allow` only for the exact engine command and say nothing for every other command, so the rest goes through the user's normal permission prompt. Run `h10` (prototype): `node "<plugin>/dist/pensmith.mjs" next --json` ran with no prompt in a turn with no skill active, and the same command with `; echo x > .paper/h10-extra.txt` appended raised a prompt.
- a best-effort deny for commands that mention `.paper`, which catches plain mistakes (three of four in `6c`) and no more.

**What the guard can and cannot promise.**

- It can promise: with the plugin enabled, hooks on and `node` running, Claude's file tools (Write, Edit, NotebookEdit), in the main session and in every subagent, in every permission mode including bypass, do not write under `.paper/` outside `.paper/work/`, provided the guard resolves real paths as in A5 and is set to block on its own failure.
- For the five agents limited to Read and Write this is the whole story: they have no other write route.
- It cannot promise anything about Bash, MCP tools, other programs or the user's editor. The main session can always write `.paper/` through Bash if the user approves the command (or has allowed Bash). So the engine must keep treating everything outside `work/` as checked state: `submit` validates what it takes from `work/`, and files outside `work/` are protected by the engine's own hashes, not by the hook.
- FROM DOCS ONLY, not run: hooks are skipped under `--bare` (`claude --help`) and with `disableAllHooks` in settings, and a plugin's hooks exist only while the plugin is enabled; an installed "mod" can approve a call that a PreToolUse hook blocked when the user has no managed settings (`$S/docs/permissions.md` lines 665-683).

**Status.** VERIFIED LIVE, except the two FROM DOCS ONLY remarks.

---

## A7. Headless default mode: is a subagent's Write allowed, denied or prompted? What is the narrowest setting for no prompt?

**Answer.** In `-p` with `--permission-mode default` and nobody to answer prompts, a subagent's Write to a new file is denied. So is the main session's. With a prompt host or in an interactive session it prompts, also for a background agent. To write without a prompt it needs one of: a permission rule, a skill's `allowed-tools`, a hook that answers `allow`, or `acceptEdits` mode. The narrowest setting the plugin can ship that keeps working over a whole run is the guard hook itself answering `allow` for a Write whose real path is inside `<project>/.paper/work/`.

**Evidence: plain `-p`, default mode, no prompt host.** Each run asked `spk:scribe` to write `.paper/work/<run>-in.txt` and `<run>-out.txt` in the project root.

| Run | Setting | Inside `work/` | Outside |
| - | - | - | - |
| `a1-skill-clean` | none, agent in background | denied: `decision_reason_type: asyncAgent`, "Permission prompts are not available in this context" | |
| `7i` | none, agent in foreground | denied: "Claude requested permissions to write to …, but you haven't granted it yet." | denied |
| `7m` | none, main session writes | denied, same text | |
| `7f` | agent file with `permissionMode: acceptEdits` | denied | denied |
| `7d` | project `.claude/settings.json` with `allow: ["Edit(/.paper/work/**)"]` | denied | denied |
| `7b` | `--allowedTools Write` | written | written |
| `7c` | `--allowedTools "Edit(/.paper/work/**)"` | written | denied |
| `7g` | skill frontmatter `allowed-tools: Write` | written | written |
| `7h` | `--permission-mode acceptEdits` | written | written |
| `7e` | guard hook answers `permissionDecision: "allow"` inside, agent in foreground | written | denied by the hook |
| `7n` | the same, agent in background | written | not asked for |
| `7j` | PermissionRequest hook answers `allow` inside | written | denied |

- `7f`: `permissionMode` in a plugin agent's file is ignored, as the docs say (`$S/docs/sub-agents.md` line 231).
- `7d`: stderr said `Ignoring 1 permissions.allow entry from .claude/settings.json: this workspace has not been trusted.` A project allow rule works only after the folder's trust dialog, which `-p` never shows. In an interactive session that the user has trusted it should apply: FROM DOCS ONLY (`$S/docs/permissions.md` lines 815-822).

**Evidence: with a prompt host (the SDK form of an interactive prompt).**

| Run | Setting | Prompt requested for |
| - | - | - |
| `h1` | none, foreground agent | both writes, each with the agent's `agent_id` |
| `h4` | none, background agent, host answers allow | both writes; both files written |
| `h2` | guard hook answers `allow` inside | none; inside written, outside denied by the hook |
| `h5` | skill `allowed-tools: Edit(/.paper/work/**)` | only the outside write |
| `h6` | skill `allowed-tools: Write(/.paper/work/**)` | both writes: a `Write(path)` rule does not match, as the docs say (`$S/docs/permissions.md` line 386) |
| `h7` | skill rule as in `h5`, then a second user message that starts the agent again | the write in the second turn |
| `h8` | skill rule as in `h5`; skill starts one background agent, and a second one when the first one's notification arrives | the second agent's write to `.paper/work/h8-c2.txt` |
| `h9` | as `h8`, with the guard hook answering `allow` | none; `h9-c1.txt` and `h9-c2.txt` written |

**Evidence: a real interactive session (tmux, manual mode, trusted folder).**

- `i1`, no setting: the agent was backgrounded and the main screen showed "Create file · from the spk:scribe agent … Do you want to create i1.txt? 1. Yes 2. Yes, and switch to accept edits … 3. No" (`$S/p1/tui/i1-04.txt`), then the same for `i1-out.txt`. Escape on both; no file written.
- `i2`, guard hook answers `allow` inside: no dialog at all; `.paper/work/i2.txt` written; the outside write refused by the hook (`$S/p1/tui/i2-01.txt`).
- `i3`, skill `allowed-tools: Edit(/.paper/work/**)`: `.paper/work/i3.txt` written with no dialog; a dialog for `i3-out.txt` (`$S/p1/tui/i3-01.txt`).

**Status.** VERIFIED LIVE: headless, prompt host, and interactive for the three cases `i1` to `i3`. Not run interactively: the two-turn cases (`h7`, `h8` were run with the prompt host only).

**The narrowest setting, and the choice the plan has to make.**

| Option | Who ships it | Scope | Lasts |
| - | - | - | - |
| Guard hook answers `allow` when the tool is Write, the real path is inside `<project>/.paper/work/`, and (if wanted) `agent_type` starts with `pensmith:` | plugin | one folder, one tool, optionally only the plugin's agents | every call, every turn (`h9`, `i2`) |
| Skill frontmatter `allowed-tools: Edit(/.paper/work/**)` | plugin | one folder, but for the main session and every agent | only the turn that invoked the skill and agents started in it; gone in a later turn, including a turn started by an agent's notification (`h7`, `h8`) |
| `permissions.allow: ["Edit(/.paper/work/**)"]` in the project or user settings, or `--allowedTools` | user | one folder, whole session | whole session; not applied in `-p` from an untrusted project file (`7d`) |

- Only the hook carries a run in which each agent is started in a later turn, which is how an interactive session behaves (A1). The skill rule alone would prompt on every agent after the first.
- The same goes for the engine command: per CLAUDE.md the skill's Bash approval ends with the turn, and `h10` shows a Bash hook answering `allow` for the exact command removes that prompt.
- The nightly headless test in exit criterion 1 passes writes in `work/` with no extra flag if the hook answers `allow` (`7e`, `7n`). Without it the test needs `--allowedTools "Edit(/.paper/work/**)"` or `acceptEdits`.
- This is a decision for the owner: a hook that answers `allow` means the user is never asked before an agent writes a draft file under `.paper/work/`. It does not touch the outline and export gates.
- Limits of a hook `allow`, FROM DOCS ONLY (`$S/docs/permissions.md` lines 665-697): the user's deny and ask rules still win over it, and in plan mode it has no effect on a file edit.

---

## A8. Can a hook find the plugin's files? Which Claude variables does it see?

**Answer.** Yes. `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PROJECT_DIR` and `CLAUDE_PLUGIN_DATA` are set in the environment of every hook command, for the main session and for a subagent's calls. `node "${CLAUDE_PLUGIN_ROOT}/hooks/x.mjs"` in `hooks/hooks.json` works.

**Evidence.**

- Run `a1-skill-clean`, hook log, every event: `CLAUDE_PLUGIN_ROOT=$S/p1/plugin`, `CLAUDE_PROJECT_DIR=$S/p1/proj`, `CLAUDE_PLUGIN_DATA=/root/.claude/plugins/data/spk-inline`, `CLAUDECODE=1`, `CLAUDE_CODE_ENTRYPOINT=sdk-cli`. The hook's process cwd was the project folder.
- Shell form: the hook command was `node "${CLAUDE_PLUGIN_ROOT}/hooks/log.mjs" PreToolUse-all-sub '${CLAUDE_PLUGIN_ROOT}'`. The script ran, so the double-quoted placeholder resolved. The single-quoted argument arrived as the literal text `${CLAUDE_PLUGIN_ROOT}` (`argv` in the log). So in shell form on Linux the value comes from the exported variable through the shell, not from text replacement, although the debug log prints the command with the path filled in (`$S/p1/runs/2c.debug.log` line 236).
- Exec form (`"command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/hooks/log.mjs", "PreToolUse-exec-form", "${CLAUDE_PLUGIN_ROOT}", "${CLAUDE_PROJECT_DIR}", "${CLAUDE_PLUGIN_DATA}", "it's $HOME"]`, run `5e`, plugin `p2`): the script received `["PreToolUse-exec-form","$S/p2/plugin","$S/p1/proj9","/root/.claude/plugins/data/spk-inline","it's $HOME"]`. Placeholders are replaced as plain strings and nothing else is expanded.
- `CLAUDE_PROJECT_DIR` stays at the folder the session started in after a `cd` (run `5e`).

**Claude-related variable names a hook saw**, with every inherited `CLAUDE*` and `CCR_*` variable removed before the nested run (so the CLI set these itself):

`CLAUDECODE`, `CLAUDE_CODE_CHILD_NOTES_DIR`, `CLAUDE_CODE_CHILD_SESSION`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_MESSAGING_SOCKET`, `CLAUDE_CODE_MESSAGING_TOKEN`, `CLAUDE_CODE_SESSION_ATTENDED`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS`, `CLAUDE_CODE_STARTER_SAVES_NOTHING`, `CLAUDE_PID`, `CLAUDE_PLUGIN_DATA`, `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PROJECT_DIR`; plus `CLAUDE_EFFORT` on tool, Stop and SubagentStop events and `CLAUDE_ENV_FILE` on SessionStart only. `ANTHROPIC_BASE_URL` and `SKIP_PLUGIN_MARKETPLACE` were also there; they come from this container, not from the CLI.

- There is no variable that tells a subagent's call from the main session's: that is only in the stdin JSON (`agent_id`, `agent_type`).
- The hook also inherits whatever the user's shell exported (my `SPIKE_*` variables reached every hook).
- The plugin was loaded with `--plugin-dir`, so `CLAUDE_PLUGIN_ROOT` was the folder I passed and the data folder was named `spk-inline`. For a plugin installed from a marketplace the root is a cache folder: I did not test that here (the Phase 1 smoke test already runs the installed skill's command).
- Some names in the list (`CLAUDE_CODE_CHILD_*`, `CLAUDE_CODE_MESSAGING_*`, `CLAUDE_CODE_STARTER_*`) may be specific to how this cloud container's CLI is set up. I only infer that; a plan should rely on the three path variables and `CLAUDECODE` alone.

**Status.** VERIFIED LIVE.

---

## What this means for the Phase 2 plan

1. Agents: `agents/<name>.md` with `tools: Read, Write` works and is invoked as `pensmith:<name>` (by analogy with `spk:scribe`). `permissionMode`, `hooks` and `mcpServers` in a plugin agent's file are ignored.
2. Write the skill procedure for background agents: start the agent, end the turn, continue on the completion notification. Do not design around the main session waiting for an agent in an interactive session.
3. Guard hook, one script on `Write|Edit|NotebookEdit` (and `MultiEdit` for older versions), set with `"onFailure": "block"` and written to exit 2 on any internal error:
   - anchor on `CLAUDE_PROJECT_DIR`, not on `cwd`;
   - compare real paths, deny a symlink as the last component, resolve the allowed folder too;
   - deny under `.paper/` outside `.paper/work/` for everyone; for `agent_type` starting with `pensmith:` it can deny everything outside `.paper/work/`;
   - say nothing for paths outside `.paper/`, so the user's normal permissions apply to their other files.
4. Owner decision needed: may the guard also answer `allow` for a Write inside `.paper/work/` (no prompt for draft files)? Without it, an interactive user is asked on every agent write after the first turn, and the headless nightly needs `--allowedTools "Edit(/.paper/work/**)"`.
5. If a rule is used anywhere, it must be spelled `Edit(/.paper/work/**)`; `Write(/.paper/work/**)` matches nothing.
6. Model: `model: inherit` or no `model` field in the agent files, and the skill tells Claude not to pass `model` on the Agent call.
7. Say plainly in the plan and the README what the guard is: it stops Claude's file tools, not Bash and not MCP tools. The exit criterion "a model write under `.paper/` outside `work/` is denied" is true for Write, Edit and NotebookEdit and false for a Bash command the user approves; the engine's own validation at `submit` and its hashes are what protect state.

## Side effects of the spikes outside the scratchpad

- The nested CLI created its own per-project folders under `/root/.claude/projects/` for the throwaway project folders (names containing `spikes-p0-proj`, `spikes-p1-proj…`). I did not remove them.
- The first interactive attempt was started with the real config folder, showed the first-run theme screen, and was closed without a key press. All later interactive runs used `$S/cfg-tui`.
- No tmux server of mine is left running.

## Run index

| Runs | Question | What |
| - | - | - |
| `a1-skill`, `a1-skill-clean` | A1, A7, A8 | skill starts `spk:scribe`; inherited and clean environment |
| `2a`, `2b`, `2c` | A2 | limited agent, control agent, forced-call attempt with debug log |
| `3b` to `3i` | A3 | model matrix |
| `4a` to `4i` | A4 | guard deny forms, main and subagent, modes, NotebookEdit, crash and `onFailure` |
| `5a` to `5e` | A5, A4, A8 | path tricks, hard link, `cd`, exec-form hook |
| `6a` to `6f` | A6 | Bash routes, user deny rule, Bash hook prototype, MCP |
| `7b` to `7o` | A7 | permission matrix, plain `-p` |
| `h1` to `h10` | A7, A6 | the same with a prompt host; chained agents; Bash allow for the exact engine command |
| `i1` to `i3` | A7, A1 | real interactive session in tmux |

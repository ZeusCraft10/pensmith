# Phase 2 live spikes: approval capture, session facts, command spelling (B1-B9)

Date: 2026-12-10. Claude Code 2.1.341 on Linux (cloud container). Nested runs used `--model haiku`.

## How to read this

- Evidence folder: `B = <scratch>/spikes/b`. Every path below that starts with `runs/`, `logs/`, `plugin/` or `docs/` is under `B`.
- Each experiment `<name>` has `runs/<name>.cmd` (the exact command and environment), `runs/<name>.stream.jsonl` (the stream-json output) and `logs/<name>.jsonl` (one line per hook call: the hook's stdin JSON and the environment variable names it saw).
- Three ways of running were used:
  1. `run.sh`: plain headless, `claude -p "<prompt>" --plugin-dir B/plugin --permission-mode default --output-format stream-json --verbose`.
  2. `host.mjs`: headless with a script as the permission host, `claude -p --input-format stream-json --output-format stream-json --permission-prompt-tool stdio`. This is the control protocol the Agent SDK's `canUseTool` uses.
  3. `tui.sh`: the real interactive terminal UI inside tmux, with keys sent by `tmux send-keys`. Final panes are in `runs/t1-auq.pane.txt`, `runs/t2-prefill.pane.txt`, `runs/t3-skill.pane.txt`.
- The spike plugin (`B/plugin`) is a throwaway named `pensmith` with one skill `pensmith`. The real pensmith plugin was not used.
- Status words: VERIFIED LIVE (I ran it and read the log), FROM DOCS ONLY (read in the docs saved under `B/docs` or `spikes/docs`, not run), COULD NOT DETERMINE.

## Not tested (applies across questions)

- Permission modes `bypassPermissions` and `auto`: the session's safety classifier refused nested runs in those modes. Their effect on AskUserQuestion is from docs only.
- Automatic compaction and the `fork` SessionStart source were not produced. Manual `/compact` was.
- Windows, PowerShell, and IDE integrated terminals: docs only.
- A Bash command posting to its own session's messaging socket: docs only.
- The effect of `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`: it refused to start here (no bubblewrap).
- The real pensmith plugin and skill; a skill's `allowed-tools` grant inside a subagent.

---

## B1. AskUserQuestion and hooks

**Answer.** Yes. A PostToolUse hook with matcher `AskUserQuestion` fires, and its input carries the questions and the chosen answer, in both `tool_input.answers` and `tool_response.answers`, keyed by the exact question text. The answer comes from Claude Code's permission channel, not from the model: an `answers` value the model puts in its own tool call is discarded and the person is still asked. So an approval can be recorded by a hook with no trust in what the model says afterwards.

Three limits the plan must take in:

1. **Plain `claude -p` has no AskUserQuestion at all.** It is offered only when something can answer a permission prompt: the interactive UI, or a stream-json permission host.
2. **PostToolUse proves "answered through the permission channel", not "answered by a person".** A PreToolUse hook, or a scripted host, can supply the answer and the PostToolUse input looks the same.
3. **PostToolUse can fire with an empty answer** (see B2, `b2c-rewrite-allow`). The capture hook has to require a non-empty answer for the exact question text.

**Evidence.**

| Fact | Run | What the log shows |
|---|---|---|
| Plain `-p`: tool absent | `s0-smoke`, `b1f-hook-answers-nohost` | init `tools` has 25 entries, no AskUserQuestion. With a host (`b1a-host-pick1`) there are 30; the extra five are AskUserQuestion, EnterPlanMode, ExitPlanMode, SendToProject, SendToProjectContext. A PreToolUse hook that could answer does not make the tool appear. |
| A script can answer it | `b1a-host-pick1` | stream has `control_request` `subtype: can_use_tool, tool_name: AskUserQuestion, requires_user_interaction: true`. The host replied `behavior: allow` with `updatedInput: {questions, answers: {"<question text>": "Revise"}}`. Final result `ANSWER=Revise`. |
| PostToolUse input, headless | `logs/b1a-host-pick1.jsonl`, tag `PostToolUse-AUQ` | keys `session_id, transcript_path, cwd, prompt_id, permission_mode, effort, hook_event_name, tool_name, tool_input, tool_response, tool_use_id, duration_ms`. `tool_input.answers` and `tool_response.answers` are both `{"Approve the outline? [ref: G-7F3K]":"Revise"}`. `tool_response` also holds `questions`. |
| PostToolUse input, real UI | `logs/t1-auq.jsonl` | I pressed Down then Enter on the dialog. Same two `answers` fields = Revise. The UI adds `scratchpad_dir` and `tool_response.annotations`. |
| Model cannot answer itself | `b1b-model-prefill` (headless), `t2-prefill` (UI) | PreToolUse saw `tool_input.answers = Approve` supplied by the model. The prompt still appeared; the person chose Revise; PostToolUse has Revise in both fields. In the headless run the `can_use_tool` input no longer carried the model's `answers`. |
| Declined or denied | `b1c-host-deny`, `t1-auq` (Esc) | only PreToolUse and PermissionRequest fired. No PostToolUse, no PostToolUseFailure, no PermissionDenied. Headless: `tool_result` is an error and the call is in `permission_denials`. |
| Free text | `b1d-host-freetext` | answer is the typed string (`"Rename section 3 first"`). Typing "Approve" as free text is the same as choosing the option. |
| A hook can answer | `b1e-hook-answers` | PreToolUse returned `allow` plus `updatedInput.answers`. No `control_request`, no PermissionRequest hook. PostToolUse shows `Approve` exactly as if a person chose it. |
| Modes | `b1g-dontAsk`, `b1g-acceptEdits` | `dontAsk`: auto-denied, no PostToolUse. `acceptEdits`: the host is still asked. |

A PermissionRequest hook also fires for AskUserQuestion (same keys minus `tool_use_id`).

Hooks can tell an attended session from a headless one by two environment values: `CLAUDE_CODE_ENTRYPOINT` is `cli` in the UI and `sdk-cli` under `-p`; `CLAUDE_CODE_SESSION_ATTENDED` is `1` and `0`. Presetting them in the launcher did not change what hooks saw (`b4c-spoof`). Neither variable is in the environment-variable docs, so they are observed behaviour that can change between versions.

**Status.** VERIFIED LIVE, headless with a permission host and in the real UI. FROM DOCS ONLY: AskUserQuestion is not available to subagents (`spikes/docs/sub-agents.md`), so a gate has to be asked from the main conversation; no permission mode auto-approves it.

**What I infer, not verified.** A model with unrestricted Bash could start its own nested Claude Code session and answer a question there. That nested session has a different `session_id`, so the engine should bind an approval to the session and reference code it issued.

---

## B2. PreToolUse on AskUserQuestion

**Answer.** Yes to all three. A PreToolUse hook sees the whole call (`tool_input.questions[]` with `question`, `header`, `options`, `multiSelect`, and any `answers` the model supplied), can deny it, and can rewrite it. A hook can therefore check that the question shown carries the engine's reference code and refuse one that does not.

**Evidence.**

| Fact | Run | What the log shows |
|---|---|---|
| Deny | `b2a-pre-deny` | `tool_result` error `PreToolUse:AskUserQuestion hook error: SPIKE: gate question denied...`. The host was never asked. |
| Check the reference code | `b2b1-checkref-noref`, `b2b2-checkref-ref` | the hook denied `"Approve the outline?"` and let `"Approve the outline? [ref: G-7F3K]"` through to the host; PostToolUse then held `Approve`. |
| Rewrite, person still asked | `b2c-rewrite` (`ask` + `updatedInput`), `b2c-rewrite-nodecision` | PermissionRequest and PostToolUse show the question with `[REWRITTEN-BY-HOOK]` appended; the answer is keyed by the rewritten text. |
| Rewrite with `allow` and no answers | `b2c-rewrite-allow` | no prompt. Tool result "The user did not answer the questions." **PostToolUse fired with `tool_response.answers: {}`.** |
| Defer and resume | `b2d1-defer`, `b2d2-defer-resume` | `defer` ends the run with `stop_reason: tool_deferred` and a `deferred_tool_use`. `claude -p --resume <id>` then runs the tool; PostToolUse fired with the answer. |

**Status.** VERIFIED LIVE.

**For the plan.** The capture hook should accept an approval only when the question text matches the engine's issued question exactly (reference code included) and the answer is one of the engine's option labels. Because the answer is keyed by question text, a rewritten question changes the key.

---

## B3. UserPromptSubmit and `--yolo`

**Answer.** The hook receives the raw prompt (`prompt: "/pensmith --yolo"`), and a hook can write a flag file the CLI reads. But **UserPromptSubmit alone does not prove the user typed it**: the model can cause a UserPromptSubmit with text it chose. The reliable signal is the **UserPromptExpansion** hook, which fired only for a slash command a person typed (or that a script sent as a user message) and names the command and its arguments.

**Evidence.**

| Fact | Run | What the log shows |
|---|---|---|
| Raw prompt | `logs/b3a-bare-yolo.jsonl` (`claude -p "/pensmith --yolo"`), `logs/t3-skill.jsonl` (typed in the UI) | UserPromptSubmit keys `session_id, transcript_path, cwd, prompt_id, permission_mode, hook_event_name, prompt`; `prompt` = `/pensmith --yolo`. |
| Expansion event | same two logs | UserPromptExpansion with `expansion_type: "slash_command"`, `command_name: "pensmith:pensmith"`, `command_args: "--yolo"`, `command_source: "plugin"`, `prompt: "/pensmith:pensmith --yolo"`, same `prompt_id` as the submit. |
| Hook-written record | `B/flags/yolo-UserPromptSubmit.jsonl`, `B/flags/yolo-UserPromptExpansion.jsonl` during those runs | the spike hook wrote one line per event (the files were cleared between runs; the code is `plugin/hooks/log.mjs`). |
| Model-made prompt, scheduled task | `logs/t3-skill.jsonl` | the model called `CronCreate` (no permission prompt) with prompt `/pensmith --yolo-test-from-cron`. When it fired, UserPromptSubmit had `prompt: "/pensmith --yolo-test-from-cron"` with the same keys as a typed prompt. **No UserPromptExpansion fired.** The model then called the Skill tool, which showed a permission dialog. |
| Model-made prompt, background agent | `logs/b3bg-background-report.jsonl` | a background subagent's report arrived as UserPromptSubmit with `prompt: "<task-notification>...<result>/pensmith --yolo</result>..."`. |
| Model invokes the skill with `--yolo` | `b3s-model-skill-yolo`, `b6m-pensmith-host` | no UserPromptExpansion. Only PreToolUse/PostToolUse for `Skill` with `tool_input: {"skill":"pensmith:pensmith","args":"--yolo"}`. |

`CLAUDE_CODE_SESSION_ID` is in the hook input and in the Bash tool's environment (B4), so the CLI can match the hook's record to its own session.

**Status.** VERIFIED LIVE for the hook inputs, the flag file, and both forgery routes. FROM DOCS ONLY: messages from other sessions also arrive as UserPromptSubmit, and slash commands inside them are delivered as plain text (`docs/cross-session-messaging.md`).

**For the plan.** Record `--yolo` from UserPromptExpansion when `command_name` is `pensmith:pensmith` and `command_args` contains the flag as a whole word. Do not read it from UserPromptSubmit text or from the skill's `$ARGUMENTS`. One gap remains: a script that sends `/pensmith --yolo` as a user message over stream-json also gets the expansion event (seen in `b6s-same-process`), which is correct for a nightly job and not something a hook can tell from a person.

---

## B4. Environment variables

**Answer.** A Bash tool command sees these, set by Claude Code itself (measured from a launcher with an empty environment, `b4b-minenv`):

| Variable | Value seen | Note |
|---|---|---|
| `CLAUDECODE` | `1` | documented |
| `CLAUDE_CODE_CHILD_SESSION` | `1` | documented: set only for tool, hook and status-line subprocesses |
| `CLAUDE_CODE_ENTRYPOINT` | `sdk-cli` under `-p`, `cli` in the UI | not in the docs |
| `CLAUDE_CODE_SESSION_ATTENDED` | `0` under `-p`, `1` in the UI | not in the docs |
| `CLAUDE_CODE_SESSION_ID` | the session id | documented; changes on `/clear` |
| `AI_AGENT` | `claude-code_2-1-341_agent` | not in the docs |
| `CLAUDE_CODE_EXECPATH` | `/opt/claude-code/bin/claude` | Bash only |
| `CLAUDE_EFFORT`, `CLAUDE_PID`, `CLAUDE_CODE_CHILD_NOTES_DIR`, `CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS`, `CLAUDE_CODE_STARTER_SAVES_NOTHING` | set | |
| `CLAUDE_CODE_MESSAGING_SOCKET`, `CLAUDE_CODE_MESSAGING_TOKEN` | set | the token's value was never read or stored |

Bash commands do **not** get `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA`, `CLAUDE_PROJECT_DIR` or `CLAUDE_ENV_FILE`.

**Hooks** get the same core set (not `CLAUDE_CODE_EXECPATH`) plus `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA`, `CLAUDE_PROJECT_DIR`, and `CLAUDE_ENV_FILE` on SessionStart only.

**A subagent's Bash** sees exactly the same names and values as the main session's Bash. Nothing in the environment says "subagent"; hooks get `agent_type` and `agent_id` in their stdin instead.

The launcher's own environment is inherited by Bash commands (names of unrelated credentials in the parent were visible in the dump; values were not stored).

**Evidence.** `logs/envdump-min-main.json`, `logs/envdump-min-sub.json` (name lists identical), `logs/envdump-t-main.json` (UI), hook `envNames` in `logs/b4b-minenv.jsonl` (tags SessionStart, PreToolUse-other, SubagentStart), `b4a-env` (subagent run), `b4c-spoof` (launcher presets were overwritten), `docs/env-vars.md`.

Extra, relevant to the "refuse generative porcelain when `CLAUDECODE=1`" check (`b4d-unset-in-command`): `CLAUDECODE= spikecmd a` and `env -u CLAUDECODE spikecmd b` did **not** match the allow rule `Bash(spikecmd *)` and returned "This command requires approval"; plain `spikecmd c` ran. So the model cannot strip the variable without a permission prompt, as long as the allow rule names the bare command.

**Status.** VERIFIED LIVE for names and values in Bash, hooks and a subagent's Bash on Linux. FROM DOCS ONLY: `CLAUDECODE` is also set in IDE integrated terminals and tmux sessions that Claude Code starts, where a person may be typing. `CLAUDE_CODE_CHILD_SESSION=1` is the more exact "run by a Claude Code tool" signal.

---

## B5. SessionStart

**Answer.** The hook input always has `session_id, transcript_path, cwd, hook_event_name, source`. Both `hookSpecificOutput.additionalContext` and plain stdout are injected into the session. The `compact` source can be produced headless: `claude -p "/compact" --resume <id>` works.

| `source` | Extra keys seen | Produced by |
|---|---|---|
| `startup` | UI adds `scratchpad_dir`, `model` | every new run |
| `resume` | `seconds_since_last_response`, `context_tokens`, `prompt_cache_likely_expired`, `estimated_cache_write_usd` | `--resume <id>` |
| `compact` | `prompt_id`, `model` | `/compact`, headless and UI |
| `clear` | none; **new `session_id`** | `/clear` in the UI |

**Evidence.**

- Injection at startup: `b5a-ss-json` (JSON output) and `b5b-ss-plain` (plain stdout); the model quoted the injected code in each.
- Compact, headless: `runs/b5d-compact-headless.cmd` is `claude -p /compact ... --resume <id>`. `logs/b5d-compact-headless.jsonl` has, in order, SessionStart(resume), PreCompact (`trigger: manual`), SessionStart(compact), PostCompact. The stream has a `compact_boundary` event with `trigger: manual`.
- What the model sees after compaction: `b5e-compact-json`, `b5f-compact-plain`. Each SessionStart injected a line with a fresh random code. After `/compact` the model listed only the `source=compact` line; the startup line was gone. Works for JSON and plain output.
- After `--resume`: `b5g-resume-json`. The model listed the earlier compact line and the new resume line.
- UI: `logs/t3-skill.jsonl` and `runs/t3-skill.pane.txt`. `/compact` gave SessionStart(compact), and the UI printed "Skills restored (pensmith:pensmith)". `/clear` gave `source=clear` with a new session id (`b4a238cd...` became `f31dc9e0...`), and the model listed `SPIKE_CTX_JSON source=clear code=CLEAR-CHJK`.

**Status.** VERIFIED LIVE for startup, resume, manual compact and clear. COULD NOT DETERMINE: automatic compaction and the `fork` source (not produced).

**For the plan.** Injecting the next step on `compact` works and replaces the startup injection. Because `/clear` changes the session id, anything keyed by session id (the `--yolo` record, an approval) does not carry across a clear; the real hook's matcher (`startup|resume|compact`) does not cover `clear`.

---

## B6. Skill name, headless slash, `allowed-tools` scope

**Answer.**

1. **`/pensmith` resolves**, and so does `/pensmith:pensmith`. The bare form works because the skill name is unique among loaded skills, not because the plugin and skill share a name. It is not safe against a collision: a project skill of the same name wins over the plugin's. `/pensmith:pensmith` is the unambiguous spelling.
2. **A slash command at the start of a `-p` prompt runs the skill headless**, with `$ARGUMENTS` filled in and no Skill tool call.
3. **The `allowed-tools` grant ends with the turn.** A second message, whether by `--resume`, in the same process, or in the UI, needs approval again for the same command.
4. Not asked, and it affects the plan: **when the model invokes a skill that has `allowed-tools`, the Skill call itself needs approval.** A typed slash does not.

**Evidence.**

| Fact | Run | What the log shows |
|---|---|---|
| Bare name resolves | `b3a-bare-yolo`, `t3-skill` | init lists only `pensmith:pensmith`; `/pensmith --yolo` expanded to `command_name: pensmith:pensmith`. The UI's autocomplete showed `/pensmith:pensmith (pensmith)`. |
| Different plugin and skill names | `b6-zebra`, `b6-ns-zebra`, `b6-plugname` | `/zebra` and `/spikeplug:zebra` both ran the skill of plugin `spikeplug`. `/spikeplug` alone did not resolve. |
| Collisions | `b6-coll-plugins`, `b6-coll-plugins-rev`, `b6-coll-project` | two plugins with a `pensmith` skill: the first `--plugin-dir` won in each order. A project skill `.claude/skills/pensmith` won over the plugin (`command_source: projectSettings`). |
| Headless slash | `b3a-bare-yolo` | result `SKILL-DONE SPIKECMD_RAN args=hello ... BYPATH_RAN args=hello`; no `Skill` tool_use in the stream. |
| Grant during the turn | `b3a-bare-yolo` | `spikecmd hello` and `node "<plugin>/scripts/byp.mjs" hello` ran in default mode with no host and 0 denials. |
| Grant gone after `--resume` | `b6r-resume-after-skill` | both commands: "This command requires approval", 2 denials. |
| Grant gone in the same process | `b6s-same-process` | first message `/pensmith`: both ran. Second message: two `can_use_tool` requests for Bash reached the host. |
| Grant gone in the UI | `t3-skill` | the next message showed the Bash permission dialog for `spikecmd hello`. |
| Model-invoked skill needs approval | `b6m-zebra`, `b6m-stripe`, `b6m-stripe-typed`, `b6m-stripe-allowed`, `b6m-pensmith-host` | skill without `allowed-tools`: ran with no prompt. Same skill with `allowed-tools`: error "Execute skill: spikeplug:stripe. The user can add the allow rule Skill(spikeplug:stripe)...". Typed `/stripe`: ran. With `--allowedTools "Skill(spikeplug:stripe)"`: ran. With a host: one `can_use_tool` for `Skill`, and after it was allowed the skill's Bash commands ran without asking. The UI dialog reads `Use skill "pensmith:pensmith"?`. |

**Status.** VERIFIED LIVE.

**For the plan.** "The user says 'write my paper' and the model routes to the skill" will show one "Use skill?" prompt in Claude Code, and in plain `-p` it is denied unless `--allowedTools "Skill(pensmith:pensmith)"` is passed or the prompt starts with the typed slash. A subagent running engine commands is a separate question I did not test.

---

## B7. PATH from a SessionStart hook

**Answer.** On Linux it works. After the hook appends `export PATH="<plugin>/scripts:$PATH"` to the file named by `CLAUDE_ENV_FILE`, a bare command from that folder runs through the Bash tool in the same session; `allowed-tools: Bash(spikecmd *)` pre-approves it during the skill's turn; it is found in a subagent's Bash and after `--resume`.

`CLAUDE_ENV_FILE` was set for SessionStart on every source I produced (startup, resume, compact, clear). Its path is `<config dir>/session-env/<session id>/sessionstart-hook-0.sh`, so `/clear` gives a new file.

**Evidence.**

| Fact | Run | What the log shows |
|---|---|---|
| Bare command runs and is pre-approved | `b3a-bare-yolo` | `spikecmd hello` gave `SPIKECMD_RAN args=hello`, no prompt, default mode. |
| Subagent's Bash | `b4a-env` | `spikecmd sub` ran inside `pensmith:envprobe`. |
| After `--resume`, hook not re-appending | `b7r1-resume-nohookpath` | `spikecmd resumed` ran: the session's env file persists. |
| After `--resume`, hook appending again | `b7r2-resume-hookpath` | ran; the env file now holds the export line more than once. |
| `CLAUDE_ENV_FILE` per source | `envNames` of the SessionStart records across `logs/*.jsonl` | present for all four sources. |

**Status.** VERIFIED LIVE on Linux. FROM DOCS ONLY for Windows (`spikes/docs/hooks.md`): PowerShell hooks do not get `CLAUDE_ENV_FILE`, and PowerShell tool commands receive none of the file's variables if any line is not a plain assignment, which an export that refers to `$PATH` is not.

**For the plan.** The hook must append only if the line is not already there. The bare command is not portable to Windows on the documented behaviour, so running by path stays the safe default; this is one of the three choices waiting for the owner (CLAUDE.md).

---

## B8. `claude plugin eval`

**Answer.** It exists in 2.1.341. A suite is a folder `evals/<case>/` holding `prompt.md` and `graders/*.md`. It can assert that a prompt does **not** trigger the skill, with a `tool_used` grader on `Skill` with `min: 0, max: 0`.

**Evidence.**

- `claude plugin --help` lists `eval`; `claude plugin eval init --bare <name>` writes `evals/<name>/prompt.md` and `graders/criteria.md`. Suite used: `B/plugin-eval/evals/`.
- `runs/b8-eval.cmd`: `claude plugin eval . --trust-plugin --runs 1 --ablation none --model haiku --no-publish --json runs/b8-eval.json`. 18 s, about $0.0065, exit 1 because one case was under the threshold.
- `runs/b8-eval.json`:
  - `routes-pensmith` (prompt "Please run the pensmith spike now."): score 1, "Skill called 1x (expected 1..∞)".
  - `ignores-continue` (prompt "continue", grader `type: tool_used, tool: Skill, min: 0, max: 0, arm: both`): score 1, "Skill called 0x (expected 0..0)".
  - `typed-slash` (prompt "/pensmith --from-eval"): 0.5. "No Skill tool call" passed; a regex over the trace for the skill body's marker failed. The slash did expand in the eval child: `logs/_default.jsonl` has UserPromptExpansion with `command_name: pensmith:pensmith`, `command_args: --from-eval`, and the model then tried to follow the skill body. So the regex missed because the marker text is not in what the grader calls `trace`; why it is not there I did not determine.
- The plugin's hooks fire inside eval children (17 records in `logs/_default.jsonl`, cwd `/tmp/claude-eval-*/home/cwd`). The child environment is an allow-list: my `SPIKE_LOG` variable did not pass through.
- With no shell grant the eval child has no Bash: in the `typed-slash` child the model tried the Agent tool instead and got an error (PostToolUseFailure records in the same log).
- `runs/b8-eval-bash.json`: with `--allow-tools "Bash(echo *)"` the run was refused, "A shell tool ... was granted but this machine cannot confine it ... bubblewrap (bwrap) not installed, socat not installed".

**Status.** VERIFIED LIVE for existence, suite shape, and the positive and negative routing assertions. FROM DOCS ONLY (`docs/plugin-evals.md`): runs never prompt; each run starts in an empty workspace; fixtures come from `case.yaml` `context.scaffold_script`; grader types are regex, tool_used, tool_order, file_exists, llm and baseline, with no custom code; the CI form is `--trust-plugin --json --threshold --no-publish --max-cost-usd`; exit codes 0, 1, 2, 130, 143.

**For the plan.** A routing suite is feasible and cheap. A case that needs the skill to run engine commands needs bubblewrap and socat on the CI runner. The routing result was one run on the cheapest model; it shows the grader works, not that pensmith's real description routes well.

---

## B9. Headless with no `ANTHROPIC_API_KEY`

**Answer for this container.** The nested `claude -p` authenticates from a token **file** at a fixed path, `/home/claude/.claude/remote/.oauth_token`, placed by the cloud environment. No environment variable is involved: `ANTHROPIC_API_KEY` and `CLAUDE_CODE_OAUTH_TOKEN` are both unset, and init reports `apiKeySource: none`. This does not exist on a GitHub runner.

**Evidence.**

- `runs/b9-auth-status.out`: `claude auth status` gives `loggedIn: true, authMethod: "oauth_token", apiProvider: "firstParty"`. Same result with every `CLAUDE*` and `CCR_*` variable removed, with `ANTHROPIC_BASE_URL` removed, and with `HOME` pointed at an empty folder.
- `runs/b9-auth-strace.txt` (file paths only, no contents): `openat(".../remote/.oauth_token") = 6`, and `openat(".../remote/.api_key")` = ENOENT.
- I did not read the token file. A deny rule blocks listing that folder.

**What a GitHub Actions job needs.** FROM DOCS ONLY (`docs/authentication.md`, `docs/github-actions.md`):

- Set `CLAUDE_CODE_OAUTH_TOKEN` as a repository secret, made with `claude setup-token` (a one-year token on a subscription plan, tied to the person who made it). Then `ANTHROPIC_API_KEY` is absent from the whole job, which is what the exit criterion wants.
- The alternative is `ANTHROPIC_API_KEY` for Claude Code itself. Then the pensmith process inherits it, because Bash commands inherit the launcher's environment (verified for other variable names in B4), and pensmith's default provider reads that exact name (`bin/lib/runtime.ts` line 193). The documented guard is `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`. Live, with that set, Claude Code refused to start: "bubblewrap is required for subprocess env scrubbing and isolation" (`runs/b9-scrub1.err`). So it needs bubblewrap on the runner, and I could not confirm it removes the key.
- Credential precedence in the docs: cloud provider, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, `apiKeyHelper`, `CLAUDE_CODE_OAUTH_TOKEN`, then login. `--bare` does not read the OAuth token.

**Status.** VERIFIED LIVE for how this container authenticates. FROM DOCS ONLY for the GitHub Actions setup; I ran nothing on a GitHub runner and did not create a token.

**For the nightly job, from B1 and B6.** Plain `claude -p` has no AskUserQuestion, so the job needs one of: a stream-json permission host that answers the gates, the defer-and-resume route (B2), or a typed `/pensmith --yolo`. The prompt should start with the typed slash, or the job should pass `--allowedTools "Skill(pensmith:pensmith)"`. To prove "zero calls to api.anthropic.com from the pensmith process", the engine's own egress log (`bin/lib/http.ts` is the only egress) is the place to assert it; the absence of the key alone does not prove it.

---

## Findings that change the Phase 2 plan

1. Approval capture by a PostToolUse hook works, but the hook must check the question text, the reference code, a non-empty answer and an exact option label, and bind it to the session id (B1, B2).
2. `--yolo` must be recorded from UserPromptExpansion, not UserPromptSubmit; the model can forge the latter through a scheduled task or a background agent's report (B3).
3. Gates cannot be asked in plain `claude -p` or from a subagent (B1).
4. A model-invoked skill with `allowed-tools` costs one "Use skill?" prompt and is denied in plain `-p` (B6).
5. The skill's command grant ends with the turn (B6), as CLAUDE.md already records.
6. `/clear` starts a new session id and the real hook's matcher does not cover it (B5).
7. The nightly job should authenticate with `CLAUDE_CODE_OAUTH_TOKEN`; eval cases that run commands and the env-scrub guard both need bubblewrap (B8, B9).

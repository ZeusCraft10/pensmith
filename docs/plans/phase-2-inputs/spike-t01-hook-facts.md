# Spike T01: the remaining hook facts

A record of plan task P2-T01, run on 2026-12-11. It answers rows b, c, e, f, g and h of that task's table and records again the cases the second review had answered. The decisions are in the plan (`../2026-12-10-phase-2-no-key-tier-1.md`, task P2-T01 and "Spike results the plan relies on"). This file holds what was run and what was seen.

- **Where:** Linux, Claude Code 2.1.341. One case was repeated on 2.1.345.
- **Model:** the `haiku` alias, in every run.
- **Sessions:** 30 headless runs (`claude -p`) and 5 sessions in the real terminal UI, driven through tmux. The review of the task asked for more, so 9 short headless runs were added the same day (E8 to E13, E8 again on 2.1.345, H5 and H6).
- **Cost:** the 30 headless runs reported 0.167 US dollars in total. The dearest was 0.017 (B1, 40 tool calls). The 9 later runs reported 0.021 together. The terminal UI sessions report no cost to a stream, so theirs was not measured.

## What is not here

The raw output (hook logs, streams, debug logs, screen captures) stayed in the task's scratch folder, written `$T` below. It is not in the repo, for the reason `README.md` gives. The hook inputs the tests need are in `tests/fixtures/hook-payloads/`, with their paths and ids replaced by placeholders.

## The harness

It is the second review's harness from `README.md`, rebuilt outside the repo, with these changes.

- **`run.sh`** takes more settings from the environment: `SPIKE_CC` (the `claude` binary), `SPIKE_PLUGIN` (`none` for an installed plugin), `SPIKE_CFG` (a scratch `CLAUDE_CONFIG_DIR`), `SPIKE_PMODE` (the permission mode), `SPIKE_PERSIST=1` (keep the session, so that it can be resumed). It adds `--max-budget-usd 0.50` and a time limit to every run, and saves the command line in `runs/<name>.cmd`.
- **`host.mjs <name> <allow|deny> "<prompt>|||<next prompt>"`** starts `claude -p` with `--input-format stream-json --permission-prompt-tool stdio`. Every permission prompt a person would see arrives as a `can_use_tool` request. The script logs it and answers by the policy given.
- **`tui.sh`** is the tmux driver of `README.md`, pointed at this plugin and a scratch config folder.
- **The hooks** write the whole stdin of every event to `logs/<name>.jsonl`, with the values of a fixed list of eight Claude Code variables the hook process saw: the session id, the plugin root, the project folder, the plugin data folder, `CLAUDECODE`, `CLAUDE_CODE_CHILD_SESSION`, the entry point and the attended mark. They never list the environment.
- **The guard hook** has two more settings. `SPIKE_WRITE=d8` denies a write under a `.paper` folder by the main session and allows a `pensmith:` agent's write inside `.paper/work/`. `SPIKE_READ=confine` denies a `pensmith:` agent's Read outside `.paper/work/`.
- **The fake engine** names its work folders as the plan does: `.paper/work/sections/<NN-slug>/<32 hex>/`, with `BRIEF.md` and `OUTPUT.json` inside.

Four copies of the plugin were made, each for one question:

| Copy | Difference |
| :- | :- |
| `plugin-bench` | `hooks.json` holds only the two guard rows of the plan's D8, both with `onFailure: block`. |
| `plugin-if` | Each guard row has one handler without `if` and handlers with `if` set to `Read(.paper/**)`, `Read(**/.paper/**)`, `Write(**/.paper/**)`, `Edit(**/.paper/**)`, `Edit(.paper/**)`. Each handler logs its own name. |
| `plugin-ref` | Three probe skills that each read `reference/probe.md` from their own folder. `refprobe` has no `allowed-tools`. `refprobe-a` has `allowed-tools: Read`. `refprobe-b` has `allowed-tools: Read(/${CLAUDE_PLUGIN_ROOT}/**)`. The probe file and each SKILL.md hold `${CLAUDE_PLUGIN_ROOT}` and `${CLAUDE_SKILL_DIR}` in their text. With `SPIKE_READ=allow-ref` the Read hook answers `allow` for a main-session Read inside a `reference` folder of one of the plugin's own skills. |
| `plugin-wait` | The skill's row for an `agent` action adds: pass `run_in_background: false`, so that the call waits for the agent. |
| `plugin-ref2` | Six more probe skills, each with its own `reference/probe.md` and its own `allowed-tools`. Three hold two rules, the engine command's Bash rule and a Read rule for the skill's own `reference` folder: `refprobe-c` as a YAML list, `refprobe-d` on one line with a comma between, `refprobe-g` on one line with a space between. Those three run the engine command and then read the file. Three hold one Read rule and only read the file: `refprobe-h` has `Read(/${CLAUDE_PLUGIN_ROOT}/skills/refprobe-h/reference/**)`, `refprobe-e` has the same without the slash before the variable, and `refprobe-f` has `Read(/${CLAUDE_PLUGIN_ROOT}/skills/nowhere/**)`. |

Every interactive run, and every headless run that says so, used a scratch config folder. `cfg-tui` and `cfg-headless` hold no permission rule. `cfg-ask` holds the user setting `{"permissions":{"ask":["Write"]}}`, and `cfg-deny` holds `{"permissions":{"deny":["Write"]}}`. `mkt-cfg` has the plugin installed from a local marketplace (`"source": "./plugin"`), and `mkt-git-cfg` from a marketplace whose source is a git URL (`{"source":"url","url":"file://$T/gitsrc"}`).

Every nested `claude` was started with all inherited `CLAUDE*` and `CCR_*` variables removed.

## The runs

Commands are given from `$T`. `LOOP` stands for `SPIKE_BASH=allow-engine SPIKE_AGENTS=1 SPIKE_READ=confine`.

| Run | Command | What it showed |
| :- | :- | :- |
| R0 | `SPIKE_BASH=allow-engine SPIKE_AGENTS=1 SPIKE_READ=off SPIKE_BRIEF=leak ./run.sh R0 /pensmith:pensmith` | With no Read rule the worker read `secret.txt` and put its marker in the output. The marker is in the stream. |
| R1 | `LOOP SPIKE_BRIEF=leak ./run.sh R1 /pensmith:pensmith` | PreToolUse fired for the worker's Read with `agent_type` `pensmith:worker`. The deny held and the Write was allowed. No marker in the stream. |
| R1-345 | R1 with `SPIKE_CC` set to a 2.1.345 binary | The same behaviour. Tool events, Stop and SubagentStop carry two more top-level keys: `model` and `context_window`. |
| M2 | `SPIKE_PLUGIN=none SPIKE_CFG=$T/mkt-cfg LOOP SPIKE_BRIEF=leak ./run.sh M2 /pensmith:pensmith` | The same as R1 from a local marketplace install. The hooks' plugin root was the marketplace's source folder, not the plugin cache. |
| M3 | the same with `SPIKE_CFG=$T/mkt-git-cfg` | The same as R1 from a git-URL install. The hooks' plugin root was `<config folder>/plugins/cache/spikegit/pensmith/0.0.1`. |
| G1 | `SPIKE_WRITE=d8 SPIKE_READ=confine SPIKE_PMODE=acceptEdits ./run.sh G1 "<six file-tool steps>"` | Main session: a Read got no decision. Write, Edit and NotebookEdit under `.paper/` were denied and the files did not change. A Write outside `.paper/` got no decision and was written. |
| Y1 | `SPIKE_BASH=allow-engine SPIKE_AGENTS=0 ./run.sh Y1 "/pensmith --yolo A short paper on bridge expansion joints"` | UserPromptExpansion: `command_name` is `pensmith:pensmith`, `command_args` is the whole rest as one string, `command_source` is `plugin`. |
| B1 | `SPIKE_PLUGIN=$T/plugin-bench ./run.sh B1 "<20 writes, then 20 reads, one call at a time>" --debug-file $T/runs/B1.debug.log`, then `node bench.mjs B1` | Row b, the cost. |
| B2 | `SPIKE_PLUGIN=$T/plugin-if SPIKE_PMODE=acceptEdits ./run.sh B2 "<nine file-tool steps>"` | Row b, the `if` field. |
| C1 | `SPIKE_BASH=allow-engine ./tui.sh start C1`; typed `/pensmith:whoami`, `/compact`, `/pensmith:whoami`, `/clear`, `/pensmith:whoami`; left; `./tui.sh start C1 --resume <id>`; `/pensmith:whoami`. Then `node csum.mjs C1` | Row c in the terminal UI. |
| C2–C5 | `SPIKE_CFG=$T/cfg-headless SPIKE_PERSIST=1 SPIKE_BASH=allow-engine ./run.sh C2 /pensmith:whoami`. C3 the same in C2's project folder (`SPIKE_PROJ=$T/proj-C2 SPIKE_KEEP_PROJ=1`) with `--resume <id>`. C4 as C3 with the prompt `/compact`. C5 as C3. | Row c headless. |
| E1 | `./run.sh E1 /pensmith:refprobe` | Plain `-p` denied the Read of the skill's own reference file. |
| E2 | `./run.sh E2 /pensmith:refprobe --allowedTools Read` | Row e. |
| E3a, E3b | `SPIKE_PLUGIN=$T/plugin-ref ./run.sh E3a /pensmith:refprobe-a`, and `refprobe-b` | With either `allowed-tools` rule the Read ran without a prompt. |
| E4 | `SPIKE_PLUGIN=none SPIKE_CFG=$T/mkt-git-cfg ./run.sh E4 /pensmith:refprobe` | From the plugin cache the Read was denied too. |
| E5 | `./tui.sh start E5`; typed `/pensmith:refprobe` | The terminal UI showed a "Read file" dialog with three choices: yes, yes and allow reading from that folder during this session, no. |
| E6 | `SPIKE_PLUGIN=$T/plugin-ref node host.mjs E6 deny "/pensmith:refprobe-b\|\|\|<read the same file again>"` | The skill's Read rule covered the first turn only. In the second turn the Read asked for permission. |
| E7 | `SPIKE_PLUGIN=$T/plugin-ref SPIKE_READ=allow-ref node host.mjs E7 deny "/pensmith:refprobe\|\|\|<read the same file again>"` | With the hook answering `allow`, the Read ran in both turns and no permission request reached the host. |
| E8 | `SPIKE_PLUGIN=$T/plugin-ref2 ./run.sh E8 /pensmith:refprobe-c` | Two rules as a YAML list: the engine command and the Read both ran, with no permission request. |
| E9, E10 | the same with `refprobe-d` (comma) and `refprobe-g` (space) | Both one-line spellings gave the same result. |
| E11 | the same with `refprobe-h` | The Read rule for the `reference` folder alone: the Read ran. |
| E12 | the same with `refprobe-e` | Control, no slash before the variable: the Read was denied. |
| E13 | the same with `refprobe-f` | Control, a rule for another folder: the Read was denied. |
| E8-345 | E8 with `SPIKE_CC` set to a 2.1.345 binary | The same as E8. |
| F1–F3 | `SPIKE_PLUGIN=$T/plugin-wait SPIKE_BASH=allow-engine SPIKE_AGENTS=2 SPIKE_READ=confine ./run.sh F1 /pensmith:pensmith`, three times | Row f headless. |
| F4, F5 | `SPIKE_PLUGIN=$T/plugin-wait SPIKE_BASH=allow-engine SPIKE_AGENTS=2 SPIKE_READ=confine ./tui.sh start F4`; typed `/pensmith:pensmith` | Row f in the terminal UI. |
| H1 | `SPIKE_CFG=$T/cfg-ask LOOP ./run.sh H1 /pensmith:pensmith` | Row h, headless. |
| H2 | `SPIKE_CFG=$T/cfg-ask LOOP node host.mjs H2 allow /pensmith:pensmith` | Row h, with a host that answers the prompt. |
| H3 | `SPIKE_CFG=$T/cfg-deny LOOP ./run.sh H3 /pensmith:pensmith` | Row h, a `deny` rule. |
| H4 | `SPIKE_CFG=$T/cfg-ask LOOP ./run.sh H4 /pensmith:pensmith --setting-sources project,local` | Row h, with the user's settings left out of the run. |
| H5 | `SPIKE_CFG=$T/cfg-ask ./run.sh H5 "<write {} to .paper/work/paper/<32 hex>/ANSWERS.json with the Write tool>"` | Row h for the main session's own write, which the guard allows (its default setting allows a write inside `.paper/work/`). |
| H6 | the same with `SPIKE_CFG=$T/cfg-headless`, which holds no rule | The control for H5. |

Three runs were repeated because the worker declined, by itself, to read the file the leaking brief named, so no deny was recorded: M2 twice (kept as M2a and M2b) and M3 once (kept as M3a).

## Results

### Row b: the cost of one hook process, and the `if` field

VERIFIED LIVE. Evidence: `$T/runs/B1.debug.log`, `$T/logs/B1.jsonl`, `$T/runs/B1.direct-bench.txt`, `$T/logs/B2.jsonl`.

Claude Code's debug log times each hook command ("finished with status 0 (N ms)"). Over the 20 calls of each kind in B1:

| Hook call | Median | Least | Most |
| :- | :- | :- | :- |
| PreToolUse for Write | 45 ms | 34 ms | 52 ms |
| PreToolUse for Read | 40.5 ms | 33 ms | 48 ms |

The script's own record, from the start of its Node process to its log line, has medians of 35 and 32 ms. Started 20 times directly with a recorded input, the same script took 40 and 36 ms, and an empty Node process took 27 ms. So starting Node is about 27 of the 45 ms, or six tenths.

The `if` field does narrow which handler starts (B2). A handler with no `if` started for every call. `Read(.paper/**)` matched only the `.paper` folder of the session's own folder. `Read(**/.paper/**)` and `Write(**/.paper/**)` matched a `.paper` folder at any depth, and `Write(**/.paper/**)` also matched `.Paper/c.txt`. A rule names one tool: `Edit(**/.paper/**)` did not start for a Write.

Not from a run: B2 made no subagent call and tried no rule that names a caller. That `if` cannot name the caller comes from the rule syntax in the docs, where a rule is a tool name and a pattern for that tool's argument. So `if` could not serve the rows that depend on `agent_type`.

### Row c: the session id

VERIFIED LIVE: equal for every source. Evidence: `$T/logs/C1.jsonl`, `$T/logs/C2-5.jsonl`, `$T/tui/C1-*.txt`.

For startup, compact, clear and resume in the terminal UI, and for startup, resume and compact headless, three values were the same string: `session_id` in the SessionStart hook's input, `CLAUDE_CODE_SESSION_ID` in that hook's own environment, and `CLAUDE_CODE_SESSION_ID` as the next Bash command saw it. `/clear` gave a new id and all three moved together. The headless `/compact` turn ran no Bash command; the resume after it showed the same id.

### Row e: `${CLAUDE_PLUGIN_ROOT}` in a reference file

VERIFIED LIVE: not replaced. Evidence: `$T/logs/E2.jsonl`, `$T/runs/E2.stream.jsonl`.

The Read tool returned the reference file with the literal `${CLAUDE_PLUGIN_ROOT}` and `${CLAUDE_SKILL_DIR}`. In SKILL.md's own text both had been replaced with real paths.

**Found on the way.** Reading a skill's own reference file needs a permission, because the file is in the plugin's folder and not in the project. Plain `-p` denied it (E1, and E4 from the plugin cache). The terminal UI asked (E5). A Read rule in the skill's `allowed-tools` removed the prompt for the turn that invoked the skill (E3a, E3b) and not for the next turn (E6). A hook answering `allow` removed it in both turns (E7).

**The Read rule beside the Bash rule (added after the review).** Evidence: `$T/logs/E8.jsonl` to `E13.jsonl`, `$T/logs/E8-345.jsonl`, the streams of the same names, and `$T/runs/shape-*.validate.txt`. All of it is the invoking turn of a headless run.

- **Two rules together.** With the Bash rule for the engine command and a Read rule for the skill's own `reference` folder in one `allowed-tools`, the engine command ran and the file was read. The stream's `result` listed no denial and no PermissionRequest fired. That held for a YAML list (E8, and E8-345 on 2.1.345), for one line with a comma (E9) and for one line with a space (E10). The Bash hook gave no decision in these runs, so the Bash rule is what let the command through.
- **The narrower Read rule alone** let the Read through (E11).
- **The slash before the variable is needed.** Without it the Read was denied, with one PermissionRequest (E12). This fits the docs: a rule path that starts with `//` is absolute, and one that starts with a single `/` is relative to where the rule was defined. Once the variable is replaced, `/${CLAUDE_PLUGIN_ROOT}/…` starts with `//`.
- **The rule's path counts.** A rule that names another folder under the plugin's root did not cover the file: denied, with one PermissionRequest (E13).
- **The variable is replaced in a Read rule.** E11 against E12 and E13 shows it. The skills docs promise the replacement only for Bash rules in `allowed-tools`, so for a Read rule this is seen behaviour and not documented.
- **Strict validation.** A copy of the built plugin whose SKILL.md held the two rules passed `claude plugin validate --strict` in all three spellings, on 2.1.341 and on 2.1.345. No model is involved.

### Row f: can a skill make the Agent call wait

VERIFIED LIVE: yes headless, no in the terminal UI. Evidence: `$T/logs/F1.jsonl` to `F5.jsonl`, `$T/runs/F4.pane.txt`, `$T/runs/F5.pane.txt`; `node fsum.mjs F1 F2 F3 F4 F5`.

- Headless (F1–F3): all six Agent calls carried `run_in_background: false`, came back with `status: completed`, and the stream's `task_started` said `is_backgrounded: false`. The whole loop ran in one turn, with one `result`.
- Terminal UI (F4, F5): in all four Agent calls the field was absent from the tool input the hook saw. Each came back at once with `status: async_launched`, and the screen said "Backgrounded agent". The loop finished over three turns, as it does without the request.
- **What the model sent (added after the review).** Evidence: the session transcripts of F4 and F5 under `$T/cfg-tui/projects/`, and the `assistant` lines of `$T/runs/F1.stream.jsonl` to `F3`. In the terminal UI the model did pass the field: all four Agent calls in the transcripts carry `run_in_background` as the string `"false"`. So the field was sent and was gone before the hook saw the call. Headless, all six calls carry the boolean `false`, in the stream and at the hook.
- **Inferred, not seen:** the terminal UI's Agent tool does not declare the parameter. A string where the headless runs have a boolean, 4 of 4 against 6 of 6, is what a model writes for a parameter it was not given a type for, and an undeclared field being removed before the hook fits too. No run showed the tool's schema.

### Row g: an editor's integrated terminal

COULD NOT DETERMINE. Evidence: `$T/runs/G-row-g-no-editor.txt`.

The build machine has no display and none of `code`, `codium`, `cursor`, `windsurf`, `zed`, `idea` or `pycharm`. What is known is from the docs: `CLAUDECODE` is set in the processes Claude Code starts, and "IDE extensions also set this in their integrated terminals". The docs list `CLAUDE_CODE_CHILD_SESSION` only for the Bash, PowerShell and Monitor tools, hooks and the status line.

The one command to run in an editor's integrated terminal, typed by hand, with the Claude Code extension installed:

```bash
printf 'CLAUDECODE=%s CLAUDE_CODE_CHILD_SESSION=%s\n' "${CLAUDECODE-unset}" "${CLAUDE_CODE_CHILD_SESSION-unset}"
```

In PowerShell: `"CLAUDECODE=$env:CLAUDECODE CLAUDE_CODE_CHILD_SESSION=$env:CLAUDE_CODE_CHILD_SESSION"` (an empty value means unset).

### Row h: a user `ask` rule on Write

VERIFIED LIVE: it prompts. Evidence: `$T/logs/H1.jsonl`, `$T/runs/H2.host`, `$T/logs/H3.jsonl`, `$T/logs/H4.jsonl`.

- **`ask` rule, headless (H1).** The guard answered `allow` for the worker's output file. A PermissionRequest for Write with `agent_type` `pensmith:worker` fired all the same, and the run denied it: "Permission to use Write has been denied". No output file was written.
- **`ask` rule, with a host (H2).** The host got a `can_use_tool` request for the Write, carrying `matched_ask_rule` with the user's settings as its source. After the host allowed it, the file was written and the loop finished.
- **`deny` rule (H3).** The worker had no Write tool at all: "No such tool available: Write. Write is disabled for this session, in subagents as well as here". No agent action could finish. The main session had none either: the stream's `init` line lists 24 tools without Write, where R1 and H1 list 25 with it. So under this rule the main session cannot write the intake answers file, and a new paper stops at intake, before any agent runs.
- **The same `ask` rule with `--setting-sources project,local` (H4).** No permission request. The guard's `allow` held and the loop finished. This says nothing about a sign-in kept in the user's Claude folder: in this container a nested run signs in from the environment, as the runs with an empty scratch config folder show.
- **No rule (R1).** The output file was written.
- **The main session's own write under the `ask` rule (H5, H6; added after the review).** Evidence: `$T/logs/H5.jsonl`, `$T/logs/H6.jsonl` and the streams of the same names. The main session was asked to write `ANSWERS.json` in a paper-level work folder, and the guard answered `allow`. With the `ask` rule a PermissionRequest fired all the same, plain `-p` denied the write, and no file was written (H5). With no rule the guard's `allow` held and the file was written (H6). So the rule beats both of the guard's allows, not only the agent's.

One thing about the `ask` rule was not seen: the dialog in the terminal UI. H1 and H5 are plain `-p` and H2 is a scripted host. No run showed what the terminal UI puts on screen when a background agent's Write meets the rule.

## Other things seen

- **The command spelling.** Of 111 engine calls in the first 35 sessions, 97 used the by-path spelling exactly. 13 had `cd "<project>" &&` in front and one chained two engine commands with `&&`. The split matters, because the plan does not ship the waiting call:
  - in the three headless waiting-call runs F1–F3, where the whole loop ran in one turn, 10 of 21 calls had the `cd` prefix;
  - in every other run, 4 of 90 calls were in a refused form: 3 `cd` prefixes (M2, M2a, M3a) and the one chained pair (H1). That is about 4%, near the second review's 1 of 46.

  In the turn that invoked the skill, a `cd` prefix was accepted under the skill's `allowed-tools` rule. In a later turn it was denied headless (M2, M2a, M3a).
- **The terminal UI adds keys.** Every event has `scratchpad_dir`. For a tool event that is the only difference: the key sets of a worker's Write, a worker's Read, a Bash call and the Agent call in F4 equal those of R1 but for that key. SessionStart has `model` for `startup` and `compact`; headless has it for `compact` only. A resume adds `seconds_since_last_response`, `context_tokens`, `prompt_cache_likely_expired` and `estimated_cache_write_usd`.
- **A hook's deny is listed** under `permission_denials` in the `result` of the turn it happened in, beside the denials of the permission system.
- **Not tested:** a GitHub-source install, which needs a pushed repository; anything on Windows or macOS.

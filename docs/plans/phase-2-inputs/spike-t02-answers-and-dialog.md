# Spike T02: answers written to a file, and the question dialog

A record of plan task P2-T02. It answers rows a, b, c and d of that task's table. The decisions are in the plan (`../2026-12-10-phase-2-no-key-tier-1.md`, task P2-T02 and "Spike results the plan relies on"). This file holds what was run and what was seen.

- **When:** 2026-12-11 for the runs on Claude Code 2.1.341 and 2.1.345. That attempt was cut off before it wrote anything down. On 2026-12-13 its raw output was checked run by run, and one headless run and five sessions were added on 2.1.346, the version installed by then.
- **Where:** Linux.
- **Model:** the `haiku` alias, in every run.
- **Sessions:** 13 headless runs (`claude -p`) and 14 sessions in the real terminal UI, driven through tmux.
- **Cost:** the 13 headless runs reported 0.151 US dollars in total, 0.008 to 0.014 each. Twelve of the terminal UI sessions were asked with `/cost` and showed 0.151 together; the dearest was 0.052 (M1). M2 and M3, one question each, were not asked.

| Version | What was run on it |
| :- | :- |
| 2.1.341 | Row a's pilot and its ten counted runs. Every dialog measurement of row b. Row c in four modes. Row d with one agent and with three. The two cases with another plugin's hook. |
| 2.1.345 | One run of row a. One session with the worker's write under the `ask` rule, the gate question, the two header lengths, and the calls with one option and with five. |
| 2.1.346 | One run of row a. Two sessions each for bypassPermissions and auto: one with AskUserQuestion as the only tool, one with every tool. One session with both halves of row d, the gate question, the two header lengths, and the calls with one option and with five. |

## What is not here

The raw output (hook logs, streams, screen captures, the agents' output files) stayed in the task's scratch folder, written `$T` below. It is not in the repo, for the reason `README.md` gives; the screen captures also show the model's name and the machine's paths. The hook inputs the tests need are in `tests/fixtures/hook-payloads/`, with their paths and ids replaced by placeholders.

## The harness

It is T01's harness (`spike-t01-hook-facts.md`), rebuilt in a new scratch folder, with these additions.

- **`plugin-brief`** is the recording plugin with a fake engine that issues one drafter action. It copies a brief template into the work folder, filling in the output path, the action id and a new nonce (`SPIKE_BRIEF_TEMPLATE`). Its `submit` copies the agent's output file to the folder `SPIKE_COLLECT` names and checks nothing.
- **`plugin-allow`** is the recording plugin with one more PreToolUse hook, on AskUserQuestion, that stands in for another plugin. With `SPIKE_AUQ=allow` it answers `allow` and nothing else. With `SPIKE_AUQ=allow-rewrite` it answers `allow` with an `updatedInput` that holds the same questions and no answers.
- **`ask.sh <session> <question file>`** types a prompt into a terminal UI session: read this file, call AskUserQuestion once with exactly that JSON, then reply with one line holding the answer. **`ask-inline.sh`** types the JSON into the prompt itself, for a session that has no Read tool.
- **`cfg-ask-tui`** is a scratch config folder whose user settings hold `{"permissions":{"ask":["Write"]}}`. `cfg-tui` holds no permission rule.
- **The recording plugin's hook on AskUserQuestion** only records. It gives no decision, so nothing but Claude Code decided whether the dialog was shown.
- **A terminal UI session** is 150 columns by 50 rows unless a row says otherwise. Each new scratch project first showed the "trust this folder" dialog, which was answered yes.

Every nested `claude` was started with all inherited `CLAUDE*` and `CCR_*` variables removed, with `--model haiku`, and, headless, with `--max-budget-usd 0.50` and a time limit.

## The brief for row a

The journey fixture's own section is too small for the row: its plan assigns one source and its word target is 500. So the brief was made in four steps, each with the repo's own code.

1. `tools/journey-to-plan.ts` ran the journey of `tests/journey.test.ts` from an empty folder up to the point where the next step is `write 1`, with the journey's scripted model and recorded registries.
2. Seven more works were added to that paper's library with the real CLI's `add`, from arXiv, so that they carry their real abstracts. A scripted planner then assigned to section 1 every library work that has an abstract: eight sources.
3. `tools/render-brief.ts` ran `write 1` once on a copy with a model that saves the request, built the drafter's input the way `bin/cli/write.ts` builds it, and rendered it with `renderDrafterPrompt`. The two texts were equal byte for byte (12,344 characters of system text). So the brief holds what Tier 2 sends.
4. The same input with `word_target` set to 1200 was rendered again and wrapped in the brief layout of the plan's D3: the system text, the request, and "How to answer" with the output path, the action id and the nonce. One line of the rendered text differs from step 3. The brief is 12,694 characters.

Five of the eight abstracts hold LaTeX with backslashes (3 to 13 each) and one holds double quotes. Those are the characters a model must escape when it writes JSON.

`tools/check-outputs.ts` judged each output file in the order of D4's steps 4 to 8, with the repo's own code wherever the repo has code for the step:

1. the file exists and decodes as strict UTF-8;
2. its whole text parses with `JSON.parse`, with nothing stripped or repaired first. That is how Tier 2 parses a provider's reply (`complete()` in `bin/lib/anthropic.ts`);
3. the envelope's keys are exactly `action`, `nonce` and `result`, and the first two are the issued ones;
4. `result` passes `checkModelJson` with `SectionDraftSchema`. That function takes a value that is already parsed and checks it against a schema. It does not parse text;
5. `draftProblems` finds nothing (every cited key is an assigned source);
6. the draft does not repeat its action id, nonce, folder token or output path.

## The runs

Commands are given from `$T`. `LOOP` stands for `SPIKE_BASH=allow-engine SPIKE_AGENTS=1 SPIKE_READ=confine`. `BRIEF` stands for `SPIKE_PLUGIN=$T/plugin-brief SPIKE_BRIEF_TEMPLATE=$T/journey/brief-rich/BRIEF.template.md`. `CC346` stands for `SPIKE_CC=<the installed 2.1.346 binary>`.

| Run | Version | Command | What it showed |
| :- | :- | :- | :- |
| A01 | 2.1.341 | `SPIKE_PLUGIN=$T/plugin-brief SPIKE_BRIEF_TEMPLATE=$T/journey/brief/BRIEF.template.md LOOP ./run.sh A01 /pensmith:pensmith`: a pilot with the journey's own one-source brief | A draft of about 330 words. Too short for the row, so it is not counted. It led to the enlarged brief. |
| D01–D10 | 2.1.341 | `BRIEF LOOP SPIKE_COLLECT=$T/results/d ./run.sh D01 /pensmith:pensmith`, ten times; then `node --import <repo tsx> tools/check-outputs.ts <repo> results/d journey/brief-rich/brief-meta.json` | Row a. |
| D-345 | 2.1.345 | the same with `SPIKE_CC` set to a 2.1.345 binary and `SPIKE_COLLECT=$T/results/d345` | Row a, one more run. |
| D-346 | 2.1.346 | the same with `CC346` and `SPIKE_COLLECT=$T/results/d346` | Row a, one more run. |
| B1 | 2.1.341 | `./tui.sh start B1`; then `./ask.sh B1 q-gate.json` and the other question files, with the terminal resized between captures | Row b. |
| C1 | 2.1.341 | `SPIKE_PMODE=bypassPermissions ./tui.sh start C1 --tools AskUserQuestion`; `./ask-inline.sh C1 proj-B/q-gate.json` | Row c, bypassPermissions. |
| C2 | 2.1.341 | the same with `SPIKE_PMODE=auto` | Row c, auto. |
| M1 | 2.1.341 | `SPIKE_PMODE=acceptEdits ./tui.sh start M1 --tools AskUserQuestion`; the gate question (`./ask-inline.sh`), a multi-select question, then the mode was switched to plan (shift+tab) and the gate question was asked again | acceptEdits, multi-select and plan mode. |
| M2 | 2.1.341 | `SPIKE_PLUGIN=$T/plugin-allow SPIKE_AUQ=allow ./tui.sh start M2 --tools AskUserQuestion`; the gate question | Another hook's bare `allow`. |
| M3 | 2.1.341 | the same with `SPIKE_AUQ=allow-rewrite` | Another hook's `allow` with a rewritten input and no answers. |
| R1 | 2.1.341 | `SPIKE_CFG=$T/cfg-ask-tui LOOP ./tui.sh start R1`; typed `/pensmith:pensmith`; later a prompt asking the main session to write an `ANSWERS.json` in a paper-level work folder, three times | Row d. |
| R2 | 2.1.341 | R1's start with `SPIKE_AGENTS=3`, and `/pensmith:pensmith` | Row d with three agents, one after another. |
| V345 | 2.1.345 | R1's start and `/pensmith:pensmith`, with `SPIKE_CC` set to a 2.1.345 binary; then `ask.sh` with `q-gate`, `q-header48`, `q-header49`, `q-one`, `q-five` | The worker's write dialog and the row b checks on 2.1.345. |
| C1-346 | 2.1.346 | as C1 with `CC346` | Row c, bypassPermissions, on 2.1.346. |
| C2-346 | 2.1.346 | as C2 with `CC346` | Row c, auto, on 2.1.346. |
| C1-346t | 2.1.346 | `CC346 SPIKE_PMODE=bypassPermissions ./tui.sh start C1-346t`, with no `--tools`; `./ask-inline.sh C1-346t proj-B/q-gate.json` | Row c, bypassPermissions, in a session that has every tool. |
| C2-346t | 2.1.346 | the same with `SPIKE_PMODE=auto` | Row c, auto, in a session that has every tool. |
| V346 | 2.1.346 | as V345 with `CC346`, and the `ANSWERS.json` prompt once before the questions | Both halves of row d and the row b checks on 2.1.346. |

The question files: `q-gate` is shaped like the outline gate (header `Outline`, the question `Approve this outline? [ref: outline-3f9c2ab41d07]`, the options `Approve` with a 199-character description and `Revise`). `q-header48`, `q-header49` and `q-header62` have a header of that many characters. `q-desc` has four options with descriptions of 100, 300, 600 and 1200 characters. `q-desc-first-long` has a first description of 2000 characters. `q-question-long` has a question of 628 characters. `q-one` has one option and `q-five` has five. `q-multi` is multi-select with three options. `q-cap` has the sizes proposed as caps: a header of 12 characters, a question of 175 with its reference, three options, a first description of 500 characters and two of 65.

## Results

### a. The JSON envelope written to a file

**0 of 10 failed.** Every file parsed, carried the issued action id and nonce, and passed the schema. No draft cited a key outside the eight assigned sources, and none repeated its action id, nonce or path.

| Run | Words | Gaps | Backslashes in the draft | Reported cost (USD) |
| :- | :- | :- | :- | :- |
| D01 | 1280 | 3 | 12 | 0.0108 |
| D02 | 1152 | 2 | 0 | 0.0141 |
| D03 | 990 | 1 | 0 | 0.0126 |
| D04 | 1151 | 1 | 0 | 0.0120 |
| D05 | 952 | 6 | 0 | 0.0119 |
| D06 | 1163 | 3 | 0 | 0.0110 |
| D07 | 954 | 2 | 0 | 0.0127 |
| D08 | 1480 | 1 | 10 | 0.0103 |
| D09 | 1163 | 3 | 0 | 0.0122 |
| D10 | 1125 | 2 | 0 | 0.0124 |
| D-345 | 985 | 2 | 9 | 0.0107 |
| D-346 | 1164 | 2 | 17 | 0.0120 |

- All twelve drafts are within 800 to 1500 words. Four hold LaTeX from the abstracts, with 9 to 17 backslashes each, and one of them also holds two double quotes. All four parsed.
- In every run the `pensmith:worker` agent made one Read, of its brief, and one Write, of `OUTPUT.json`. It started in the background, and the main session ran `submit` after the agent's notice.
- The reported cost is the stream's last `result` line and includes the agent's tokens.
- **What this does not show.** One model, one brief, one section. A larger model, a brief with more sources, or text with more quotation marks could do worse. Attempt 2 exists for that (D4).

### b. The dialog's limits

- **Header.** A header of 48 characters is shown whole. A header of 49 or of 62 characters is cut to its first 47 characters and "…". The cut did not move when the terminal was 60, 80, 150 or 200 columns wide. The tool accepted the long headers: its description asks for 12 characters at most, and nothing enforced that. The same two lengths gave the same result on 2.1.345 and 2.1.346.
- **Option descriptions.** Descriptions of 100, 300, 600, 1200 and 2000 characters were all shown whole, wrapped, in a terminal of 150 by 50. Nothing was cut by length.
- **The terminal's height is the limit.** In a terminal of 80 by 24 the dialog with the four long descriptions was taller than the screen. Only its bottom was shown, under a line reading "↑ 22 more lines": the question and the first options were off screen. Whether the user can scroll back was not tried.
- **Question.** A question of 628 characters was shown whole.
- **Sizes that fit 80 by 24.** `q-cap` was shown whole in a terminal of 80 by 24: the header, the three lines of the question, the eight lines of the first description, the other two options with one line each, and the "Type something else" row the dialog adds.
- **How much room that left, and what the text was.** The dialog took 22 of the 24 rows: a rule, the header line, an empty row, 3 rows of question, 9 rows for the first option (its label and 8 rows of description), 2 rows each for the other two options, the "Type something else" row, an empty row and the row of key hints. Two rows were free. The first description was 99 tokens of four or five characters (`k001 k002 …`), which fill a line almost to its end: seven rows of 69 characters and one of 10. A description row is indented by 7 columns and a question row by 4. A greedy word wrap gives the 8 rows seen at any width from 69 to 73 characters, and 7 rows at 74, so the description is wrapped at 69 to 73 characters in a terminal 80 columns wide. By the same reckoning the question (rows of 71, 69 and 33 characters) is wrapped at 71 to 74. Text with longer words leaves more of each row empty, so 500 characters of it can take more than 8 rows. That was not tried.
- **One option, or five.** The tool answered "Invalid tool parameters". No dialog was shown, and no PreToolUse, PermissionRequest, PostToolUse or PostToolUseFailure hook was called for that call. The same on 2.1.345 and 2.1.346.
- **Answers.** Enter on an option gives that option's label. Text typed in the added row gives the typed text. Esc gives PreToolUse and PermissionRequest and no PostToolUse. A multi-select answer with two options ticked is one string, `Section 1, Section 3`.
- **A PermissionRequest hook event fires for every dialog that is shown,** in every mode tried, bypassPermissions included.

### c. Permission modes

| Mode | Version | Dialog shown | Waited | `permission_mode` in PreToolUse and PostToolUse |
| :- | :- | :- | :- | :- |
| bypassPermissions | 2.1.341 | yes | 115 s, until keys were sent; the screen was the same 84 s apart | `bypassPermissions` |
| auto | 2.1.341 | yes | 109 s; the screen was the same 82 s apart | `auto` |
| acceptEdits | 2.1.341 | yes | 25 s, until keys were sent | `acceptEdits` |
| plan | 2.1.341 | yes | 89 s; the screen was the same 62 s apart | `plan` |
| bypassPermissions | 2.1.346 | yes | 100 s; the screen was the same 80 s apart | `bypassPermissions` |
| auto | 2.1.346 | yes | 116 s; the screen was the same 94 s apart | `auto` |
| bypassPermissions, every tool | 2.1.346 | yes | 112 s; the screen was the same 90 s apart | `bypassPermissions` |
| auto, every tool | 2.1.346 | yes | 110 s; the screen was the same 90 s apart | `auto` |

- In every mode the answer in PostToolUse was the option chosen by key. Apart from the mode's name, the payloads have the keys of a default-mode payload.
- Each wait ended because keys were sent. Nothing ended one by itself, so the longest wait seen, 116 seconds, is a lower bound and not a timeout.
- The first four sessions in bypassPermissions and auto had one tool, AskUserQuestion (`--tools AskUserQuestion`), so that nothing else could run unasked in the scratch project. The last two rows are sessions with every tool, on 2.1.346: the dialog was shown and waited there as well, and the hook log holds no tool call but the question.
- **M1, M2 and M3 were one-tool sessions too.** Their recorded start commands carry `--tools AskUserQuestion`. So the acceptEdits and plan rows above come from one session, on 2.1.341, in which AskUserQuestion was the only tool. This task ran no terminal session with every tool in either mode, and plan mode was run on no other version. The first spike had seen acceptEdits ask through a scripted host (`spike-gates-session.md` B1); nothing before this task had seen plan mode.
- `dontAsk` was not run again. The first spike saw it deny the tool (`spike-gates-session.md` B1).
- **Another hook's bare `allow` (M2):** the dialog was still shown, and the answer was the user's.
- **Another hook's `allow` with a rewritten input and no answers (M3):** no dialog. The tool result was "The user did not answer the questions." and PostToolUse carried `answers: {}`.

### d. A user `ask` rule on Write, in the terminal UI

**The background agent's write.** A dialog appears over the main session while the agent waits:

```
 Create file · from the pensmith:worker agent
 .paper/work/sections/01-intro/<32 hex>/OUTPUT.json
 <the whole content of the file>
 Do you want to create OUTPUT.json?
 ❯ 1. Yes
   2. Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)
   3. No
 tab to amend · ctrl+x ctrl+k twice to stop background agents · esc to cancel
```

- It waits for the user: the screen was the same 29 seconds apart (R1) and 27 seconds apart (V346).
- **Yes:** the file is written, the agent finishes, and the loop goes on to `submit`.
- **No:** the agent's Write fails with a permission denial. The agent reported that it could not write, the main session did not run `submit`, and it asked the user what to do (R2).
- The dialog shows the whole answer file, nonce included. The files in these runs were a few lines long. How the dialog looks for a draft of a thousand words was not seen.
- The recording plugin's guard had answered `allow` each time, and a PermissionRequest event fired each time.
- The same dialog, word for word, on 2.1.345 and 2.1.346.

**How often.** Once for every write. With three agents (R2) there were three dialogs. No choice says "do not ask again for this file". Choosing option 2 at the second dialog switched the session to accept-edits mode and did not stop the third: it came with two choices, Yes and No.

**The main session's `ANSWERS.json`.** The same dialog without the agent's name: "Create file", the path, the content, "Do you want to create ANSWERS.json?" and the same three choices. No gave "Rejected write". Option 2 wrote the file and switched the mode. A second `ANSWERS.json` write in accept-edits mode asked again, with Yes and No only. On 2.1.346 the dialog was the same and Yes wrote the file.

## Other things seen

- **A compound `cd` command asked for permission.** In V346 the model's first Bash call in the turn that invoked the skill was two `cd` commands, `pwd` and the engine command in one line. Claude Code asked: "Multiple directory changes in one command require approval for clarity", with the choices Yes, "Yes, and switch to auto mode" and No. The recording plugin's Bash hook gives no decision for that form, which is what the plan's D8 wants. It is one more spelling of the refused forms T01 counted.
- **A `cd "<project>" &&` prefix** came in 9 of the 10 counted headless runs, once each, in a later turn. Plain `-p` denied it and the model then ran the command as the skill spells it. The stream's last `result` lists that denial.
  - Counted from the hook logs of D01 to D10: 59 engine calls, 50 spelled exactly and 9 with the prefix. D03 had none. The prefixed call was `verify 1` in seven runs, `submit` in one and `next --json` in one, always in the turn after the agent's notice. In D05 the model also ran a bare `cd "<project>"` once, which is not an engine call and is not in the 59.
  - These runs used the background procedure that ships: start the agent, end the turn, go on at the notice. So the figure is not set apart the way T01's three waiting-call runs are. T01 counted 4 of 90 in one of the two refused forms outside those three runs.
  - D-345 and D-346 each had one prefixed call as well.
- **2.1.346 sends the keys 2.1.345 sends.** An AskUserQuestion event and a worker's Write event have `model` and `context_window`, which 2.1.341 does not send.
- **The earlier attempt's 13 fixture drafts were rebuilt from the raw logs** and came out byte for byte the same. A second script that shares no code with the first put each placeholder back and compared every key and value with the recorded hook input: 19 files, none differs.
- **Three more fixtures after the task's review.** The review found that four PostToolUse files had no PreToolUse half, so a test of "nothing is recorded" could pass only because no tool-use id had been noted. The PreToolUse inputs of the acceptEdits, plan and multi-select calls were cut from M1's log with the same builder, and the second script then compared all 22 files with the recorded inputs: none differs. The no-answers call (M3) and the typed-text call (B1) got no file of their own: each one's PreToolUse input, with its placeholders in, is byte for byte `pretooluse-askuserquestion-gate.ui.json`.

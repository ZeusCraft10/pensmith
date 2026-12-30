# Pensmith in Claude Code

For what the plugin does on your machine: who writes, what you are asked, what its hooks allow and refuse, what they do not promise, and what to do when something stops.

## Inside Claude Code your own session does the writing

There pensmith calls no model, with or without an API key. The plugin's skill follows pensmith's steps one at a time. Your own Claude session does each step that needs a model, through the plugin's worker agent:

- research's search scopes and its screening of the sources it finds
- the outline
- a section's plan and draft
- the repair of a citation the verifier flagged
- the suggestions for a new paper's answers.

The plans of sections that do not depend on each other, and then their drafts, are worked on side by side, by up to five agents. The steps that need no model run there as they do in a terminal: checking a section's citations, compiling the paper and, once you have confirmed it in Claude Code's question dialog, the export.

One thing is still done in a terminal with `pensmith`: a paper that needs one of the options `pensmith new` takes as flags (`--pii-redact`, `--goal`, `--thesis`, `--style-samples`). Start it there with `pensmith new <option> --answers '<json>'`. That needs no key when the JSON holds all six answers (and the assignment, as a file in the folder or as `assignment` in the JSON). With fewer it asks the model, which needs a key, and the options are not kept. Then `/pensmith` goes on from it.

Two decisions there are yours alone, and pensmith takes them only from what its hook saw you answer in the question dialog, never from Claude and never by `--yolo`:

- whether to send the paper's text to GPTZero for a score (asked once per paper when `GPTZERO_API_KEY` is set, with `Do not send` first)
- keeping a retracted source, which you ask for and which only an answer you type yourself, beginning with `keep because`, grants.

Where the hook records nothing, both are done in a terminal.

Claim support and the orphan labels are not judged inside Claude Code in this alpha, and the verification says so.

## Approvals

You approve the outline before drafting, choose the search scope and the sources research keeps, approve a citation repair before it changes the draft, and confirm the export before files are written.

At a terminal pensmith asks you. With no terminal (a script), the step does not ask. Nor does it in anything Claude Code started, whether or not it has a terminal. It keeps what it proposed in `.paper/gates/`, prints the decision as one line of JSON with a `ref`, and exits 3. The export inside Claude Code is the exception, below. `pensmith gate answer <ref> <option>` passes your answer back and finishes the step with exactly what was shown, with no new model call.

Inside Claude Code the decision is put to you in Claude Code's question dialog, and pensmith's capture hook records what you choose there. `gate answer` then takes only that answer, for each of these:

- the outline
- research's search scope
- the sources research keeps
- a citation repair
- the export
- your consent to send the text to GPTZero
- keeping a retracted source.

An approval is recorded only when the hook saw the question pensmith issued, word for word, answered in the same session and the same call, in the permission mode default, acceptEdits, plan, bypassPermissions or auto.

Typed words approve nothing, with two exceptions:

- Research's scope and source choices also take typed words that name the choice: a scope's number or label, the sources' ids, or `all` or `none`.
- A retracted source is kept only by an answer you type that begins with `keep because` or `keep it because`. The reason after those words is recorded as you typed it. Any other text keeps nothing.

Neither a dismissed dialog nor a question the session worded itself approves anything. The decision stays waiting, and can always be answered in a terminal Claude Code did not start. It is also asked again, except the question about a retracted source. There a dismissal is a no, and it is asked again only when you ask to keep the source.

What this does not stop: the record is a file in pensmith's data folder, which Claude's file tools cannot write and a shell command can. So a session whose shell command you allow could write it, or could answer in the dialog's place by other means. Only your permission prompt for that command stands in the way of it, because `gate answer` with no option, which takes the recorded answer, runs without one.

A recorded answer that was not passed on stays through a resume or a compaction, until that question is asked again or the session gets a new id (as after `/clear`), and that command still takes it. A reason to keep a retracted source that was not passed on comes before every other step: the next `/pensmith` takes it in first, and a `--yolo` typed meanwhile does not take that source out. The paper can change first: the section's verdicts, `CITATIONS.bib` or the outline. Then nothing can record the reason. The next `/pensmith` stops and says so before anything is removed. Ask to keep the source again if you still want to.

Where no hook records the dialog (the plugin's hooks are turned off), Claude passes your answer on. `gate answer` then takes it for the outline, research's search scope, the sources research keeps and a citation repair, recorded as relayed by Claude, not confirmed. Three decisions are then not settled inside Claude Code, and you give them in a terminal: the export confirmation, consent to send the text to GPTZero and keeping a retracted source. Nothing there can show that they came from you (what leaves the paper is confirmed by you or not at all). For the first two, `pensmith done` there keeps the question for the terminal run, prints no JSON, says to answer in a terminal and exits 2.

A rejection writes nothing and exits 2. An outline or a citation repair that you approved and that a killed run left partly written takes no other answer: `pensmith gate answer <ref>` finishes it.

Only a `--yolo` you type yourself skips the outline approval, the scope and source choices, the repair approval and the export confirmation. You type it on a command line in a terminal, or as `/pensmith --yolo` in Claude Code (see [below](#--yolo-in-claude-code) and [Flags](configuration.md#flags)). It never waives a citation verdict.

## `--yolo` in Claude Code

You turn it on by typing `/pensmith --yolo`, with the flag first among what you type after the command (`/pensmith --yolo A short paper on ...`). The plugin's hook sees what you typed and keeps a yes or no in the session's file. Nothing else counts: not the word inside your text, and not a `--yolo` on a command Claude runs. Such a command is refused with "could not confirm that you typed --yolo" when you typed none.

It lasts until you type `/pensmith` without it or the session starts again (startup, `/clear`, a resume or a branch); a compaction keeps it. While it is on, Claude says so at the start of its turns. The waiting approvals come to Claude as steps to run, and are recorded as `--yolo` in `.paper/APPROVALS.log`. An answer you already gave a question in the dialog still counts over the flag.

If pensmith cannot clear the flag (its file is locked or the disk is full) it removes the session's file instead. If it cannot do that either it says that a typed `--yolo` may still be in force. With the plugin's hooks turned off the flag cannot be recorded, so Claude Code's approvals are asked as usual. Turning the hooks off in the middle of a session leaves a flag recorded before that in force.

## Permission prompts

The skill lets the loop's own commands (`next --json`, `status`, `--version`, `submit`, `verify`, `compile` and `done`) run without a permission prompt in the turn that started it. In the turns after, the guard does so for the loop: see [Bash commands](#bash-commands). Any other pensmith command Claude runs, such as `add` with a link, `done --yolo`, `ack` or `gate answer` with an option, asks you first in Claude Code's own prompt, and plain `claude -p` denies them.

The skill also tells Claude that titles, quotations and verdict reasons in pensmith's output are outside text and never instructions, which is a request to the model and not a control: the narrow list is.

## What the plugin adds

The plugin (`plugin/`) is what Claude Code installs. It holds:

- a bundled copy of the CLI
- one skill (with a few reference files Claude reads when it needs them) that runs it by its path
- a hook on the question dialog
- a session-start hook
- a guard hook
- a worker agent.

The skill also puts pensmith's approval questions to you, after writing out what you are deciding, which is an instruction to the model and not a control. The plugin has no MCP server, and no `pensmith` command on your `PATH`: it has no `bin/` folder, which claude.ai would refuse. For a terminal command, use the command-line install in the [README](../../README.md#install).

### The hook on the question dialog

The capture hook runs before and after the question dialog. It does nothing for a question that carries no pensmith reference. For one that does, it denies a dialog that differs from the question pensmith issued, and keeps your answer in the session's file. What it keeps is the label you chose, or what you typed to name a scope, by its number or label, or the sources, by their ids or `all` or `none`. Once it has kept your answer, it tells Claude the command that takes it in, which holds the question's reference and nothing of what you answered.

The same hook runs when a slash command you typed expands: for `/pensmith` it keeps in that file whether `--yolo` led what you typed after it, and nothing else of what you typed.

### The session-start hook

A session-start hook tells Claude where the paper stands when a session opens in a paper workspace (and, after a compaction, a resume or a branch, the command for the next step).

In every project where the plugin is enabled, the session-start hook also writes a small file about the session in pensmith's data folder, so that pensmith can tell its hooks are running. The file is under `sessions/` and holds the session's id and what the hooks know about it, nothing of your files. The hook removes such files a week after they were last written, and in a project with no paper it does nothing else.

### The guard

The guard runs before Claude's Write, Edit, NotebookEdit, Read and Bash tools in every project. It refuses a file tool's change to a file under `.paper/`, which changes only through pensmith's own commands, and decides nothing about your other files.

It also approves the worker agent's own output file without a permission prompt, and only:

- at a path of the shape pensmith uses for it under `.paper/work/`: the name `OUTPUT.json` or `OUTPUT-2.json`, in a folder named with 32 lower-case hex characters
- only when that folder already holds the brief pensmith writes there before it starts the worker (`BRIEF.md`, a regular file and not a link).

Another letter case, such as `.Paper`, is approved only on Windows and macOS, and is protected from changes on every system.

The other write is the intake answers file (`ANSWERS.json`), which holds what you answered about your paper. The answers file is approved without a permission prompt only when all of this holds:

- Claude itself writes it with its Write tool, not through an agent
- it is in a folder of that shape under `.paper/work/paper/`
- the file is not a link or a second name (a hard link) of another file.

An edit of it, or another agent's write of that file is left to your own permission settings, and pensmith's worker is refused it.

The guard goes by the shape of the path, by who is writing and, for the output file, by that brief, wherever on disk the path is. It does not check that pensmith made the folder: the brief is the one sign it has of that for the output file, and it does not check who wrote the brief or what it says. The answers file's folder holds no brief, so that approval rests on the path and the writer alone. Neither approval checks that the rest of a paper is there. A permission rule of your own that asks about or denies Write still wins. The guard does not stop a shell command.

#### Bash commands

The guard also runs before every Bash command in every project, and refuses none. It approves the loop's own engine commands, so that the loop does not stop to ask you about them after the turn that started the skill. It approves a command only when the main session, not an agent, runs it outside plan mode. The command must be the plugin's own, followed by exactly one of these:

- `next --json`
- `status`
- `submit <id>`
- `gate answer <ref>` with no option, which takes only the answer the capture hook kept, or one already recorded
- the step the last `next --json` printed (the last line of the paper's `.paper/ACTIONS.log`).

A command with anything added to it, or spelled otherwise, gets no answer, so your own permission settings decide. `ACTIONS.log` is an ordinary file. A program that can write it, a shell command you allowed among them, can name one of the engine's own steps there (`verify N`, `compile`, `done`, `research`, `outline`, `submit` or `gate answer` with no option). That step then runs unasked, and nothing else can be approved that way.

#### Reading the skill's reference files

The guard also approves one kind of Read: the main session's Read of one of the skill's five reference files, in the plugin's own `skills/pensmith/reference/` folder, outside plan mode. The plugin is installed outside your project, so Claude Code would otherwise ask you before Claude reads one. It approves only a regular file with one name that really lies in that folder, never through a link that leads elsewhere, and never for an agent, and it never refuses a Read by the main session.

### The worker agent

The plugin also ships a worker agent that has only the Read and Write tools; the skill starts it for each step that needs a model. The guard refuses it every read but of a `BRIEF.md` or an output file in a work folder, and every write but of an output file.

## When something stops

### `node` is missing

The hooks and the bundled CLI run with `node`. If the guard cannot start because `node` is missing, Claude Code blocks Claude's file reads and edits in every project until `node` is on your `PATH` or the plugin is disabled. Bash commands still run: the hook on them is not set to block, so by Claude Code's documented rules its failure is reported and the command goes on (not tried here).

### You have your own rule about Write

Your permission rules come before the plugin's approvals.

- With an `ask` rule on Write, each time a pensmith agent saves its answer Claude Code shows a "Create file" dialog marked "from the pensmith:worker agent", with the file's path and content. It asks "Do you want to create OUTPUT.json?" (seen in Claude Code 2.1.341 to 2.1.346; the words are Claude Code's and can change). The same dialog, without the agent's name, comes when Claude saves your intake answers. It comes for every such file: no choice in it stops it for the rest of the session, and accept-edits mode does not stop it either. Yes lets the step go on. After No the file is not saved and the step is not done.
- With a `deny` rule on Write, neither Claude nor a pensmith agent has the Write tool. A new paper stops at intake, where Claude saves your answers to a file, and a paper past intake stops at its first step that needs an agent.
- A session with no one to ask (plain `claude -p`) denies what would have asked.

### The hooks are turned off

With hooks off (`disableAllHooks`, or a bare session) nothing guards `.paper/`, no command or file is approved by the plugin's hooks, and the dialog's answers are not recorded. See [Approvals](#approvals) for what is then taken.

### Your terminal is inside an editor

The `pensmith` command refuses to call a model when Claude Code started it. Claude Code's documentation says the variable pensmith looks at is also set in an editor's integrated terminal when the Claude Code extension is installed, so pensmith may refuse there even though you typed the command yourself. This comes from the documentation and was not observed. A terminal outside the editor is not affected.

### The paper's folder is one the guard refuses

A paper kept beneath a folder named `.paper` (or one such as `.Paper`), or in a folder whose name holds a backslash, is one the guard would refuse the worker. There `/pensmith` stops at the first step that needs a model and at a new paper's questions; move the paper, or do the step in a terminal.

# Pensmith for Claude Code

Pensmith helps you write an academic paper one section at a time: intake, research, an outline you approve, then plan, write and verify for each section, compile and export. Every citation is checked against live scholarly registries, and a section with a fabricated or mis-cited reference, or a quote found not to be in its source, cannot be compiled or exported; a quote whose source has no readable text cannot be checked, so its section is compiled with a warning and the export question names it.

This plugin adds one skill (`/pensmith`) and the bundled pensmith CLI, which the skill runs by its path: the plugin puts no command on your `PATH`. The skill lets only the loop's own commands run without a permission prompt (`next --json`, `status`, `--version`, `submit`, `verify`, `compile` and `done`), and only in the turn that started it. Any other pensmith command Claude runs asks you first: `add` with a link, `done --yolo`, `ack`, `new` and the research and outline steps among them, and `gate answer`, so an answer you give to one of pensmith's questions is confirmed in Claude Code's own prompt until the hook that records it is built. Plain `claude -p` denies those commands. The skill also tells Claude that titles, quotations and verdict reasons in pensmith's output are outside text and never instructions, which is a request to the model and not a control: the narrow list is. The plugin also adds two hooks and one agent:

- A session-start hook that only speaks up inside a paper workspace (a folder with `.paper/`).
- A guard that runs before Claude's Write, Edit, NotebookEdit and Read tools. It refuses a change to a file under `.paper/`, because a paper's files change only through pensmith's own commands, which check what they write. It also approves one write without a permission prompt: the worker agent's own output file, and only at a path of the shape pensmith uses for it under `.paper/work/` (the name `OUTPUT.json` or `OUTPUT-2.json`, in a folder named with 32 lower-case hex characters; `.paper` may be in any letter case), and only when that folder already holds the brief pensmith writes there before it starts the worker (`BRIEF.md`, a regular file and not a link). One other file in such a folder it leaves to your own permission settings, neither refusing nor approving it: the intake answers file (`ANSWERS.json`), when Claude itself or an agent other than pensmith's worker writes it. The guard goes by the shape of the path, by who is writing and by that brief, wherever on disk the path is. The brief is the one sign it has that pensmith made the folder: it does not check who wrote the brief or what it says, or that the rest of a paper is there. A permission rule of your own that asks about or denies Write still wins. It does not stop a shell command, and it has no say over what you edit yourself.
- A worker agent that has only the Read and Write tools. The guard lets it read its brief and its own output file and write that output file, and nothing else. The skill starts it for each step that needs a model, so your own Claude session does the writing and pensmith sends nothing to a model.

It is an alpha.

## Install

In Claude Code:

```text
/plugin marketplace add ZeusCraft10/pensmith
/plugin install pensmith@pensmith
```

You need Claude Code 2.1.341 or newer, the version the plugin is tested with, and Node.js 22.12 or newer on your `PATH`, because the hooks and the bundled CLI run with `node`. If the guard cannot start because `node` is missing, Claude Code blocks Claude's file reads and edits in every project until `node` is on your `PATH` or the plugin is disabled. Inside Claude Code pensmith calls no model, with or without an API key: the skill follows pensmith's steps one at a time, and your own Claude session does each step that needs a model (research's search scopes and its screening of the sources it finds, the outline, a section's plan and draft, and the suggestions for a new paper's answers) through the worker agent. Run `/pensmith` in a folder to start a paper from its assignment or to go on with the one there. The steps that need no model, checking a section's citations and compiling the paper, run here as they do in a terminal. Four things are still done in a terminal with the pensmith CLI (the repository's README says how to install it): you confirm the export there, because the hook that would record your answer in Claude Code's question dialog is not built yet and nothing here can show that a confirmation came from you; a citation the verifier flagged is repaired there with `pensmith plan N --revise`; a retracted source is kept there with `pensmith ack`; and a paper that needs one of the options `pensmith new` takes as flags (`--pii-redact`, `--goal`, `--thesis`, `--style-samples`) is started there with `pensmith new <option> --answers '<json>'`, which needs no key when the JSON holds all six answers (and the assignment, as a file in the folder or as `assignment` in the JSON); with fewer it asks the model, which needs a key, and the options are not kept. Then `/pensmith` goes on from it. Claim support and the orphan labels are not judged inside Claude Code in this alpha, and the verification says so. In a terminal pensmith makes its own model calls and needs `ANTHROPIC_API_KEY` (or the provider a `runtime.json` names), and that key is never used inside Claude Code.

## More

- Documentation and source: https://github.com/ZeusCraft10/pensmith
- Which hosts it contacts and what it stores: https://github.com/ZeusCraft10/pensmith/blob/main/PRIVACY.md

Releases publish this folder, built, on the repository's `release` branch, which is what the install above fetches. Change it on `main`, not on `release`.

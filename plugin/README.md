# Pensmith for Claude Code

Pensmith helps you write an academic paper one section at a time: intake, research, an outline you approve, then plan, write and verify for each section, compile and export. Every citation is checked against live scholarly registries, and a section with a fabricated or mis-cited reference, or a quote that is not in its source, cannot be compiled or exported.

This plugin adds one skill (`/pensmith`) and the bundled pensmith CLI, which the skill runs by its path: the plugin puts no command on your `PATH`. It also adds two hooks and one agent:

- A session-start hook that only speaks up inside a paper workspace (a folder with `.paper/`).
- A guard that runs before Claude's Write, Edit, NotebookEdit and Read tools. It refuses a change to a file under `.paper/`, because a paper's files change only through pensmith's own commands, which check what they write. It also approves one write without a permission prompt: the worker agent's own output file, and only at a path of the shape pensmith uses for it under `.paper/work/` (the name `OUTPUT.json` or `OUTPUT-2.json`, in a folder named with 32 lower-case hex characters; `.paper` may be in any letter case), and only when that folder already holds the brief pensmith writes there before it starts the worker (`BRIEF.md`, a regular file and not a link). One other file in such a folder it leaves to your own permission settings, neither refusing nor approving it: the intake answers file (`ANSWERS.json`), when Claude itself or an agent other than pensmith's worker writes it. The guard goes by the shape of the path, by who is writing and by that brief, wherever on disk the path is. The brief is the one sign it has that pensmith made the folder: it does not check who wrote the brief or what it says, or that the rest of a paper is there. A permission rule of your own that asks about or denies Write still wins. It does not stop a shell command, and it has no say over what you edit yourself.
- A worker agent that has only the Read and Write tools. The guard lets it read its brief and its own output file and write that output file, and nothing else. The skill does not start it yet, so nothing is drafted inside Claude Code in this alpha.

It is an alpha.

## Install

In Claude Code:

```text
/plugin marketplace add ZeusCraft10/pensmith
/plugin install pensmith@pensmith
```

You need Claude Code 2.1.341 or newer, the version the plugin is tested with, and Node.js 22.12 or newer on your `PATH`, because the hooks and the bundled CLI run with `node`. If the guard cannot start because `node` is missing, Claude Code blocks Claude's file reads and edits in every project until `node` is on your `PATH` or the plugin is disabled. Inside Claude Code pensmith calls no model, with or without an API key, and this alpha cannot yet research, propose an outline, plan or draft there. Those steps run with the pensmith CLI in a terminal, where they need `ANTHROPIC_API_KEY` (the repository's README says how to install it). The steps that need no model run here: run `/pensmith` in the paper's folder to check its citations and compile it. In this alpha you confirm the export in a terminal: the hook that would record your answer in Claude Code's question dialog is not built yet, so nothing here can show that a confirmation came from you. A new paper starts here with the assignment, which your session asks you for and pensmith keeps word for word; the clarifier that suggests answers to the intake questions is a model step, so `pensmith new` in a terminal picks it up and asks you the questions.

## More

- Documentation and source: https://github.com/ZeusCraft10/pensmith
- Which hosts it contacts and what it stores: https://github.com/ZeusCraft10/pensmith/blob/main/PRIVACY.md

Releases publish this folder, built, on the repository's `release` branch, which is what the install above fetches. Change it on `main`, not on `release`.

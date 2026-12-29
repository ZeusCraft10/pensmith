# Pensmith for Claude Code

Pensmith helps you write an academic paper one section at a time: intake, research, an outline you approve, then plan, write and verify for each section, compile and export. Every citation is checked against live scholarly registries. A section with a fabricated or mis-cited reference, or a quote not found in its source, cannot be compiled or exported; an unchecked quote, whose source has no readable text, compiles with a warning the export question names.

It is an alpha.

## Before you install

You need Claude Code 2.1.341 or newer, the version the plugin is tested with, and Node.js 22.12 or newer on your `PATH`, because the hooks and the bundled CLI run with `node`. If the guard cannot start because `node` is missing, Claude Code blocks Claude's file reads and edits in every project until `node` is on your `PATH` or the plugin is disabled. Bash commands still run: the hook on them is not set to block, so by Claude Code's documented rules its failure is reported and the command goes on (not tried here).

In Claude Code:

```text
/plugin marketplace add ZeusCraft10/pensmith
/plugin install pensmith@pensmith
```

Then run `/pensmith` in a folder to start a paper from its assignment or to go on with the one there.

## What it adds

One skill (`/pensmith`), the bundled pensmith CLI, which the skill runs by its path (the plugin puts no command on your `PATH`), three hooks and a worker agent.

- **A hook on the question dialog.** It checks that a pensmith question is the one pensmith issued and keeps your answer, which is how an approval is taken. A shell command you allow can write that record, so your permission prompt is what stands in the way of that.
- **A session-start hook.** In a folder with a paper it tells Claude where the paper stands. In every project where the plugin is enabled it writes a small file about the session in pensmith's data folder.
- **A guard** that runs before Claude's Write, Edit, NotebookEdit, Read and Bash tools. It refuses a change by a file tool to a file under `.paper/`, approves the main session's Read of the skill's own reference files, and approves the loop's own engine commands. It does not stop a shell command.
- **A worker agent** that has only the Read and Write tools. Your own Claude session does the writing through it. The guard refuses it every read but of a `BRIEF.md` or an output file in a work folder, and every write but of an output file.

The guard also approves the worker agent's own output file without a permission prompt, and only:

- at a path of the shape pensmith uses for it under `.paper/work/`: the name `OUTPUT.json` or `OUTPUT-2.json`, in a folder named with 32 lower-case hex characters
- only when that folder already holds the brief pensmith writes there before it starts the worker (`BRIEF.md`, a regular file and not a link).

Another letter case, such as `.Paper`, is approved only on Windows and macOS, and is protected from changes on every system.

The other write is the intake answers file (`ANSWERS.json`), which holds what you answered about your paper. The answers file is approved without a permission prompt only when all of this holds:

- Claude itself writes it with its Write tool, not through an agent
- it is in a folder of that shape under `.paper/work/paper/`
- the file is not a link or a second name (a hard link) of another file.

An edit of it, or another agent's write of that file is left to your own permission settings, and pensmith's worker is refused it.

The guard goes by the shape of the path, by who is writing and, for the output file, by that brief, wherever on disk the path is. It does not check that pensmith made the folder: the brief is the one sign it has of that for the output file, and it does not check who wrote the brief or what it says. The answers file's folder holds no brief, so that approval rests on the path and the writer alone. Neither approval checks that the rest of a paper is there. A permission rule of your own that asks about or denies Write still wins. [All of what the hooks allow and refuse](https://github.com/ZeusCraft10/pensmith/blob/main/docs/guide/claude-code.md#what-the-plugin-adds).

## Permission prompts

The skill lets the loop's own commands run without a permission prompt (`next --json`, `status`, `--version`, `submit`, `verify`, `compile` and `done`) in the turn that started it, and the guard does so for the loop in the turns after. Any other pensmith command Claude runs asks you first: `add` with a link, `done --yolo`, `ack`, `new` and `gate answer` with an option among them. With no option `gate answer` takes only the answer pensmith's hook saw you give in the question dialog, or one already recorded. Plain `claude -p` denies those commands.

## Who writes, and what stays in a terminal

Inside Claude Code pensmith calls no model, with or without an API key: your own Claude session does each step that needs a model. The steps that need no model, checking a section's citations, compiling the paper and, once you have confirmed it in the question dialog, the export, run here as they do in a terminal.

One thing is still done in a terminal with the pensmith CLI (the repository's README says how to install it): a paper that needs one of the options `pensmith new` takes as flags (`--pii-redact`, `--goal`, `--thesis`, `--style-samples`). Start it there with `pensmith new <option> --answers '<json>'`. That needs no key when the JSON holds all six answers (and the assignment, as a file in the folder or as `assignment` in the JSON). With fewer it asks the model, which needs a key, and the options are not kept. Then `/pensmith` goes on from it.

Two decisions there are yours alone, and pensmith takes them only from what its hook saw you answer in the question dialog, never from Claude and never by `--yolo`:

- whether to send the paper's text to GPTZero for a score (asked once per paper when `GPTZERO_API_KEY` is set, with `Do not send` first)
- keeping a retracted source, which you ask for and which only an answer you type yourself, beginning with `keep because`, grants.

Where the hook records nothing, both are done in a terminal.

Claim support and the orphan labels are not judged inside Claude Code in this alpha, and the verification says so.

In a terminal pensmith makes its own model calls and needs `ANTHROPIC_API_KEY` (or the provider a `runtime.json` names), and that key is never used inside Claude Code.

Type `/pensmith --yolo` to skip the approval gates (the outline, research's scope and sources, a citation repair and the export confirmation). Only the flag you type counts. It lasts until you type `/pensmith` without it or the session starts again, is resumed, cleared or branched, and it never waives a citation verdict, sends your text to GPTZero or keeps a retracted source.

## More

- [The guide](https://github.com/ZeusCraft10/pensmith/blob/main/docs/guide/claude-code.md), with [the verifier](https://github.com/ZeusCraft10/pensmith/blob/main/docs/guide/verifier.md) and [settings](https://github.com/ZeusCraft10/pensmith/blob/main/docs/guide/configuration.md)
- [Documentation and source](https://github.com/ZeusCraft10/pensmith)
- [Which hosts it contacts and what it stores](https://github.com/ZeusCraft10/pensmith/blob/main/PRIVACY.md)

Releases publish this folder, built, on the repository's `release` branch, which is what the install above fetches. Until the first release is published, the repository's README says how to run the plugin from a checkout.

<p align="center">
  <img src="assets/pensmith-banner.svg" alt="Pensmith" width="660">
</p>

<p align="center">
  <strong>Turn an assignment prompt into a sourced draft, one section at a time, with every citation checked against the live record before the section can ship.</strong>
</p>

<p align="center">
  <a href="https://github.com/ZeusCraft10/pensmith/actions/workflows/ci.yml"><img src="https://github.com/ZeusCraft10/pensmith/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPLv3-blue.svg" alt="License: AGPL-3.0-or-later"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22.12-brightgreen.svg" alt="Node >=22.12">
  <img src="https://img.shields.io/badge/status-alpha%20(0.3.0--alpha.1)-orange.svg" alt="Status: alpha">
</p>

<p align="center">
  <a href="#what-it-does-and-what-it-refuses">What it does</a> ·
  <a href="#install">Install</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#what-it-does-not-do-yet">Limits</a> ·
  <a href="#in-a-terminal">Terminal</a> ·
  <a href="#guide">Guide</a>
</p>

---

## What it does and what it refuses

Pensmith is a [Claude Code](https://claude.com/claude-code) plugin, with a command-line version, that helps you write an academic paper one section at a time: **intake → research → outline → (plan → write → verify, for each section) → compile → done**. Each section has its own folder, so redoing one never touches the others.

What makes it different from asking a model to write your paper: a section with a bad citation cannot be compiled or exported. These block it:

- a citation of a work that no registry holds, or whose details do not match the registry's record (`FABRICATED`, `MIS-CITED`);
- a citation of a retracted work that you have not acknowledged (`RETRACTED`);
- a citation that could not be checked, because no registry answered or the entry has no identifier to look up (`UNRESOLVED`);
- a citation typed as text, or one that does not parse (`RAW_CITATION`, `UNPARSEABLE`);
- a quotation that is not in its source (`NOT_FOUND`).

The check is made by code, not by a model. It runs on each section and cannot be skipped.

It looks each cited work up in the registries that hold scholarly records (Crossref, arXiv, PubMed and others) and looks for each quotation in the source's open-access text. This is what a blocked section looks like. It cites a retracted paper and an entry that was made up for the example:

```text
pensmith verify: wrote failed VERIFICATION.md to .../.paper/sections/01-intro/VERIFICATION.md
pensmith verify: section 1: [@wakefield1998] is RETRACTED
pensmith verify: section 1: [@smith2024attention] is FABRICATED
```

`pensmith compile` then answers `REFUSED` and writes no draft. A retracted work that your paper has to discuss can be kept, with a reason you type. A quotation whose source has no readable text cannot be checked: the section goes on with a warning, and the export question names it. A check of citations does not make a paper true, and it does not replace reading your sources.

## Install

You need:

- **Claude Code 2.1.341 or newer**, the version the plugin is tested with. Older versions may refuse its manifest or ignore parts of its hooks.
- **Node.js 22.12 or newer on your `PATH`.** In the shell you start Claude Code from, `node --version` must print `v22.12.0` or later. Claude Code's native installer does not install Node. The plugin's hooks run with `node`; if it is missing, Claude Code blocks Claude's file reads and edits in every project until it is there or the plugin is disabled. Bash commands still run.
- [Pandoc](https://pandoc.org/installing.html) to get a Word file, and TeX (pdflatex) as well for a PDF. Without Pandoc you get Markdown, and part of the citation check does not run.

**No release has been published yet.** Until the first release is tagged, run the plugin from a checkout. The bundle is not committed, so build it first: `npm ci && npm run bundle && claude --plugin-dir plugin`.

Once a release is published, install the latest release from inside Claude Code:

```text
/plugin marketplace add ZeusCraft10/pensmith
/plugin install pensmith@pensmith
```

A release is the built plugin, so nothing is built or installed with npm on your machine.

For the command line as well (you do not need it for the plugin):

```bash
git clone https://github.com/ZeusCraft10/pensmith.git
cd pensmith
npm ci
npm run bundle      # builds the command-line bundle
npm link            # puts `pensmith` on your PATH
pensmith doctor     # checks Node, Pandoc, keys and the install
```

## Quick start

Open Claude Code in the folder you want the paper in, and type:

```text
/pensmith
```

1. It asks for your assignment, or reads an `assignment.txt`, `.md` or `.pdf` that is already in the folder. Then it asks six short questions: topic, discipline, length, citation style, audience and whether to argue against objections.
2. It searches for sources. You choose the search scope and which sources to keep.
3. It proposes an outline, which you approve.
4. It plans, drafts and checks each section. **The drafts are written by your own Claude session.** Inside Claude Code pensmith calls no model, with or without an API key, so you need no key; the writing counts against your Claude usage.
5. It compiles the paper and asks before it exports. The file is in `.paper/export/`: a Word file with Pandoc installed, otherwise Markdown.

If a citation is flagged, it can propose a repair, and it asks before changing the draft. You can stop at any point and type `/pensmith` again to go on.

As one example of time and cost, a paper of about 500 words in six sections took under 7 minutes from an empty folder to a Word file. It was made with a small model and with approvals skipped, for about 13 US cents of the session's usage. It varies with the paper, the model and how long you take to answer.

## What the plugin does on your machine

- Its guard hook checks Claude's file tools and Bash commands in every project where the plugin is enabled. It refuses a change by Claude's file tools to a file under `.paper/`, which changes only through pensmith. It also lets pensmith's own steps run without a permission prompt. It does not stop a shell command.
- An approval is taken from your answer in Claude Code's question dialog, not from words in the chat. The limit: a shell command you allow could write the record of that answer, or answer in its place.
- The paper stays in `.paper/`, with lists of what pensmith did (`.paper/ACTIONS.log`), how each approval was given (`.paper/APPROVALS.log`) and what it contacted (`.paper/EGRESS.log`).
- Your own permission rules come first. An `ask` rule on Write brings a dialog for each file pensmith saves; a `deny` rule stops it.
- It contacts scholarly registries to search and check. [PRIVACY.md](PRIVACY.md) lists every host and what is sent. There is no telemetry.

[Pensmith in Claude Code](docs/guide/claude-code.md) has the full account.

## What it does not do yet

This is version **0.3.0-alpha.1, an alpha**. Expect rough edges.

- Inside Claude Code it does not judge whether a source supports the claim it is cited for. It checks that the work exists, matches your entry and is not retracted, and that quotations are in it.
- The humanizer (a pass to make the prose read better) does not run.
- Research does not read from Zotero.
- Direct quotations are checked only against open-access text.
- Some ordinary text looks like a citation and is flagged; the reason says [how to clear it](docs/guide/verifier.md#if-something-is-flagged-and-it-is-fine). Some citation forms typed as text are not caught.
- A paper that needs `--pii-redact`, `--goal`, `--thesis` or `--style-samples` has to be started in a terminal.
- It has been tried in real Claude Code sessions on Linux only, not on Windows or macOS.

## In a terminal

The command line does the same steps outside Claude Code. It makes its own model calls, so it needs `ANTHROPIC_API_KEY` (or another provider, see [configuration](docs/guide/configuration.md#models-and-cost)), and those calls are billed to that key.

```bash
pensmith
```

One run takes step after step until it needs you: a question, a source no registry could be asked about, a refusal or a failure. It can spend up to the paper's cost cap ($5 unless you set another) before it stops. Naming a step, such as `pensmith plan 2`, takes that one step. An outline table you wrote by hand is taken as approved in a terminal; Claude Code asks you first. In an editor's built-in terminal pensmith may refuse to call a model ([why](docs/guide/claude-code.md#your-terminal-is-inside-an-editor)).

## Guide

- [How pensmith works](docs/guide/how-it-works.md): the steps, the outline, sources, and where a paper is kept.
- [The citation verifier](docs/guide/verifier.md): what is checked, what is blocked, what to do about it and how to clear a false alarm.
- [The verifier's exact rules](docs/guide/verifier-rules.md): a reference for every rule of the checks.
- [Adding sources yourself](docs/guide/adding-sources.md): what `pensmith add` takes and what it refuses.
- [Compile and export](docs/guide/export.md): what `done` checks and writes.
- [Pensmith in Claude Code](docs/guide/claude-code.md): approvals, hooks, permission prompts, `--yolo` and troubleshooting.
- [Settings, models and cost](docs/guide/configuration.md): flags, environment variables, the cost cap, Style Match and privacy.
- [Commands](docs/guide/commands.md): every command.

To work on pensmith, read [CONTRIBUTING.md](CONTRIBUTING.md) and [README-DEV.md](README-DEV.md).

## Credits

Pensmith is heavily inspired by [Get Shit Done](https://github.com/gsd-build/get-shit-done) by TÂCHES (Lex Christopherson) and the [gsd-plugin](https://github.com/jnuyens/gsd-plugin) repackaging by Jasper Nuyens. The skill, workflow-body and handoff patterns are theirs, and the **section-as-phase** mental model is a direct application of GSD's structured-workflow philosophy to academic writing. The domain (academic writing instead of code), the command UX (single-command vs. per-stage), and the implementation are independent.

## Disclaimer

Pensmith is a structured research-and-drafting assistant for academic writing. It helps you turn an assignment prompt into a sourced outline or, optionally, a full draft, using only verifiable peer-reviewed and configurable academic sources. It includes a citation verifier that re-fetches every cited DOI and flags unsupported claims for human review. A humanizer pass that improves readability is planned, but this version does not run it.

This tool is for your own writing, research, and learning. **It is not a guarantee against AI detectors, and it is not a substitute for doing the reading.** Submitting fully tool-generated work as your own is, in many institutions, a violation of academic-integrity policy. You are responsible for the work you submit.

## License

[AGPL-3.0-or-later](LICENSE) © Akhil Achanta

The plugin bundles inline other packages' code under their own licences; a release carries their notices in `THIRD-PARTY-NOTICES`.

# How pensmith works

Pensmith guides you through a paper-writing workflow: **intake → research → outline → (plan → write → verify, for each section) → compile → done**. It ships as a [Claude Code](https://claude.com/claude-code) plugin and as a Node.js command-line tool; both run the same `pensmith` CLI.

```mermaid
flowchart LR
    A[intake] --> B[research]
    B --> C[outline]
    C --> D{per section}
    D --> P[plan]
    P --> W[write]
    W --> V[verify]
    V -->|pass| D
    V -->|"blocking verdict"| X[blocked: revise and re-verify]
    X --> P
    D -->|all sections verified| E[compile]
    E --> F[done / export]
```

## A paper is a project, a section is a phase

Each section gets its own `.paper/sections/<N>-<slug>/` folder holding its `PLAN.md`, `DRAFT.md` and `VERIFICATION.md`. Re-doing section 3 never touches sections 1, 2, 4 or 5, and the verifier runs on one section at a time. A new outline (`pensmith outline --force`) never renumbers a folder: a section it keeps keeps its folder and its work, and a section it inserts gets the number of the one before it and a letter (`03b-validity-threats/`).

## Intake keeps the assignment and your answers

`pensmith new` reads the assignment from `--from <file>`, or from an `assignment.txt`, `.md` or `.pdf` in the folder. It keeps the assignment word for word in `.paper/PROJECT.md`.

It then asks six questions: topic, discipline, length, citation style, audience and counterargument. It offers suggestions from the assignment.

- Your answers are stored in `.paper/INTAKE.json`, which research, the outline and the export read.
- The citation style you choose is saved as `[project] citation_style` in `.paper/config.toml`.
- Without a terminal it prints the questions as one JSON line and exits 3. Answer them with `pensmith new --answers '<json>'`, or give a JSON file.

Once a paper's intake is done, `pensmith new` in its folder refuses to change the assignment or an answer. It exits 2 and changes nothing. `pensmith new --force` starts the paper over, and keeps the earlier assignment and answers in `.paper/intake-replaced/`.

Some assignment files are refused:

- An assignment PDF with no readable text, such as a scan, is named as such.
- A file that is not text, such as a Word file, is refused.
- A file found in the folder that is a link leading out of the project is refused with exit 2, before anything is read from it.

A link you name with `--from` is followed, since you named it.

## The outline is the one list of sections

`pensmith outline` asks the model for the outline as structured JSON and checks it before you see it:

- Slugs are unique.
- Dependencies exist and form no loop.
- There is a counterargument section when the intake says one is needed. `--no-counter` waives it, in a terminal only: typed inside Claude Code it is not taken as your word.
- When you answered `none` to the counterargument question, no section of a proposal is marked as one. A table you wrote or edited yourself is not refused for it.
- Assigned sources are in `.paper/LIBRARY.json`.
- No heading holds a citation.

It writes `.paper/OUTLINE.json` and renders `OUTLINE.md` from it. It creates each section's folder with a stub `PLAN.md`, marked `status: stub`. Every step that walks the sections reads that list.

If you edit `OUTLINE.md`, `pensmith outline` checks the edit and takes it in. Until then pensmith goes back to the outline step rather than use a list you changed. In a terminal the edit is taken in at once. Inside Claude Code a table you wrote or edited is put to you as a question first, and taken in only once you approve it.

A proposal kept for your approval is approved by `pensmith outline --yolo` with no new model call; only `--force` asks for a new one. A section folder that the outline no longer names is reported and left alone.

## A plan is checked too

`pensmith plan N` gets the section's sources, claims and brief from the model as structured JSON. It checks that every source is in the library. Then it writes `PLAN.md` itself: the frontmatter comes from the outline, with `status: planned`.

A section that already has a plan is not planned again unless you pass `--force`. In a `pensmith write` of the whole paper, a `PLAN.md` that cannot be read fails only its own section.

## A draft is never replaced unasked

`pensmith write` drafts only sections whose plan is `planned`, or `writing` for a draft that did not finish.

- A section already drafted, verified or edited by hand is left as it is and named. `pensmith write N` refuses it with exit 2.
- `--force` drafts it again and keeps the old draft as `DRAFT.md.bak`.
- A planned section that already holds a draft, after `plan N --force`, is left too. Bare `pensmith` verifies it.
- A section with only a stub plan is not drafted until `pensmith plan N` has planned it.
- A placeholder plan written under `PENSMITH_NO_LLM` is not drafted once a model is configured, until `pensmith plan N --force` has planned it again.

## Research stores the DOI registry's record of each work

`pensmith research` searches Crossref, OpenAlex, arXiv, PubMed and Semantic Scholar for the queries of the scope you choose. `--queries <n>` searches only the first n of them.

It then asks the registry that holds each DOI, Crossref, DataCite or doi.org, for its record.

- The library keeps the title, authors and journal that record gives, in place of the search's spelling. So a PubMed title that ends "[Formula: see text]." or sits in brackets is stored as the journal printed it.
- The abstract, PubMed ID and retraction flag that the search found are kept.

The registry's title may differ from the search's. Its record then takes the work's place only if the first author agrees and the year is within one. The search's abstract and open-access link are then not kept, since they may belong to another work. A DOI that names a different first author, or a year more than one off, leaves the work as the search gave it, with a warning.

A DOI that no registry holds is not printed:

- A work with a PubMed ID, arXiv ID or ISBN is kept under that.
- A work whose only identifier is such a DOI is left out, with a warning that names it, since nothing could verify it.

A registry that cannot be reached leaves the work as its source gave it, with a warning.

A registry that could not be searched has not found nothing. That is so for no connection, an error or an answer it could not read. Research warns once for each such registry that its works are missing from the results. When none of them answers, research exits 2, adds nothing to the library and is not marked done. So `pensmith research` can run again once they answer.

## Section writers see only their own sources

Research builds a library, the outline assigns sources to sections, and each section is drafted from the sources its `PLAN.md` assigns.

The drafter is shown those works from `.paper/LIBRARY.json` and no others: title, authors, year, venue and abstract. They are marked as data rather than instructions. The outline author and the planner see the library the same way.

A draft is sent back once, and then refused so that nothing is saved, when it:

- cites any other key
- cites none of its own sources
- writes a citation as text
- backs a claim with a web link.

A section whose assigned sources the library holds none of is not drafted.

A claim of the plan that no assigned source supports is left out of the draft and printed for you. It is listed in the section's `GAPS.md`, and `pensmith status` says how many each section has and where.

### What counts as a web link

These count, outside code:

- a Markdown link
- a bare `https://` or `www.` address
- a domain with a path, such as `example.org/report.pdf`.

Some names before a slash are prose and not links:

- A two-part name with a file or framework ending, when its first part has a capital or another file name follows: `Node.js/Deno`, `main.py/utils.py`. So `gazeta.pl/raport` is a link.
- A two-part name that starts with a capital and has a capital in its ending, before one capitalised word: `Socket.IO/Redis`, `Europa.Eu/Report`, `Example.NET/About`.

The second rule never applies to the endings `.com`, `.org`, `.net`, `.edu`, `.gov`, `.int`, `.mil`, `.info` and `.biz`, so `Example.Com/Report` is a link. `NET` written all in capitals is the exception, since frameworks write it that way. `Europa.eu/Report` is a link too.

## One library, one key per work

`.paper/LIBRARY.json` holds every source as a CSL-JSON item: authors as family and given names, its DOI, arXiv ID, PubMed ID or ISBN, abstract and where it came from. `CITATIONS.bib` and `CITATIONS.ris` are written from it, in any script.

Research and [`pensmith add`](adding-sources.md) find a work they already hold by its identifiers, so it keeps its citekey across runs. An ISBN counts only for a whole book, since every chapter of a volume prints the volume's. A new work gets a key no other work has had. A source with none of those identifiers is left out, since nothing could verify it.

- A preprint found or added through arXiv is written with its arXiv ID. It is never written with the DOI of the published version that arXiv lists, which names a work with its own title and year.
- The two are still one work, so adding that DOI finds it.
- A chapter in a book series is filed under its volume, with the series as its `series`.

An entry you edit in `CITATIONS.bib` by hand is kept as you wrote it. `@comment` blocks and `%` notes are kept too. They are moved to the top of the file, since entries are written in citekey order.

## Going on from where you are

This is what `/pensmith` in Claude Code and `pensmith` in a terminal do with a paper that is under way.

Each works out the next step from the paper's state, takes it, and says why. In a terminal a bare run goes on to the step after it until it needs you. Inside Claude Code the skill does the same, one step at a time.

A section that failed verification goes to the repair its verdicts call for, not back to the same verify:

- A flagged citation goes to `plan N --revise`, which names it.
- Placeholder text goes to `write N --force`.
- A registry that did not answer goes to verify again.

It never replaces a draft on its own. A draft that cites none of its assigned sources stops with what you can do. That can be a draft you wrote, or one a revise took the last citation out of. When a repair cannot be made, it stops and says what you need to do:

- a revise that left the draft unchanged
- an entry with no identifier of its own to look up, such as a chapter that gives only its book's ISBN
- a DOI whose registration agency gives no metadata pensmith can read.

Removing a quotation leaves what is around it in place. In a note it is taken out inside the note, and the note goes with its mark only where nothing else is in it. In parentheses that hold several sentences only its own goes. In a table its row goes. A heading typed right above the sentence stays. So does a list right below it, unless the sentence introduces it. A list marker goes with an item left empty, and a comma introduction goes with the block it introduces.

A list written inside one sentence, as in `we (1) looked, and (2) left`, goes whole with that sentence. Where the items of a list are sentences of their own, only the one that holds the quotation goes.

Some forms cannot be taken apart so. Then nothing changes, the message names the passage, and you edit `DRAFT.md` by hand:

- a quotation in a table's heading row, or in a table whose rows are not lines of their own (a grid table, a table drawn with dashes, an HTML table)
- a block quotation that holds a table
- a list item with items under it, or one that goes on with a code block
- a block quotation inside a note that holds more than it
- a sentence inside a comment, or one that cannot go without leaving half of a formula, a LaTeX environment, a comment or a code block.

A section that is unverifiable only because a quoted source has no open-access text is compiled, with a warning.

Compile runs again whenever a section, the outline or the bibliography changed since the last compile. The paper counts as done only once the current compile is exported, as `.paper/FINAL.md` and `.paper/EXPORT.json`.

## Where a paper is kept

Everything for a paper lives in `.paper/`, settings (`config.toml`) and state (`STATE.json`) included, never in the folder around it.

A paper started with pensmith 0.2 or earlier kept those two files in the project folder itself. They are moved into `.paper/` the first time pensmith runs there.

- A `config.toml` that also holds settings of another tool is left as it is, and only pensmith's tables are copied.
- A `config.toml` or `STATE.json` there that is a link is left alone and not moved.

`.paper/.gitignore` keeps these out of git:

- the unredacted intake, `INTAKE.raw.local`
- the added PDF texts, `sources/`
- pensmith's own working folders, `work/` and `actions/`. They hold what a model is asked in one step, what it answered, the engine's record of that step, and the text shown to you before a question.

The paper's folder also holds these records, among other files:

- the steps pensmith handed out, `.paper/ACTIONS.log`
- how each approval was given, `.paper/APPROVALS.log`
- the requests it made, `.paper/EGRESS.log`
- the session log, `.paper/SESSION.log`
- what model calls cost, `.paper/COSTS.jsonl`

[PRIVACY.md](../../PRIVACY.md) says what the first four hold.

## The parts

- **The CLI** (`bin/`) holds the whole workflow: state, research adapters, the verifier, compile and export. All network access goes through one HTTP module with SSRF protection.
- **The plugin** is what Claude Code installs: a bundled copy of that CLI, one skill, three hooks and a worker agent. There is no MCP server. See [Pensmith in Claude Code](claude-code.md#what-the-plugin-adds).

Approvals are described under [Approvals](claude-code.md#approvals), the checks under [The citation verifier](verifier.md), and compile and export under [Compile and export](export.md).

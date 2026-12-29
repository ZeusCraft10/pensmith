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

`pensmith new` reads the assignment from `--from <file>`, or from an `assignment.txt`, `.md` or `.pdf` in the folder, and keeps it word for word in `.paper/PROJECT.md`.

It then asks six questions (topic, discipline, length, citation style, audience, counterargument), with suggestions from the assignment, and stores your answers in `.paper/INTAKE.json`, which research, the outline and the export read. Without a terminal it prints the questions as one JSON line and exits 3; answer them with `pensmith new --answers '<json>'` (or a JSON file). The citation style you choose is saved as `[project] citation_style` in `.paper/config.toml`.

Once a paper's intake is done, `pensmith new` in its folder refuses (exit 2) to change the assignment or an answer, and changes nothing; `pensmith new --force` starts the paper over, keeping the earlier assignment and answers in `.paper/intake-replaced/`. An assignment PDF with no readable text (a scan) is named as such. An assignment file that is not text (a Word file, say) is refused, and so is one found in the folder that is a link leading out of the project (exit 2, before anything is read from it); a link you name with `--from` is followed, since you named it.

## The outline is the one list of sections

`pensmith outline` asks the model for the outline as structured JSON and checks it before you see it: unique slugs, dependencies that exist and form no loop, a counterargument section when the intake says one is needed (`--no-counter` waives it, in a terminal: typed inside Claude Code it is not taken as your word), assigned sources that are in `.paper/LIBRARY.json`, and no citation in any heading.

It writes `.paper/OUTLINE.json`, renders `OUTLINE.md` from it, and creates each section's folder with a stub `PLAN.md` (`status: stub`). Every step that walks the sections reads that list. If you edit `OUTLINE.md`, `pensmith outline` checks the edit and takes it in; until then pensmith goes back to the outline step rather than use a list you changed. In a terminal the edit is taken in at once; inside Claude Code a table you wrote or edited is put to you as a question first and taken in only once you approve it.

A proposal kept for your approval is approved by `pensmith outline --yolo` with no new model call; only `--force` asks for a new one. A section folder the outline no longer names is reported and left alone.

## A plan is checked too

`pensmith plan N` gets the section's sources, claims and brief from the model as structured JSON, checks that every source is in the library, and writes `PLAN.md` itself: the frontmatter comes from the outline, with `status: planned`. A section that already has a plan is not planned again unless you pass `--force`. In a `pensmith write` of the whole paper, a `PLAN.md` that cannot be read fails only its own section.

## A draft is never replaced unasked

`pensmith write` drafts only sections whose plan is `planned` (or `writing`, a draft that did not finish). A section already drafted, verified or edited by hand is left as it is and named, and `pensmith write N` refuses it (exit 2); `--force` drafts it again and keeps the old draft as `DRAFT.md.bak`. A planned section that already holds a draft (after `plan N --force`) is left too, and bare `pensmith` verifies it.

A section with only a stub plan is not drafted until `pensmith plan N` has planned it, and once a model is configured a placeholder plan written under `PENSMITH_NO_LLM` is not drafted until `pensmith plan N --force` has planned it again.

## Research stores the DOI registry's record of each work

`pensmith research` searches Crossref, OpenAlex, arXiv, PubMed and Semantic Scholar for the queries of the scope you choose (`--queries <n>` searches only the first n of them).

It then asks the registry that holds each DOI (Crossref, DataCite or doi.org) for its record, and the library keeps the title, authors and journal that record gives in place of the search's spelling (so a PubMed title that ends "[Formula: see text]." or sits in brackets is stored as the journal printed it), with the abstract, PubMed ID and retraction flag the search found (when the registry's title differs from the search's, its record takes the work's place only if the first author agrees and the year is within one, and then the search's abstract and open-access link are not kept, since they may belong to another work; a DOI that names a different first author, or a year more than one off, leaves the work as the search gave it, with a warning). A DOI that no registry holds is not printed: a work with a PubMed ID, arXiv ID or ISBN is kept under that, and a work whose only identifier is such a DOI is left out with a warning that names it, since nothing could verify it. A registry that cannot be reached leaves the work as its source gave it, with a warning.

A registry that could not be searched (no connection, an error, an answer it could not read) has not found nothing: research warns once for each such registry that its works are missing from the results. When none of them answers, research exits 2, adds nothing to the library and is not marked done, so `pensmith research` can run again once they answer.

## Section writers see only their own sources

Research builds a library; the outline assigns sources to sections; each section is drafted from the sources its `PLAN.md` assigns. The drafter is shown those works from `.paper/LIBRARY.json` (title, authors, year, venue, abstract) and no others, marked as data rather than instructions, and the outline author and the planner see the library the same way.

A draft that cites any other key, cites none of its own sources, writes a citation as text, or backs a claim with a web link (a Markdown link, a bare `https://` or `www.` address, or a domain with a path such as `example.org/report.pdf`, outside code; a file or framework name before a slash, such as `Node.js/Deno`, `Socket.IO/Redis` or `main.py/utils.py`, is prose, and so is any two-part name with a capital on each side of one slash, unless it ends in `.com`, `.org`, `.net`, `.edu`, `.gov`, `.int`, `.mil`, `.info` or `.biz`: `Example.Com/Report` is a link, while an address typed as `Europa.Eu/Report`, or as `Example.NET/About` with the ending in capitals, still reads as a name), is sent back once and then refused, so nothing is saved. A claim the plan asks for that none of the sources supports is left out of the draft and printed for you instead. A section whose assigned sources the library holds none of is not drafted.

A claim of the plan that no assigned source supports is left out of the draft and listed in the section's `GAPS.md`; `pensmith status` says how many each section has and where.

## One library, one key per work

`.paper/LIBRARY.json` holds every source as a CSL-JSON item: authors as family and given names, its DOI, arXiv ID, PubMed ID or ISBN, abstract and where it came from. `CITATIONS.bib` and `CITATIONS.ris` are written from it, in any script.

Research and `pensmith add` find a work they already hold by its identifiers (an ISBN only for a whole book: every chapter of a volume prints the volume's), so it keeps its citekey across runs; a new work gets a key no other work has had. A source with none of those identifiers is left out, since nothing could verify it.

A preprint found or added through arXiv is written with its arXiv ID, never with the DOI of the published version arXiv lists, which names a work with its own title and year; the two are still one work, so adding that DOI finds it. A chapter in a book series is filed under its volume, with the series as its `series`.

An entry you edit in `CITATIONS.bib` by hand is kept as you wrote it; `@comment` blocks and `%` notes are kept too, moved to the top of the file, since entries are written in citekey order.

`pensmith add` takes a DOI (looked up as verify looks it up: Crossref, then DataCite, then doi.org, so Zenodo and other DataCite DOIs can be added), an arXiv ID (old-style ones such as `q-alg/9709040` too), a URL (a page is added by the one DOI its own citation metadata names, its `citation_doi`, `dc.identifier` or JSON-LD, after following its redirects, never by a DOI printed elsewhere on it; a page whose metadata names no DOI or more than one, or titles it otherwise than that DOI's record, or that answers with an error, is refused), a `.bib` or CSL-JSON file (one that defines an `@string` macro the library already defines otherwise, or one macro twice with different values, is refused), or a PDF, which it identifies by a DOI or arXiv ID printed on it whose work's title heads the PDF word for word (letter for letter where the extraction ran its words together), with its byline printed next to it and nothing above it that could be another work's title (a running head, a label, a permission notice or prose may be; a DOI that no registry holds is asked for again in up to two shorter forms, cut where the extraction ran a web address, a date or a word into it), or else by a title search whose hit's whole title heads the PDF the same way, with an author named above the PDF's reference list; only a line that reads like a title is sent, never one that holds an e-mail address or starts a sidebar's field such as `Keywords:` (a title that wraps is sent as one line; the first such line is sent whatever it reads like, so the authors' line printed above a title can be sent, but not a line made only of an institution's name such as `Department of Physics, University of Somewhere` (an address with words of its own, such as `Institute of Physics, 12 Main street, Somewhere`, can be sent), and when no work answers to it a later line that reads like a title and is no byline or affiliation, three searches at most, and nothing after the title's byline, affiliation or keywords (a byline that prints more than names, such as `Jane Roe on behalf of the ATLAS Collaboration`, is not read as one and can be sent as a line of its own); a line is chosen by its shape alone, so when the title is not among the first lines of the page, a line of the abstract can be sent in its place).

A PDF it cannot identify this way, one that two works fit equally, a notice about a work (an erratum, a correction, a comment or a commentary, a discussion, a reply, a book review, a withdrawal), or a supplement, an appendix or a peer review file that reprints a work's title (under "Online Supplement", "Online Appendix to" and the like, or with a label such as "Supplementary Material" or "Peer Review File" alone on its line between the title and the abstract or after the title on its line, its words run together or not), is refused, and the reason names the label when it stands on a line of its own between the title and the abstract: add it by its DOI, `pensmith add <doi>` (a PDF that prints no DOI or arXiv ID is sent to a `.bib` import instead, `pensmith add refs.bib`). The PDF's text stays in `.paper/sources/`.

## Going on from where you are

This is what `/pensmith` in Claude Code and `pensmith` in a terminal do with a paper that is under way.

Each works out the next step from the paper's state, takes it, and says why. In a terminal a bare run goes on to the step after it until it needs you; inside Claude Code the skill does the same, one step at a time.

A section that failed verification goes to the repair its verdicts call for (`plan N --revise` for a flagged citation, naming it; `write N --force` for placeholder text; verify again when a registry did not answer), not back to the same verify; it never replaces a draft on its own: a draft that cites none of its assigned sources (one you wrote, or one a revise took the last citation out of) stops with what you can do; when a repair cannot be made (a revise that left the draft unchanged, an entry with no identifier of its own to look up, such as a chapter that gives only its book's ISBN, or a DOI whose registration agency gives no metadata pensmith can read), it stops and says what you need to do; a section unverifiable only because a quoted source has no open-access text is compiled, with a warning.

Compile runs again whenever a section, the outline or the bibliography changed since the last compile, and the paper counts as done only once the current compile is exported (`.paper/FINAL.md` and `.paper/EXPORT.json`).

## Where a paper is kept

Everything for a paper lives in `.paper/`, settings (`config.toml`) and state (`STATE.json`) included, never in the folder around it.

A paper started with pensmith 0.2 or earlier, which kept those two files in the project folder itself, is moved into `.paper/` the first time pensmith runs there; a `config.toml` that also holds settings of another tool is left as it is, and only pensmith's tables are copied; a `config.toml` or `STATE.json` there that is a link is left alone and not moved.

`.paper/.gitignore` keeps the unredacted intake (`INTAKE.raw.local`), the added PDF texts (`sources/`) and pensmith's own working folders (`work/` and `actions/`: what a model is asked in one step, what it answered, the engine's record of that step, and the text shown to you before a question) out of git.

It also holds three lists: the steps pensmith handed out (`.paper/ACTIONS.log`), how each approval was given (`.paper/APPROVALS.log`) and the requests it made (`.paper/EGRESS.log`). [PRIVACY.md](../../PRIVACY.md) says what a line of each holds.

## The parts

- **The CLI** (`bin/`) holds the whole workflow: state, research adapters, the verifier, compile and export. All network access goes through one HTTP module with SSRF protection.
- **The plugin** is what Claude Code installs: a bundled copy of that CLI, one skill, three hooks and a worker agent. There is no MCP server. See [Pensmith in Claude Code](claude-code.md#what-the-plugin-adds).

Approvals are described under [Approvals](claude-code.md#approvals), the checks under [The citation verifier](verifier.md), and compile and export under [Compile and export](export.md).

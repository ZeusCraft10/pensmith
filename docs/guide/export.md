# Compile and export

`pensmith done --format docx|pdf|latex|md` picks the format. The default is docx when Pandoc is installed, otherwise md. The files go to `.paper/export/`.

## The verdicts are data, and the export is bound to them

`pensmith verify` records each section's verdicts in its `VERIFICATION.json`. The record also holds:

- the version of pensmith that checked them
- the hash of the draft it read
- the citation style it read that draft under
- the hash of each cited bibliography entry
- the hash of the section's acknowledgements.

`VERIFICATION.md` is rendered from that record. So editing the report changes nothing that compile or done decides, nor the unsupported claims the export confirmation lists.

A draft that is empty is not verified. Nor is a draft that cites none of the sources its plan assigns, whatever other works it cites. A `.paper/CITATIONS.bib` that cannot be parsed is a refusal with exit 2, which marks the section unverifiable until it is fixed.

`pensmith compile` refuses any section that is not clean. It re-checks a section that another version of pensmith verified, or whose draft, sources, cited entries or acknowledgements changed since it was verified. It also re-checks one verified under another citation style, because what typed text reads as a citation depends on the style. A section verified before the style was recorded is re-checked at each compile until you run `pensmith verify` on it again. It leaves `.paper/CITATIONS.bib` as it is, and writes `.paper/COMPILE-MANIFEST.json`.

Before it exports, `pensmith done` refuses a compiled draft, section, verdict file or cited bibliography entry that changed after compile. Then it checks every citation and quote of the exact text it exports against the registries again.

- Each work's retraction status is read fresh, not from an earlier run's cache. A retraction that an earlier run saw within the last day is not forgotten when its registry cannot be reached now.
- A work retracted since, or an acknowledgement withdrawn, blocks the export.
- A new expression of concern, or a quote whose source text can no longer be read, is reported in the export confirmation too.

`done` also refuses a `.paper/config.toml` it cannot parse, because the citation style is read from it. It does so whether or not it goes on to ask a model, with exit 2 and before it exports or asks anything, `--yolo` or not.

Offline, with `--offline`, nothing can be checked, so `done` will not export a paper that cites anything.

A refused export ends with the way on. When all that blocks it is a registry that did not answer, nothing in the paper has to change: run `done` again a few minutes later. Otherwise it names the sections to verify, where the drafts make them certain.

Edits made after verification are detected with a hash of the draft, so a stale "verified" mark cannot slip through.

## What the export question tells you

Before it writes the files, `done` asks you to confirm. The question says in plain words what there is to review, with a number for each kind:

- claims that the source they cite does not support
- sentences that make a claim and cite nothing
- phrases found elsewhere on the web
- checks that did not run, such as claims no model judged or phrases that could not be looked up.

It also says how many claims of the plan the drafts left out for want of a source, and which sections' `GAPS.md` list them. That is information, not a warning.

The text shown before the question lists the sentences, the sections they stand in and the web pages. A list of more than 100 is cut, and the text says how many more there are. A terminal prints the first three of each kind.

If any of this changes before you answer, the question is asked again, and an answer to the older one is not taken.

## Footnote and link labels belong to their section

Sections are written and checked one at a time, so each numbers its notes from `[^1]`. Pandoc keeps one definition of a label for a whole document.

So when it joins the drafts, `pensmith compile` renames a footnote label or reference-link label that two sections share to `<section>-<label>`. `[^1]` in section 3 becomes `[^3-1]`, and each claim keeps its own note and source. A label that only one section uses stays as you typed it.

In a table whose columns are set by position, such as a simple, multiline or grid table, the longer label takes the place of spaces at the end of its cell. So the columns stay where they were. Compile refuses, and names the section, the label and its line, in these cases:

- the cell has too few spaces
- the cell holds a tab or a wide character before its end
- the label stands on a row of such a table that opens with four or more spaces, as a right-aligned or centred first cell does. Compile reads such a line as a code block, where it rewrites nothing.

Then give that note or link a label no other section uses, and verify the section again.

`compile` reads a note's definition, and a link's on one line, where a block may start: after a blank line, a heading, a rule or a fenced code block.

- It does not read a note's definition that opens a lettered, roman-numbered, parenthesised or `#.` list item or a definition's text: `a. [^1]:`, `(1) [^1]:`, `:   [^1]:`.
- It takes an indented code block inside a block quote or a fenced div for text, so a shared label printed in that code gets the longer form.

`done` refuses the docx, PDF or LaTeX export, and names the label, where Pandoc still finds one of these:

- a label defined twice. That can be such a note, or one label defined twice within a section. It can also be a link whose address is on the line under its label, or one defined in a block quote. So can a link defined right under an HTML block, an indented code block or an underlined heading.
- a note that compile gave a longer label and that nothing refers to any more.

A Markdown export is written without Pandoc. It refuses a note that compile gave a longer label and that nothing refers to, by reading the text itself. The check for a label defined twice does not run for `--format md`.

## The export reads nothing but the paper

The text is the model's or yours, so Pandoc reads it with these held back:

- Raw TeX such as `\input{…}`, and raw-format blocks such as ```` ```{=latex} ````, are read as the text they are.
- A YAML block is never taken as document metadata. Such a block is a `---` line, `key: value` lines, then `---` or `...`. As metadata, `references:` would replace or add to `.paper/CITATIONS.bib`, and other keys would hide their text.

`verify`, `compile` and `done` also block a section that holds such a block, as `UNPARSEABLE` with its line. A `---` rule with blank lines around it is fine.

They block the same way a div made to hold the reference list: `::: {#refs}`, `<div id="refs">`, or the class `csl-bib-body`. Pandoc prints the list in every such div and sets whatever is typed in one as a reference. So a work typed there would be listed without being checked.

Pandoc embeds an image in a docx or PDF from wherever its address points: a local file, or a URL it would fetch itself. So `done` refuses a docx or PDF of a paper with an image before it audits anything. Remove the image and add the figure to the exported document yourself. `--format md` keeps it as written, and a LaTeX export only names it.

### TeX math

TeX math is the one part of the text that Pandoc passes to TeX as written. So `done` refuses a PDF or LaTeX export of math that Pandoc's own math reader cannot read, on any TeX engine. That is a command such as `\input` or `\write18`, which TeX would run, rather than a math command such as `\frac`. It includes commands that are harmless but are not math: a cross-reference such as `\eqref` or `\ref`, or a text command such as `\emph`, `\textsc` or `\hbox` inside math.

Math that the reader passes over without reading is refused too:

- a definition, such as `\newcommand`, `\renewcommand` or `\def`, which could change a command written after the formula
- a `\label` or `\tag` whose argument holds a command, a brace or `%`
- TeX's `^^` character codes.

Each formula is also read as TeX reads it. Every command in it must be on a list of the commands Pandoc's math reader converts. Every `\begin` and `\end` must name an environment on its list, wherever it stands, a `%` comment included. The reader takes some arguments one character at a time, such as `\genfrac`'s delimiters. So it converts `\genfrac\input{…}…` while TeX would run `\input`.

The lists are written by asking Pandoc's own math reader about each name in the places math puts a command, siunitx's units included, as in `\SI{3}{\metre}`. The script is `scripts/tex-math-names.ts`. A command that the reader converts only somewhere else is refused, and the refusal names it.

A docx or Markdown export keeps such math as written. With TeX Live, TeX also reads and writes only files in its own working folder and runs no shell command. MiKTeX does not take these limits, so there the refusal is the guard.

## A re-export replaces the last one whole, or not at all

`done` writes into `.paper/export/` only once the new files are built and scanned. It moves the previous export's files aside first.

- One of them may not move or be replaced: a `DRAFT.docx` open in Word on Windows, or a read-only folder. `done` then puts them all back, says which file to close and exits 2.
- The export confirmation you gave is kept. So once the file is closed, `pensmith done` exports without asking or checking the web again.
- Some files there are not deleted but moved to `.paper/export-replaced/<time>/`, and `done` says so. One is a file that pensmith did not write under one of its names, `DRAFT.*`, `FINAL.*` or `CITATIONS.*`. The other is one you changed after the export.
- Files of other names are never touched.

An export may be stopped part way, killed or by a loss of power, after the previous files were moved aside. The next `done` that exports then moves them to `.paper/export-replaced/<time>-stopped-1/` and says so. One that is refused leaves them where they are.

## No trace in exported files

No metadata stamp, footer or fingerprint is written into exported documents. Every exported file is scanned before it is written. The export is refused if a file:

- names pensmith
- carries the marker pensmith puts round source data in its prompts
- names a `.paper/` path.

That holds even in the body text. The text is model-written, so it never counts as yours there, and the drafter is sent back a draft that does any of these.

The paper's text is read for those three before any format is made, as written and as Pandoc prints it. A PDF's page text is compressed, so a scan of the finished file cannot read it. `done` refuses such a paper before its audit. The [disclaimer](../../README.md#disclaimer) is the only disclosure mechanism.

## The humanizer and the AI-likelihood score

In this alpha `pensmith done` does not call the humanizer skill. It exports the compiled draft as it is. With a `GPTZERO_API_KEY` set and your consent it reports the AI-likelihood score of the text, for your information only: it says nothing certain about what any detector will decide, and pensmith does not try to change it.

## Pandoc and TeX

Install [Pandoc](https://pandoc.org/installing.html) as well. A docx or PDF export needs it, and so does the [full citation check](verifier.md#the-full-check-needs-pandoc).

A PDF is typeset by pdflatex, which cannot set some characters as typed, in a formula or outside one. Such are Greek, Cyrillic or CJK letters, and symbols such as ≤ or −. `done` tries the PDF before its audit and refuses such a paper, naming the character. Export docx instead, or write the symbol as its TeX command, `$\le$`.

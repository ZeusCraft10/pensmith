# The citation verifier

After a section is drafted, the verifier checks that section. A section with a blocking verdict cannot be compiled or exported. The checks of citations and quotations are deterministic: no model decides them.

This page is what a writer needs. Every exact rule is in [the exact rules](verifier-rules.md).

- [The passes](#the-passes)
- [If something is flagged and it is fine](#if-something-is-flagged-and-it-is-fine)
- [What a verdict means and what to do](#what-a-verdict-means-and-what-to-do)
- [How a citation is checked](#how-a-citation-is-checked)
- [Retracted works](#retracted-works)
- [Quotations](#quotations)
- [Citations typed as text](#citations-typed-as-text)
- [The full check needs Pandoc](#the-full-check-needs-pandoc)
- [What is not caught](#what-is-not-caught)

## The passes

| Pass | What it checks | Verdicts | Blocks compile and export? |
|------|----------------|---------|-----------|
| **Pass 1: integrity** | Looks each cited work up by its identifier, compares your entry with the record, and checks for a retraction ([details](#how-a-citation-is-checked)) | `FABRICATED`, `MIS-CITED`, `RETRACTED`, `UNRESOLVED`, `RAW_CITATION`, `UNPARSEABLE` | Yes |
| **Pass 1: retracted works you cite on purpose** | A retracted work you have acknowledged, with your reason ([details](#retracted-works)) | `RETRACTED_ACKNOWLEDGED` | No, but verify, compile and export each warn about it |
| **Pass 1: expressions of concern** | The publisher has published an expression of concern about the work | `EXPRESSION_OF_CONCERN` | No, but verify, compile and export each warn about it |
| **Pass 3: quotes** | Looks for each quotation in the source's open-access PDF ([details](#quotations)) | `NOT_FOUND` | Yes |
| **Pass 3: quotes with no citation** | A quotation that cites nothing ([details](#quotations-with-no-citation)) | `UNATTRIBUTED`; the section is marked unverifiable | No, but verify, compile and export each warn about it |
| **Pass 2 / Pass 4: judgment** | Model-assisted claim support and coherence review ([details](verifier-rules.md#pass-2-and-pass-4)) | Advisory notes | No |

Inside Claude Code claim support is not judged in this alpha, and the verification says so. A claim that no model judged is `UNCLEAR`.

## If something is flagged and it is fine

The verifier reads a draft by its shape, so ordinary text can look like a citation. The reason printed with the verdict names a way out. The commonest cases:

| What was flagged | What to type |
| --- | --- |
| A place, a period or a name with a year that is no source, such as `(Berlin, 1989)` or `ChatGPT (2022)` | `\(` before the bracket: `ChatGPT \(2022)` |
| A label or a pseudonym with a number right after a quotation, such as `(Maria 34)` | `\(Maria 34)` |
| In a numbered style (IEEE, AMA, Vancouver), a count or a numbered thing in parentheses, such as `(12)` | `\(12)`; write a power as a formula, `$r^{2}$` |
| A bracketed number that is no marker, such as `[1]` | `\[1]` |
| A list that is read as a reference list | a backslash before the item's bracket, or before the full stop after its first words: `Group A\.` |
| A DOI or other identifier you are writing about, or a name that looks like one | backticks around it |
| A handle such as `@name` | `\@name` |
| A decade or a clipped word such as `'90s` that Pandoc pairs with a later `'` and prints as a quotation | type the apostrophe as `’` |

A title of a section that looks like a citation is written the same way, `The Paris Commune \(1871)`. A registry that did not answer (`UNRESOLVED`) needs no change to the paper: run the step again in a few minutes. More cases are under [what is read and what passes](verifier-rules.md#what-this-reader-lets-through-and-what-it-blocks).

## What a verdict means and what to do

| Verdict | What it means | What to do |
| --- | --- | --- |
| `OK` | The work was found and matches your entry, or the quotation was found | Nothing |
| `FABRICATED` | No registry holds the work | Remove the citation or replace the source. If the text is an example list label, the reason says how to write the list |
| `MIS-CITED` | The work exists, but your entry or one of its identifiers is wrong | Correct the entry in `.paper/CITATIONS.bib`; the reason says what differs |
| `RETRACTED` | The work was retracted | Remove it, or [keep it with your reason](#retracted-works) |
| `UNRESOLVED` | The check could not be made | If no registry answered, run the step again. If the entry has no identifier, add a DOI, arXiv ID, PMID or ISBN |
| `RAW_CITATION` | A citation is typed as text | Cite it as `[@key]`, or [escape it](#if-something-is-flagged-and-it-is-fine) if it is no citation |
| `UNPARSEABLE` | A citation or a quotation could not be read | Follow the reason. Two works in one bracket are written `[@a; @b]` |
| `NOT_FOUND` | The quotation is not in the source, or it is not clear which source it is from | Check the words against the source, and put the citation right after the closing mark |
| `UNATTRIBUTED` | A quotation cites nothing | Cite it, or check it yourself if it is your own data or an epigraph |

A chapter whose entry gives only its book's ISBN needs its own DOI. A DOI registered with an agency that gives no metadata pensmith can read, such as Airiti or ISTIC, stays `UNRESOLVED`. All the causes are under [What each verdict means](verifier-rules.md#what-each-verdict-means).

## How a citation is checked

Every Pandoc citation form is read: `[@key, p. 4]`, `[see @a; @b]`, `[-@key]` and `@key`.

Each cited work is looked up by its identifier:

| Identifier | Registry |
| --- | --- |
| DOI | Crossref, then DataCite, then doi.org |
| arXiv ID | arXiv |
| PMID | PubMed |
| A book's ISBN | Open Library |

Then your entry is compared with the record that comes back. A DOI that resolves is not enough.

- **Title:** word for word, leaving aside case, punctuation, hyphens and British or US spelling. A missing subtitle is fine. Every number must match.
- **Authors:** the first author and every co-author you name. An organisation must be written as one.
- **Year:** within one year, with more room for software, data and books.
- **Journal:** for a journal article.

The exact rules cover [the title](verifier-rules.md#the-title), [the authors](verifier-rules.md#the-authors), [group authors](verifier-rules.md#a-consortium-the-registry-lists-only-by-its-people) and [the year](verifier-rules.md#the-year-and-the-journal).

## Retracted works

Each work is checked for a retraction: a notice Crossref lists, PubMed's retracted type or a "RETRACTED:" title, with OpenAlex as a cross-check. Other versions of a work, such as its preprint, are [asked about too](verifier-rules.md#retractions).

A paper about a retraction has to cite the retracted work. To keep one:

- In a terminal, run `pensmith ack <n> <citekey> --reason "…"`, where `<n>` is the section's number.
- In Claude Code, ask `/pensmith` to keep the source. Pensmith asks in the question dialog, and only an answer you type there that begins with `keep because`, followed by your reason, keeps it.

`--yolo` never does this. The verdict becomes `RETRACTED_ACKNOWLEDGED`, and verify, compile and export each warn about it. See [the exact rules](verifier-rules.md#citing-a-retracted-work-on-purpose).

## Quotations

### What is read

A quotation in straight, curly or single quotes, in guillemets and other [marks](verifier-rules.md#the-marks), or in a block quote, is read. One or two words count as a term and are not checked. Words you add in brackets do not count.

Each quotation is looked for in the open-access PDF of the cited source, or its arXiv PDF. The PDF must show that it is that work: the title as a title of its own, with an author next to it. A supplement or a notice that reprints the title is passed over. See [which PDF is read](verifier-rules.md#which-pdf-is-read).

When there is no readable PDF, the quotation is not checked and the section is marked unverifiable. The export question names it.

### Which work a quotation is checked against

Put the citation right after the closing mark. That always wins.

| You write | Checked against |
| --- | --- |
| `"the words" [@smith, p. 4]` | `@smith` |
| `As @smith argues, "the words".` | `@smith`, named as the author of the words |
| `"the words" is one finding [@jones].` | `@jones`, the citation later in the sentence |
| `"the words"[^1]`, where the note cites `[@smith]` | the first citation of the note |
| A block quote that ends in `[@smith, p. 4]` | `@smith` |
| A block quote introduced by `In their words [@smith]:` | `@smith` |

Sometimes a sentence credits one work and cites another, and it is not clear which the words are from. For example:

`As @smith showed, Wrochna wrote "the words", in [@jones].`

That quotation is checked against neither work, and blocks. Put the citation right after the closing mark.

A citation that stands beside a quotation, but that no rule makes its source, blocks it too. One example is a quotation that is a whole sentence, after a sentence that cites a work. Cite after the closing mark, or put a sentence of your own between them.

The full order is under [which citation a quotation takes](verifier-rules.md#which-citation-a-quotation-takes). See also [notes and source lines](verifier-rules.md#notes-source-lines-and-introductions) and [a citation beside a quotation](verifier-rules.md#a-citation-beside-a-quotation-that-nothing-credits).

### How the words are matched

Every quoted word must appear in the source, in order. Case, punctuation, accents and line-break hyphens are set aside. A PDF's lost or added word spaces are allowed for, [within limits](verifier-rules.md#word-spacing). A minus sign before a number must be kept.

An ellipsis or a bracket may not turn a quotation round:

- An ellipsis may drop a word such as "not", "never" or "hardly" only with its whole sentence.
- A bracket must hold the same words of this kind as the words it stands for.
- Each part around an ellipsis needs two or more quoted words.

So an honest quotation is sometimes refused. Quote the passage whole, or paraphrase it. See [the listed words and the rules](verifier-rules.md#ellipses-and-brackets).

### Quotations with no citation

A quotation of ten or more words that cites nothing is `UNATTRIBUTED`. So is one of three or more words that a note with no citation follows. It does not block. Check it yourself.

## Citations typed as text

A citation typed by hand is `RAW_CITATION`, since nothing checks it. Cite works as `[@key]`, and pensmith writes the reference list.

| Caught | Example |
| --- | --- |
| A DOI, arXiv ID or PMID | `doi:10.1000/xyz`, `https://doi.org/10.1000/xyz` |
| An author and year | `(Smith, 2020)`, `Smith (2020)`, `(see Smith, 2019, for a review)` |
| A name and a page, under MLA or right after a quotation | `(Smith 45)` |
| A numbered marker | `[1]`, `[2, p. 4]`; under IEEE, AMA and Vancouver also `^3^` and `(2)` |
| A LaTeX command | `\cite{key}`, `\citep{key}` |
| A reference list typed into a section | a heading such as References with entries under it |

Code and formulas are mostly left alone; a DOI in a link [is still read](verifier-rules.md#typed-citations-in-those-places). The exact forms are under [Citations typed as text](verifier-rules.md#citations-typed-as-text).

An example list label such as `(@good)` can read as a citation. Start the list at the margin after a blank line, with text after the marker. See [the rules for example lists](verifier-rules.md#example-lists-and-code-fences).

## The full check needs Pandoc

With [Pandoc](https://pandoc.org/installing.html) installed, `verify`, `compile`'s re-check and `done` also read the text as Pandoc will print it. A citation or a quotation that only Pandoc sees is checked or blocked. Without Pandoc this comparison does not run, and `verify` and `done` say so. A docx or PDF export is made only with Pandoc. See [what the comparison reads](verifier-rules.md#the-full-check-needs-pandoc).

## What is not caught

The checks do not make a paper true. These are the main things to check yourself.

- Whether a source supports the claim you cite it for.
- Some typed citations, such as `(Human Rights Watch, 2019)`, `(García Márquez, 2003)` or `(after Smith, 2019)`. See [the full list](verifier-rules.md#let-through).
- Some numbered markers, such as a superscript right after a year. See [what is not read in a numeric style](verifier-rules.md#not-read-in-a-numeric-style).
- A short note with no year, and some other [forms in notes](verifier-rules.md#notes-footnotes-and-inline-notes).
- A word outside the list that reverses a claim, such as "refused" or "fewer", left out by an ellipsis. See [more of these](verifier-rules.md#the-cost-and-what-is-not-caught).
- A sentence that moves to another author with no sign of it. Its quotation is then read as the first author's.
- A quotation from a source with no readable text.
- A quotation of one or two words.

The verdicts of each section are recorded, and compile and export are bound to them. See [Compile and export](export.md).

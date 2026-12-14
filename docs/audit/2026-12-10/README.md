# Second review, 2026-12-10: findings

`second-review-raw.json` holds 146 findings from a second independent review of the Phase 1 rebuild, frozen at commit `dcbd477`. Twenty-six finders ran (eight areas, each read for fail-open, fail-closed, security and regression); each finding carries the finder's own repro and evidence from the real CLI.

**The raw file is as the finders left it.** The review's dedup, adversarial verification and critic stages did not run, so the file holds duplicates and the finders' own severities: 17 critical, 67 important and 62 minor. The open findings were checked again on 2026-12-14; see [Re-checked on 2026-12-14](#re-checked-on-2026-12-14) at the end of this file.

Two kinds of finding are mixed in the file:

- Bugs with one clear fix (for example: `compile` merges footnote labels across sections; a retracted work cited by its arXiv DOI verifies OK). Tasks H13 and H14 of the Phase 1 plan take the integrity-critical ones, and each fix starts with a failing test that reproduces the finding.
- Gaps in what the citation and quotation readers recognise (more spellings of a citation typed as text, more quotation-mark styles, more negation words). These have no end, and how far the reader should go is an open owner decision.

Not run at all: the `tests` area, the regression lens for `packaging-docs`, and the three realistic-draft corpora (STEM, humanities, full journey).

The repro paths in the file point into a scratch folder of the review session and no longer exist; the commands and drafts quoted next to them are what to re-run.

## What tasks H13 and H14 took (2026-12-10)

Nineteen of the 146 findings were reproduced with a failing test and fixed. The numbers are 0-based indexes into `second-review-raw.json`.

| Task | Findings | What changed |
| --- | --- | --- |
| H13 | 70, 87, 94 | `compile` gives a footnote or link label that two sections share its own form in each section. Where it cannot do that safely (a shared label on a table row indented as code, or a table with no room in its columns) it refuses and names the section, label and line. The export refuses on Pandoc's duplicate-label warnings. |
| H13 | 60 | A work cited by its arXiv DOI is also asked about under its published version's DOI (from DataCite's related identifiers, or arXiv's own record when DataCite cannot be asked). A preprint that Crossref registers is asked about under the DOI its record names as `is-preprint-of`. |
| H13 | 68 | A `#refs` container in a draft blocks at `verify`, `compile` and `done`. |
| H13 | 88, 93, 105 | pensmith's own marks are read on the text an export is made from, before any format is produced, so a PDF is refused where the other formats were. |
| H13 | 21 | A second key inside one citation's brackets (`[@a, @b]`) is refused at `verify` with the advice to write `[@a; @b]`. |
| H13 | 69, 95 | The exported `.bib` and `.ris` keep each entry's own citekey. |
| H14 | 30, 67, 79, 104, 114, 139, 142, 143 | `revise` never swaps a sentence that quotes the flagged work. The verifier's reason is fenced in the revise prompt. A release runs the export tests with Pandoc and TeX required and refuses a tag that is not on `main`. `--help` lists every gate `--yolo` settles. |

The other 127 findings were not fixed by these two tasks. They were checked again on 2026-12-14 (see the end of this file).

## Carried from the reviews of H13 and H14

The task reviews found these and left them open. None lets a FABRICATED, MIS-CITED or NOT_FOUND citation through `verify`; where a row says "fails closed" the paper is refused, not exported wrong.

- **Quotation cited through a footnote.** The reader does not attribute a quotation to a citation that stands in its footnote. `revise --yolo` can therefore swap that footnote's key, which leaves an invented quotation footnoted to a real work. This belongs to the open decision on how far the reader goes.
- **Label rewriting.**
  - A shared label on an indented row of a table that opens directly under another block (a fenced div opener, an HTML comment, a rule) is not refused. The Pandoc formats refuse the export afterwards; Markdown exports the mark as typed.
  - `--format md` runs no Pandoc, so it has no check for one label defined twice.
  - A note definition that opens a lettered, roman, `#.` or `(1)` list item is not read as one. A label in indented code inside a block quote is rewritten.
- **Own-mark scan.** The tool's name split by an HTML comment or across math `\text{}` still prints in a PDF or docx. It takes a deliberate construction.
- **Citekeys.** Keys with `#`, `%`, `~`, `<` or `>` pass `verify`, and Pandoc then cannot read them from the exported `.bib`, so docx, PDF and LaTeX exports are refused late (fails closed).
- **Crossref preprints.** The `is-preprint-of` check is tested against mock registries only. No live preprint and article pair that OpenAlex keeps apart was found to record.
- **`revise`.**
  - It still asks the model when only a removal can pass, which costs three calls under `--yolo` before it gives up (fails closed).
  - One refusal message advises a swap that is now always refused.
- **`done`.** It reads `.paper/EXPORT.json` only after the audit and the export confirmation. The new test for reading `config.toml` first does not prove "before the audit" in its `--yolo` case.
- **Reader shapes that block with an untrue reason (fail closed):** `![@a and @b]`, `^^[note]`, and an inline note directly after emphasis.

## Re-checked on 2026-12-14

On 2026-12-14 the 127 open findings were checked again on the dev head `eb5ccbd`. One verifier per area tried to reproduce each finding with the real CLI or the library code, offline on recorded registry answers where it could, and on live registries only for findings about live records. The verdicts, with the commands and decisive output for each, are in `reverify-2026-12-14.json`.

- 107 reproduce, 19 wait on the owner's decision about how far the citation and quotation readers go, and 1 is not a bug. None had been fixed by later work.
- 32 are duplicates of another finding. Without them there are 95 distinct findings:
  - not a bug, none: 1
  - owner decision, critical: 4
  - owner decision, important: 2
  - reproduces, critical: 4
  - reproduces, important: 36
  - reproduces, minor: 48
- The severities are the verifiers' own, on today's code: critical means an invented citation or quotation, a pensmith trace or private data can reach an export, or a paper is lost; important means a wrong verdict, a crash, a risk of data loss or a security weakness that stays inside pensmith; minor is the rest.
- Since T03 the plugin makes no model call inside Claude Code, so the findings about model calls and their cost (area `llm-network-cost`) apply to the CLI in a terminal.

| # | Area | Verdict | Now | Finding | Same defect |
| --- | --- | --- | --- | --- | --- |
| 0 | grammar | reproduces | critical | Quotation marks the reader never pairs (entity-encoded “ ”, &quot;, &laquo;, Swedish ”…”, »…», “…“, ‟, 〝, ＂) let an invented quotation verify, compile and export | 14, 15 |
| 1 | grammar | reproduces | critical | A later citation in the sentence takes a quotation's attribution from the narrative citation that introduces it | 26 |
| 29 | verifier | reproduces | critical | Minus sign typeset as a non-ASCII dash (U+2010-U+2014) can be dropped from a quoted number and still verify; cross-dash faithful quotes are false NOT_FOUND |  |
| 78 | drafting | reproduces | critical | A DOI typed as a link on www.doi.org, schemeless doi.org/ or a publisher/arXiv-html URL is not RAW_CITATION at verify, so an unregistered DOI is exported |  |
| 6 | grammar | reproduces | important | Prose list items opening 'Group A.', 'Stage A.', 'Edward VI.', 'Mary I.', 'Lyon, France.', 'Curie, Marie.' with a later year are blocked as a typed reference list |  |
| 7 | grammar | reproduces | important | Pass 3 gives NOT_FOUND to a correct quotation whose range is typed with Pandoc's '--' (and to one holding a [^n] mark) |  |
| 8 | grammar | reproduces | important | A place or dataset and year in a citation's own suffix ('[@k, figures for Japan, 2018]') is blocked as a typed author-year citation, with advice that does not apply |  |
| 9 | grammar | reproduces | important | Pandoc example-list labels and references '(@good)' are read as citations and blocked as FABRICATED; the advised '\@good' breaks the numbering |  |
| 10 | grammar | reproduces | important | VOLUME_ISSUE_PAGES and APA_ENTRY block 'mean (SD), range' statistics and 'Washington, D.C. (2019)' as a typed reference list | 19 |
| 11 | grammar | reproduces | important | A 'Sources'/'Citations' heading with one list item sweeps later year-bearing prose into a typed reference list, through bold and setext headings |  |
| 27 | verifier | reproduces | important | Crossref title with pretty-printed <sub> tags (whitespace around them) gives false MIS-CITED | 39 |
| 32 | verifier | reproduces | important | Mid-word ligature splits from older PLOS/Elsevier PDFs ('defi nitions', 'signifi cant', 'Confl icts') make correct quotes NOT_FOUND |  |
| 33 | verifier | reproduces | important | Titles with TeX math beyond plain scripts (\to, \sqrt, $B^0_s$, MathML) give false MIS-CITED for INSPIRE BibTeX |  |
| 34 | verifier | reproduces | important | Dotless ı from the TeX accent {\'\i} makes a correct author or title MIS-CITED with an identical-looking message |  |
| 35 | verifier | reproduces | important | A quotation in a cluster with 'see also @b' is also checked against @b, so a correct quote is blocked NOT_FOUND |  |
| 37 | verifier | reproduces | important | Open Library catalogue noise (series in title, later printing year, wrong subtitle) makes correct ISBN book citations MIS-CITED |  |
| 40 | verifier | reproduces | important | Supplement printing the article's title and byline with its label under them is confirmed as the work, so a real quote is NOT_FOUND even with the article listed second |  |
| 42 | sources-library | reproduces | important | A .bib that gives one citekey to two works is stored split: CITATIONS.bib holds work A, LIBRARY.json holds work B |  |
| 43 | sources-library | reproduces | important | Crossref subtitle dropped on store: `add <doi>` files XGBoost with a one-word title that Pass 1 calls MIS-CITED |  |
| 44 | sources-library | reproduces | important | Name letters that do not decompose (ß, æ, ø, ł, đ, ı) are compared unfolded: Gross/Groß, Kjaer/Kjær, Kilic/Kılıç are MIS-CITED |  |
| 45 | sources-library | reproduces | important | Research stores OpenAlex/PubMed metadata beside a Crossref DOI without reconciling it, so its own sources are MIS-CITED | 62 |
| 46 | sources-library | reproduces | important | HTML entities in Crossref titles and journal names are stored undecoded and printed in exports ('Social Science &Amp; Medicine', 'R&amp;D') | 97 |
| 49 | sources-library | reproduces | important | arXiv display names lose a particle or one-letter surname (Le, Du, De, Bin, Do, E), so correct arXiv citations are MIS-CITED |  |
| 50 | sources-library | reproduces | important | A BibTeX publisher, institution or organization containing ' and ' is read as a list: the .bib import is refused with a raw Zod dump, and `add <doi>` crashes when CITATIONS.bib holds such an entry |  |
| 51 | sources-library | reproduces | important | Correct quotations from current PLOS ONE PDFs come out NOT_FOUND because the extracted text runs words together |  |
| 52 | sources-library | reproduces | important | `add <pdf>` refuses a PDF whose own printed DOI/arXiv ID names it, and says the identifier 'names another work' |  |
| 55 | sources-library | reproduces | important | add <url> prints a page's citation_title raw: terminal escapes and instruction-like text reach the terminal and Claude |  |
| 61 | sources-library | reproduces | important | Crossref chapters typed "other" (Wiley) merge by the book's ISBN: add and research keep only the first chapter |  |
| 73 | drafting | reproduces | important | A web link with no visible scheme (//host, entity-encoded https&#58;//, bare-domain Markdown link target, host:port/path, mailto, reference definition, raw <a href>) passes write and is exported as a live hyperlink |  |
| 74 | drafting | reproduces | important | An auto-discovered assignment.* that is a symbolic link is followed out of the project folder into PROJECT.md, INTAKE.pending.json and stdout |  |
| 80 | drafting | reproduces | important | After the router's own advice `pensmith plan N --force`, bare `pensmith` replaces a hand-written draft (kept only as DRAFT.md.bak) |  |
| 89 | compile-export | reproduces | important | PDF export fails with exit 1 after the audit and the confirmation when pdflatex cannot set a character (≤, α, β, −, Greek, Cyrillic) | 96, 106 |
| 102 | router-state-cli | reproduces | important | A .paper in the home folder (even an unfinished intake) claims every folder under home |  |
| 109 | router-state-cli | reproduces | important | The legacy-layout move follows a root config.toml symlink and prints the target's lines (credentials) to stderr |  |
| 110 | router-state-cli | reproduces | important | A flag typed with an en/em dash, or any surplus word after a verb, is dropped and the real step runs |  |
| 120 | llm-network-cost | reproduces | important | Cost cap holds only the usual-cost estimate, so a parallel wave write still ends far past the cap | 133 |
| 126 | llm-network-cost | reproduces | important | PubMed answers that carry a work's retraction flag are cached 7 days, so a PMID-cited work retracted since is verified and exported |  |
| 132 | llm-network-cost | reproduces | important | Anthropic path: a call never sent (TLS certificate failure, proxy refusing CONNECT) is charged a phantom estimate and reported as possibly billed; repeated runs lock the paper at its cap |  |
| 138 | packaging-docs | reproduces | important | The export confirmation JSON and SKILL.md never mention a quotation that could not be checked, so an unchecked invented quote is exported after a silent prompt |  |
| 141 | packaging-docs | reproduces | important | The skill's allowed-tools approves every pensmith verb, and command output shows raw registry text with no rule that it is data |  |
| 12 | grammar | reproduces | minor | Bracketed numbers in chemistry names, and intervals such as [1, 7], are read as numeric citation markers and block verify, compile and outline titles |  |
| 13 | grammar | reproduces | minor | A section title with an event year, such as 'The Paris Commune (1871)', makes the outline unusable, gives no escape advice, and verify N says the section is not in the outline |  |
| 20 | grammar | reproduces | minor | Fences Pandoc does not take as a code block (```{r}, ```{python}, ```python title="x", ```js filename) have their contents read as prose: [1] becomes RAW_CITATION and @lru_cache FABRICATED |  |
| 28 | verifier | reproduces | minor | Pass 1 gives OK with authorJW=1.00 for any claimed authors when the registry record lists none |  |
| 36 | verifier | reproduces | minor | Google Scholar's arXiv entry (journal={arXiv preprint arXiv:1412.6980}, no eprint) gives blocking UNRESOLVED |  |
| 38 | verifier | reproduces | minor | Person first author ('Aad, Georges and others') against a record listing only the collaboration is MIS-CITED |  |
| 41 | verifier | reproduces | minor | arXiv abs/pdf link with a trailing slash is MIS-CITED as 'not a valid arXiv ID' |  |
| 47 | sources-library | reproduces | minor | venuesMatch rejects a full journal name against an 'acronym + generic word' registry name (ILR Review, MIS Quarterly, Proceedings of the IRE) or a generic-only one (SERIEs) |  |
| 48 | sources-library | reproduces | minor | The exported CITATIONS.ris drops lowercase name particles ('von Luxburg' becomes 'Luxburg') |  |
| 53 | sources-library | reproduces | minor | add <pdf> reads a journal citation line or page footer as the title, so Copernicus, ACL Anthology and JMLR PDFs are refused |  |
| 54 | sources-library | reproduces | minor | A PubMed ahead-of-print source research stores is MIS-CITED because PubMed's DOI is not registered yet | 64 |
| 56 | sources-library | reproduces | minor | arXiv's submitter-typed DOI is an identity with no title check: another work's abstract is merged into that DOI's entry, and the real DOI cannot be added |  |
| 57 | sources-library | reproduces | minor | Semantic Scholar results with "abstract": null are dropped from research |  |
| 58 | sources-library | reproduces | minor | The remap hint add prints is not shell-safe: $(...) and backticks in a source name run when the hint is run |  |
| 59 | sources-library | reproduces | minor | add --dry-run names fewer network hosts than add contacts; README omits Unpaywall's email parameter |  |
| 63 | sources-library | reproduces | minor | arXiv affiliation fragments are stored as authors, and verify then calls pensmith's own arXiv entry MIS-CITED |  |
| 76 | drafting | reproduces | minor | --pii-redact recognises only US-shaped details; UK/international phones, names with initials/accents/apostrophes/inner capitals, student and passport numbers and written dates are kept |  |
| 77 | drafting | reproduces | minor | write --max-parallel accepts any value: abc, 0, -3, 2.5 silently run the default 5 at once and 1e2 runs 100 | 86 |
| 81 | drafting | reproduces | minor | A later `pensmith new` that goes ahead silently writes the intake's citation_style back over the one the R39 refusal told the user to set in config.toml |  |
| 82 | drafting | reproduces | minor | compile handles only ATX headings: a setext title is printed twice, setext '=====' headings and a later '# ' heading export as body text, '-----' at section level | 101 |
| 83 | drafting | reproduces | minor | A huge hand-set `wave:` in one PLAN.md crashes `pensmith write` (now a V8 heap out-of-memory abort, exit 134) and nothing is drafted |  |
| 84 | drafting | reproduces | minor | An over-long --slug reaches the file system: plan and verify crash with an ENAMETOOLONG stack trace (exit 1) |  |
| 85 | drafting | reproduces | minor | `new --from assignment.docx` stores the zip bytes as the assignment; the pending summary calls an empty .txt or empty stdin 'a scanned or image-only file' |  |
| 90 | compile-export | reproduces | minor | Export confirmation says claims_not_judged 0 for a claim added after verify, because compile's re-verify runs Pass 1+3 only |  |
| 91 | compile-export | reproduces | minor | Trace scan refuses the author's own path in a .tex export because the LaTeX writer escapes the underscore | 98 |
| 92 | compile-export | reproduces | minor | A note-style Markdown export nests a citation note inside the author's footnote, and Pandoc prints it as a literal [^1] |  |
| 100 | compile-export | reproduces | minor | The plagiarism probe takes its phrase from a cited block quotation |  |
| 103 | router-state-cli | reproduces | minor | A FIFO at .paper/SESSION.log or .paper/STATE.json hangs every command; on STATE.json SIGTERM is ignored |  |
| 107 | compile-export | reproduces | minor | With a TMPDIR that has a dot-prefixed folder, a PDF export is refused with a false 'command in TeX math' accusation |  |
| 108 | compile-export | reproduces | minor | The unknown-verb hint for `pensmith humanize` still says humanizing runs inside `pensmith done` |  |
| 111 | router-state-cli | reproduces | minor | `--version` after a verb is accepted and ignored: the verb runs, the dry-run report is skipped, the --yolo cap pre-flight is off | 117 |
| 112 | router-state-cli | reproduces | minor | The --dry-run report under-states what a step contacts and writes |  |
| 113 | router-state-cli | reproduces | minor | The SessionStart hook announces a pensmith workspace for any folder with a .paper/ directory | 119, 140 |
| 115 | router-state-cli | reproduces | minor | A paper whose .paper/ belongs to another uid is silently skipped from subfolders: `add` writes a nested paper and reports success |  |
| 116 | router-state-cli | reproduces | minor | A .paper/ holding only PROJECT.md (first `new` stopped at the model step) is not recognised as a paper |  |
| 118 | router-state-cli | reproduces | minor | plan/verify typed without a section number drop --slug, --revise and --force and act on the router's section |  |
| 121 | llm-network-cost | reproduces | minor | Anthropic provider behind a gateway baseUrl: a 5xx is POSTed 3 times and writes no cost row, contrary to README | 127, 134 |
| 122 | llm-network-cost | reproduces | minor | OpenAI-compatible provider: 5xx other than 502/504 and a 200 without a usage block are recorded as costing nothing |  |
| 123 | llm-network-cost | reproduces | minor | A stream that ends cleanly without message_stop drops message_start's input tokens, and with no delta writes no row | 131 |
| 124 | llm-network-cost | reproduces | minor | A cost cap written in valid TOML but in the wrong place or under a near key is ignored and the $5 default applies | 137 |
| 125 | llm-network-cost | reproduces | minor | done exports in the default citation style, exit 0 and no warning, when .paper/config.toml does not parse |  |
| 128 | llm-network-cost | reproduces | minor | VERIFICATION.md's Source Freshness table prints 'DOI HEAD \| ok' when the HEAD got no answer, and for entries with no DOI |  |
| 129 | llm-network-cost | reproduces | minor | A typo in runtime.json crashes model steps with a stack trace (exit 1) or an error naming no file; doctor says the probe crashed |  |
| 130 | llm-network-cost | reproduces | minor | The request deadline covers only the response head: a host that trickles the body holds verify or add indefinitely |  |
| 135 | llm-network-cost | reproduces | minor | An Anthropic stream that fails while the model is thinking is charged only message_start's 1 output token |  |
| 136 | llm-network-cost | reproduces | minor | An answer that stalls or breaks after the 200 head with no usage writes no ledger row, while the message says its use is counted in COSTS.jsonl |  |
| 144 | packaging-docs | reproduces | minor | THIRD-PARTY-NOTICES misses copyright notices that do not open a bundled file (ws code in undici, pdfkit code in pdf-lib) |  |
| 145 | packaging-docs | reproduces | minor | The terminal shim dies, or runs another tree's CLI, when CDPATH is set and it is run by a relative path |  |
| 2 | grammar | owner decision | critical | Typed author-year citations with any extra word in the bracket (Table 3, for a review, as cited in, slash years, corporate authors, possessives) are not RAW_CITATION | 18, 65, 75 |
| 3 | grammar | owner decision | critical | Numeric markers other than a bare [n] ([2, p. 4], [3, Fig. 2], [see 1], (2), ^3^, <sup>4</sup>, ¹) are not RAW_CITATION | 72 |
| 4 | grammar | owner decision | critical | A quotation attributed through a footnote, a following em-dash source line or a comma intro is read as unattributed: an invented quotation exports with its citation | 22, 25 |
| 5 | grammar | owner decision | critical | Typed Chicago note citations in footnotes and inline notes (and other entry shapes outside a reference heading) are not RAW_CITATION | 16, 17, 66, 71 |
| 23 | verifier | owner decision | important | Ellipsis that drops a polarity word outside NEGATIONS ('failed to', 'rarely') reverses a quotation and verifies OK | 31 |
| 24 | verifier | owner decision | important | Bracket that reverses meaning with a non-NEGATIONS word ([hardly], [few], [much] for little, [unintuitive]) verifies OK |  |
| 99 | compile-export | not a bug | none | amsmath commands that Pandoc's math reader does not convert are refused for pdf and latex; docx ships them as raw TeX |  |

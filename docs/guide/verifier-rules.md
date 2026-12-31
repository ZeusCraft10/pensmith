# The citation verifier: the exact rules

This is the reference page: every rule the checks follow. [The citation verifier](verifier.md) says in a few minutes what is checked, what a verdict means and how to clear a false alarm. Read that page first.

After a section is drafted, the verifier runs on that section. A section with a blocking verdict cannot be compiled or exported. The checks of Pass 1 and Pass 3 are deterministic: no model decides them. The [table of passes](verifier.md#the-passes) and the [false alarms and their escapes](verifier.md#if-something-is-flagged-and-it-is-fine) are on that page.

- [Pass 1: the work and its details](#pass-1-the-work-and-its-details)
- [Pass 3: quotations](#pass-3-quotations)
- [Pass 2 and Pass 4](#pass-2-and-pass-4)
- [Citations typed as text](#citations-typed-as-text)
- [Example lists and code fences](#example-lists-and-code-fences)
- [Where the verifier reads, and where it does not](#where-the-verifier-reads-and-where-it-does-not)
- [The full check needs Pandoc](#the-full-check-needs-pandoc)

## Pass 1: the work and its details

### How a work is looked up

Each cited work is looked up by its identifier.

| Identifier | Where it is looked up |
| --- | --- |
| DOI | Crossref, then DataCite, then doi.org, which covers mEDRA, JaLC and the EU Publications Office |
| arXiv ID | arXiv |
| PMID | PubMed |
| A book's ISBN | Open Library |

- A link to arxiv.org that ends in a slash is read as the arXiv ID.
- An entry may have no identifier of its own and print exactly one arXiv ID in its `journal`, `note` or `howpublished` field, as Google Scholar writes it. It is looked up by that ID, and the verdict says which field the ID was read from.
- The ISBN on a chapter or conference paper is its book's, so it is not looked up.

### What is compared

The entry is compared with the record that comes back: the title, the authors, the year and, for a journal article, the journal. A DOI that resolves is necessary but not sufficient.

#### The title

The title is compared word for word.

- Markup, case, punctuation, hyphens and British or US spelling are set aside.
- A sub- or superscript is read as part of its word, so `CO<sub>2</sub>`, `CO$_2$` and CO2 are one word.
- A missing subtitle is fine.
- Every number must match.
- A PubMed article that is not in English matches under the title it was published under, or under PubMed's English translation of it.

For a book that Open Library lists:

- A series after its title is fine, and so is a subtitle worded otherwise.
- That stops where the text may name a volume or an edition. Such text holds a digit, a capital roman numeral or a word such as part, book or edition.
- The main title, of two words or more, must match.
- A record may end in a series. An entry that leaves the series out and adds a volume or an edition to the title is refused.

A record that prints only the main title still matches an entry with a subtitle it lacks.

#### The authors

The first author and every co-author named are compared.

- An organisation is compared only with an organisation, never with a person's surname.
- A body's name split into given and family names is read whole, as BibTeX reads an unbraced World Bank.

#### A consortium the registry lists only by its people

Crossref lists many ATLAS, Daya Bay and GBD papers this way. Such a consortium is their author when both of these hold.

1. It calls itself a collaboration, consortium or the like. A Study Group or Collaborative Group counts. A Research Group such as {Diabetes Prevention Program Research Group} does not.
2. The work's title names it, in one of the ways below.

| How the title names it | Example |
| --- | --- |
| In capitals | ATLAS |
| As an acronym the title spells out | "Global Burden of Disease" spells GBD |
| Printed whole, as a name of two words or more | "Daya Bay" |

Printed whole means all of this:

- Every word of the name stands in the title in one run, capitalised. The collective words at the name's end are left out.
- Those collective words are Collaboration, Consortium, Collaborators, Investigators, Contributors, Collaborative, Trialists', and Group after Study or Collaborative.
- The run is not part of a longer name, as "Disease Study" is part of "the Global Burden of Disease Study".
- A word such as Network, Study or University must be printed too.

Capitals alone are not enough. The name also needs one of two things that a made-up group cannot supply:

- Two of its words have capitals of their own in a title set in sentence case, as in "the Global Burden of Disease Study 2013". A capital for opening the title or a sentence is not its own.
- Or the record lists 50 people or more, as Daya Bay's paper lists 271 under a title in Title Case.

A title counts as sentence case only when more of its other words, those outside the name, are in lower case than capitalised. Some words do not count either way. The next sentence lists them.

These small words count neither way, since Title Case may leave them in lower case too: a, an, the, of, and, or, in, on, at, for, to, with, by, from, as, via, into, its, de, la, le, les, el, der, die, das, und, et, du, des, but, nor, so, yet, if, than, vs, versus, per, like, plus, minus, circa, aboard, about, above, across, after, against, along, alongside, amid, amidst, among, amongst, around, atop, before, behind, below, beneath, beside, besides, between, beyond, despite, down, during, except, inside, near, off, onto, opposite, out, outside, over, past, since, through, throughout, till, toward, towards, under, underneath, unlike, until, unto, up, upon, within, without, regarding, concerning, including, excluding, following, considering, notwithstanding, pending, barring and save.

These do not count either:

- numbers, acronyms and single letters
- a word that opens the title or a sentence
- the part of a hyphenated word after its hyphen.

So these are `MIS-CITED`, and the reason says to cite the people the registry lists:

| Typed author | Why it is refused |
| --- | --- |
| {Planck Collaboration} | A one-word name |
| A group made up of the title's lower-case words | They are not a name |
| {Image Recognition Consortium} for "Deep Residual Learning for Image Recognition", 4 people | Capitalised words of a Title Case title |
| {Large Language Models Consortium} for "Talking about Large Language Models", 1 person | Capitalised words of a Title Case title |

What still passes:

- On a record of 50 people or more under a Title Case title, any run of two or more of its words between small words reads as a name. "of" and "at" are such small words.
- In a sentence-case title, any two capitalised words in a row read as a name, such as "Monte Carlo" or "United States".

#### A record with no one to compare

- A record that lists no author or editor has no one to compare. A Crossref, DataCite or doi.org record is then read with the people OpenAlex lists for the DOI.
- When OpenAlex lists none or cannot be asked, the entry is kept. The row reads `authorJW=n/a` and the reason says nothing was compared.
- A record may list only collaborations, consortia and the like, as arXiv lists only "The ATLAS Collaboration". It cannot contradict a first author who is a person, in two cases.
  - The entry's authors end in "and others" or "et al.".
  - Or the entry's `collaboration` field names the groups the record lists.
- The reason then says that person was not compared.
- A record whose one author is any other organisation, such as the World Health Organization, can contradict a person. A person is refused there.

#### The year and the journal

- The year must be within one year.
- A Zenodo or figshare DOI may name every version of a piece of software or data. Any year up to its latest version's passes, since the record does not say when the first came out.
- For a book that Open Library lists, any year up to one after the year it gives passes, since that may be a later printing's. A note says when the year is more than one before it.
- For a journal article, the journal is compared too.

### Retractions

The check then asks whether the work was retracted, from the same record. Any of these says so:

- a retraction, withdrawal or removal notice that Crossref lists, Retraction Watch's data among them
- PubMed's "Retracted Publication" type
- a "RETRACTED:" title.

OpenAlex is a cross-check. It is asked about the work's own DOI and about every other version the record names. It can hold a preprint as a work of its own that is not retracted while the published version is.

| The work is cited by | OpenAlex is asked about |
| --- | --- |
| Its arXiv ID | The DOI of the published version that arXiv gives, and its arXiv DOI |
| Its arXiv DOI, or another DOI that DataCite holds | That DOI and the versions DataCite's record names |
| A preprint DOI that Crossref holds, such as bioRxiv, medRxiv or SSRN | That DOI and the published version its record names |

The record of a work cited by its arXiv DOI may name no other version. DataCite may not have one yet, and doi.org's record, read when DataCite does not answer, never does. arXiv's own record is then asked for the published version.

When OpenAlex cannot be asked, or arXiv for that published version, verify warns how many citations were checked from their record alone.

### Citing a retracted work on purpose

A paper about a retraction has to cite the retracted work.

- `pensmith ack <n> <citekey> --reason "…"` records your reason in that section's folder.
- The reason is bound to that key and to the DOI of the work that verify found retracted.
- `ack` refuses once the entry has changed since, until verify has judged it again.
- `ack` also refuses a citation the section's `DRAFT.md` no longer cites (a repair took it out, say): nothing is left to keep, and nothing is recorded.
- `--yolo` never does this.
- Inside Claude Code, ask `/pensmith` to keep the source. Pensmith asks in the question dialog, and only an answer you type there, on one line, that begins with `keep because` (or `keep it because`) and gives your reason keeps it. Any other text, picking an option or dismissing the dialog keeps nothing.
- Picking an option or dismissing the dialog keeps nothing.

### Citation forms read

Every Pandoc citation form is read: `[@key, p. 4]`, `[see @a; @b]`, `[-@key]` and narrative `@key`.

### What each verdict means

| Verdict | When |
| --- | --- |
| `FABRICATED` | No registry holds the work |
| `MIS-CITED` | It exists, but the entry's metadata or one of its identifiers is wrong |
| `RETRACTED` | The work was retracted |
| `UNRESOLVED` | The check could not be made; the cases are below |
| `UNPARSEABLE` | A bracket or a quotation could not be read; the cases are below |

`UNRESOLVED` has these causes:

- No registry answered: retry later.
- The entry has no DOI, arXiv ID, PMID or ISBN of its own to look up. A chapter whose entry gives only its book's ISBN needs its own DOI.
- Its DOI is registered with an agency that gives no metadata pensmith can read. Airiti and ISTIC answer only over plain http, so running verify again would not change it.

`UNPARSEABLE` has these causes among citations and quotations. Other causes are under [Pass 3](#a-citation-beside-a-quotation-that-nothing-credits) and [Compile and export](export.md#the-export-reads-nothing-but-the-paper).

- A bracketed citation whose key does not parse.
- One citation that holds a second key: `[@a, @b]`. Write `[@a; @b]`.
- A second key inside other brackets: `[@a, p. 3 [emphasis added], and @b]`. Pandoc reads it as a citation within a citation that the export neither renders nor lists. Write `[@a; @b]`.
- Where Pandoc is installed, a quotation Pandoc prints that the verifier [did not read as one](#the-full-check-needs-pandoc).

A citation typed by hand is `RAW_CITATION`: see [Citations typed as text](#citations-typed-as-text).

## Pass 3: quotations

### Which PDF is read

Every quoted span is looked for in the open-access PDF of the cited source.

- The PDF is found through OpenAlex, and through Unpaywall when a [contact email](configuration.md#environment-variables) is set.
- A source known by its arXiv ID is read in its arXiv PDF, as a computer-science source kept under its arXiv record is.

A registry can list another work's PDF for a DOI, a page a letter shares with other letters, or a supplement. So each PDF's opening is read for the cited work.

A PDF is the source when all of these hold:

- It prints the entry's title as a title of its own. Titles are matched as letters, since PDF text often runs a title's words together.
- One of its authors is named next to the title.
- No other work's text or byline stands above the title.
- Nor does a line above it that prints the title within longer text.

#### What counts as another work's byline

Anywhere above the title, these are another work's byline:

- two or more names
- a name with initials
- a single name under another title. That other title is one in sentence case or with a subtitle, or one of three words or more in title case or capitals, as in "Rhythmic Attention Revisited" over "John Smith".

- A byline set "By" its authors counts too.
- So does a byline with an email or an affiliation after the names on its line.

Two capitalised words over a single name, as "Timing Matters" over "John Smith", read as two names. So a byline under a title that short is not caught.

#### Editors and reviewers in a sidebar

Names listed under a journal's "Edited by:", "Reviewed by:" or "Academic Editor:" are its editors and reviewers, not a byline:

- one name right under the label alone on its line, in any of those forms
- lower in the list, one name with its affiliation or email on its line, when each name above it has one too. A name that the label gives on its own line must have one as well, since a list sets its names alike.

These still read as a byline set under the sidebar, which may leave the PDF unconfirmed:

- two names on a line
- lower in the list, a name with initials set otherwise, such as "Maria R. Rossi" then "John R. Smith, University of Somewhere" under "Reviewed by:".

A commentary's one-name byline set just as a listed name is, right under such a label or with its affiliation under names with theirs, reads as one of them. So that commentary is not caught.

#### A work's own running head and citation line

The work's own running head is not taken for another work. Nor is its own citation line, which names only its authors before the title as a reference does. That holds in two layouts.

The first is a citation label over the title: "Citation: Doe J, Roe K. <title>. …" or "To cite this article:".

- There is no title or heading such as "Evaluation of:", "Source:" or "Research Highlight" right above it.
- The sidebar's dates, keywords, "Correspondence to:" line or a field's label on a line of its own, such as "DOI:", may be above it.
- So may the editors and reviewers listed under "Edited by:" or "Reviewed by:".
- A list with a name of three words or more, or one that reads as a byline as above, may leave the PDF unconfirmed.

A title above the label counts even when it is short and in title case or capitals. The exception is a title that reads only as names, with no word such as "Why", "Beyond" or "Not":

- as two names, "Doe and Roe Revisited"
- as one name with initials
- or of four words at most ending in a full stop, "Doe Revisited.".

The second is a citation with initials, such as "Doe, J., & Roe, K. (2014). <title>. …". Only page furniture may stand above it, and no heading like those above.

A reference to the work set under another title or label, as a journal club or a highlight sets it, is another work's.

#### A PDF that is passed over

A PDF is passed over when it does not print the title. It is passed over too when the title stands under, or within, a heading of one of these:

- a supplement, an appendix or a peer review file
- a notice about a work.

Headings of this kind:

- "Online Supplement", "Supplementary Online Content", "Supporting Information", "Peer Review File"
- "Online Appendix to" over the title, over the work's authors, a citation that names them, or "the article" or "the paper" and then its title, as in "the article entitled"
- "Supplement to: <citation>", "Correction", "A commentary on", "Invited commentary on", "Discussion of", "Authors' reply to", "Re:", "Commentary: <title>".

A PDF is also passed over when a supplement's, an appendix's or a peer review file's label stands alone on its line between the title and the abstract, or follows the title on its line.

- Such labels are "Supplementary Material", "Online Appendix", "Supporting Information", "Peer Review File" and "Response to Reviewers".
- The abstract's label may stand past the first 30 lines of the opening, as it does under a long byline.
- A label after the title on its line follows a colon or a dash, with a part number or a subtitle between if need be: "<title>: Supplementary Material".

#### Labels whose words run together

Such a label counts above, under or after the title when the extraction ran its words together too, as a PLOS ONE PDF's text runs. It must be one word that is nothing but the label: "SupplementaryInformation", "PeerReviewFile". After the title on its line, it counts past a colon or a dash.

- "Supplementary Material 45" and the letters of a label inside a sentence are no label.
- A line with white space or a mark between its words is read as it is spaced.
- So "Supplementary Material: Methods", "Supplementary Tables . . . .", "sı Supporting Information" and "Supplementary-Material" under the title are no label.
- Neither is a label with only some of its words run together: "Supplementary InformationOnline".
- Above the title, a run-together heading may end in a number, "Appendix2", but not in a letter, "Supplements".

#### What is not a label

A first page's footnote that its supplementary material is online is no such heading. It reads "… is available online" or "… can be found online", whole or broken after "to". Nor is a journal's banner such as "Supplement to Food Policy".

Under the title, only a label alone on its line counts. It must start with a letter and say the page is another's: "Supplementary Material", "Online Appendix", "Supporting Information". "Appendix", "Supplement" or "Supporting data" alone head a section or a banner as well, so they count above the title only.

A line that only starts like a label does not count:

- a symbol before it, as the marker ACS sets before "Supporting Information", or that marker on a line of its own above it
- a footnote broken before its words or after its label, whatever it goes on with: "is available", "accompanies this paper", "this article", a link
- such a footnote even when its words straddle the break, since a label run together is read with a footnote run together
- a contents entry whose page number stands on the next line, under a contents heading
- "Supplementary Material 45" or "Appendix A: Proofs"
- a sentence of an abstract with no label of its own.

A notice's word under the title, such as "Correction" or "Comment", does not count either. It is read only above the title.

A page's first 30 lines may not end at the abstract's label: there is none, or it comes after them. Its text may then run on under the byline. So a label is read only up to the first line of running text, even where the abstract's label comes later.

#### A PDF that prints the title but not clearly as its own

It is read only when no copy is confirmed. A quote found there is not verified: it reads as having no open-access text. A quote not found there is still `NOT_FOUND`, which names that PDF.

### Which quotations are read, and which work each is checked against

#### The marks

Quotes are found in:

- straight, curly and single quotes
- guillemets `«…»`, low-high quotes `„…“` and corner brackets
- TeX ``` ``quotes'' ```
- the [marks listed below](#more-quotation-marks)
- block quotes, in a list item too
- a quote in a citation's own prefix or suffix, and in a quotation that the citation stands in too.

Each mark may be typed as itself or as a character reference, such as `&ldquo;`, `&#8220;` or `&quot;`, unless it is escaped or in code. It counts in emphasis or not. The suffix's quote in `“… [@k, p. 2, "…"] …”` is checked against that citation's source.

#### Which citation a quotation takes

The checks are tried in this order.

1. The citation right after the quotation or inside it, in any form, or the first citation of a note after it.
2. For a block quote also its [source line or introduction](#notes-source-lines-and-introductions).
3. Failing that, the last citation before the quote in its sentence, when it is written `@key` or `[-@key]`. It goes before a citation later in the sentence.
4. Then the nearest citation after it.
5. Then the nearest before it.

Two limits on the first step:

- A parenthesis there counts only where it holds nothing but citations and their locators.
- A bare `@b` that goes on with a word after a full stop or a blank line starts the next sentence, as in `"…." @b disagrees.` So a work named earlier, or inside the quote, keeps the quote. After a `?` or `!` of the quoted words the quote is checked against neither and blocks.

A `[` left open at a blank line is text, as in Pandoc. A quote is still checked against the work cited after it, as if the bracket were closed there. The exception is a quote cited right after its closing mark.

#### Where a sentence ends

A sentence ends at a `.`, `!`, `?` or `…` followed by a space and then one of these:

- a capital letter or a digit
- a `[` or `@`
- a quotation mark of any kind: `“`, `&ldquo;`, `«`, `„`, `「`, or TeX's two backticks where they open a quotation and not a code span.

After emphasis, only a quotation mark counts: `*"…"*`.

- The stop may be typed as itself or as a character reference: `&period;`, `&#46;`, `&excl;`, `&quest;`, `&hellip;`.
- A stop after an abbreviation or an initial ends no sentence. It is read as it prints: `et al&period;`.
- `no.` and `nos.` are abbreviations only before a number. They end the sentence before a capitalised word, an `@key` or quoted words.
- A stop in a citation ends no sentence.
- Nor does a stop inside the words of another quote of the sentence, before the quote or after it. So `"short … Then more"` and `"short. Then more"` end no sentence.
- A stop that closes a quote does end one: `"a point." "…"`.

The marks between the stop and the space read the same typed as themselves or as a character reference. They are a closing quotation mark, bracket or emphasis, `”`, `&rdquo;`, `»`, `)`, `*`, a footnote's mark and an inline note `^[…]`. So does the mark that opens the next sentence: `“`, `&ldquo;`, `«`, `„`, `「`. A backslash line break, or a `<br>` with a space or a line break on either side, is a space.

The ideographic `。`, `！` and `？` are not read as stops. A quote after one is read as running on from the credit before it.

#### Lists, tables and line blocks

In a list, each item starts a sentence, with a stop before it or none.

- A list is a paragraph whose first line is a list item, as Pandoc reads one.
- An item opens with `-`, `*` or `+`, or with a number, a letter or a roman numeral with `.` or `)` or in brackets.
- A line that only looks like an item, such as `J. Smith` or `A. Wrochna wrote` in running text, starts none.

The end of a table row, or of a line of a line block, is not a sentence end. A quote in the next row or line is read as running on from the credit before it.

#### A stop that may or may not end a sentence

A stop followed by no sentence start, and not by a mark that continues a sentence, is not taken for an end. An abbreviation pensmith does not list looks the same. So the stop is read as a sign, as a `;` is. The marks that continue a sentence are `,`, `;`, `:` and a closing bracket. Such stops are these:

| What follows the stop | Example |
| --- | --- |
| A lower-case letter | `the U.S. government` |
| A round bracket or code | `Acme Inc. (the sponsor)` |
| Anything but a quotation mark in emphasis | `Acme Inc. *Sponsor*` |
| Raw HTML with no space between, which may hide the space Pandoc prints | `a point.<sup>1</sup> Wrochna wrote` |
| Raw HTML that Pandoc prints with no space | `a point.<br>Wrochna wrote` |

An abbreviation it does not list before a capital, a digit, a `[` or a quotation mark is taken for a sentence end: `Thm. 2`, `Acme Inc. [the sponsor]`, `Acme Inc. "Sponsor"`.

#### When the sentence does not say which work

A sentence credits a work before the quote and cites another after it. The quote is checked against neither when any of these stands between the credited citation and the quote:

- a `;` or a dash
- `and`, `but`, `whereas` or `while`
- a comma or colon that opens a clause
- a stop that would end a sentence but for what follows it, as in `… a point. van Leeuwen wrote "…"`
- another quote of ten words or more.

Such sentences are:

- `@a studies X, and "…" is the claim made in [@b]`
- `As @a showed, Wrochna wrote "…", in [@b]`
- `According to @a [p. 1], the authors conclude that "…", as [@b] notes`

The quote then blocks as `NOT_FOUND`, whichever work holds it, with a reason that says so. Put its source right after the closing quote mark, `"…" [@b]`, which is checked first.

These are no such sign:

- a comma or colon right before the opening mark
- a short parenthesis
- a quoted term of fewer than ten words
- a later citation of only the credited work.

A sign typed as a character reference is the sign it prints: `&semi;`, `&#59;`, `&mdash;`, `&ndash;`, `&comma;`, `&colon;`, and the stop of a sentence, `&period;`, `&excl;`, `&quest;`. A reference that prints a space or a hyphen, `&nbsp;` or `&#8209;`, is none. Text that only looks like a reference, `AT&T;`, or is escaped, `\&nbsp;`, is read as typed, as Pandoc prints it.

It is a reading of the prose, not a parse of it. A sentence that moves to another subject with none of these signs is read as running on from the credited work. So a later work's words in it are checked against the credited work and blocked. The credited work's own words in it verify even though the sentence credits them to the later one. The joining words are English, so a sentence in another language has fewer signs.

#### Works with no text, signals and inline notes

- A quote credited to a work with no readable text is not checked, even when the sentence cites a readable work after it.
- A work that a bracket adds beside a work with no signal word, after one of these words, is not checked against the quote: `see`, `see also`, `but see`, `cf.`, `compare`, `e.g.`, `also` or `contra`.
- So a quote cited to a work with no readable text and a `see also` work is unverifiable, not blocked.
- A bracket whose every work carries such a word checks them all.
- Two works with none must each hold the quote.
- An inline note `^[…]` inside a quotation is read as the quotation's own words, though Pandoc prints it as a footnote.

### How the words are matched

Every quoted word must appear in the source, in order, as Pandoc prints it.

| As typed | Read as |
| --- | --- |
| A character reference such as `&rsquo;` or `&#233;`, unless escaped or in code | Its character |
| `--`, outside code and math | An en dash |
| `---`, outside code and math | An em dash |
| A `<br>` with a space or a line break beside it | A space |
| A footnote's mark `[^1]`, where its note surely is one | No word of the quote |

A note surely is one when:

- it is typed at the margin as an [example list](#example-lists-and-code-fences) is, with plain text after its `[^1]:`
- the mark stands outside code, math, tables, brackets and other notes
- the mark does not stand between two letters or digits.

Any other mark is read as typed, as Pandoc may print it, so the quote is `NOT_FOUND`. Move the note, or take the mark out of the quote.

These are set aside: case, punctuation, accents and PDF line-break hyphens. A reference marker such as `[12]` or a superscript footnote marker may be left out.

#### Word spacing

Word spacing may differ in a few places, since PDF text often runs words together, as "butwe", or splits one, as "a ll", "Y ou" or "de fi ne". A word it splits after an fi, fl, ffi or ffl ligature is read whole: "signifi cant", "defi nitions". A split after a bare ff, "eff ect", or inside run-together text, "signifi cantresults", is not.

A spacing difference is refused in these places:

- at a negation: "notable" for "not able"
- next to a listed word such as "a", "in", "may" or "less" that makes another word with its neighbour: "atypical" for "a typical", "useless" for "use less"
- where the quote joins two words the source spaces: "maybe" for "may be".

The `NOT_FOUND` reason shows the spacing it refused. pensmith has no dictionary, so any other run-together or split word is read as PDF noise: "the rapist" is accepted against a source that prints "therapist".

A bracketed number or a superscript that the quote keeps must stand at the same place in the source. The source's others may still be left out.

#### A source that runs its words together

A source that runs nearly all its words together has no spaces for a quote to differ from. pensmith reads a PLOS ONE PDF this way: "Lossof insectdiversityandabundanceis".

- There a quote may add any number of word breaks if every letter matches in order.
- The row says "the source text runs its words together; matched letter for letter".
- That is weaker evidence than a match in spaced text. A "notable" there may be the source's "not able", which a source with no spaces cannot show.
- The quote must still begin and end where the source has a space or a punctuation mark.
- It may not set a negation, or a word such as "a" or "in", apart from the word the source runs it into. "exist in the" is found, "an altered" for "analtered" is not.
- A quote with an ellipsis or a bracket is not read there at all and is `NOT_FOUND`. A negation can hide inside a run-together word, and what the ellipsis or bracket leaves out cannot be judged. Quote the passage whole.
- A bracket inside a word, "[T]he", is not such a bracket.

#### Minus signs and dashes

A minus sign set right against a number that starts with a digit is the same whatever dash prints it: a hyphen, a minus sign, an en or em dash. A quote must keep it: "was 0.42" is not found in "was –0.42".

- A minus sign before ".42", as in "r = −.42", is not read as a minus sign, and a quote may leave it out.
- Neither is one set apart from its number by a space.
- A dash right after a letter or a digit is a range's, not a minus sign: "12–15", "COVID-19".
- So is a dash, other than a hyphen or a minus sign, right after a percent, per-mille or degree sign or a closing bracket: "5%–10%".
- A range after a percent sign must be quoted with the source's dash: "5%-10%" is not found in "5%–10%".
- An em dash right against a reference marker or a superscript, with no space between, sets off what follows: "[12]—42 percent".
- After a space or a line break, or as an en dash, a dash is a minus sign.

#### One or two words

One or two quoted words are a term, not a quote, and are not checked. Words in brackets are yours and do not count.

### Ellipses and brackets

An ellipsis leaves out words of one sentence, or up to a few lines of text across sentences when both parts have five or more words.

- A full stop ends a sentence even with a reference marker after it.
- So does a blank line before a new paragraph or a heading.
- A heading on the very next line, with no blank line before it, is not yet read as a sentence end.
- Each part around an ellipsis needs two or more quoted words, or the quote cannot be checked and reads `NOT_FOUND`. Quote more, or paraphrase that part.

An ellipsis or a bracket may not turn a quote round.

#### The listed words

The listed words are the negations and these words:

- the negations: "not", "no", "never", "without", "n't" and the like. "n't" is read with whichever apostrophe the PDF prints, with a space beside it or not
- "fail", "fails", "failed", "failing"
- "unable", "lack", "lacks", "lacked", "lacking"
- "rarely", "seldom", "hardly", "barely", "scarcely"
- "few", "little", "unlikely".

#### First rule: ellipses

**An ellipsis may leave out a listed word only with its whole sentence.** So a sentence end stands between it and the quoted words on each side.

None of these is a sentence end here:

- a semicolon, a comma, a dash or a parenthesis
- a full stop after an abbreviation or an initial
- a full stop after a word with a stop inside it, "U.S." or "Ph.D.", or before a number, "Tab. 2"
- a blank line with no full stop before it, since a page break can cut a sentence in two
- the mark of a question the quote keeps when the listed word comes after it, as its answer may: "Is the reef recovering? Hardly."

The one exception is a whole "not only … but" left out, with no other listed word left out with it. "not just", "not merely", "not simply" and "not solely" count the same way.

#### Second rule: brackets

**A bracket holds the same listed words, in kind and number, as the source words it stands for.** The kinds are:

- a plain negation
- "fail" in any form
- "lack" in any form
- "rarely", "seldom", "hardly", "barely" and "scarcely", which are one kind, so `[seldom]` for "rarely" passes
- "few"
- "little"
- "unable"
- "unlikely"
- and, as kinds of their own, "a few" and "a very few", "a little", and "not only" with "not just", "didn't just" and the like.

So these are refused:

| Bracket | For |
| --- | --- |
| `[No]` | "Few" or "A few" |
| `[A few]` | "Few" |
| `[Few]` | "A few" |
| `[not only]` | "never" |
| `[rarely]` | "never" |
| `[cannot]` | "is unable to" |
| `[not unlikely]` | "likely" |

What else a bracket may hold:

- A bracket such as `[the authors]` may stand for up to three words, never a number.
- It holds "much" or "many" only where the words it stands for hold one of the two.
- It holds no un-, in-, im-, il-, ir-, non- or dis- form of a word it replaces, nor the word such a form replaces. `[unintuitive]` for "intuitive" is refused, and so is `[important]` for "unimportant".
- It holds no "un", "im", "il", "ir", "non" or "dis" on its own where the source prints none: `[un] successful`.

A bracket at the start or end of a quote stands for the source words of its clause beside the quoted ones.

- `"[Not] all …"` needs a "not" in the source right before "all".
- A bracket with no listed word may not stand where those words hold one.

A bracket next to an ellipsis puts back the listed words that the ellipsis takes out of a quoted sentence.

Wherever a bracket stands, it puts a listed word back only where the source has it beside the quoted words:

- There are at most three words between the listed word and the next quoted one, and no comma or other clause mark.
- A bracket that ends on the listed word may not close up other words there. "The drug that was never approved reduced mortality" is not "The drug [never] reduced mortality". "Few of them had" may be "[Few apprentices] had".
- One aside, set off by commas, parentheses or dashes, may stand between them when the bracket only puts the listed word back. So "did not, in most trials, reduce" may be quoted as "… [did not] reduce". But "did not, however, raise unemployment and reduced poverty" may not be quoted as "… [did not reduce] poverty".

#### Starting a quote after a hyphen

A quote may not start, or go on after an ellipsis, right after the hyphen or en dash of "non-", "un-", "dis-" or a negation: "significant" out of "non-significant".

- "in-" is not read, so "adequate" out of "in-adequate" passes.
- Nor may it start after "non", "un" or "dis" where the PDF's text spaces that hyphen: "non - significant".
- A dash after "none" or "not" set apart by spaces is read as a dash.
- A listed word that the PDF breaks over two lines, "fai-" then "led", is read whole.

The `NOT_FOUND` reason names the word and how to type the quote. A quote found across an ellipsis or a bracket is reported as "found, with an elided passage" or "found, with a bracketed insertion" rather than "word for word".

#### The cost, and what is not caught

**The cost:** these rules read no grammar. So an honest quote whose ellipsis skips a listed word in the same sentence is refused, even in a clause that leaves the claim as it was. For example, "The vaccine, which was not tested in children, proved safe" may not be quoted as "The vaccine … proved safe". Type the passage whole, or paraphrase it. The same goes for an ellipsis over a heading that holds a listed word and no full stop, "No effect on pain". Over ten published papers, about 8 in 100 ellipses over a stretch set off by punctuation were refused.

**Not caught:**

- words outside the list that reverse a claim: "refused", "declined", "stopped", "prevents", "fewer", "less", "agree" and "disagree", "decrease" and "increase"
- a listed word that the PDF's text itself splits or joins: "fa iled", "failedto"
- a quote that simply stops or starts beside a listed word
- a listed word more than three words beyond a bracket at the start or end of a quote: "[The] patients" for "Hardly any of the older patients"
- a bracketed "in" set apart from its word: `[in] adequate`
- a full stop of an abbreviation pensmith does not list before a capital, "Inc. The", which counts as a sentence end
- a short sentence left out whole that denies the quoted one: "It is often said that X. This is not the case.", quoted as "X …" and what follows
- a bracket that keeps a listed word and changes the words around it: `[was never once]` for "never approved", or "Schools [in few cases] improved" for "Schools with few resources improved".

### A source with no readable text

The source may have no open-access or arXiv PDF, or none that prints its title. The quote is then not checked and the section is marked unverifiable.

### Notes, source lines and introductions

In a note style the source of a quotation is in a note.

#### Notes

- A quotation may be followed by a footnote mark `[^1]` or an inline note `^[…]`, right after it or later in its sentence.
- It is checked against the first citation of that note, at any length from three words, whichever paragraph of the note holds it. It is as if that citation were typed where the mark stands.
- A citation typed right after the closing quote mark wins over the note: `"…" [@k, p. 3][^1]`.
- One typed after the note's mark wins if the note only remarks on another work: `"…"[^1] [@k, p. 3]` with `[^1]: Compare @j`.
- A note that gives a source of its own (`@j, p. 4`, `See @j`, `Quoted in @j`) is different. With another work typed after its mark, the quotation is checked against neither and blocks.
- Up to four words of your own may stand before that source, with a stop after them, as in `Emphasis added. @j, p. 4` and `My translation; see @j`. More words, or one that compares (`cf.`, `see also`, `but see`, `compare`, `contra`), make the note a remark. After `Emphasis added`, `My translation` or `Italics in the original` a comma or a dash will do.
- A `@j` that opens the next clause does not take the quotation, as in `"…",[^1] @j disagrees` or `"…",[^1] @j, @k and others`. The note's work keeps it. A `@j` ends its own clause where a stop, a `;`, a table cell's edge, the next list item, a heading or the end of the paragraph follows it.
- A citation after a full stop, a `:`, a `;` or a blank line that follows the note's mark does not take it either.
- A bracket after a full stop and the mark, with the sentence going on after it, leaves the quotation to neither: `"…".[^1] [@k] is another view.`
- A sentence may name one work before the quotation as the author of the words, `@a` or `[-@a]`, while the note right after them cites another. The quotation is then checked against neither and blocks.
- Where a work is named only after the quotation, as in `"…"[^1], as @j argues`, the quotation is checked against the note's work.
- A note with no citation leaves the quotation as it was, listed as `UNATTRIBUTED` from three words.
- A mark with no definition is text. Of two definitions of one label the last counts, as Pandoc prints them.

#### Block quotes and introductions

- A block quote is also checked against the citation on a source line that opens the next paragraph, or is its own last line, with a dash: `--- [@k, p. 3]`. The line may be in italics.
- A block quote, or a quotation that opens its paragraph, is also checked against the citation in a paragraph that introduces it.
- That paragraph ends in a colon or a comma, as in `In their words [@k, p. 3],`.
- The introducing sentence may cite one work and the source line under the block another. The quotation is then checked against neither and blocks. Cite its source at the end of its own last line.

### A citation beside a quotation that nothing credits

It blocks the quotation as `UNPARSEABLE`. A reader would take that citation for its source, and no rule checks the words against it. Put the citation right after the quotation, `"…" [@k, p. N]`, or for a block quote at the end of its last line. If the words are from no cited work, put a sentence of your own between the two.

Beside means these places and no others:

- a quotation that is a whole sentence, after a sentence that cites a work
- a block quote after a sentence that names a work in its prose, `@a` or `[-@a]`, or carries a note that cites one
- a source line after it: `See [@k].` or `Source: [@k]` with nothing else on its line, opening the next paragraph
- such a source line with a page or in a note, right after the quotation's sentence
- a dash line under a quotation that is a whole paragraph
- a note whose definition pensmith does not read, such as one in a list item.

In a table row or a heading nothing is beside.

What this leaves:

- A note that cites several works is read by its first citation, so the others are not checked against the quotation.
- A note that opens with `cf.` is checked against that work.
- A note that only points to another note, `See.[^2]`, cites nothing. Its quotation is listed as `UNATTRIBUTED` and does not block.
- A note at the end of a paragraph, in another sentence than the quotation, neither credits nor blocks it.
- A citation in parentheses in the sentence before a block quote supports its own claim and leaves the block unattributed.
- A source sentence with no page in the quotation's own paragraph, `"…". See [@k].`, is not read. Nor is one with more on its line.
- A name typed on a dash line inside a block quote is still read as quoted words, so it reads `NOT_FOUND`.

The cost:

- A proverb, a title, an interview question or a participant's words are checked against a work when a citing note follows them. They read `NOT_FOUND` unless the work prints them. Move the note's mark to the sentence the work supports, or take off the marks.
- A participant's words, an epigraph or a question you put in marks yourself, `"Why does this matter?"`, may stand right after a sentence whose citation reads as their source. They block until a sentence of yours stands between.

### More quotation marks

Pass 3 also reads these marks:

- `”…”` and `’…’`, as Swedish and Finnish use them
- `»…»`
- a doubled opening mark `“…“`
- `‟…”`, `〝…〞` or `〝…〟`
- `＂…＂`

Each may be typed as itself or as a character reference, over a line break and never over a blank line. These characters mostly close a quotation, stand for an apostrophe or mark inches. So each is read only:

- where it opens tight against the words after it, with no space, and no letter or digit before it
- where it closes tight against the words before it
- around two or more words
- in text that the marks above leave unread. A quote they already hold keeps its words and its source.

A `’` never opens before a clipped word such as `’em`, `’tis`, `’round`, or Dutch `’s` and `’t`. Nor before a digit, as in `’60s`. It never closes before a letter. A `”` inside such a quote that stands right after a number, `12”`, can end it early, as it does inside `“…”`.

A numbered marker such as `[2]` inside such a quote is taken as the source's own only where a citation credits a quote of three or more words. That holds where the source has no readable text too, as in `“…”`. In any other such quote it is flagged as typed.

No quote is read where the opening mark:

- stands against the word before it: `said”…”`
- stands right before a closing-shaped mark: `”»Ja» …”`
- is typed twice: `””…””`.

#### A right single mark that nothing decides

After a letter or a digit, with words going on, a `’` may be an apostrophe. So it closes nothing there, with a comma, a semicolon or a colon between or without. Such apostrophes stand in `the workers’ councils`, `the good ol’ boys`, `the ’ulama’ of Cairo` and Italian `un po’ diversa`. These are left unread:

- `’the model wins on every benchmark’ is how he put it`, and the same with a comma, `…’, he said`
- a quote that opens with `’t`, a digit or a clipped word, with a capital too: `’Round numbers win on every benchmark’`
- terms set off one by one: `’robust’ and the baseline ’fragile’`, `’deep learning’ and the ’rest’`
- a quote that opens with one whole word and a `’` with words going on: `’Smith’ work was poor’`.

For the last two, a word that ends in `s` or `-in` does not count as a term by itself, since it may be a possessive or a clipped word.

A quote left unread this way is not checked. So put its full stop or its citation right after the closing mark, put the comma or the stop inside it, or use `“…”`.

#### Marks that only the Pandoc check blocks

With Pandoc installed, three or more words between any other two typographic marks that open and close this way block as `UNPARSEABLE`:

- a mismatched pair: `”…“`, or a curly mark closed by a straight one, `”…"` and `’…'`
- a pair of another kind: `❝…❞`, `‚…‛`, `″…″`, `｢…｣`
- a single mark closed by a double one, or the other way round: `“…’`.

Write them in `“…”` or `"…"` if they quote a source, or take the marks out. A `”` right after a digit is read as an inch there, so it closes no quote a single mark opened. Without Pandoc nothing reads these pairs. Single primes and modifier letters, `′…′` and `ʼ…ʼ`, are read by neither.

#### What an ordinary writer may have to change

- A word that begins with an apostrophe and that pensmith does not list, such as `’Ali` or `’Fore`, may stand before a word that ends in one. Where a full stop, a bracket, a citation or a dash follows that word, the two read as a quote: `’Ali was praised by the fuqaha’.`
  - Put a word after the second apostrophe, or write one of the two words without it.
- A term in `’…’` that ends in `s` or `-in` reads as a quote when a possessive closes the sentence: `The ’bias’ of the students’.` Write the term in `“…”`.
- With Pandoc, an apostrophe and a lone double mark can pair where a quotation runs over paragraphs: `’Twould be wrong to stop here,” she went on.`, or `“It was the workers’. It was not ours.` Open each paragraph of the quotation and close its last, or write the word without its apostrophe.
- Two `”` used as a ditto or an inch sign that open and close against words in one paragraph read as a quote too. Put them in backticks.
- So do a `»` typed right before a word and a later one right after a word in one paragraph, as in a menu path. Set them off with a space on both sides.

### Quotations with no citation

A quotation of ten or more words that cites nothing is listed as unattributed. So is one of three or more words that a note with no citation follows. It may quote a source without crediting it. It may also be your own data, such as an interview or a participant, or an epigraph, which no source can confirm. So you check it yourself.

## Pass 2 and Pass 4

These are a model-assisted claim support and coherence review.

- A claim no model judged, for want of a key or an answer, is `UNCLEAR`.
- `compile` may re-check a section because the section, its sources, a cited entry, an acknowledgement or pensmith changed since `verify`. It re-checks citations and quotations only.
- The export confirmation then counts as not judged the claims Pass 2 lists for that section. It does not read the claim rows `verify` recorded for the older text.
- The confirmation says the claim check is incomplete, never that no issues were found.

## Citations typed as text

Text that only looks like a citation is flagged too:

| Text | Reads as |
| --- | --- |
| `ChatGPT (2022)`, `Wuhan (2019)` | An author-year citation |
| A period in brackets such as `(USSR, 1922–1991)` | An author-year citation |
| `[1]` | A numeric marker; the forms are listed [below](#numeric-markers) |

To make the verifier read it as text:

- Write its bracket as `\(`, as in `ChatGPT \(2022)`, or as `\[`, as in `\[1]`.
- Put an identifier in backticks.
- Write a handle as `\@name`.

A section title that only looks like a citation, `The Paris Commune (1871)`, is written the same way: `The Paris Commune \(1871)`. It prints as typed without the backslash. The outline's refusal names the escape, and a section command on a paper whose outline cannot be used says why.

### `RAW_CITATION`: a citation typed as text

These typed as text are `RAW_CITATION`:

| Typed as text | Example |
| --- | --- |
| A DOI, arXiv ID or PMID | `doi:10.1000/xyz` |
| An author and year | `(Author, 2020)` |
| An author and page, under `mla` or after a quotation | `(Smith 45)` |
| A LaTeX citation command | `\cite{key}` |
| A numeric marker | `[1]` |

The forms that are read, and those that pass, are in the sections below. This holds in the prose and in a citation's own prefix or suffix, with a bracket or without: `[@key, see (Smith, 2020)]`, `[@key, see Smith, 2020]`. There, a single name and year right after a word such as `for`, `on` or `of` is taken as a topic and [not checked](#a-year-in-a-citations-own-words).

#### A reference list typed into a section

It is `RAW_CITATION` too. Pensmith writes the reference list itself, so an outline section titled References is refused as well.

A list is found in two places:

1. Under a heading such as References, Further Reading or Bibliographie.
2. Outside such a heading, as list items shaped as an entry that show a sign of one.

Signs of an entry include:

- two or more author names
- `et al.`
- a sentence that holds the year and reads as a publication's: `Phantom Press, 2020`, `London: Phantom Press, 2020`, `pp. 3-10, 2020`, `PhD diss., University of Hull, 2021`.

Two kinds of list item are not read as entries outside a reference heading:

- Prose that only opens with a short name and a full stop and holds a year later: `- Group A. Participants were recruited. They were followed until 2021.`
- An author-date item with initials, whatever else it shows: `Ghost, G. 2020. A title.`

#### Headings that may name something else

Sources, Citations and Literatur may head something else. Such a heading counts only when list items or lines shaped like entries follow it. Author-date lines and note-style lines count as such: `Ghost, G. 2021.`, `Gerald Ghost, *Title* (Press, 2021).`

Under such a heading:

- A list item counts only when it is shaped like an entry, begins with title-like words or ends in a source, such as `, 1840-1855`.
- The lines with a year after it count until the first paragraph that holds no entry.
- Once an entry has been read, a heading-like line also ends them: a setext heading or a short bold line.

Under a heading that surely heads a reference list, such as References, every list item and every line with a year counts, up to the next `#` heading.

A heading is read as Pandoc prints it. All of these are still headings:

- with a section's or an appendix's number: `## 6. References`, `## A.1 References`, `**6) References**`
- with attributes: `{-}`, `{.unnumbered}`, `{#refs}`
- in bold or italics, with a colon or a stop inside them or without
- with the words Key, Selected or List of, or as Further Reading
- with a style's name, or the order of the list: `References (APA 7th)`, `References (in order of appearance)`.

A number outside `#` marks counts only beside bold or italics, since a bare `3. References` is an item of a list.

Such a name under a list's mark is a heading only where the next line holds a year, or begins a wrapped entry that does. The mark may be `-`, `*`, `+`, a number, a letter or `#.`: `- **References**`, `a) **References**`.

- An entry with no year under it is not read.
- An ordinary sentence with a year under it is flagged. Give the item a word more: `- **Our references**`.

An author typed in bold or italics hides no entry.

#### Notes, footnotes and inline notes

Notes, Endnotes and Primary Sources hold remarks as often as works. Under them, as in every footnote and inline note, only a reference with the signs of one is flagged. It is read at the note's start, after a sentence's end or a semicolon, or after a word such as `see`.

Under one of those three headings, a list item or a paragraph is read with the lines that go on with it.

| Flagged in a note | Example |
| --- | --- |
| Names and a title in italics or quotation marks, double or single, with the year of its imprint or of its reading | `Gary Ghost, *Title* (Press, 2021), 45.`, `Gary Ghost, "Title," accessed May 4, 2021.` |
| A surname alone with a title and a whole imprint | `Ghost, *Title* (London: Press, 2021)` |
| Where a reference starts, a name, plain words and a whole imprint | `Gary Ghost, The Title (London: Press, 2021)` |
| An entry | `Ghost, Gary. *Title*. Press, 2021.` or `Ghost, G. 2021. Title.` |
| A journal's volume and issue | `*Journal* 3, no. 2 (2021): 1-10` |

- A remark about a book in that shape is flagged too. A `\(` before the bracket that holds the year, or a `\,` or `\.` after its first words, clears it, with or without Pandoc.
- The names may hold a title such as `Dr.`, a suffix such as `Jr.`, and `ed.` or `trans.` after them.
- A title with a whole imprint after a surname is read wherever it stands: `On this point Gary Ghost, *Title* (London: Press, 2021), is clear.`
- A note that cites with `[@key]` may hold `[@key, p. 45]`.

Not read in a note:

- a short note with no year, or with `forthcoming` in its place: `Smith, *Title*, 47.`
- a surname alone before a title of several words without a whole imprint: `Smith, *The Long Way Home* (2021)`. Where Pandoc is installed, one with a one-word title is read as an author and year
- a book review: `Gary Ghost, review of *Title*, …`
- a note whose words between the title and the year are ones the reader does not know in an imprint, such as `reissued`
- an author and year with no title and no bracket: `Ghost 2021, 45.`
- a reference after the hundredth sentence of one paragraph, unless it has a title and a whole imprint
- an organisation as the author of a title, though a bracket such as `(WHO, 2021)` is still flagged
- names typed given name first before a full stop: `Gary Ghost. *Title*.`
- the forms of physics journals and Nature: `Phys. Rev. Lett. 116, 061102 (2016)`.

Read only where Pandoc is installed, so without it these pass:

- a note whose title's quotation marks or whose year are typed as character references: `&ldquo;Title&rdquo;`, `&#50;021`
- a year in a span, `<span>2021</span>`, or a character reference in a name, `Gary&nbsp;Ghost`
- under a heading or in a note, an entry whose author is struck through or in small capitals: `[Smith, J.]{.smallcaps}`
- outside a heading and a note, an entry whose author is typed in bold or italics: `- **Smith, J.** (2020).`

A numbered or MLA-style list under no heading is read only where the entry signs above show it.

#### A volume and its pages

A volume and its pages count as an entry in three places:

- after a title or a name: `See Phantom Letters, vol. 3, pp. 1-10`
- in a bracket of their own
- with a year.

They do not count in running prose: `Kant argues, vol. 2, p. 45, that …`

### Author and year

#### In a bracket

A bracket is read one `;` part at a time, so one odd work does not hide the others, up to 5,000 characters in the bracket.

A part is an author-year citation when it has this shape:

1. It opens with names and a year. A lead may stand before them: `see`, `cited in`, `reviewed in`, `adapted from` or `for a review`.
2. It goes on with nothing, or with one of these.
   - a locator: `Table 3`, `p. 4`, `45f.`, `Study 2`, `footnote 4`, `Supplementary Table 2`
   - a page list
   - a remark: `for a review`, `emphasis added` or `this volume`. `this volume` and a bare `Supplementary Material` count only where they end their part.

These are read too:

- A locator spelled out: `page 4`, `folio 12`.
- A later `but see` or `citing`, which starts the names again: `(Smith, 2020, but see Jones, 2019)`.
- A date of `n.d.`, `in press` or `forthcoming`, with a letter or without: `n.d.-a`, `2020a`.
- A name set in emphasis, read as it prints.
- A parenthesis inside the bracket, which is left aside: `(Smith, 2020 (Table 3))`.
- A bracket inside a note or a square bracket.

Examples: `(Ghost, Phantom, & Wraith, 2021)`, `(J. Smith, 2020)`, `(Smith, J., 2020)`, `(Freud, 1900/1953)`, `(Ghost et al. 2020a, b)`, `(Smith, personal communication, May 3, 2021)`.

#### A body that signs its own work

A body is read when it is named by a word such as `Council`, `Organization`, `Institute`, `Department of` or `Office for`. It needs a single year from 1900 on, or no date yet: `(National Research Council, 2012)`, `(World Bank, 2019)`.

#### In running text

A name in running text is read with the same locators and remarks in its parenthesis, and with a first printing's year or lettered years: `Smith (2021, Table 3)`, `Freud (1900/1953)`, `Smith (2020a, b)`.

#### A name and a page

- Under the `mla` style a name and a page in parentheses is a typed citation too: `(Smith 45)`, `(Smith and Jones 45–46)`, `(Smith et al. 12)`.
- Under every style it is one right after a closing quotation mark, any mark the quotes above close with. `‘`, `«`, `‹` and `›` count only where the mark they answer opened earlier in the paragraph.
- A word such as `Table`, `Chapter`, `Phase` or `Windows` before the number names no one.
- Nor does a word for who or what is quoted: `Interview`, `Participant`, `Teacher`, `Nurse`, `Midwife`, `Consultant`, `Letter`. So `"we were tired" (Interview 7)` passes.

#### LaTeX citation commands

A LaTeX citation command with its brace is a typed citation too, since the export prints it as typed. These are such commands, and their plural forms:

- `\cite{key}`, `\citep`, `\citet`, `\parencite`, `\textcite`
- `\autocite`, `\fullcite`, `\supercite`
- `\citenum`, `\citetitle`, `\nocite`.

To fix it:

- Cite as `[@key]`.
- Or put a command you are writing about in backticks, all on one line.
- In a comment, a tag or a link's address backticks make no code, so take the command out of it.
- In a formula Pandoc cannot convert, the command prints as typed too: take it out of the formula.

### What this reader lets through, and what it blocks

#### Let through

It lets a form pass where it cannot tell it from ordinary prose, so check these yourself.

| Let through | Example |
| --- | --- |
| Two surnames with nothing between them | `(García Márquez, 2003)`, `(García Márquez 45)` |
| A body with no such word | `(Human Rights Watch, 2019)` |
| A body dated before 1900 or with a range of years | |
| A body named like a church council | `(Council of Europe, 2019)` |
| A date-like lead, or a lead the list above lacks | `(after Smith, 2019)`, `(data from Smith, 2019)`, `(in the sense of Smith, 2019)` |
| Words other than those above after the year | `(Smith, 2021, and others since)` |
| A bracket whose every word but the year is in emphasis, read as a title | `(*Ghost*, 2021)` |
| `for example` with no `see` | `(for example, Smith, 2019)` |
| Two names joined by `&` after a small word and further into the bracket, as a firm is named | `(see the review by Smith & Jones, 2019)` |
| Forms in running text | `Smith and colleagues (2021)`, `Jones' (2019)` |
| Two years on end with a slash, as a season is written | `Smith (2019/2020)` |
| Parentheses two deep inside a bracket, or a name and a page beside an inner parenthesis | `(Smith 45 (emphasis added))` |
| A parenthesis typed as a character reference | `&#40;Smith, 2020&#41;` |
| A name in capitals before a page | `(SMITH 45)` |
| MLA with a quoted short title | `("Vision Survey" 12)`, `(Smith, "Title" 45)` |
| MLA with a `p.` or a volume | `(Smith 2: 45)` |
| MLA with a comma before the page | `(Smith, 45)` |
| MLA with a roman page | `(Smith xii)` |
| MLA in square brackets | `[Smith 45]` |
| An author whose name is one of the words above | `(Nurse 45)`, `(Post 45)` |
| A second work joined by `, and` | `(Smith, 2020, and Jones, 2019)` |
| Other words inside the bracket | `(Table 3 in Smith, 2020)`, `(Source: Smith, 2020)`, `(found by Smith, 2020)` |
| A named statistics body | `(Statistics Canada, 2019)` |
| A typed work joined with `and` or a comma to a bare `@key` in a round bracket | `(see @key and Smith, 2019)`; in a square bracket it is read |
| Under a style other than MLA, a name and a page on the line after a block quotation | |

#### Flagged, though it is no citation

The other way round, these are flagged.

| Flagged | Example |
| --- | --- |
| A place or a period typed like a name and a year | `(Berlin, 1989)` |
| A body named in passing | `(University of Leeds, 2018)` |
| A firm named with `&` on its own or after a word such as `formerly` or `est.` | `(Johnson & Johnson, 1982)`, `(formerly Smith & Sons, 1920–1950)` |
| A place after a lead such as `especially`, `compare` or `according to` | `(according to Paris, 2015)` |
| A title in emphasis followed by a locator, which reads like a name in emphasis | `(*Macbeth*, 1606, lines 4–5)` |
| A place and a year after `citing` or `but see` | `(in protest, citing Iraq, 2003)` |
| Under `mla`, or after a closing quotation mark in any style, a numbered thing | `(Paris 8)`, `(John 3)` |
| A place or a body in running text whose parenthesis holds a year and a locator | `In Japan (2011, Figure 2)` |

The commonest ordinary text this reader blocks, in every style, is a label the list of words lacks, or a pseudonym, with a number right after a quotation: `(Maria 34)`.

For each of these, write the bracket as `\(`.

#### Forms that only the Pandoc check blocks

`write` and `submit` read the draft as typed. `verify` with Pandoc also reads what Pandoc prints. So it blocks a few forms that `write`, `submit` and `verify` without Pandoc take:

- a name typed as a link or a styled span inside a parenthesis: `([Smith](address) 45)`, `([Ghost](address), 2021, p. 4)`
- a year alone in emphasis: `Smith's *(2019)*`
- a parenthesis typed as a character reference
- a numeric marker with a character reference or emphasis inside it: `(&#50;)`, `&#40;2&#41;`, `(*2*)`, `&sup2;`, `&#178;`, `^&#51;^`, `<sup><b>4</b></sup>`, `[2, p.&nbsp;4]`, `[1&ndash;3, p. 4]`.

### A year in a citation's own words

In a citation's own prefix or suffix, a single name and year may be taken as a topic and not checked: `[@key, figures for Japan, 2018]`, `on ImageNet 2012`. It stands right after `for`, `on`, `of`, `about`, `during` or a similar word, or an article. So is a second one joined to it by `and`: `on Smith, 2019 and Jones, 2020`.

It is read as a work all the same when any of these marks it:

- A lead such as `see` or `cited in` stands before it in the same clause, or right before the citation: `see [@key, for Japan, 2018]`, `[see @key, for Japan, 2018]`.
- Its own words say so: `et al.`, two names, a year with a letter, `n.d.`.
- It stands after `the` and before a word such as `study` or `paper`: `the Smith 2019 study`.
- The rest of its clause after the year holds a number that belongs to no other name and year, a locator or a part of a work such as `Appendix A`. Two such are `on Sen 1999, especially pp. 87-110` and `on Smith 2019 at 45`. A `;` ends the clause unless a locator or such a part follows it, as in `2019; p. 4`.
- A roman page stands right after it.
- It follows `of` or `on`, and a word such as `critique` or `building` comes first: `building on Smith 2019`.
- It follows `of` or `on`, and a value such as `3`, `II` or `B` comes first, whatever word stands before the value: `p. 3 of`, `appendix B of`, `Theorem II of`. A year is no value.
- It follows `of` or `on`, and a word such as `study`, `model`, `findings`, `view`, `definition` or `lemma` takes it. A place or an event follows such a word as well, as in `a study of Japan, 2018`, so here an escaped comma still clears it.
- It follows `replicated for`.
- It stands after `the` and before a word such as `result`, `finding`, `framework`, `analysis` or `estimate`, as in `the PISA 2018 results`. An escaped comma clears this too: `the PISA\, 2018 results`.

Nor is it a topic where `of`, `for` or `on` belongs to a name.

- After a capitalised word they are part of one: `Bank of England, 2019`, `Department of Health, 2012`.
- Where that word opens a sentence, only `of` is part of a name, unless it is a body's own word such as `Department`, `Office` or `Council`: `Department for Education, 2019`.
- So is `The` or `A` written with a capital.

To clear a row where there is no bracket to escape:

- A single name and year that nothing else marks as a work, `[@key, WHO, 2021]`, is cleared by an escaped comma: `WHO\, 2021`.
- One that is plainly a work is not cleared that way. Cite it as `[@key]`. Where it is no work, put a word between the name and the year: `Japan in 2018`.
- A bracketed name and year inside a citation's own text is read again after `\(`. There it needs `\,` or a word between them as well: `\(Japan\, 2018)`, `see \(Smith in 2020)`.

### Numeric markers

#### Every style

Under every style a bracket of numbers is a marker:

- `[1]`, `[2, 3]`, `[4-6]`
- one with a lead, a locator, an `and` list or a lettered entry, with letters `a` to `c`: `[see 1]`, `[2, p. 4]`, `[3, Fig. 2]`, `[1, 2, and 5]`, `[1a]`.

#### The numeric styles

Under `ama`, `vancouver` and `ieee` these are markers too:

- a superscript number after a word or closing punctuation: `^3^`, `^1,3^`, `^2-5^`, `<sup>4</sup>`, `²`, `¹²`
- a number in parentheses: `(2)`, `(1, 2)`, `(3-5)`, `(2, 3, and 5)`, `(Ref. 3)`.

Under those three styles these stay ordinary text:

| Ordinary text | Example |
| --- | --- |
| A unit or a function with a power | `m^2^`, `cm⁻¹`, `10^6^` |
| A variable of one letter or Greek | `R²`, `χ^2^` |
| An ion, an isotope or an ordinal | `Ca^2+^`, `^14^C`, `1^st^` |
| A number inside a formula, or a footnote mark | `[^1]` |
| An enumeration that counts from `(1)` | `we tested (1) speed and (2) range` |
| A number raised after a dash typed for a minus sign | `10–³`, `m–²`, `mol–¹`, `day–¹` |
| An item that opens its line with its words on the same line | the rules are below |
| An equation's number | `Eq. (3)`; `(3)` at the end of an equation's line, or on the line under a displayed formula |

The items of an enumeration are read by these rules:

- Items with only a few words and no mark between them count only where `(1)` opens a paragraph, a line or a sentence, or follows a colon: `we measured: (1) speed (2) range`.
- After a full stop, `!` or `?` an item must open with a capital, a digit, or a quotation mark or emphasis before one. So `(1) We counted. (2) We left.` is a list, while `Acme Inc. (1) was first.` is a marker.

An item that opens its line counts as ordinary when one of these holds:

- the line follows a blank line, a heading or a list mark
- the number is `(1)`
- the item numbered before it opens an earlier line.

A number that only happens to start a wrapped line of a sentence is a marker, since the export prints the paragraph as one. Under every other style, superscripts and numbers in parentheses are ordinary text.

#### What you will have to escape

In a numeric style, expect to escape these, since they are written like a citation:

| Written like a citation | Example |
| --- | --- |
| A count, a standard deviation or a score in parentheses | `54.2 (12) years`, a table cell `45 (12)`, `the sample (12)`, `a score (1–5)` |
| A numbered stage, table or compound | `stage (3)`, `Table (2)`, `compound (3)`, `Phase 2 (1)` in a section title |
| An equation named by its number alone | `As shown in (3)`; `Eq. (3)` is ordinary text |
| A coordinate or a pair | `the point (1, 2)` |
| An enumeration that opens in the middle of a sentence with no colon and whose items are whole sentences or have only a few words between them | `for two reasons (1) The first is cost. (2) The second is time.`, `we tested (1) speed (2) range` |
| A list in which an item after a full stop opens in lower case, its other items too where semicolons join them | `We did three things. (1) we collected data; (2) we cleaned it.` |
| A table's cell that holds only a number where neither its column nor its row counts | |
| A power written on a whole word | `radius²`, `velocity^2^` |
| A negative power on a word that names no unit pensmith knows | `patient–¹` |
| A power on a Greek letter spelled out, or after a subscript | `sigma^2^`, `x~i~^2^` |

- For parentheses write `\(12)`, with or without Pandoc.
- `\^3^` clears a `^` superscript too, but every export then prints the carets as typed.
- So for a power write a formula, `$r^{2}$`.
- A formula is also the way out for a Unicode superscript `²` and a `<sup>` tag, neither of which has an escape.

#### Not read in a numeric style

Check these yourself.

- A superscript after a digit, `2019^3^`, or after `%` with no stop. End the sentence first: `in 2019.^3^`.
- A superscript run into a letter.
- A superscript of four digits or more, `^1234^`, or with a letter of its own, `^4a^`, or after two typed backslashes.
- A superscript after a word of one letter: `Vitamin A^3^`.
- A single superscript number after a word that is also a unit or a formula: `in^3^`, `bar^3^`, `min^3^`, `max^3^`, `NO^4^`, `CO^4^`, `OH^4^`.
- A superscript after a parenthesis that holds a formula: `(n = 40)^3^`.
- A superscript after a dash that follows a digit or a one-letter word, which is read as a power: `2019—^3^`, `plan a—^3^`.
- Two markers after an abbreviation the reader does not list, before a capitalised word, which reads like a sentence's end: `Acme Inc. (1) Results` beside a `(2)`.
- A marker at the start of a wrapped line, and one after it on that line, which read as a list's items whatever ends the line above. After `vs.` an item may open in lower case.
- A number in parentheses with a lead, a locator or a letter: `(see 2)`, `(cf. 2)`, `(e.g., 2, 3)`, `(2, p. 4)`, `(2a)`, `(reference 2)`, `(REF. 2)`. In square brackets each of these but `reference 2` is a marker.

In a pipe table, a cell that holds only a number in parentheses or a superscript is read as a marker in two cases:

- its column is one of sources, such as `Ref`, `Source` or `Study`
- or nothing says it counts.

It is left alone:

- in the heading row
- in the first column of bare numbers
- among other numbers
- under or beside a heading such as `n`, `%`, `mean` or `year`
- where its column has neither a heading nor another cell, which leaves nothing to tell by.

These are not read at all:

- such a cell in a grid, simple or multiline table
- a number raised by a formula: `$^3$`
- a number in parentheses that has four digits or a mark, or a `no.` or a page with it: `(1000)`, `(3*)`, `(no. 3)`, `(3:4)`.

#### Numbers that are not markers

A bracketed number run into a letter or a digit at once, or into a letter after a hyphen, as in a chemistry name, is not read as a numeric marker: `[2]rotaxane`, `[3,3]-sigmatropic`. It still is one in these places:

- before a word such as `and` or `The`
- before an author's initial or a script written without spaces
- before a capitalised name with a year after it: `[1]Smith 2019`, `[1]Smith and Lee (2019)`
- where it opens a line before what opens a reference entry: `[1]Smith, J.`, `[1]Jane Smith, Title`.

A marker typed against an ordinary lower-case word, `[1]shows`, cannot be told from a chemistry name and is not reported, with or without Pandoc. Nor is a pasted entry set otherwise, such as `[1]Smith; 2019` or `[1]d'Alembert 1750`. So put a space after a numeric marker.

These are not flagged either:

- a lifespan after a name, such as `Darwin (1809–1882)`
- an interval such as `[0, 1]`
- a source's own reference marker inside a quote
- a list item that opens with a name and a full stop but holds no sign of an entry: `- Group A. Participants were followed until 2021.`
- a statistic typed like a volume and its pages: `Doses were 10 (2), 5-15 mg`
- a place with initials: `Washington, D.C. (2019)`.

When a reason names a reference list that is none, write a backslash before the item's opening bracket, `\(`, or before the full stop after its first words, `Group A\.`.

## Example lists and code fences

An example list defines a label: `(@good) The cat sat.`, `@good. …` or `@good) …`. The text then refers to it, as in `as (@good) shows`. Pandoc prints the example's number at the marker and at each reference to it, before the list or after it.

The verifier reads the label as no citation only where the list surely starts, and as a citation anywhere else. Write the list like this:

- Start the marker at the margin. It goes on the first line of the section, after a blank line, under a `#` heading of plain words, or right under another marker of the same style that holds no `<` and no unpaired backtick.
- Put text after the marker, on its line.
- Use a label of letters and digits, with `_` or `-` only between them.
- Keep `|` off the line.
- Put no line of dashes, `=` or `:` right under it, and no definition mark `:` or `~` opening the next text.
- Refer to the label in running text, outside square brackets.

An export made without Pandoc prints the label as typed, `(@good)`, where Pandoc prints the example's number.

### Where the label is read as a citation

`FABRICATED` then says how to write the list so that it is not. That happens in these places:

- **The list itself** is in a list item, a block quote or a footnote.
- **A reference** is in square brackets, in a table, or with a `[` right after it. `[@good]` is always a citation, as in Pandoc.
- **A reference's paragraph** holds a `|` or a line that may be a table's rule.
- **A reference's paragraph** has an unclosed `[` before the reference.
- **A reference's paragraph** has a bracket before it that a key follows right after its `]`. `[see]@good, p. 2]` is one citation to Pandoc.
- **A label typed inside a citation bracket that cites another key**, as `[see (@c1) and @islands]`, makes every use of that label in the section a citation, the marker too.
- **The whole section** has a key in indented code.
- **The whole section** has a key in code or markup below one of the lines listed next.
- **The whole section** has a carriage return that ends no line.

A list counts only above the first of these lines, each of which may open something Pandoc reads on past a blank line:

- raw HTML or a comment that does not end on its line, or a TeX command
- a fence that is indented or never closes
- a fence that has more after it than a language and, in braces, plain classes, an identifier or `key="value"`. One Pandoc surely does not read, such as ```` ```{r} ````, stops nothing where its end is certain: see [Fences Pandoc does not read](#fences-pandoc-does-not-read).
- a fence whose text has a line that starts with `[^`, or with as many backticks or tildes and does not close it
- a footnote's definition with no text on its line
- a line of dashes with text right under it, a table's rule. A rule `---` with blank lines around it is none.
- a line that ends in a backslash before a blank line.

The same rules say where a footnote's definition is surely one.

### Fences Pandoc does not read

Write ```` ```r ```` or ```` ```{.r} ````. A fence such as ```` ```{r} ````, ```` ```python title="x.py" ```` or ```` ```{=latex} ```` opens no code block, and the check of a new draft names it. Where the check is not sure that Pandoc opens no block, it says the fence may not be one. Such are ```` ```{#1} ````, ```` ```{.1} ```` and attributes over two lines.

The lines under such a fence are code only where Pandoc surely reads a code span, and text anywhere else. All of these must hold for them to be code:

- After the backticks stands a second word, a raw format, or braces that open with a word that is no attribute.
- That text has no backslash, and each quotation mark and brace is closed on the line.
- The fence is of backticks, at the margin, on the first line, after a blank line or under a `#` heading of plain words.
- It has no `|` on its line and no line of dashes under it.
- Nothing above it may still be open.
- The first run of as many backticks or more under it is as long and ends a line, at the margin for a raw format.
- That run comes before the next blank line and any line that starts with `[^`.
- No citation key stands in indented code, or in code or markup below something that may still be open.

## Where the verifier reads, and where it does not

The verifier reads all the text Pandoc prints in the export. It reads no citation or quotation where Pandoc prints no prose:

- inline code, and fenced and indented code blocks
- link addresses and titles
- raw HTML and TeX math.

A stray backtick or a TeX ``` ``quote'' ``` hides nothing. A code block whose fence never closes is text, and a fence Pandoc does not read opens [no code block](#fences-pandoc-does-not-read). `@` in an address, as in `<https://medium.com/@lab>`, or in code is not a citation. `$` signs in two list items, in a definition and its term or in two definitions, in two lines of a line block or in a table's cells are not math.

### Typed citations in those places

A citation typed as text is still `RAW_CITATION` in most of those places.

#### DOIs and other identifiers

A DOI or other identifier is read anywhere but code, a link address included, whichever host serves it. With no scheme typed, the host must be a name with a dot.

| Read | Example |
| --- | --- |
| In a link | `[the paper](https://doi.org/10.1000/xyz)` |
| A doi.org address | `https://www.doi.org/10.1000/xyz`, `doi.org/10.1000/xyz` |
| A DOI in a publisher's own address | `https://link.springer.com/article/10.1000/xyz` |
| Other known addresses | `https://arxiv.org/html/2401.00001`, `arxiv.org/abs/2401.00001`, `pubmed.ncbi.nlm.nih.gov/12345678` |
| A doubled slash | `https://link.springer.com//article//10.1000/xyz` |
| The slash after the DOI's registrant typed as `%2F` | `https://link.springer.com/content/pdf/10.1000%2Fxyz` |

An address with a DOI in its first eight path parts is read. So a name that only looks like one, `Node.js/10.1234/x`, is read too: put it in backticks.

Not read in a publisher's address or a query:

- a DOI with the dot of its `10.` or the slash before it percent-encoded: `10%2E1000`, `doi%2F10.1000`
- a whole address in a query: `?url=https%3A%2F%2Fdoi.org%2F10.1000%2Fxyz`.

Both are read after a doi.org host.

#### In math

Pandoc prints some text in math, and these are read there:

- a prefixed identifier: `doi:`, `arXiv:`, `PMID`, a doi.org link or any address with a DOI in it
- an author and year: `$(Smith, 2020)$`.

In a formula a bare number is not a DOI, as in `$x = 10.0001/n$`, with these exceptions:

| A bare number is read | Example |
| --- | --- |
| In the argument of `\text{}`, `\operatorname{}`, `\mathtt{}` or another command Pandoc prints as letters | |
| In math Pandoc cannot convert, which it prints as typed: math with any command, read as TeX reads it, that is not on the list of those its math reader converts | `$\jobname 10.1234/abcd$`, and text commands such as `\textsc`, `\emph` or `\hbox` |
| In math with a siunitx unit outside a unit's argument | `$\metre 10.1234/abcd$`, while `$\SI{3}{\metre}$` is a formula |
| In math with a `\\` anywhere but between the rows of an environment such as `aligned` or `pmatrix` | `$x \\ y 10.1234/abcd$` |

`$x \\ref 10.1234/abcd$` is read as typed too: TeX reads it as a line break and the letters r, e, f. In the rows of `aligned` that is a formula.

The list of commands the math reader converts is described under [Compile and export](export.md#tex-math).

As in Pandoc's math reader, a `%` is a percent sign in the argument of `\text{}`, `\textrm{}`, `\mbox{}` and their kin. Anywhere else it starts a comment. The comment runs to the end of the line in display math and to the end of the formula in inline math. So `$\text{50%} \\ 10.1234/abcd$` has a `\\` outside any rows.

Math is read as typed, too, where a comment hides any text, whatever stands before it and whichever line of a display formula it is on:

- `$\frac{a % }{b} \\ 10.1234/abcd$`, whose brace the comment leaves open
- `$\frac a % \\ 10.1234/abcd$`, whose `\frac` waits for an argument, so Pandoc takes the `%` as that argument and reads the rest
- `$x = 5 % y$`, which is read as typed as well, though Pandoc converts it.

It is also read as typed where a `}`, `\end` or `\right` closes nothing.

Where Pandoc is installed, the verifier also asks its math reader which formulas it cannot convert. So a command on the list that does not convert where it stands is caught too, such as `\big` with no delimiter after it: `$x \big 10.1234/abcd$`. Without Pandoc that is not checked.

### Where math ends

Math ends where Pandoc ends it in the shapes the verifier models:

- where a list splits into items, a definition list into definitions, a line block into lines or a footnote block into notes
- at the end of a definition's term.

Inside one item or definition it runs on across a line that only looks like a nested item, a `|` line, a rule or a fence, as it does in a paragraph.

A block quote is read as Pandoc reads it, as a draft of its own with its `>` marks taken off. So math there ends at the same places, and at a `>` line with nothing after it, which ends a paragraph in the quote.

#### Indented code and lists

After a blank line, these are indented code blocks:

- a line indented four columns past a list item's text
- a line indented eight past a definition's or a footnote's marker.

A block indented less than the text of every item of a list still open is out of the list. Under a definition or a footnote that means less than four columns. So a line four columns in under it is a code block too.

- Only the items still open count.
- A later item's text may stand further in than an earlier one's, as `10.` after `9.` or `-   b` after `- a`. A block indented less than the later item's text is then out of the list.
- A definition under a term in a list item is in the item however far in its marker stands, as in Pandoc. So its eight columns count from the item's text.
- A list marker on the line right under a definition's or a footnote's text, with no blank line between, is in the definition or the footnote however far out it stands, as in Pandoc. It ends only the items above it, so a paragraph four columns in after it is still the footnote's text.
- A list marker or a footnote's label inside a paragraph opens nothing, as in Pandoc. The exceptions are a list marker in a list item's paragraph and a footnote's label in a footnote's.

#### Quotes, headings and rules

- A fenced code block in a block quote, a list item or a footnote in a block quote is a code block as well, so a `$` in any of them opens no math.
- In a block quote, a heading at the quote's own column, a rule and a fenced code block are blocks of their own.
- There a list item with no text after its marker takes its text from the next line. So a term on the line under one ends math at its line break, as in Pandoc.
- A `#` line that stands a column or more in, at the margin, in a block quote or in a definition's or a footnote's text, is no heading.
- A rule with a setext underline under it is that heading's text. So math runs on past them as Pandoc runs it.
- Under an ATX heading, a rule or a code block in a block quote or a list item, a line four columns into its block is an indented code block. So it is under a setext heading at the margin.

#### Shapes that are still read differently

Some rarer shapes are still read differently. Math may open there and run on past text Pandoc prints:

- an indented code block inside a block quote that opens the quote or follows a blank line there, or under a setext heading in a block quote or a list item
- a fenced code block that opens a block in a definition's or a footnote's text after a blank line, outside a block quote
- an indented code block under a list item with no text after its marker
- a line with a line of dashes under it and text under that, which Pandoc reads as a table of one column, in a block quote or a list item too: `a $x` over `---` over `[@k] y$`.

Where Pandoc is installed, the [comparison with Pandoc's reading](#the-full-check-needs-pandoc) catches a citation, a quotation or a citation typed as text of any kind that hides there. Without Pandoc it goes unchecked.

### Spellings only Pandoc catches

A citation typed as text can be spelled in ways the verifier's own reading does not know, though Pandoc prints each as the citation it is:

| Spelling | Example |
| --- | --- |
| A range typed with `--`, which Pandoc prints as a dash | `12(3), 45--67`, `[2--4]`, `(USSR, 1922--1991)` |
| A no-break space typed as `\ ` or `&nbsp;`, or a backslash line break, between an author and the year | `Smith\ (2020)` |
| A bracket typed as a character reference | `&#91;1&#93;` |
| An author and year with emphasis in the name | `Smith *et al.* (2020)` |
| A reference list in a block quote | |
| A list item shaped like a reference entry whose marker is not `-`, `*`, `+` or a number of up to three digits with `.` or `)` | `#.`, `(1)`, `a.`, `(@)` |
| Such an entry in a list nested in another list, in a block quote or in a footnote | |
| A numeric marker or a volume in emphasis | `[*1*]`, `*12*(3), 45-67` |
| An entry that holds a code span | |

Where Pandoc is installed each of these blocks as `RAW_CITATION`, read from the text Pandoc prints. Without Pandoc they pass.

### What is not flagged at all

These are not flagged, with or without Pandoc:

- An author's name that stands whole in emphasis or in a link, with the year out of it: `*Smith* (2020)`, `(*Smith*, 2020)`. It cannot be told from a title and its year, as `*Leviathan* (1651)`.
- A citation typed as text with raw HTML between its parts: `Smith<!-- --> (2020)`, `Smith <em>et al.</em> (2020)`, `[<!-- -->7]`. The verifier reads the markup as something Pandoc prints between them, though a docx or PDF export drops it and prints the parts together.

### Where it may check more than Pandoc prints

The other way round, the text of a code block in a block quote is still read as prose for citations and quotations. So the verifier may check more there than Pandoc prints. Where Pandoc is installed, a quotation in such a block quote can block as `UNPARSEABLE`, since the verifier's quotation holds the code's text and Pandoc's does not. Move the code block out of the quote.

Where it cannot tell how Pandoc reads a code span that runs across a line break, it reads that span as text. So it may check more than Pandoc prints, never less.

### Apostrophes and single quotes

As in Pandoc, a `'` or `‘` opens a quotation before any character but a space, a bracket, an ellipsis, a digit or emphasis included: `‘[e]very …’`, `'...every …'`, `‘40 per cent …’`, `'*every* …'`.

- A decade, `'90s`, and the clipped words `'em`, `'tis`, `rock 'n' roll` are read as apostrophes.
- As in Pandoc, a `'` right after a word is an apostrophe, so it opens no quotation. A word may end in emphasis, an abbreviation or inline math: `*Nature*'s`, `U.S.'s`, `$G$'s`.
- That holds only where the grammar is sure Pandoc reads the emphasis or math as such. It must open and close on one line, outside tables. Emphasis also needs no `|` and no unmatched bracket between the marks.
- It holds only where Pandoc cannot still hold a single quotation open. Pandoc may open one after a decade or a clipped word, up to the first `'` that may close it. It closes `'n'` at once.
- After a quotation that closed inside emphasis or a link's text, the `'` opens a quotation too.
- Elsewhere it opens a quotation, and so it does after display math: `$$x$$'s`. That may give a false `NOT_FOUND`, where reading an apostrophe could skip a quotation Pandoc prints.

## The full check needs Pandoc

Every gap the verifier has had was a place where it read a draft differently from Pandoc, which renders the export. So wherever Pandoc is installed, `verify`, `compile`'s re-check and `done` also read the text with Pandoc itself and compare the two readings.

That run is `pandoc --to json` with the exporter's reader options, in Pandoc's sandbox, which reads no file and fetches nothing.

### Citations and quotations

A citation Pandoc reads that the verifier did not is checked against the registries like any other.

A quotation Pandoc prints, of three or more words, may be held by no quotation the verifier read where Pandoc prints it. It is then `UNPARSEABLE` and blocks, with the quotation and its line, since it was never checked against its source.

That counts the words Pandoc prints between plain quotation marks too. Pandoc reads no quotation in these, though the export shows them quoted: marks typed as character references `&ldquo;…&rdquo;` or `&quot;…&quot;`, guillemets, low-high marks, corner brackets and TeX's quotes.

Pandoc's reading gives no positions, so the quotation is found in the draft by its words. They must run on in order there, beside the words Pandoc prints around it. Only what Pandoc leaves out of a quotation may be passed over, such as a citation, a link's address, code or math. The same words quoted elsewhere, or inside a longer quotation, do not count.

Pandoc pairs the `'` of `'90s` or `'em` with a later `'` and prints both as quotation marks, so type such an apostrophe as `’`.

- A backslash before it is no way out. Pandoc prints `\'` and `\"` as plain marks, which a reader takes for a quotation's. So the words between two of them are read and checked as a quotation.
- A `&lsquo;`, or `&#8216;`, before such a word is read as an opening quotation mark, since the author typed the opening one. So type that apostrophe as `&rsquo;` or `’`.

### Formulas

Pandoc's math reader is asked too which formulas it cannot convert. Pandoc prints those as typed, so a DOI in one is `RAW_CITATION`, in a block quote too. Pandoc's own TeX of each such formula is read as well. So a formula whose span the verifier reads differently from Pandoc still blocks.

### Citations typed as text in Pandoc's text

The text Pandoc prints as prose is read the same way as a draft. That holds for every kind of citation typed as text: a DOI or other identifier, an author and year, a numeric marker, a volume and its pages, a reference list or its entries.

These are still allowed:

- A numeric marker in a quotation Pandoc reads is the source's own. A footnote's text is no part of the quotation its mark stands in.
- So is one the verifier read in a quotation between marks Pandoc reads no quotation in: `« »`, `„ “`, `「 」`, TeX's ``` ``quotes'' ```, marks typed as character references. Each marker quoted so in the draft passes only one that Pandoc prints.
- A locator in a citation is no entry.
- A word such as `References` in a table's cell or caption heads no reference list.
- Text with a bracket the draft escapes is no citation: `\[1]`, `Smith \(2020)`.
- Text Pandoc prints something else in the middle of is none: a formula, code, a citation or a footnote's mark, as in `Smith [@smith2020] (2020)`, or the edge between two cells of a table.
- A name or a title that stands whole in emphasis or in a link, and the year after it, are no author and year: `*Origin of Species* (1859)`.

Everything else is read through emphasis and links as Pandoc prints it: `Smith *et al.* (2020)`, `[*1*]`. The verifier may not have found it there, having read that text differently from Pandoc, as part of a formula or in a spelling it does not know. It then blocks as `RAW_CITATION`, with the line Pandoc prints it on.

A Pandoc that is installed but cannot read the text blocks too.

Without Pandoc the comparison does not run, and `verify` and `done` say so each time they run. A docx or PDF export always has it: `done` makes those only with Pandoc.

## What happens to the verdicts

`verify` records each section's verdicts, and compile and export are bound to them. See [Compile and export](export.md).

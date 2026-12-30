# Adding sources yourself

`pensmith add` puts a source you already have into the paper's library. It takes one of these:

- a DOI
- an arXiv ID
- the address of a web page
- a `.bib` file or a CSL-JSON file
- a PDF.

In Claude Code, ask `/pensmith` to add the source. Claude runs the command, and Claude Code asks you first. `pensmith add` also finds a work the library already holds: see [One library, one key per work](how-it-works.md#one-library-one-key-per-work).

## A DOI or an arXiv ID

- A DOI is looked up as verify looks it up: Crossref, then DataCite, then doi.org. So Zenodo and other DataCite DOIs can be added.
- An arXiv ID may be an old-style one, such as `q-alg/9709040`.

## A web page

A page is added by the one DOI its own citation metadata names: `citation_doi`, `dc.identifier` or JSON-LD. Redirects are followed first. A DOI printed elsewhere on the page is never used.

A page is refused when:

- its metadata names no DOI, or more than one
- its metadata titles it otherwise than that DOI's record does
- it answers with an error.

## A `.bib` or CSL-JSON file

A file is refused when it defines an `@string` macro that the library already defines otherwise. So is a file that defines one macro twice with different values.

## A PDF

A PDF is identified in one of two ways.

The first is by a DOI or arXiv ID printed on it. All of these must hold:

- The title of that work heads the PDF word for word. Where the extraction ran its words together, it is matched letter for letter.
- Its byline is printed next to the title.
- Nothing above it could be another work's title. A running head, a label, a permission notice or prose may be there.

A DOI that no registry holds is asked for again in up to two shorter forms. They are cut where the extraction ran a web address, a date or a word into it.

The second is by a title search. The whole title of the hit must head the PDF in the same way, with an author named above the PDF's reference list.

### What the title search sends

Only a line shaped like a title is sent. A line is chosen by its shape alone.

- A title that wraps over lines is sent as one line.
- The first such line is sent whatever it reads like. So the authors' line printed above a title can be sent.
- A line made only of an institution's name is not sent, such as `Department of Physics, University of Somewhere`.
- An address with words of its own can be sent, such as `Institute of Physics, 12 Main street, Somewhere`.
- A line that holds an e-mail address is never sent.
- A line that starts a sidebar's field, such as `Keywords:`, is never sent.

When no work answers to the first line, a later line is tried:

- It must read like a title and be no byline or affiliation.
- There are three searches at most.
- Nothing after the title's byline, affiliation or keywords is sent.
- A byline that prints more than names is not read as one, such as `Jane Roe on behalf of the ATLAS Collaboration`. It can be sent as a line of its own.
- When the title is not among the first lines of the page, a line of the abstract can be sent in its place.

### What is refused

These PDFs are refused:

- one that cannot be identified as above
- one that two works fit equally
- a notice about a work: an erratum, a correction, a comment or commentary, a discussion, a reply, a book review or a withdrawal
- a supplement, an appendix or a peer review file that reprints a work's title.

A supplement of that kind stands under a heading such as "Online Supplement" or "Online Appendix to". Or it prints a label such as "Supplementary Material" or "Peer Review File". The label stands alone on its line between the title and the abstract, or after the title on its line, with its words run together or not. The reason names the label when it stands on a line of its own between the title and the abstract.

Add a refused PDF by its DOI, `pensmith add <doi>`. A PDF that prints no DOI or arXiv ID is sent to a `.bib` import instead, `pensmith add refs.bib`.

The PDF's text stays in `.paper/sources/`.

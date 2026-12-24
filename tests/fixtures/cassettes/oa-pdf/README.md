# Open-access PDF recordings

`arxiv-2109.00022.pdf` is the arXiv PDF of S. Leuchtner, C. M. Nicolás and
A. Suk, "A Note on Visible Islands", arXiv:2109.00022v3 (14 Feb 2022),
published as Studia Sci. Math. Hungarica 59(2) 160-163,
doi:10.1556/012.2022.01524. It is distributed under the Creative Commons
Attribution 4.0 licence (https://creativecommons.org/licenses/by/4.0/) and is
kept here unmodified, as https://arxiv.org/pdf/2109.00022 served it on
2026-11-25. Pass 3 tests check quotations against its extracted text.

A cassette names a binary body with `responseFile`, a file in the same folder,
because a PDF does not survive being stored as JSON text.

`synthetic-oa-lookups.json` holds made-up OpenAlex, Unpaywall and publisher
answers under the 10.0000 test prefix, for the cases no real record shows
reliably: a work with no open-access PDF, an open-access link that serves
a login page instead of a PDF, and a made-up work
(10.0000/pensmith-oa-other-work, whose Crossref record is
`../crossref/synthetic-pdf-other-work.json`) for which OpenAlex lists another
paper's PDF, the arXiv PDF above, as registries do for real works.

The one answer there that is not under that prefix is OpenAlex's for
`10.1000/alpha`, the made-up work of the export tests (its Crossref record is in
`../crossref/synthetic-export-fixtures.json`). It stands for a work with no
open-access text, so that a quotation cited to it is `PDF_UNAVAILABLE` for that
reason and not for want of a recording.

`arxiv-2205.14719.pdf` is the arXiv PDF of M. Wrochna, "A note on hardness
of promise hypergraph colouring", arXiv:2205.14719v1 (29 May 2022), which has
no DOI. It is distributed under the Creative Commons Attribution 4.0 licence
(https://creativecommons.org/licenses/by/4.0/) and is kept here unmodified,
as https://arxiv.org/pdf/2205.14719 served it on 2026-11-26, with arXiv's
record of it in `../arxiv/pass3-promise-colouring.json`. Pass 3 tests check
quotations of a work known only by its arXiv ID against its extracted text.

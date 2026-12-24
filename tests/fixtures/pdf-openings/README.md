# First pages of real open-access PDFs

Each file holds the opening lines that pensmith's PDF text extraction
(`bin/lib/pdf-text.ts`, pdf.js) gives for a real open-access PDF, as served at
`source` on 2026-11-27, with the work it is (`work`: its title and its
authors' family names). Pass 3 identity tests check that pensmith takes each
one as its own work's text, and match quotations against it.

The lines are kept exactly as extracted, run-together words and stray
affiliation marks included. The only change: a line that prints an email
address (the correspondence line) is left out, as `left_out` says.

| File | Work | Licence |
| --- | --- | --- |
| `acp-19-3515-2019.json` | A. Inness et al., "The CAMS reanalysis of atmospheric composition", Atmos. Chem. Phys. 19, 3515-3556 (2019), doi:10.5194/acp-19-3515-2019 | CC BY 4.0 |
| `se-10-1685-2019.json` | S. Salas-Romero et al., "Subsurface characterization of a quick-clay vulnerable area using near-surface geophysics and hydrological modelling", Solid Earth 10, 1685-1705 (2019), doi:10.5194/se-10-1685-2019 | CC BY 4.0 |
| `fphys-2022-982537.json` | M. Yang, W. Liu and H. Zhang, "A robust multiple heartbeats classification with weight-based loss based on convolutional neural network and bidirectional long short-term memory", Front. Physiol. 13, 982537 (2022), doi:10.3389/fphys.2022.982537 | CC BY 4.0 |
| `pone-0264556.json` | M. Yadav et al., "Multiple sclerosis patients have an altered gut mycobiome and increased fungal to bacterial richness", PLoS ONE 17(4), e0264556 (2022), doi:10.1371/journal.pone.0264556 | CC0 1.0 |
| `s41598-021-84393-5.json` | N. Li et al., "A study on the characteristics of cognitive function in patients with multiple system atrophy in China", Sci. Rep. 11, 4995 (2021), doi:10.1038/s41598-021-84393-5 | CC BY 4.0 |
| `arxiv-1812.00332.json` | H. Cai, L. Zhu and S. Han, "ProxylessNAS: Direct Neural Architecture Search on Target Task and Hardware", ICLR 2019, arXiv:1812.00332 | CC BY 4.0 |

Licences: https://creativecommons.org/licenses/by/4.0/ and
https://creativecommons.org/publicdomain/zero/1.0/.

## Synthetic openings

The files that begin `synthetic-` are not copies of a page. Each is written for
the tests from the shape of a real first page that pensmith used to refuse,
with invented sentences for its summary, and with `"synthetic": true` and
`"licence": "none (synthetic)"` in the file. A real first page carries its
authors' contact details and a publisher's text, so a shape that was seen once
is rewritten here rather than kept: the words, the line breaks and the
characters that run together are the real ones, and so are the authors' names,
employers and editor where the file stands for a real work (the arXiv, ACL,
JMLR and PLOS Medicine ones), as those works print them; the sentences of the
summary and any contact detail are made up or left out. A DOI that
starts `10.0000/` is invented, so that no recording of a registry's answer
stands for a real paper (the registries' answers are in
`tests/fixtures/cassettes/*/synthetic-pdf-identity-*.json`, and arXiv's answer for 1412.6980 is the
recording `tests/fixtures/cassettes/arxiv/scholar-journal-field.json`); the others are the
DOIs of works named in `cites`, and the answer for such a work, written by hand
(those cassettes are not recordings, but for arXiv's answer for 1412.6980), holds its title and its
authors' names, given names included. `add <pdf>` (see
`tests/add-pdf-identity-shapes.test.ts`) and `hydrateFromText` (see
`tests/source-hydrate.test.ts`) read each of them as the work it prints.

| File | Shape |
| --- | --- |
| `synthetic-arxiv-adam.json` | arXiv 1412.6980 (D. P. Kingma and J. Ba, "Adam: A Method for Stochastic Optimization", ICLR 2015): an upper-case title whose words run together ("FORSTOCHASTICOPTIMIZATION"), under the conference's header and the arXiv stamp |
| `synthetic-plos-glued-doi.json` | a PLOS ONE article: the banner "RESEARCHARTICLE", a title and names that run together, and a DOI with the date run into it ("...0262768January21,20221"), then the page's citation line with the DOI clean |
| `synthetic-plos-medicine-banner.json` | a PLOS Medicine essay (J. P. A. Ioannidis, "Why Most Published Research Findings Are False", PLoS Med 2(8), e124, 2005): the banner "Open access, freely available online" above a title whose words run together |
| `synthetic-mdpi-glued-doi.json` | an MDPI article whose first line is the journal's name ("sustainability") and whose DOI has the journal's web address run into it |
| `synthetic-copernicus-citation-line.json` | a Copernicus article whose first line is the journal's citation line ("Atmos. Chem. Phys., 20, 1–13, 2020"), above a title with a chemical formula set on lines of its own |
| `synthetic-acl-footer.json` | an ACL paper (J. Devlin et al., "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding", NAACL-HLT 2019, doi:10.18653/v1/N19-1423): the conference's place and dates and a copyright line above a title that wraps, and no DOI printed |
| `synthetic-jmlr-wrapped.json` | a JMLR paper (N. Srivastava et al., "Dropout: A Simple Way to Prevent Neural Networks from Overfitting", JMLR 15, 1929-1958, 2014): a title that wraps after "from", authors one to a line, and no DOI or arXiv ID printed |

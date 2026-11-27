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

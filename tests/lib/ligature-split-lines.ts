// tests/lib/ligature-split-lines.ts — lines of a real PDF whose font leaves a
// space after the fi and fl ligatures, for the tests of the quote matcher and
// of Pass 3.
//
// They are the text pdf.js extracts from the printable PDF of J. P. A.
// Ioannidis, "Why Most Published Research Findings Are False", PLoS Medicine
// 2(8): e124 (2005), which is open access under the Creative Commons
// Attribution licence (https://creativecommons.org/licenses/by/4.0/). Each
// line ends in one space, as extracted.
//
// Not a test file (the runner collects only *.test.ts).

export const LIGATURE_SPLIT_LINES: readonly string[] = [
  'greater fl exibility in designs, defi nitions, ',
  'outcomes, and analytical modes; when ',
  'Corollary 4: The greater the ',
  'fl exibility in designs, defi nitions, ',
  'outcomes, and analytical modes in ',
  'a scientifi c fi eld, the less likely the ',
  'research fi ndings are to be true. ',
  'Confl icts of interest and prejudice may ',
  'increase bias, u. Confl icts of interest ',
  'Commercially available \u201Cdata mining\u201D ',
  'packages actually are proud of their ',
  'ability to yield statistically signifi cant ',
  'results through data dredging. In the ',
];

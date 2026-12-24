// tests/lib/pdf-labels.ts — what the tests of a supplement's or a peer review file's label under a title share.

/** `text` with its white space left out, as a text extraction runs a line's words together: "Peer Review File" is "PeerReviewFile". */
export const runTogether = (text: string): string => text.replace(/\s+/g, '');

/** What a refusal calls a page that prints such a label, as the source of a regular expression: "<label> under its title is a ... heading". */
export const LABEL_HEADING = "(?:supplement's or an appendix's|peer review file's) heading";

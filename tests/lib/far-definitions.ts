// Reference definitions whose words are no address, each as Pandoc reads it: a
// definition, which it drops from what it prints, making a link of each use of
// the label. Six of the seven stand where a look a fixed number of characters
// back from the words does not find the label (64 characters and a fixed
// pattern did that): after a CRLF, under 70 columns of indentation or `>`
// marks, after 80 spaces, and with spaces inside angle brackets. The plain
// next-line shape, which that look found too, is the control. Shared by
// tests/drafter-web-links.test.ts, which asserts how the draft check names
// them, and tests/verify-pandoc-crosscheck.test.ts, which asks Pandoc.

export const NOTE_WORDS = 'This is a note, not an address.';

/** `[Note]:` and words that are no address, one shape each. */
export const FAR_DEFINITIONS: ReadonlyArray<readonly [form: string, def: string]> = [
  ['a note after a line break of CRLF', `[Note]:\r\n${NOTE_WORDS}`],
  ['a note on the next line', `[Note]:\n${NOTE_WORDS}`],
  ['a note on the next line, under 70 columns of indentation', `[Note]:\n${' '.repeat(70)}${NOTE_WORDS}`],
  ['a note on the next line, under 70 block quote marks', `[Note]:\n${'> '.repeat(70)}${NOTE_WORDS}`],
  ['a note after 80 spaces', `[Note]:${' '.repeat(80)}${NOTE_WORDS}`],
  ['a word in angle brackets, with spaces inside them', '[Note]:<    word>  '],
  ['a note in angle brackets, with a long run of spaces inside them', `[Note]:<${' '.repeat(80)}${NOTE_WORDS}>`],
];

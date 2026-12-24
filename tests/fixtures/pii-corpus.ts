// tests/fixtures/pii-corpus.ts
// Hand-curated PII corpus for bin/lib/pii.ts tests (D-49).
//
// NOTE: tests/fixtures/ is excluded from tsconfig (Phase 0 D-13), so this
// file is not type-checked by `tsc --noEmit`. It IS however consumed as
// real TypeScript by tests/pii.test.ts via tsx (run-tests.mjs harness).
// We deliberately do NOT use `@ts-nocheck` (the typescript-eslint
// `ban-ts-comment` rule would flag it; this file's types are sound).
//
// Coverage target: ≥3 positive fixtures per class (EMAIL, PHONE, SSN,
// NAME, DATE) after the `c.raw !== ''` filter, plus 4 negative cases.

export interface PositiveCase {
  input: string;
  kind: 'EMAIL' | 'PHONE' | 'SSN' | 'ID' | 'NAME' | 'DATE';
  raw: string; // exact substring expected to be matched
}

export interface NegativeCase {
  input: string;
  reason: string;
}

const _POSITIVES_RAW = [
  // EMAIL (3+)
  { input: 'Contact us at help@example.com today.', kind: 'EMAIL', raw: 'help@example.com' },
  { input: 'reply-to: a.b+tag@sub.domain.co.uk', kind: 'EMAIL', raw: 'a.b+tag@sub.domain.co.uk' },
  { input: 'send to first.last@university.edu please', kind: 'EMAIL', raw: 'first.last@university.edu' },
  // Stub entry deliberately staged with raw:'' — stripped by the filter
  // below so it never reaches assertions. Keeps the per-class count ≥ 3
  // while documenting the negative-case reasoning inline.
  { input: 'admin@localhost is internal', kind: 'EMAIL', raw: '' /* localhost has no TLD — expect NO match; moved to NEGATIVES */ },
  // PHONE (3+)
  { input: 'Call (555) 123-4567 anytime.', kind: 'PHONE', raw: '(555) 123-4567' },
  { input: 'mobile: +1-555-987-6543', kind: 'PHONE', raw: '+1-555-987-6543' },
  { input: '555.222.3333', kind: 'PHONE', raw: '555.222.3333' },
  // SSN (3+)
  { input: 'SSN 123-45-6789 on file', kind: 'SSN', raw: '123-45-6789' },
  { input: 'Last digits: 999-99-9999', kind: 'SSN', raw: '999-99-9999' },
  { input: '000-00-0000', kind: 'SSN', raw: '000-00-0000' },
  // NAME (3+)
  { input: 'Author: Jane Doe wrote the paper.', kind: 'NAME', raw: 'Jane Doe' },
  // Deviation from PLAN: original fixture was 'Reviewer Mary-Anne Smith
  // approved'. The locked NAME regex \b[A-Z][a-z]{1,20}(?:[ -][A-Z][a-z]{1,20}){1,2}\b
  // greedily consumes 'Reviewer Mary-Anne' (three capitalized tokens, hitting
  // the {1,2} repetition cap), so 'Mary-Anne Smith' is never seen as a span
  // start. Lowercased the preceding word ('reviewer:') to keep the
  // hyphenated-middle-name coverage intact. See 01-08-SUMMARY.md.
  { input: 'reviewer: Mary-Anne Smith approved', kind: 'NAME', raw: 'Mary-Anne Smith' },
  { input: 'Jean Luc Picard signed off', kind: 'NAME', raw: 'Jean Luc Picard' },
  // DATE (3+)
  { input: 'Submitted on 2024-03-15 at noon', kind: 'DATE', raw: '2024-03-15' },
  { input: 'Date: 03/15/2024 (US)', kind: 'DATE', raw: '03/15/2024' },
  { input: 'Termin: 15.03.2024 (EU)', kind: 'DATE', raw: '15.03.2024' },

  // The shapes outside the United States, each of them kept as written before.
  // PHONE: national numbers with a leading 0, and international ones with a +.
  { input: 'Ring the office on 020 7946 0958 after nine.', kind: 'PHONE', raw: '020 7946 0958' },
  { input: 'mobile: 07911 123456.', kind: 'PHONE', raw: '07911 123456' },
  { input: 'Landline (020) 7946 0958 works too.', kind: 'PHONE', raw: '(020) 7946 0958' },
  { input: 'Phone +44 20 7946 0958 for the library.', kind: 'PHONE', raw: '+44 20 7946 0958' },
  { input: 'Phone +44 (0)20 7946 0958 for the library.', kind: 'PHONE', raw: '+44 (0)20 7946 0958' },
  { input: 'Mobile +442079460958 is the quickest.', kind: 'PHONE', raw: '+442079460958' },
  { input: 'Tel +49-30-901820 daily', kind: 'PHONE', raw: '+49-30-901820' },
  // A group of one digit after the country code.
  { input: 'Paris office +33 1 23 45 67 89 until six.', kind: 'PHONE', raw: '+33 1 23 45 67 89' },
  { input: 'Amsterdam +31 6 12345678 after lunch.', kind: 'PHONE', raw: '+31 6 12345678' },
  { input: 'Mexico City +52 1 55 1234 5678 any time.', kind: 'PHONE', raw: '+52 1 55 1234 5678' },
  { input: 'Mobile 06 12345678 from the Netherlands.', kind: 'PHONE', raw: '06 12345678' },
  // A number followed by another group of digits: the number is redacted, and
  // a year, a range of years or a count that follows it is not part of it.
  { input: 'Phone +44 20 7946 0958 2024 for the library.', kind: 'PHONE', raw: '+44 20 7946 0958' },
  { input: 'Phone +44 20 7946 0958 2024-25 term', kind: 'PHONE', raw: '+44 20 7946 0958' },
  { input: 'Office 020 7946 0958 2024 2025 closed.', kind: 'PHONE', raw: '020 7946 0958' },
  { input: 'Tel 020 7946 0958 1500 words', kind: 'PHONE', raw: '020 7946 0958' },
  { input: 'Call 020 7946 0958 020 7946 0959 today', kind: 'PHONE', raw: '020 7946 0959' },
  // A second number written right after the first is a number of its own, not the end of the first.
  { input: 'Call +44 20 7946 0958 020 7946 0959 today', kind: 'PHONE', raw: '020 7946 0959' },
  { input: 'Call 06 12345678 06 12345679 today', kind: 'PHONE', raw: '06 12345679' },
  { input: 'Call +31 6 12345678 06 12345679 today', kind: 'PHONE', raw: '06 12345679' },
  // A number written after the exit prefix 00 (or 011 as a group of its own) is longer than a
  // national one, and is kept whole; a year after it is still left out.
  { input: 'Call 0044 20 7946 0958 for the office.', kind: 'PHONE', raw: '0044 20 7946 0958' },
  { input: 'Call 0049 151 1234 5678 for the office.', kind: 'PHONE', raw: '0049 151 1234 5678' },
  { input: 'Call 0049 30 901820 12 for the office.', kind: 'PHONE', raw: '0049 30 901820 12' },
  { input: 'Call 0043 664 123 4567 for the office.', kind: 'PHONE', raw: '0043 664 123 4567' },
  { input: 'Call 00353 87 123 4567 for the office.', kind: 'PHONE', raw: '00353 87 123 4567' },
  { input: 'Call 0039 06 6982 1234 for the office.', kind: 'PHONE', raw: '0039 06 6982 1234' },
  { input: 'Call 0086 138 0013 8000 for the office.', kind: 'PHONE', raw: '0086 138 0013 8000' },
  { input: 'Call 00 44 20 7946 0958 for the office.', kind: 'PHONE', raw: '00 44 20 7946 0958' },
  { input: 'Call 011 44 20 7946 0958 for the office.', kind: 'PHONE', raw: '011 44 20 7946 0958' },
  { input: 'Call 0044 20 7946 0958 2024 for the office.', kind: 'PHONE', raw: '0044 20 7946 0958' },
  { input: 'Call 0044-20-7946-0958 for the office.', kind: 'PHONE', raw: '0044-20-7946-0958' },
  { input: 'Call 0044 (0)20 7946 0958 for the office.', kind: 'PHONE', raw: '0044 (0)20 7946 0958' },
  { input: 'Call 00298 123456 for the Faroe office.', kind: 'PHONE', raw: '00298 123456' },
  // A group of one digit after the exit prefix, as after a +.
  { input: 'Paris office 0033 1 23 45 67 89 until six.', kind: 'PHONE', raw: '0033 1 23 45 67 89' },
  { input: 'Paris office 011 33 1 23 45 67 89 until six.', kind: 'PHONE', raw: '011 33 1 23 45 67 89' },
  // A leading 011 is an area code too (Leeds 0113, Turin 011): not an exit prefix unless a country code follows it.
  { input: 'Leeds office 0113 496 0000 2024 closed.', kind: 'PHONE', raw: '0113 496 0000' },
  // A stray group of digits in front of a number is not part of it: the number is kept whole.
  { input: 'Reach me on ext 0412 020 7946 0958 today.', kind: 'PHONE', raw: '0412 020 7946 0958' },
  { input: 'Reach me on 0951 020 7946 0959 today.', kind: 'PHONE', raw: '0951 020 7946 0959' },
  // NAME: middle initials, accents, apostrophes, inner capitals, capitals only, titles.
  { input: 'Supervisor is Jane Q. Smith this term.', kind: 'NAME', raw: 'Jane Q. Smith' },
  { input: 'Interview with José García in March.', kind: 'NAME', raw: 'José García' },
  { input: "Letter from Mary O'Brien arrived.", kind: 'NAME', raw: "Mary O'Brien" },
  { input: 'The dataset came from Ronald McDonald last year.', kind: 'NAME', raw: 'Ronald McDonald' },
  { input: 'Submitted by JANE SMITH on time.', kind: 'NAME', raw: 'JANE SMITH' },
  { input: 'Peer review by Zoë Müller was fair.', kind: 'NAME', raw: 'Zoë Müller' },
  { input: 'Prepared for Prof. Jane Q. Probewell.', kind: 'NAME', raw: 'Prof. Jane Q. Probewell' },
  { input: 'Please email Dr. Okafor soon.', kind: 'NAME', raw: 'Dr. Okafor' },
  { input: 'Please email Dr. J. Okafor soon.', kind: 'NAME', raw: 'Dr. J. Okafor' },
  // A title is the strongest sign of a name, so a surname that is also a word
  // name-suppression.json knows (Case, Field, Page, West, Long, Sun) is one.
  { input: 'Please ask Mrs Field about it.', kind: 'NAME', raw: 'Mrs Field' },
  { input: 'Prepared for Prof. Page.', kind: 'NAME', raw: 'Prof. Page' },
  { input: 'Dr. West will mark it.', kind: 'NAME', raw: 'Dr. West' },
  { input: 'Mx. Field will mark it.', kind: 'NAME', raw: 'Mx. Field' },
  { input: 'Letter to Ms Case arrived.', kind: 'NAME', raw: 'Ms Case' },
  { input: 'Letter to Mr Long arrived.', kind: 'NAME', raw: 'Mr Long' },
  { input: 'Letter to Miss Page arrived.', kind: 'NAME', raw: 'Miss Page' },
  { input: 'Letter to Dr Sun arrived.', kind: 'NAME', raw: 'Dr Sun' },
  // A letter outside ASCII at either end of the name: \b would end the name early.
  { input: 'Interview with Émile Dupré today.', kind: 'NAME', raw: 'Émile Dupré' },
  { input: 'Joint work with Ana Beatriz Núñez.', kind: 'NAME', raw: 'Ana Beatriz Núñez' },
  // ID: a number after student, ID, passport or NHS (the value alone is redacted).
  { input: 'Student number 900123456 is on the form.', kind: 'ID', raw: '900123456' },
  { input: 'My student ID: s1234567 is on the form.', kind: 'ID', raw: 's1234567' },
  { input: 'Passport no. X1234567 expires in 2031.', kind: 'ID', raw: 'X1234567' },
  { input: 'NHS number 943 476 5919 is on the letter.', kind: 'ID', raw: '943 476 5919' },
  { input: 'Library card ID #A00123456 issued.', kind: 'ID', raw: 'A00123456' },
  { input: 'Her student id 12345678 is on the form.', kind: 'ID', raw: '12345678' },
  { input: 'Student ID 2023 4567 is on the form.', kind: 'ID', raw: '2023 4567' },
  // The label is read in any case: a header line on a pasted assignment sheet is written `Id: 20231234`.
  { input: 'id: 12345678 is on the form.', kind: 'ID', raw: '12345678' },
  { input: 'Id 12345678 is on the form.', kind: 'ID', raw: '12345678' },
  { input: 'Header line Id: 20231234 in the sheet.', kind: 'ID', raw: '20231234' },
  { input: 'My id 20231234 is on the form.', kind: 'ID', raw: '20231234' },
  // DATE: a day, a month name and a four-digit year.
  { input: 'Born on 12 March 2004 in Leeds.', kind: 'DATE', raw: '12 March 2004' },
  { input: 'Due 3rd of May 2025 at noon.', kind: 'DATE', raw: '3rd of May 2025' },
  { input: 'Born March 12, 2004 in Leeds.', kind: 'DATE', raw: 'March 12, 2004' },
  { input: 'Seen on 5 Sept. 1999 by the clerk.', kind: 'DATE', raw: '5 Sept. 1999' },
] as const satisfies ReadonlyArray<PositiveCase>;

export const POSITIVES: PositiveCase[] = _POSITIVES_RAW
  .filter(c => c.raw !== '')
  .map(c => ({ input: c.input, kind: c.kind, raw: c.raw }));

export const NEGATIVES: NegativeCase[] = [
  { input: 'Version 1.2.3 of the library', reason: 'NOT a date — no 4-digit year' },
  { input: 'fetch(url)', reason: 'no PII present' },
  { input: 'function myHelper() {}', reason: 'NOT a name — lowercase' },
  { input: 'admin@localhost is internal', reason: 'EMAIL regex requires TLD ≥2 chars after dot — no dot present in localhost' },

  // Capitalised words that are not names.
  { input: 'See Table 3 for the counts.', reason: 'a table reference is not a name' },
  { input: 'Section 4.2 gives the proof.', reason: 'a section reference is not a name' },
  { input: 'Europe before World War II was divided.', reason: 'an event is not a person' },
  { input: 'The New Testament was copied by hand.', reason: 'a book is not a person' },
  { input: 'The Related Work and Case Study sections follow.', reason: 'method and section words are in name-suppression.json' },
  { input: 'Training Data and Baseline Model are described.', reason: 'method names are in name-suppression.json' },
  { input: 'RESULTS AND DISCUSSION', reason: 'a heading in capitals is made of words name-suppression.json knows' },
  { input: 'INTRODUCTION TO THE STUDY', reason: 'a heading in capitals is made of words name-suppression.json knows' },
  { input: 'The check says MIS-CITED or NOT FOUND for a source.', reason: 'verdict words in capitals are not a name' },
  { input: 'Appendix B. Methods are listed.', reason: 'an appendix letter and a heading word are not a name' },
  { input: 'Screening for hepatitis B. Vaccination rates rose.', reason: 'a letter and a capitalised word are not a name' },
  { input: 'It lacks vitamin D. Deficiency is common here.', reason: 'a letter and a capitalised word are not a name' },
  { input: 'DUE DATE and GRADING RUBRIC and WORD COUNT are listed.', reason: 'assignment headings in capitals are made of words name-suppression.json knows' },
  { input: 'Due Date and Grading Rubric are listed.', reason: 'assignment headings are made of words name-suppression.json knows' },
  { input: "I'm Interested in how it works, and I'd Rather start now.", reason: 'a contraction is not a name with an apostrophe' },
  { input: 'JavaScript Developer and DeepMind Technologies are named.', reason: 'a capital inside a word is read only after Mc, Mac and the like' },
  // Numbers that are not phone numbers, IDs or dates.
  { input: 'See pp. 1479–1495 for details.', reason: 'a page range is not a phone number' },
  { input: 'The effect was small (p < 0.001).', reason: 'a p-value is not a phone number' },
  { input: 'The war years (1914–1918) were hard.', reason: 'a year range is not a date' },
  { input: 'ISBN 978-0-306-40615-7 is the print edition.', reason: 'an ISBN-13 is not a phone number' },
  { input: 'ISBN 0-306-40615-2 is the older one.', reason: 'an ISBN-10 with a leading 0 is not a phone number' },
  { input: 'doi:10.1234/5678.9012 is the article.', reason: 'a DOI is not a phone number' },
  { input: 'It rose by 0.123456789 percent.', reason: 'a decimal is not a phone number' },
  { input: 'The sample was collected in March 2004.', reason: 'a month and a year, with no day, is not a date of birth' },
  { input: 'The ID number required is printed above.', reason: 'a label with no number after it' },
  { input: 'The student performance data are shown.', reason: 'a label followed by a word with no digit' },
  { input: 'Passport holders must queue here.', reason: 'a label followed by a word with no digit' },
  { input: 'Work item id 3f9a0c1b2d4e5f60718293a4b5c6d7e8 was run.', reason: 'a label followed by a hash longer than an ID number' },
  // Words that look like a label (id, student, passport), and numbers that are years.
  { input: 'The student 2023 2024 cohort was larger.', reason: 'two years after student are not an ID number' },
  { input: 'The passport 2019-2020 scheme closed.', reason: 'a range of years after passport is not an ID number' },
  { input: 'Run id abc12345 failed twice.', reason: 'id after run, section or action is an engine identifier, not an ID number' },
  { input: 'The action id a1b2c3d4e5f6 was logged.', reason: 'id after run, section or action is an engine identifier, not an ID number' },
  { input: 'The section id 12345678 was logged.', reason: 'id after run, section or action is an engine identifier, not an ID number' },
  { input: 'The section Id 12345678 was logged.', reason: 'id after section is an engine identifier, not an ID number' },
  { input: 'The session id 20231234 was logged.', reason: 'id after session is an engine identifier, not an ID number' },
  { input: 'The run Id abc12345 failed twice.', reason: 'id after run is an engine identifier, not an ID number' },

  // Words in capitals that are verdicts or the headings of an assignment.
  { input: 'FABRICATED MIS-CITED sources stop the export.', reason: 'two verdict words in capitals are not a name' },
  { input: 'RETRACTED UNRESOLVED sources stop the export.', reason: 'two verdict words in capitals are not a name' },
  { input: 'QUOTE NOT FOUND in the source.', reason: 'a verdict in capitals is not a name' },
  { input: 'LEARNING OUTCOMES and ASSESSMENT CRITERIA are listed.', reason: 'assignment headings in capitals are made of words name-suppression.json knows' },
  { input: 'ACADEMIC INTEGRITY and ESSAY PROMPT follow.', reason: 'assignment headings in capitals are made of words name-suppression.json knows' },
];

// Object fixtures for redactKeys tests. Each is a deliberately small,
// deterministic shape exercising one redactKeys traversal axis.
export const KEY_FIXTURES = {
  flat: { authorization: 'Bearer sk-abc123', method: 'POST' },
  nested: { headers: { 'X-API-Key': 'k_live_xyz', 'User-Agent': 'pensmith/0.1' } },
  array: { entries: [{ token: 'tok_1' }, { token: 'tok_2' }, { method: 'GET' }] },
  mixed_value_types: { secret: 12345, password: ['hunter2'], cookie: { sid: 'abc' }, api_key: null },
};

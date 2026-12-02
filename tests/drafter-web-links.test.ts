// tests/drafter-web-links.test.ts — a web link never stands in for a checked source.
//
// The drafter prompt says never to write a citation as text, "no URL", but
// nothing enforced it: draftProblems looked only for DOIs, arXiv and PubMed
// links and author-year forms. A draft that backed a claim with
// `[Vision Survey 2023](https://example.com/vision-survey-2023)` or a bare
// `https://example.org/report.pdf` was saved, verified (the link is not a
// citation, so nothing checked it) and exported as a live hyperlink.
//
// Now any web link in the drafter's answer is a problem: the draft is sent
// back once and then refused, like any other citation written as text.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftProblems } from '../bin/lib/drafter-input.js';

const KEYS = ['he2016'];
const CITED = 'Residual connections ease the training of very deep networks [@he2016].';

function problemsOf(extra: string): string {
  return draftProblems({ draft: `${CITED} ${extra}\n`, gaps: [] }, KEYS).join('\n');
}

for (const [form, text, url] of [
  ['an inline Markdown link', 'A survey found 87% of vision teams use them ([Vision Survey 2023](https://example.com/vision-survey-2023)).', 'https://example.com/vision-survey-2023'],
  ['a bare https URL', 'See also https://example.org/report.pdf for the figures.', 'https://example.org/report.pdf'],
  ['a bare http URL', 'The data are at http://data.example.net/set.', 'http://data.example.net/set'],
  ['an autolink', 'The data are at <https://example.org/data>.', 'https://example.org/data'],
  ['a www address', 'Details are at www.example.org/details.', 'www.example.org/details'],
  ['a domain with a path', 'The report (example.org/report.pdf) says so.', 'example.org/report.pdf'],
  ['a reference-style link', 'A survey says so [Vision Survey][vs].\n\n[vs]: https://example.com/vision-survey', 'https://example.com/vision-survey'],
  ['a link whose text is a citation key', 'It holds ([he2016](https://example.com/he)).', 'https://example.com/he'],
] as const) {
  test(`${form} in a draft is a problem that names the link`, () => {
    const problems = problemsOf(text);
    assert.match(problems, /link|URL|web/i, problems);
    assert.ok(problems.includes(url), `the problem names ${url}:\n${problems}`);
    assert.match(problems, /\[@citekey\]|gaps/, 'it says what to do instead');
  });
}

test('a draft with no web link has no link problem', () => {
  assert.deepEqual(draftProblems({ draft: `${CITED} Accuracy rose by 3.5 points on ImageNet, i.e. 4.1/5 overall.\n`, gaps: [] }, KEYS), []);
});

test('an address in code is code, not a source', () => {
  assert.deepEqual(draftProblems({ draft: `${CITED} Fetch it with \`curl https://example.org/x\`.\n`, gaps: [] }, KEYS), []);
});

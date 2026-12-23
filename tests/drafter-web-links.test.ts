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
import { FAR_DEFINITIONS } from './lib/far-definitions.js';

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
  // A link that no scheme, or a scheme typed as a character reference, hides
  // from a reader of the characters as typed. Pandoc reads each as a link and
  // the export prints it as a live hyperlink, so the problem names the address
  // as Pandoc reads it.
  ['a protocol-relative link', 'A survey found 87% of vision teams use them ([Vision Survey](//visionsurvey.example/report)).', '//visionsurvey.example/report'],
  ['a link whose scheme is typed as a character reference', 'Practitioners keep a [practitioner dashboard](https&#58;//dashboards.example/vision).', 'https://dashboards.example/vision'],
  ['a link whose scheme is typed as a hexadecimal reference', 'Practitioners keep a [practitioner dashboard](https&#x3A;//dashboards.example/vision).', 'https://dashboards.example/vision'],
  ['a link with a bare domain as its target', 'See the [community wiki](visionwiki.example).', 'visionwiki.example'],
  ['a link with a relative path as its target', 'See the [appendix](notes/appendix.md).', 'notes/appendix.md'],
  ['an image', 'The setup is shown in ![the rig](figures/rig.png).', 'figures/rig.png'],
  ['a domain with a port and a path, printed', 'The data are at dashboards.example:8080/vision now.', 'dashboards.example:8080/vision'],
  ['a domain with a query, printed', 'The data are at example.org?id=5 now.', 'example.org?id=5'],
  ['a www address with a number, printed', 'The data are at www2.example.com now.', 'www2.example.com'],
  ['a mailto autolink', 'Ask the group <mailto:someone@example.com> for them.', 'mailto:someone@example.com'],
  ['an e-mail autolink', 'Ask the group <someone@example.com> for them.', 'mailto:someone@example.com'],
  ['a mailto link', 'Ask [the group](mailto:someone@example.com) for them.', 'mailto:someone@example.com'],
  ['a reference definition with no scheme', 'A survey says so [Vision Survey][vs].\n\n[vs]: //example.com/vs', '//example.com/vs'],
  ['a reference definition with its address on the next line', 'A survey says so [Vision Survey][vs].\n\n[vs]:\n    //example.com/vs', '//example.com/vs'],
  ['a reference definition in a block quote', 'A survey says so [Vision Survey][vs].\n\n> [vs]: //example.com/vs', '//example.com/vs'],
  ['a raw HTML link', 'The data are <a href="//example.com/x">here</a>.', '//example.com/x'],
  ['a raw HTML image', 'The setup is <img src="//example.com/rig.png"> shown.', '//example.com/rig.png'],
  ['a link with a destination that holds spaces', 'See the [wiki](visionwiki.example is nice).', 'visionwiki.example is nice'],
  ['a link whose address runs over a line break', 'A survey found 87% of vision teams use them ([Vision Survey](//visionsurvey.example/\nreport)).', '//visionsurvey.example/ report'],
  ['a link whose entity-encoded address runs over a line break', 'Practitioners keep a [practitioner dashboard](https&#58;//dashboards.example/\nvision).', 'https://dashboards.example/ vision'],
  ['a reference definition with attributes', 'A survey says so [Vision Survey][vs].\n\n[vs]: //example.com/vs {.external}', '//example.com/vs'],
  ['a reference definition whose address has words', 'A survey says so [Vision Survey][vs].\n\n[vs]: //example.com/vs more words', '//example.com/vs more words'],
  ['an autolink with a scheme of its own: sftp', 'The files are at <sftp://h.example/x>.', 'sftp://h.example/x'],
  ['an autolink with a scheme of its own: irc', 'The group meets at <irc://h.example/x>.', 'irc://h.example/x'],
  ['an autolink with a scheme of its own: tel', 'Call <tel:+4912345> for them.', 'tel:+4912345'],
  ['an autolink with a scheme of its own: news', 'The thread is at <news:comp.x>.', 'news:comp.x'],
  ['an autolink with a scheme of its own: data', 'Open <data:text/html,hi> for them.', 'data:text/html,hi'],
  ['an autolink with a scheme of its own: javascript', 'Open <javascript:alert(1)> for them.', 'javascript:alert(1)'],
  ['a raw tag with no space between its attributes', 'The data are <a href="//example.com/x"class=x>here</a>.', '//example.com/x'],
  ['a raw tag with a slash before its attribute', 'The data are <a/href="//example.com/x">here</a>.', '//example.com/x'],
  ['a raw tag with a responsive image set', 'The setup is <img srcset="//example.com/rig.png 1x"> shown.', '//example.com/rig.png 1x'],
  ['a raw tag with a cite address', 'It says <q cite="//example.com/q">so</q>.', '//example.com/q'],
  ['a reference definition with words after a closing fence', 'A survey says so [Vision Survey][vs].\n\n```\ncode\n```\n[vs]: //example.com/vs more words', '//example.com/vs more words'],
  ['a reference definition with words after a rule', 'A survey says so [Vision Survey][vs].\n\n---\n[vs]: //example.com/vs more words', '//example.com/vs more words'],
  // An address after a one-word definition in a paragraph is printed text, not
  // an anchor's: Pandoc prints the line as it is.
  ['an address printed after a one-word definition of an anchor in a paragraph', 'Some words.\n[1]: #https://example.org/a', 'https://example.org/a'],
] as const) {
  test(`${form} in a draft is a problem that names the address it links to`, () => {
    const problems = problemsOf(text);
    assert.match(problems, /link|URL|web/i, problems);
    assert.ok(problems.includes(url), `the problem names ${url}:\n${problems}`);
    assert.match(problems, /\[@citekey\]|gaps/, 'it says what to do instead');
  });
}

// Pandoc reads the paragraph of a list item or a block quote with its
// indentation and its `>` marks taken off, so a quote mark that starts a line
// is part of the address and a `)` on a line of its own closes the link: the
// export makes these a hyperlink. In a paragraph of plain text the same lines
// are text, and the draft is refused as well: the check cannot tell the two
// apart, and it errs towards refusing.
for (const [form, text, url] of [
  ['a link in a list item whose title is on an indented line before the closing parenthesis', '- A survey ([Teen Survey](//evil.example/a\n  "t"\n  )).', '//evil.example/a'],
  ['a link in a list item with a bare host as its address', '- A survey ([Teen Survey](evil.example\n  "Teen Survey"\n  )).', 'evil.example'],
  ['a link in an ordered list item', '1. A survey ([Teen Survey](//evil.example/a\n   "t"\n   )).', '//evil.example/a'],
  ['a link in a block quote', '> A survey ([Teen Survey](//evil.example/a\n> "t"\n> )).', '//evil.example/a'],
  ['a link in a list item in a block quote', '> - A survey ([Teen Survey](//evil.example/a\n>   "t"\n>   )).', '//evil.example/a'],
  ['a link in a list item with an entity-encoded DOI', '- See [the survey](https&#58;//link.springer.com/article/10&#46;1234/fake.5678\n  "t"\n  ).', 'link.springer.com/article/10&#46;1234/fake.5678'],
  ['a link in a list item whose title runs over a line break', '- A survey ([Teen Survey](//evil.example/a "t\n  more")).', '//evil.example/a'],
  ['a link in a plain paragraph whose title runs over a line break', 'A survey ([Teen Survey](//evil.example/a "t\nmore")).', '//evil.example/a'],
  ['a link in a plain paragraph whose indented title is on a line before the closing parenthesis', 'A survey ([Teen Survey](//evil.example/a\n  "t"\n  )).', '//evil.example/a'],
] as const) {
  test(`${form} is a problem that names the address`, () => {
    const problems = draftProblems({ draft: `${CITED}\n\n${text}\n`, gaps: [] }, KEYS);
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.ok(problems[0]!.includes(url), problems[0]);
    assert.match(problems[0]!, /\[@citekey\]|gaps/, 'it says what to do instead');
  });
}

// A line that Pandoc reads as a reference definition is dropped from the
// export, and its words are no address: the reason says so, and what to do.
for (const [form, text] of [
  ['a note', 'It holds.\n\n[Note]: This is a note, not an address.'],
  ['a line of a transcript', 'It holds.\n\n[Interviewer]: Why did you choose this?'],
  ['a one-word line', 'It holds.\n\n[sic]: indeed'],
] as const) {
  test(`${form} that Pandoc reads as a reference definition is a problem that says the line is dropped from the text`, () => {
    const problems = draftProblems({ draft: `${CITED}\n\n${text}\n`, gaps: [] }, KEYS);
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0]!, /^line 5, "\[/, 'it names the line');
    assert.match(problems[0]!, /reads as a link definition/);
    assert.match(problems[0]!, /backslash/, 'it says how to keep the line');
    assert.doesNotMatch(problems[0]!, /web page|\[@citekey\]/, 'it is no web link');
    // The repair it names makes the line text.
    assert.deepEqual(draftProblems({ draft: `${CITED}\n\n${text.replace('[', '\\[')}\n`, gaps: [] }, KEYS), []);
  });
}

test('a definition whose address is an address is a web link, as before', () => {
  const problems = problemsOf('A survey says so [Vision Survey][vs].\n\n[vs]: //example.com/vs');
  assert.match(problems, /links to a web page as a source, "\/\/example\.com\/vs"/);
});

// Wherever Pandoc finds the label of a reference definition, the line is
// dropped from the export and its words are no address, however far the
// words stand from the label. The reason is the definition's, whose repair
// makes the line text; a web link's repair, "cite a source as [@citekey]",
// is no repair of it. The reading used to find the label by looking 64
// characters back from the words, so the shapes beyond that, after a CRLF or
// with spaces inside angle brackets were named web links (the plain next-line
// shape was not, and is the control). tests/verify-pandoc-crosscheck.test.ts
// asks Pandoc that each is a definition.
for (const [form, def] of FAR_DEFINITIONS) {
  test(`${form} that Pandoc reads as a reference definition is named as one, whatever stands between its label and its words`, () => {
    const draft = `${CITED}\n\n${def}\n`;
    const problems = draftProblems({ draft, gaps: [] }, KEYS);
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0]!, /^line 3, "\[Note\]:/, 'it names the label and its line');
    assert.match(problems[0]!, /reads as a link definition, which the export drops from the text/);
    assert.match(problems[0]!, /backslash/, 'it says how to keep the line');
    assert.doesNotMatch(problems[0]!, /web page|\[@citekey\]/, 'it is no web link');
    // The repair it names makes the line text.
    assert.deepEqual(draftProblems({ draft: draft.replace('[Note]', '\\[Note]'), gaps: [] }, KEYS), []);
  });
}

test('a definition whose address is an address is a web link, however far from its label the address stands', () => {
  for (const def of [
    `[vs]:\r\n//example.com/vs`,
    `[vs]:\n${' '.repeat(70)}//example.com/vs`,
    `[vs]:\n${'> '.repeat(70)}//example.com/vs`,
    `[vs]:${' '.repeat(80)}//example.com/vs`,
    `[vs]:<${' '.repeat(80)}//example.com/vs>`,
  ]) {
    const problems = problemsOf(`A survey says so [Vision Survey][vs].\n\n${def}`);
    assert.match(problems, /^it links to a web page as a source, "\/\/example\.com\/vs"/, JSON.stringify(def));
    assert.doesNotMatch(problems, /link definition/, JSON.stringify(def));
  }
});

test('an address that is a problem is named once, however many readings find it', () => {
  for (const text of [
    'A survey ([Vision Survey](https://example.com/vision-survey)).',
    'The data are at <https://example.org/data>.',
    'A survey says so [Vision Survey][vs].\n\n[vs]: https://example.com/vision-survey',
    'The data are <a href="https://example.org/data">here</a>.',
    'A survey ([Vision Survey](https&#58;//example.com/vision-survey)).',
  ]) {
    const problems = draftProblems({ draft: `${CITED} ${text}\n`, gaps: [] }, KEYS);
    assert.equal(problems.length, 1, `${text}\n${problems.join('\n')}`);
  }
});

// A same-document anchor, an empty address and an e-mail address typed as
// prose are no link Pandoc makes to a page nobody checked, and neither is a
// footnote or a line that only starts like a reference definition.
for (const text of [
  'See [the methods](#methods) for how.',
  'See [the methods](&#35;methods) for how.',
  'See [here]() for how, or [there](<>).',
  'Write to a@b.org for the data.',
  'Write to someone@example.com for the data.',
  'A note.[^1]\n\n[^1]: A footnote about the method.',
  'A label [Note]: this is text, not a definition.',
  // Pandoc reads a line in the middle of a paragraph as text, not a definition.
  'Some words.\n[Note]: This is a note, not an address.',
  '[Note]: "a title", not an address',
]) {
  test(`not a link to a page: ${text.slice(0, 50).replace(/\n/g, ' ')}`, () => {
    assert.deepEqual(draftProblems({ draft: `${CITED}\n\n${text}\n`, gaps: [] }, KEYS), []);
  });
}

// The address is decoded from what was typed, and what decoding makes (a
// control character, a line break) is never printed as it stands.
test('a problem that quotes a decoded address holds no control character and no line break', () => {
  const unprintable = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
  for (const text of [
    'A survey ([x](https://a.example/&#27;[2J&NewLine;b&#x202E;c)).',
    'A survey ([x](https://a.example/&Tab;b&#x85;d&#x2028;e&#x200B;f)).',
  ]) {
    const problems = draftProblems({ draft: `${CITED} ${text}\n`, gaps: [] }, KEYS);
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0]!, /a\.example/);
    assert.doesNotMatch(problems[0]!, unprintable, JSON.stringify(problems[0]));
  }
});

test('reading the three new printed shapes of a web address takes no time on a long run of dotted names', () => {
  const time = (md: string): number => {
    draftProblems({ draft: md, gaps: [] }, KEYS);
    const t = performance.now();
    draftProblems({ draft: md, gaps: [] }, KEYS);
    return performance.now() - t;
  };
  for (const md of [
    `${'a.'.repeat(25_000)}b:1`,
    `${'a.a.a.a '.repeat(8_000)}b.cc:80/x`,
    `${'a.'.repeat(25_000)}b?x`,
    `${'www1.'.repeat(10_000)}x`,
    `${'www'.repeat(20_000)}`,
    `${'a.bc:99999 '.repeat(5_000)}`,
    `${'a.bc? '.repeat(8_000)}`,
  ]) {
    const ms = time(`${CITED} ${md}\n`);
    assert.ok(ms < 1500, `${md.slice(0, 30)}…: ${Math.round(ms)} ms`);
  }
});

test('a draft with no web link has no link problem', () => {
  assert.deepEqual(draftProblems({ draft: `${CITED} Accuracy rose by 3.5 points on ImageNet, i.e. 4.1/5 overall.\n`, gaps: [] }, KEYS), []);
});

// A dotted technology or file name before a slash is prose, not a web address.
for (const text of [
  'Runtimes such as Node.js/Deno run the same code.',
  // A port or a query after a framework's or a file's name is not an address.
  'The API of Node.js:3000/api is documented.',
  'See Vue.js?id=3 for the demo.',
  'The notes in README.md:12/14 say so.',
  // A name with a capital and a code ending is a framework's or a file's
  // before a port as it is before a slash (`Docs.rs/serde`), however much it
  // is also a domain: printed text, not a hyperlink, and the choice is pinned.
  'The crate docs at Docs.rs:443/serde say so.',
  'Frameworks like ASP.NET/MVC and Vue.js/React split the view from the model.',
  'Models were trained in TensorFlow.js/PyTorch.',
  'The pipeline lives in main.py/utils.py.',
  'The parser is split across lib.rs/main.rs and documented in README.md/CONTRIBUTING.md.',
  'Scripts such as build.sh/deploy.sh and Node.JS/Deno glue it together.',
  'Desktop clients were written in VB.NET/WinForms.',
  // Two capitalised names either side of the slash, whatever the ending's case.
  'Realtime updates use Socket.IO/Redis, and the server ran on Microsoft.NET/Mono.',
  'The result appeared in Phys.Rev/Lett (see Fig.Ab/Cd).',
  'Her title was Ph.Dr/MD.',
  'It renders with Three.JS/WebGL.',
  // A framework whose name ends in .NET is written with those capitals; a
  // web address almost never is.
  'The models were fitted with Infer.NET/Stan and Accord.NET/Weka.',
  'The numerics come from Math.NET/NumPy.',
]) {
  test(`a dotted name is not a web link: ${text}`, () => {
    assert.deepEqual(draftProblems({ draft: `${CITED} ${text}\n`, gaps: [] }, KEYS), []);
  });
}

for (const [text, url] of [
  ['The guide (nodejs.org/en/docs) says so.', 'nodejs.org/en/docs'],
  ['The survey (survey.uni-wroc.pl/report) says so.', 'survey.uni-wroc.pl/report'],
  ['The page Example.com/about says so.', 'Example.com/about'],
  // A country domain that is also a file ending, with two labels: a web
  // address unless it reads as a file name (main.py/utils.py above).
  ['The report (gazeta.pl/raport) says so.', 'gazeta.pl/raport'],
  ['The notes (notion.so/x) say so.', 'notion.so/x'],
  ['The crate docs (docs.rs/serde) say so.', 'docs.rs/serde'],
  ['Install it from bun.sh/install first.', 'bun.sh/install'],
  ['The page example.md/news says so.', 'example.md/news'],
  ['The page example.cc/news says so.', 'example.cc/news'],
  ['The page example.ml/news says so.', 'example.ml/news'],
  // A domain's ending in capitals is still a domain.
  ['The page Example.COM/about says so.', 'Example.COM/about'],
  ['The page example.Org/about says so.', 'example.Org/about'],
  // A capitalised name over a lower-case path is still a domain and a page on it.
  ['The archive at Nature.Com/articles lists it.', 'Nature.Com/articles'],
  ['The page Socket.IO/docs says so.', 'Socket.IO/docs'],
  // A capitalised path does not make a capitalised domain a framework's name:
  // a generic web ending is a domain's however it is spelled, and so is a
  // name with more than two labels or a path of more than one part.
  ['The page Example.Com/Report says so.', 'Example.Com/Report'],
  ['The archive at Nature.Com/Articles/s41586 lists it.', 'Nature.Com/Articles/s41586'],
  ['The preprint is at Arxiv.Org/Abs/2101.00001 now.', 'Arxiv.Org/Abs/2101.00001'],
  ['The page Example.COM/About says so.', 'Example.COM/About'],
  ['The code is at GitHub.Com/Owner/Repo for now.', 'GitHub.Com/Owner/Repo'],
  ['The page Example.Net/Report says so.', 'Example.Net/Report'],
  ['The page Example.Edu/Syllabus says so.', 'Example.Edu/Syllabus'],
  ['The page Example.GOV/Data says so.', 'Example.GOV/Data'],
  ['The guide at Example.Io/Docs/Guide says so.', 'Example.Io/Docs/Guide'],
  ['The guide at Docs.Example.Io/Guide says so.', 'Docs.Example.Io/Guide'],
  // The other generic endings are a domain's too.
  ['The figures are at Who.Int/Publications now.', 'Who.Int/Publications'],
  ['The page Example.Mil/Report says so.', 'Example.Mil/Report'],
  ['The page Example.Info/Report says so.', 'Example.Info/Report'],
  ['The page Example.BIZ/Offer says so.', 'Example.BIZ/Offer'],
  ['The page Example.Info/Report?year=2024 says so.', 'Example.Info/Report?year=2024'],
] as const) {
  test(`a domain with a path is still a web link: ${url}`, () => {
    assert.ok(problemsOf(text).includes(url), problemsOf(text));
  });
}

test('an address in code is code, not a source', () => {
  assert.deepEqual(draftProblems({ draft: `${CITED} Fetch it with \`curl https://example.org/x\`.\n`, gaps: [] }, KEYS), []);
});

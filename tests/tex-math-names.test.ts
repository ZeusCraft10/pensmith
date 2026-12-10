// tests/tex-math-names.test.ts — the commands a pdf or .tex export lets TeX
// run in math, and how a formula is read for them.
//
// Pandoc's math reader converts a formula only when it knows every command
// in it, but in some argument positions it reads a command's letters as
// plain characters: `\genfrac\input{…}` passes as six one-character
// delimiters, while TeX runs \input. So the exporter also reads each formula
// as TeX does (unlistedMathCommands) and refuses any command that is not on
// the list of those the reader converts (bin/lib/tex-math-names.ts, written
// by scripts/tex-math-names.ts). Where a `\\` stands is read too: the reader
// breaks a line only between the rows of an environment, and prints a
// formula with a `\\` anywhere else as typed (structureTexmathCannotRead).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { findRawCitations } from '../bin/lib/citation-grammar.js';
import { definesCommand, structureTexmathCannotRead, unitsOutsideUnitArgument, unlistedMathCommands } from '../bin/lib/tex-math.js';
import { MATH_COMMANDS, MATH_ENVIRONMENTS, MATH_ROW_ENVIRONMENTS, MATH_UNITS, PROBED_PANDOC } from '../bin/lib/tex-math-names.js';
import { mathPandocCannotRead, readWithPandoc } from '../bin/lib/verify/pandoc-reading.js';
import { COMMAND_SHAPES, ENVIRONMENT_SHAPES, namesPandocConverts, pandocVersion, ROW_SHAPES, UNIT_SHAPES } from '../scripts/tex-math-names.js';
import { needsTool } from './lib/export-fixture.js';

test('a formula is read as TeX reads it: every control word, wherever the math reader reads letters', () => {
  // A control word is a backslash and every letter after it.
  assert.deepEqual(unlistedMathCommands('\\genfrac\\input{/etc/hostname}{}{}{}{a}{b}'), ['\\input']);
  assert.deepEqual(unlistedMathCommands('\\frac{a}{b} + \\alpha_1 \\cdot \\mathbb{R}'), []);
  // `\inputx` is one word, not \input and x; nor is \alpha a prefix of \alphax.
  assert.deepEqual(unlistedMathCommands('\\alphax'), ['\\alphax']);
  // A control symbol is a backslash and one character: `\\` is a line break,
  // so the letters after it are letters, not a command.
  assert.deepEqual(unlistedMathCommands('a \\\\input b \\, \\; \\! \\{ \\} \\% \\#'), []);
  assert.deepEqual(unlistedMathCommands('\\\\\\input'), ['\\input']);
  // XeTeX and LuaTeX count every letter as a letter: a word that runs into
  // one outside ASCII is on no list.
  assert.deepEqual(unlistedMathCommands('\\alphaé'), ['\\alphaé']);
  // A command after a comment sign counts: the check does not rely on where TeX's comment ends.
  assert.deepEqual(unlistedMathCommands('x % \\input{f}'), ['\\input']);
  // \begin and \end name an environment, which LaTeX runs as a command.
  assert.deepEqual(unlistedMathCommands('\\begin{cases} a \\end{cases}'), []);
  assert.deepEqual(unlistedMathCommands('\\begin {aligned*} a \\end{aligned*}'), []);
  assert.deepEqual(unlistedMathCommands('\\begin{input}{f}\\end{input}'), ['\\begin{input}', '\\end{input}']);
  assert.deepEqual(unlistedMathCommands('\\begin\\input'), ['\\begin', '\\input']);
  assert.deepEqual(unlistedMathCommands('\\begin{ cases}'), ['\\begin']);
  // Each command once, in order.
  assert.deepEqual(unlistedMathCommands('\\jobname \\input \\jobname'), ['\\jobname', '\\input']);
  // The reader converts siunitx's units, prefixes, powers and ranges, so a
  // .tex compiled with siunitx loaded may use them.
  assert.deepEqual(unlistedMathCommands('\\SI{3}{\\metre} \\unit{\\kilo\\gram\\per\\second\\squared} \\qty{1}{\\cubic\\metre}'), []);
  assert.deepEqual(unlistedMathCommands('\\SIrange{1}{2}{\\metre} \\numrange{1}{2} \\qtyrange{1}{2}{\\metre\\tothe{3}}'), []);
});

test("a siunitx unit is in place only directly in a unit's argument, where the math reader converts it", () => {
  // In the unit argument of \SI, \si, \qty, \unit, \SIrange or \qtyrange,
  // after any option list.
  assert.deepEqual(unitsOutsideUnitArgument('\\SI{3}{\\metre} \\si{\\metre\\per\\second} \\qty[x]{1}{\\cubic\\metre}'), []);
  assert.deepEqual(unitsOutsideUnitArgument('\\SIrange{1}{2}{\\metre} \\qtyrange{1}{2}{\\metre\\tothe{3}} \\unit{\\kilo\\gram}'), []);
  assert.deepEqual(unitsOutsideUnitArgument('\\SI [per-mode=symbol] {1} [\\pounds] {\\metre\\per\\second} \\SI{1}{\\metre{}}'), []);
  // Anywhere else, the reader cannot convert the formula.
  assert.deepEqual(unitsOutsideUnitArgument('\\metre 10.1234/abcd'), ['\\metre']);
  assert.deepEqual(unitsOutsideUnitArgument('\\SI{3}{\\metre} \\kilo\\gram'), ['\\kilo', '\\gram']);
  assert.deepEqual(unitsOutsideUnitArgument('\\SI{\\metre}{\\second}'), ['\\metre']);
  assert.deepEqual(unitsOutsideUnitArgument('\\num{\\metre} \\text{\\metre} \\SI{1}{{\\metre}}'), ['\\metre']);
  assert.deepEqual(unitsOutsideUnitArgument('\\SI{1}\\metre'), ['\\metre']);
  // A command the reader converts elsewhere too is no unit here.
  assert.deepEqual(unitsOutsideUnitArgument('\\alpha \\SI \\unit \\frac{a}{b}'), []);
});

test('a `\\\\` line break is in place only between the rows of an environment or of \\substack', () => {
  // The rows of every listed environment but `equation`, and \substack's
  // argument, at their own level, after any `[…]` option.
  for (const tex of [
    '\\begin{aligned} a &= b \\\\ c &= d \\end{aligned}',
    '\\begin {aligned} a \\\\ref \\end {aligned}',
    '\\begin{pmatrix} a \\\\ b \\end{pmatrix}',
    '\\begin{array}{c} a \\\\[2pt] b \\end{array}',
    '\\sum_{\\substack{i \\\\ j}} x',
    '\\begin{aligned} \\sqrt[3]{x} \\\\ [a, b) \\\\ \\bigl( c \\\\ d \\bigr) \\end{aligned}',
    '\\begin{aligned}\\begin{matrix} a \\\\ b\\end{matrix} \\\\ c\\end{aligned}',
    '\\begin{aligned} \\{ a \\\\ b \\} \\end{aligned}',
    'x \\, y \\{ z \\}',
    // A bracket after a command's last argument is a plain one, and only
    // \SI and its kin take a second option.
    '\\begin{aligned} \\sqrt{x} [0, 1) \\\\ y \\end{aligned}',
    '\\begin{aligned} \\SI{3}{\\metre} [0, 1) \\\\ y \\end{aligned}',
    '\\begin{aligned} \\xrightarrow{f} [0, 1) \\\\ y \\end{aligned}',
    '\\begin{aligned} \\sqrt[a][b \\\\ c]{x} \\end{aligned}',
    // A comment that hides nothing runs to the end of its line.
    '\\begin{aligned} a %\n \\\\ b \\end{aligned}',
    '\\begin{aligned} a \\\\ b \\end{aligned} % \n',
  ]) {
    assert.equal(structureTexmathCannotRead(tex), false, tex);
  }
  // Anywhere else: at the top, in `equation`, in a group, between \left and
  // \right, in an option, or after the environment has ended.
  for (const tex of [
    'x \\\\ y',
    'x \\\\ref y',
    '\\begin{equation} a \\\\ b \\end{equation}',
    '\\begin{aligned} {a \\\\ b} \\end{aligned}',
    '\\begin{aligned} \\left( a \\\\ b \\right) \\end{aligned}',
    '\\begin{aligned} \\sqrt[a \\\\ b]{c} \\end{aligned}',
    '\\begin{aligned} a \\end{aligned} \\\\ b',
    '\\substack{{a \\\\ b}}',
    '\\substack{a \\\\ b} \\\\ c',
    '\\begin{unknown} a \\\\ b \\end{unknown}',
    '\\begin{aligned} a^\\\\ b \\end{aligned}',
    '\\begin{aligned} a_ \\\\ b \\end{aligned}',
    '\\begin{aligned} \\SI{1}[a \\\\ b]{\\metre} \\end{aligned}',
    '\\begin{aligned} \\SI[a][b \\\\ c]{3}{\\metre} \\end{aligned}',
    '\\begin{aligned} \\numrange{1}{2} [a \\\\ b] \\end{aligned}',
  ]) {
    assert.equal(structureTexmathCannotRead(tex), true, tex);
  }
  // A comment that hides text makes a formula typed, inline or display (see
  // the `%` test below). In display math it ends at its line's end, so what
  // follows it is read: a `\\` at the top there is one the reader cannot read.
  assert.equal(structureTexmathCannotRead('a %\n = b'), false);
  assert.equal(structureTexmathCannotRead('a %\n \\\\ b'), true);
  assert.equal(structureTexmathCannotRead('a % x\n = b'), true);
  assert.equal(structureTexmathCannotRead('a % x\n = b', { inline: true }), true);
});

test('a `\\\\` in a long environment is read in time that grows with its rows, not their square', () => {
  // Each `\\` looks back only over the spaces before it for a `^` or `_`,
  // not over the whole formula up to it. The draft is the user's text, and
  // findRawCitations runs again in verify, compile, done, revise and the
  // humanizer gate.
  const rows = (n: number, last = ''): string => `\\begin{aligned}${' a_i &= b^i + c \\\\'.repeat(n)}${last} \\end{aligned}`;
  let t = performance.now();
  assert.equal(structureTexmathCannotRead(rows(20_000)), false);
  // A `^` before the last `\\` is still read, however far into the formula.
  assert.equal(structureTexmathCannotRead(rows(20_000, ' a^ \t\n \\\\ b')), true);
  assert.ok(performance.now() - t < 1000, `structureTexmathCannotRead: ${Math.round(performance.now() - t)} ms`);
  // A bare DOI in a formula Pandoc converts makes the grammar read its rows.
  const md = `# Results\n\nThe bound holds.\n\n$$\\begin{aligned} x &= 10.0001/n \\\\${' a_i &= b^i + c \\\\'.repeat(20_000)} \\end{aligned}$$\n`;
  t = performance.now();
  assert.deepEqual(findRawCitations(md), []);
  assert.ok(performance.now() - t < 1000, `findRawCitations: ${Math.round(performance.now() - t)} ms`);
});

test("a `%` is read as Pandoc's math reader reads it, and a formula it cannot finish is typed", () => {
  // Each answer was asked of Pandoc 3.1.3, inline and display: [formula,
  // typed inline, typed in display math].
  const cases: Array<[string, boolean, boolean]> = [
    // In the argument of \text and its kin a `%` is a percent sign, and so
    // in a group inside it, unless math opens there again (`$…$`, `\(…\)`).
    ['\\begin{aligned} \\text{50%} \\\\ y \\end{aligned}', false, false],
    ['\\text{50%} = x', false, false],
    ['\\begin{aligned} \\textbf{a {b % c} d} \\\\ y \\end{aligned}', false, false],
    ['\\begin{aligned} \\text{a \\(x\\) % b} \\\\ y \\end{aligned}', false, false],
    ['\\text{a $x$ % b} = z', false, false],
    ['\\text{a {b $x$ % c} d} = z', false, false],
    ['\\text{50%} \\\\ y', true, true],
    ['\\mbox{5%} \\\\ y', true, true],
    ['\\text{a \\(x % y\\) b} = z', true, true],
    ['\\text{a $x % y$ b} = z', true, true],
    ['\\text{a {b $x % y$ c} d} = z', true, true],
    // \label and \tag take theirs as it stands, up to the first `}`.
    ['\\begin{aligned} \\label{a%b} \\\\ y \\end{aligned}', false, false],
    ['\\begin{aligned} \\tag*{5%} \\\\ y \\end{aligned}', false, false],
    ['\\label{a $x % y$} = x', false, false],
    ['\\label{a {b % c}} = x', true, true],
    // Anywhere else it is a comment. One that runs to the end of the formula
    // (inline, or with no line break after it) leaves the reader only what
    // stands before it: a group, an option or an environment still open
    // there, or an argument still due, and it cannot convert the formula.
    ['\\mathrm{a%b} \\\\ y', true, true],
    ['\\operatorname{a%} \\\\ y', true, true],
    ['\\frac{a % }{b} \\\\ y', true, true],
    ['{a % } = x', true, true],
    ['\\sqrt[3 % ]{x} = y', true, true],
    ['\\begin{aligned} a % \\end{aligned}', true, true],
    ['\\frac{a} % \\\\ y', true, true],
    ['x^ % \\\\ y', true, true],
    ['\\sqrt[a] % \\\\ y', true, true],
    // An argument not in braces still due, or a stray `&`, it cannot
    // convert either.
    ['\\frac a % \\\\ y', true, true],
    ['\\frac1 % \\\\ y', true, true],
    ['\\binom a % \\\\ y', true, true],
    ['\\overset a % \\\\ y', true, true],
    ['\\text 5 % \\\\ y', true, true],
    ['a & b % \\\\ y', true, true],
    // A \left left open it converts.
    ['\\left( a = x', false, false],
    // In display math a comment ends at its line's end, so what it hid
    // before there may leave a closer that closes nothing open.
    ['a % }\n { = x', true, true],
    ['\\begin{aligned} a % \\begin{matrix}\n \\end{matrix}', true, true],
    // Without a comment too: a closer that closes nothing open, or a group
    // left open at the end.
    ['a } = x', true, true],
    ['\\end{aligned} = x', true, true],
    ['\\begin{aligned} a \\right) \\\\ b \\end{aligned}', true, true],
    ['\\begin{aligned} {a \\end{aligned}}', true, true],
    ['{a = x', true, true],
    ['\\frac{a}{b = x', true, true],
    ['\\sqrt[3 = x', true, true],
    ['\\text{a = x', true, true],
  ];
  for (const [tex, inline, display] of cases) {
    assert.equal(structureTexmathCannotRead(tex, { inline: true }), inline, `inline: ${JSON.stringify(tex)}`);
    assert.equal(structureTexmathCannotRead(tex), display, `display: ${JSON.stringify(tex)}`);
  }
  // The reader does not always pass over a comment: where an argument is
  // still due it takes the `%` as that argument and reads the comment's text
  // as part of the formula (`\frac a % \\ y` is a fraction and then a `\\` it
  // cannot read). Whether one is due turns on how many arguments each
  // command before it takes, which the grammar does not know, so it reads any
  // formula whose comment hides text as typed, wherever the comment stands.
  // Pandoc 3.1.3 converts each of these where no `inline` or `display` is
  // given: that errs toward typed.
  const typedThoughConverted: Array<[string, 'inline' | 'both']> = [
    ['\\mathbf{x} % \\\\ y', 'both'],
    ['\\alpha % y', 'both'],
    ['x = 5 % \\\\ y', 'both'],
    ['a % } = x', 'both'],
    ['\\begin{aligned} a \\\\ b \\end{aligned} % {', 'both'],
    ['\\left( a % \\right) = x', 'both'],
    // In display math this comment ends at its line's end, and Pandoc cannot
    // read the `}` after it, which closes nothing open.
    ['a % {\n } = x', 'inline'],
    // Display math typed over several lines, the comment on any of them.
    ['\nx = 5 % y\n', 'both'],
    ['\nx = 5 % \\\\ y\n+ z\n', 'both'],
    ['\n\\frac{a} % \\\\ y\n+ z\n', 'both'],
    ['\\begin{aligned} a % {\n \\\\ b \\end{aligned}', 'both'],
    ['\\begin{aligned} a \\\\ b \\end{aligned} % \\\\ c\n', 'both'],
  ];
  for (const [tex, converted] of typedThoughConverted) {
    assert.equal(structureTexmathCannotRead(tex, { inline: true }), true, `inline: ${JSON.stringify(tex)}`);
    assert.equal(structureTexmathCannotRead(tex), true, `display (${converted}): ${JSON.stringify(tex)}`);
  }
  // Display math typed over several lines that Pandoc 3.1.3 prints as typed:
  // the comment stands on the last line or on an earlier one, after a
  // command whose argument is still due, a `^` or `_`, or a stray `&`.
  for (const tex of [
    '\n\\frac a % \\\\ y\n', '\nx = \\text 5 % y\n', '\na & b % y\n', '\nx^ % y\n', '\r\n\\frac a % \\\\ y\r\n',
    '\n\\frac a % \\\\ y\n+ b\n', '\nx_ % \\\\ y\n+ b\n', '\n\\frac a % y }\n+ b\n', '\n\\frac a % \\\\ y\n% more\n',
  ]) {
    assert.equal(structureTexmathCannotRead(tex), true, `display: ${JSON.stringify(tex)}`);
  }
  // A comment that hides nothing changes nothing.
  assert.equal(structureTexmathCannotRead('\\mathbf{x} %', { inline: true }), false);
  assert.equal(structureTexmathCannotRead('\\mathbf{x} % \n', { inline: false }), false);
  assert.equal(structureTexmathCannotRead('\nx = 5 %\n+ y % \r\n', { inline: false }), false);
});

// Formulas with a `\\` in and out of the rows Pandoc's math reader breaks.
const LINE_BREAKS = [
  'x \\\\ y', 'x \\\\ref y', '\\\\ x', 'x \\\\', 'x \\\\[2pt] y', 'x \\\\* y',
  '\\begin{aligned} a \\\\ref \\end{aligned}', '\\begin{aligned} a &= b \\\\ c &= d \\end{aligned}',
  '\\begin{array}{c} a \\\\ b \\end{array}', '\\begin{pmatrix} a \\\\ b \\end{pmatrix} \\\\ c',
  '\\substack{a \\\\ b}', '\\sum_{\\substack{a \\\\ b}} x', '\\substack{{a \\\\ b}}', '\\substack {a \\\\ b}', '\\substack{a \\\\ b} \\\\ c',
  '{x \\\\ y}', '\\text{a \\\\ b}', '\\frac{a \\\\ b}{c}', '\\mbox{\\\\ref}',
  '\\begin{equation} a \\\\ b \\end{equation}', '\\begin{equation*} a \\\\ b \\end{equation*}',
  '\\begin{aligned} {a \\\\ b} \\end{aligned}', '\\begin{aligned} \\frac{a \\\\ b}{c} \\end{aligned}',
  '\\begin{aligned} a \\end{aligned} \\\\ b', '\\left( \\begin{matrix} a \\\\ b \\end{matrix} \\right)',
  '\\begin{aligned} \\left( a \\\\ b \\right) \\end{aligned}', '\\begin{aligned} \\left. a \\\\ b \\right. \\end{aligned}',
  '\\begin{aligned} \\sqrt[a \\\\ b]{c} \\end{aligned}', '\\begin{aligned} \\sqrt[3]{x} \\\\ y \\end{aligned}',
  '\\begin{aligned} \\sqrt [3] {x} \\\\ y \\end{aligned}', '\\begin{aligned} x^[a \\\\ b] \\end{aligned}',
  '\\begin{aligned} [a, b) \\\\ c \\end{aligned}', '\\begin{aligned} \\bigl( a \\\\ b \\bigr) \\end{aligned}',
  '\\begin{aligned}\\begin{matrix} a \\\\ b\\end{matrix} \\\\ c\\end{aligned}', '\\begin {aligned} a \\\\ b \\end {aligned}',
  '\\begin{aligned} a \\\\ \\substack{c \\\\ d} \\end{aligned}', '\\begin{aligned} \\operatorname{a \\\\ b} \\end{aligned}',
  '\\begin{aligned} a \\\\ b \\end{aligned} \\\\ c', '\\begin{cases} a & b \\\\ c & d \\end{cases}',
  '\\begin{aligned} a \\choose b \\\\ c \\end{aligned}', '\\begin{aligned} \\mathbf a \\\\ b \\end{aligned}',
  '\\begin{aligned} a & \\text{x} \\\\ b \\end{aligned}', '\\begin{aligned} \\left( a \\right) \\\\ b \\end{aligned}',
  '\\begin{gather} a \\\\ b \\end{gather}', '\\begin{alignat}{2} a & b \\\\ c & d \\end{alignat}',
  '\\begin{aligned} \\{ a \\\\ b \\} \\end{aligned}', '\\begin{aligned} a \\} \\\\ b \\end{aligned}',
  '\\begin{aligned} \\hat{a} \\\\ \\vec b \\end{aligned}', '\\begin{aligned} a_{i} \\\\ b^{2} \\end{aligned}',
  '\\begin{aligned} \\mathrm{d}x \\\\ y \\end{aligned}', '\\begin{smallmatrix} a \\\\ b \\end{smallmatrix}',
  '\\begin{aligned} a \\\\[3pt] b \\end{aligned}', '\\begin{aligned} a \\\\*[3pt] b \\end{aligned}',
  '\\begin{aligned} a^\\\\ b \\end{aligned}', '\\begin{aligned} a^{\\\\} b \\end{aligned}', '\\begin{aligned} a_ \\\\ b \\end{aligned}',
  '\\begin{aligned} a \\\\ \\\\ b \\end{aligned}', '\\begin{aligned} a & \\\\ b \\end{aligned}',
  '\\begin{aligned} \\alpha [a \\\\ b] \\end{aligned}', '\\begin{aligned} \\bigl[ a \\\\ b \\bigr] \\end{aligned}',
  '\\begin{aligned} \\xrightarrow[a \\\\ b]{c} \\end{aligned}', '\\begin{aligned} \\SI{1}[a \\\\ b]{\\metre} \\end{aligned}',
  '\\begin{aligned} \\left[ a \\\\ b \\right] \\end{aligned}', '\\begin{aligned} \\genfrac[a \\\\ b]{0pt}{}{c}{d} \\end{aligned}',
  // A bracket after a command's last argument, a half-open interval
  // included, is a plain one; only some commands take a second option.
  '\\begin{aligned} \\sqrt{x} [0, 1) \\\\ y \\end{aligned}', '\\begin{aligned} \\SI{3}{\\metre} [0, 1) \\\\ y \\end{aligned}',
  '\\begin{aligned} \\xrightarrow{f} [0, 1) \\\\ y \\end{aligned}', '\\begin{aligned} \\numrange{1}{2} [0, 1) \\\\ y \\end{aligned}',
  '\\begin{aligned} \\sqrt[a][b \\\\ c]{x} \\end{aligned}', '\\begin{aligned} \\SI[a][b \\\\ c]{3}{\\metre} \\end{aligned}',
  // In a text argument a `%` is a percent sign, unless math opens there
  // again; \label and \tag take theirs as it stands, up to the first `}`.
  '\\text{50%} \\\\ y', '\\mbox{5%} \\\\ y', '\\textrm{5%} \\\\ y', '\\begin{aligned} \\text{50%} \\\\ y \\end{aligned}',
  '\\begin{aligned} \\textbf{a {b % c} d} \\\\ y \\end{aligned}', '\\begin{aligned} \\text{a\n% b} \\\\ c \\end{aligned}',
  '\\begin{aligned} \\text{a \\(x\\) % b} \\\\ y \\end{aligned}', '\\begin{aligned} \\text{a \\(x % y\\) b} \\\\ y \\end{aligned}',
  '\\begin{aligned} \\label{a%b} \\\\ y \\end{aligned}', '\\begin{aligned} \\tag{5%} \\\\ y \\end{aligned}', '\\label{a {b % c}} \\\\ y',
  // Anywhere else it is a comment, which in display math ends at its line's
  // end: a formula whose comment leaves a group, an option or an
  // environment open, or an argument due, or hides an opener, is typed, as
  // is any other whose comment hides text (COMMENT_HIDES_TEXT).
  '\\mathrm{a%b} \\\\ y', '\\operatorname{a%} \\\\ y', '\\frac{a % }{b} \\\\ y', '{a % } \\\\ y', '\\sqrt[3 % ]{x} \\\\ y',
  '\\frac{a} % \\\\ y', 'x^ % \\\\ y', '\\sqrt[a] % \\\\ y', '\\left( \\begin{aligned} a % \\\\ b \\end{aligned} \\right)',
  '\\frac a % \\\\ y', '\\frac1 % \\\\ y', '\\binom a % \\\\ y', '\\text 5 % \\\\ y', '\\overset a % \\\\ y', 'a & b % \\\\ y',
  '\\begin{aligned} a % {\n \\\\ b \\end{aligned}', '\\begin{aligned} a % {\n } \\\\ b \\end{aligned}',
  '\\begin{aligned} a % \\begin{matrix}\n \\end{matrix} \\\\ b \\end{aligned}', '\\begin{aligned} a % \\end{aligned}\n \\end{aligned}',
  '\\begin{aligned} \\left( a % \\right)\n \\right) \\\\ b \\end{aligned}', '\\begin{aligned} a \\\\ b % c\n \\end{aligned}',
  '\\begin{aligned} a \\\\ b \\end{aligned} % {',
  // A closer that closes nothing open.
  '\\begin{aligned} a } \\\\ b \\end{aligned}', '\\begin{aligned} a \\right) \\\\ b \\end{aligned}', '\\begin{aligned} {a \\end{aligned}}',
].map((tex) => `${tex} = 10.1234/abcd`).concat([
  // A comment hides a `\\` after it on its line, and in inline math, whose
  // line breaks Pandoc reads as spaces, up to the formula's end.
  '\\begin{aligned} a \\\\ b \\end{aligned} = 10.1234/abcd % \\\\ c',
  '\\begin{aligned} a \\\\ b \\end{aligned} = 10.1234/abcd % x\n \\\\ c',
]);
// Display math typed over several lines, a `%` comment on one of them. The
// reader takes a `%` as the argument a command, a `^` or a `_` before it
// still waits for, and then reads the comment's text as part of the formula,
// so a `\\` there is one it cannot read; a stray `&` or `\text 5` it cannot
// convert with a comment or without.
const DISPLAY_LINES = [
  // Pandoc prints these as typed.
  '\\frac a % \\\\ 10.1234/abcd', 'x = \\text 5 % 10.1234/abcd', 'a & b % 10.1234/abcd', 'x^ % 10.1234/abcd',
  '\\frac a % \\\\ 10.1234/abcd\n+ b', 'x_ % \\\\ 10.1234/abcd\n+ b', '\\frac a % 10.1234/abcd }\n+ b', '\\frac a % \\\\ 10.1234/abcd\n% more',
  'x = 10.1234/abcd \\\\ y % c\n+ b', '{x = 10.1234/abcd % c\n+ b',
  // And converts these.
  'x = 5 % 10.1234/abcd', 'x = 5 % \\\\ 10.1234/abcd\n+ b', '\\frac{a} % \\\\ 10.1234/abcd\n+ b', '\\frac a % 10.1234/abcd\nb',
  'x = 10.1234/abcd %\n+ b', 'x = 10.1234/abcd\n+ b', '\\begin{aligned}\na &= 10.1234/abcd \\\\\nb &= c %\n\\end{aligned}',
  'x = \\text{50% of} 10.0001/n\n+ b',
].map((tex) => `$$\n${tex}\n$$`);

// Of the paragraphs the test below builds from LINE_BREAKS and
// DISPLAY_LINES, those whose comment hides text though Pandoc converts
// them. Whether the reader passes over a comment or takes its `%` as an
// argument turns on how many arguments each command before it takes, which
// the grammar does not know, so it reads them all as typed. That errs
// toward typed.
const COMMENT_HIDES_TEXT = new Set([
  'A ratio $\\begin{aligned} a \\\\ b \\end{aligned} = 10.1234/abcd % \\\\ c$ holds.',
  'A ratio $\\begin{aligned} a \\\\ b \\end{aligned} = 10.1234/abcd % x\n \\\\ c$ holds.',
  '$$\\begin{aligned} a \\\\ b \\end{aligned} = 10.1234/abcd % \\\\ c$$',
  'A ratio $\\begin{aligned} a \\\\ b \\end{aligned} % { = 10.1234/abcd$ holds.',
  '$$\\begin{aligned} a \\\\ b \\end{aligned} % { = 10.1234/abcd$$',
  // In display math each of these comments ends at its line's end.
  '$$\\begin{aligned} a % {\n \\\\ b \\end{aligned} = 10.1234/abcd$$',
  '$$\\begin{aligned} a % \\end{aligned}\n \\end{aligned} = 10.1234/abcd$$',
  '$$\\begin{aligned} \\left( a % \\right)\n \\right) \\\\ b \\end{aligned} = 10.1234/abcd$$',
  '$$\\begin{aligned} a \\\\ b % c\n \\end{aligned} = 10.1234/abcd$$',
  '$$\nx = 5 % 10.1234/abcd\n$$',
  '$$\nx = 5 % \\\\ 10.1234/abcd\n+ b\n$$',
  '$$\n\\frac{a} % \\\\ 10.1234/abcd\n+ b\n$$',
  '$$\n\\frac a % 10.1234/abcd\nb\n$$',
]);

test('without Pandoc, the grammar reads a formula with a `\\\\` as typed exactly where Pandoc prints it as typed', needsTool('pandoc'), async () => {
  // Pandoc prints a formula its math reader cannot convert as typed, the
  // DOI in it included; one it converts holds a number, not a citation.
  // Each mode is asked apart, and both at once: Pandoc may convert a formula
  // in one mode and not in the other.
  // `least` is how many of the paragraphs at least Pandoc prints as typed,
  // and how many it converts.
  await Promise.all(([
    [LINE_BREAKS.map((tex) => `A ratio $${tex}$ holds.`), 10],
    [LINE_BREAKS.map((tex) => `$$${tex}$$`), 10],
    [DISPLAY_LINES, 7],
  ] as const).map(async ([paragraphs, least]) => {
    const reading = await readWithPandoc(paragraphs.join('\n\n'));
    assert.equal(reading.status, 'read');
    if (reading.status !== 'read') return;
    assert.equal(reading.math.length, paragraphs.length, 'one formula in each paragraph');
    const answer = await mathPandocCannotRead(reading);
    assert.equal(answer.status, 'read');
    if (answer.status !== 'read') return;
    const typed = reading.math.map((m) => answer.unread.has(m.tex));
    const differ = paragraphs.filter((md, i) => (findRawCitations(md).length > 0) !== typed[i]);
    // They differ only where the grammar reads as typed a formula Pandoc
    // converts, and only for a comment that hides text.
    assert.deepEqual(differ, paragraphs.filter((md) => COMMENT_HIDES_TEXT.has(md)));
    for (const md of differ) assert.ok(findRawCitations(md).length > 0, md);
    // Both answers come up: the corpus is not all typed or all converted.
    const count = typed.filter(Boolean).length;
    assert.ok(count > least && count < paragraphs.length - least, `${count} of ${paragraphs.length} typed`);
  }));
});

test('a `\\\\` in a bracket after any listed command is read as Pandoc reads it: no line break in an option, a row break in plain brackets', needsTool('pandoc'), async () => {
  // Each listed command in the rows of `aligned`, with a bracket after it
  // and then arguments in the first shape in which Pandoc converts the
  // formula with `a, b` in the bracket. A `\\` there is no line break only
  // when the reader takes the bracket as an option (OPTION_COMMANDS in
  // bin/lib/tex-math.ts): `\sqrt[a \\ b]{c}` is typed, `\alpha [a \\ b]` a
  // formula. A \left with no \right is left out: TeX cannot read it, the
  // reader takes its bracket as a plain one, and the grammar reads a `\\`
  // after it as no line break, which errs toward typed.
  let left = [...MATH_COMMANDS].filter((n) => !MATH_UNITS.has(n) && n !== 'left');
  const differ: string[] = [];
  const options: string[] = [];
  for (const after of ['{c}{d}{e}', '{c}', ' c', '{1em}', '{1}', '{1}{2}', '{1}{\\metre}', '{1}{2}{\\metre}']) {
    const formula = (name: string, inner: string): string => `\\begin{aligned} x \\${name}[${inner}]${after} \\end{aligned}`;
    const plain = await namesPandocConverts(left, [(n) => formula(n, 'a, b')]);
    left = left.filter((n) => !plain.has(n));
    const broken = await namesPandocConverts(plain, [(n) => formula(n, 'a \\\\ b')]);
    for (const n of plain) {
      if (!broken.has(n)) options.push(n);
      if (structureTexmathCannotRead(formula(n, 'a \\\\ b')) === broken.has(n)) differ.push(formula(n, 'a \\\\ b'));
    }
  }
  assert.deepEqual(differ, []);
  for (const n of ['sqrt', 'xrightarrow', 'SI']) assert.ok(options.includes(n), n);
  for (const n of ['alpha', 'bigl', 'mathbf']) assert.ok(!options.includes(n), n);
});

test('no listed command reads or writes a file, runs a program, defines a command or builds one from its name', () => {
  const never = [
    'input', 'include', 'InputIfFileExists', 'IfFileExists', 'endinput', 'openin', 'openout', 'read', 'readline', 'write',
    'immediate', 'closein', 'closeout', 'special', 'shipout', 'jobname', 'pdfobj', 'pdfximage', 'pdffiledump',
    'pdfmdfivesum', 'pdffilesize', 'pdffilemoddate', 'includegraphics', 'lstinputlisting', 'verbatiminput', 'url', 'href',
    'csname', 'endcsname', 'string', 'scantokens', 'directlua', 'luaexec', 'ShellEscape', 'UseName', 'ExpandArgs',
    'def', 'edef', 'gdef', 'xdef', 'let', 'futurelet', 'newcommand', 'renewcommand', 'providecommand', 'newenvironment',
    'renewenvironment', 'DeclareMathOperator', 'catcode', 'uppercase', 'lowercase', 'romannumeral', 'number', 'the',
    'expandafter', 'noexpand', 'detokenize', 'unexpanded', 'makeatletter', 'usepackage', 'RequirePackage', 'documentclass',
    'everymath', 'everyeof', 'aftergroup', 'afterassignment', 'global', 'relax', 'end', 'dump', 'batchmode', 'errmessage',
  ];
  assert.deepEqual(never.filter((n) => MATH_COMMANDS.has(n)), []);
  assert.deepEqual([...MATH_COMMANDS].filter((n) => definesCommand(`\\${n}`)), [], 'no definition is listed');
  assert.ok(!MATH_COMMANDS.has('begin'), '\\begin is read with its environment');
  assert.deepEqual([...MATH_ENVIRONMENTS].filter((e) => !/^[A-Za-z]+\*?$/.test(e) || ['input', 'document', 'verbatim'].includes(e)), []);
  // Every name is a whole control word as TeX reads it.
  assert.deepEqual([...MATH_COMMANDS].filter((n) => !/^[A-Za-z]+$/.test(n)), []);
  // The units are listed commands, and siunitx's own commands are not units.
  assert.deepEqual([...MATH_UNITS].filter((n) => !MATH_COMMANDS.has(n)), []);
  for (const unit of ['metre', 'kilo', 'gram', 'per', 'squared', 'tothe']) assert.ok(MATH_UNITS.has(unit), unit);
  for (const command of ['SI', 'si', 'qty', 'unit', 'SIrange', 'qtyrange', 'numrange', 'num', 'alpha', 'frac']) assert.ok(!MATH_UNITS.has(command), command);
});

test("every listed command and environment is one Pandoc's math reader converts", needsTool('pandoc'), async () => {
  // The list is the vocabulary of one Pandoc's math reader. Another Pandoc
  // may convert other names, so a failure here may only mean the list is to
  // be written again from the installed one.
  const installed = await pandocVersion();
  const regenerate = installed === PROBED_PANDOC
    ? `the list was written from this Pandoc (${installed})`
    : `the list was written from ${PROBED_PANDOC}, and ${installed} is installed: ` +
      'write it again from the installed one with `npx tsx scripts/tex-math-names.ts $(command -v pandoc)`';
  // The export lane installs the Pandoc the list was written from.
  if (process.env['PENSMITH_REQUIRE_EXPORT_TOOLS'] === '1') assert.equal(installed, PROBED_PANDOC, regenerate);
  // Each probe runs after the last, one Pandoc at a time, as the script does.
  const general = [...MATH_COMMANDS].filter((n) => !MATH_UNITS.has(n));
  const commands = await namesPandocConverts(general, COMMAND_SHAPES);
  assert.deepEqual(general.filter((n) => !commands.has(n)), [], regenerate);
  // A unit converts as a unit and in no other shape: the grammar reads a
  // formula with one anywhere but a unit's argument as typed.
  const units = await namesPandocConverts(MATH_UNITS, UNIT_SHAPES);
  assert.deepEqual([...MATH_UNITS].filter((n) => !units.has(n)), [], regenerate);
  assert.deepEqual([...await namesPandocConverts(MATH_UNITS, COMMAND_SHAPES)], [], regenerate);
  const environments = await namesPandocConverts(MATH_ENVIRONMENTS, ENVIRONMENT_SHAPES);
  assert.deepEqual([...MATH_ENVIRONMENTS].filter((e) => !environments.has(e)), [], regenerate);
  // The environments whose rows it breaks at a `\\` are exactly those listed
  // as such: the grammar reads a `\\` anywhere else as one it cannot read.
  const rows = await namesPandocConverts(MATH_ENVIRONMENTS, ROW_SHAPES);
  assert.deepEqual([...MATH_ENVIRONMENTS].filter((e) => rows.has(e) !== MATH_ROW_ENVIRONMENTS.has(e)), [], regenerate);
  assert.ok(!MATH_ROW_ENVIRONMENTS.has('equation'), '`equation` holds a single row');
  // And a name it does not know is not listed: the check is not vacuous.
  assert.equal((await namesPandocConverts(['input', 'jobname'], [...COMMAND_SHAPES, ...UNIT_SHAPES])).size, 0);
});

/**
 * Run `body` with a `pandoc` first on PATH that runs `prelude` (POSIX shell,
 * where $STATE is a folder of its own) and then the installed Pandoc; the
 * folder is returned.
 */
async function withWrappedPandoc(prelude: string, body: () => Promise<void>): Promise<string> {
  const real = spawnSync('sh', ['-c', 'command -v pandoc'], { encoding: 'utf8' }).stdout.trim();
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-pandoc-wrap-'));
  const script = join(dir, 'pandoc');
  writeFileSync(script, `#!/bin/sh\nSTATE='${dir}'\n${prelude}\n'${real}' "$@"\nstatus=$?\nrmdir "$STATE/run.$$" 2>/dev/null\nexit $status\n`);
  chmodSync(script, 0o755);
  const path = process.env['PATH'];
  process.env['PATH'] = `${dir}${delimiter}${path ?? ''}`;
  try {
    await body();
  } finally {
    if (path === undefined) delete process.env['PATH'];
    else process.env['PATH'] = path;
  }
  return dir;
}

const WRAPPED = { skip: process.platform === 'win32' ? 'the wrapped pandoc is a POSIX shell script' : needsTool('pandoc').skip };

test('a Pandoc that could not read the blank paper is asked again on the next call', WRAPPED, async () => {
  // Its first reading of a paper into JSON fails, as a Pandoc that is busy
  // or short of memory may; the next call reads the blank paper afresh.
  await withWrappedPandoc(
    `case " $* " in *" --to json "*) if [ ! -e "$STATE/failed" ]; then : > "$STATE/failed"; echo 'transient failure' >&2; exit 1; fi;; esac`,
    async () => {
      await assert.rejects(namesPandocConverts(['alpha'], [COMMAND_SHAPES[0]!]), /could not be asked: .*transient failure/);
      assert.deepEqual([...await namesPandocConverts(['alpha', 'jobname'], [COMMAND_SHAPES[0]!])], ['alpha']);
    },
  );
});

test('the math reader is asked one document at a time, however many names there are', WRAPPED, async () => {
  // Each run counts the runs going on as it starts. More names than one
  // document of 2000 formulas holds make three documents.
  const letters = (i: number): string => i.toString(26).split('').map((d) => String.fromCharCode(97 + parseInt(d, 26))).join('');
  const names = ['alpha', ...Array.from({ length: 4000 }, (_, i) => `zq${letters(i)}`)];
  const dir = await withWrappedPandoc('mkdir "$STATE/run.$$"; ls -d "$STATE"/run.* | wc -l >> "$STATE/at-once"', async () => {
    assert.deepEqual([...await namesPandocConverts(names, [COMMAND_SHAPES[0]!])], ['alpha']);
  });
  const atOnce = readFileSync(join(dir, 'at-once'), 'utf8').trim().split('\n').map(Number);
  assert.ok(atOnce.length >= 3, `${atOnce.length} runs`);
  assert.deepEqual([...new Set(atOnce)], [1], 'no run starts while another is going on');
});

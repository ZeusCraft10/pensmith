// tests/tex-math-names.test.ts — the commands a pdf or .tex export lets TeX
// run in math, and how a formula is read for them.
//
// Pandoc's math reader converts a formula only when it knows every command
// in it, but in some argument positions it reads a command's letters as
// plain characters: `\genfrac\input{…}` passes as six one-character
// delimiters, while TeX runs \input. So the exporter also reads each formula
// as TeX does (unlistedMathCommands) and refuses any command that is not on
// the list of those the reader converts (bin/lib/tex-math-names.ts, written
// by scripts/tex-math-names.ts).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definesCommand } from '../bin/lib/exporter.js';
import { unlistedMathCommands } from '../bin/lib/tex-math.js';
import { MATH_COMMANDS, MATH_ENVIRONMENTS, PROBED_PANDOC } from '../bin/lib/tex-math-names.js';
import { COMMAND_SHAPES, ENVIRONMENT_SHAPES, namesPandocConverts, pandocVersion } from '../scripts/tex-math-names.js';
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
  const commands = await namesPandocConverts(MATH_COMMANDS, COMMAND_SHAPES);
  assert.deepEqual([...MATH_COMMANDS].filter((n) => !commands.has(n)), [], regenerate);
  const environments = await namesPandocConverts(MATH_ENVIRONMENTS, ENVIRONMENT_SHAPES);
  assert.deepEqual([...MATH_ENVIRONMENTS].filter((e) => !environments.has(e)), [], regenerate);
  // And a name it does not know is not listed: the check is not vacuous.
  assert.equal((await namesPandocConverts(['input', 'jobname'], COMMAND_SHAPES)).size, 0);
});

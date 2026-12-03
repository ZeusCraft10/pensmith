// tests/tex-math-names.test.ts — the commands a pdf or .tex export lets TeX
// run in math: those Pandoc's math reader converts (bin/lib/tex-math-names.ts,
// written by scripts/tex-math-names.ts).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definesCommand } from '../bin/lib/exporter.js';
import { MATH_COMMANDS, MATH_ENVIRONMENTS } from '../bin/lib/tex-math-names.js';
import { COMMAND_SHAPES, ENVIRONMENT_SHAPES, namesPandocConverts } from '../scripts/tex-math-names.js';
import { needsTool } from './lib/export-fixture.js';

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
  const commands = await namesPandocConverts(MATH_COMMANDS, COMMAND_SHAPES);
  assert.deepEqual([...MATH_COMMANDS].filter((n) => !commands.has(n)), []);
  const environments = await namesPandocConverts(MATH_ENVIRONMENTS, ENVIRONMENT_SHAPES);
  assert.deepEqual([...MATH_ENVIRONMENTS].filter((e) => !environments.has(e)), []);
  // And a name it does not know is not listed: the check is not vacuous.
  assert.equal((await namesPandocConverts(['input', 'jobname'], COMMAND_SHAPES)).size, 0);
});

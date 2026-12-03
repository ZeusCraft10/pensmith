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
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { definesCommand, unitsOutsideUnitArgument, unlistedMathCommands } from '../bin/lib/tex-math.js';
import { MATH_COMMANDS, MATH_ENVIRONMENTS, MATH_UNITS, PROBED_PANDOC } from '../bin/lib/tex-math-names.js';
import { COMMAND_SHAPES, ENVIRONMENT_SHAPES, namesPandocConverts, pandocVersion, UNIT_SHAPES } from '../scripts/tex-math-names.js';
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

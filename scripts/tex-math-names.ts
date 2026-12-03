// scripts/tex-math-names.ts — the TeX commands and environments Pandoc's
// math reader converts, which bin/lib/tex-math-names.ts lists.
//
// A pdf or .tex export passes TeX math to TeX as written. Pandoc's math
// reader (texmath) knows only math commands, but in a few argument positions
// it reads a command's letters as plain characters, so the exporter also
// reads each formula as TeX does and refuses any command or environment that
// is not on that list. The list is the reader's own vocabulary: each
// candidate name is given to Pandoc's math reader in the shapes below, the
// way the exporter's own check gives it a formula, and kept when one shape
// converts. Commands that define a command are left out whatever the reader
// does with them. The names it converts only as a siunitx unit are listed
// again on their own: anywhere but a unit's argument it cannot convert them,
// so the citation grammar reads them as a formula only there.
//
//   npx tsx scripts/tex-math-names.ts [path to the pandoc binary]
//
// rewrites bin/lib/tex-math-names.ts. The candidates are the names already
// listed, ENVIRONMENT_CANDIDATES, and every `\name` written in the Pandoc
// binary given (texmath's tables are compiled into it).

import { closeSync, openSync, readSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { runPandoc } from '../bin/lib/pandoc.js';
import { definesCommand } from '../bin/lib/tex-math.js';
import { MATH_COMMANDS, MATH_ENVIRONMENTS } from '../bin/lib/tex-math-names.js';
import { mathPandocCannotRead, readWithPandoc } from '../bin/lib/verify/pandoc-reading.js';

/**
 * Shapes a command is tried in: alone, with arguments, as a delimiter, as a
 * limit, infix, in text, and as siunitx takes a range of two numbers.
 */
export const COMMAND_SHAPES: ReadonlyArray<(name: string) => string> = [
  (n) => `\\${n}`, (n) => `\\${n}{x}`, (n) => `\\${n}{x}{y}`, (n) => `\\${n}{x}{y}{z}`, (n) => `\\${n}{x}{y}{z}{w}`,
  (n) => `\\${n}[2]{x}`, (n) => `\\${n}(`, (n) => `\\left(x\\${n}|y\\right)`, (n) => `\\sum\\${n}_{i}`, (n) => `a\\${n} b`,
  (n) => `\\${n}*{x}`, (n) => `\\${n}{(}{)}{0pt}{0}{x}{y}`, (n) => `\\text{\\${n}}`, (n) => `\\text{\\${n}{x}}`, (n) => `\\text{\\${n} x}`,
  (n) => `\\${n}{1em}`, (n) => `\\${n}{3mu}`, (n) => `\\${n} 3mu`, (n) => `\\${n}\\alpha`, (n) => `\\${n}{0x41}`, (n) => `\\${n}( x \\right)`,
  (n) => `\\left( x \\${n})`, (n) => `\\begin{array}{c} a \\\\ \\${n} b \\end{array}`, (n) => `\\${n}{x}[y]`, (n) => `\\${n}{red}{x}`,
  (n) => `\\${n}{red}`, (n) => `\\${n}{x}{y}{z}{w}{v}{u}`, (n) => `\\${n}[x]{y}`, (n) => `x \\${n}{y}`, (n) => `\\${n}{x}x`,
  (n) => `\\${n}{1}{2}`, (n) => `\\${n}{1}{2}{\\metre}`,
];

/** Shapes a siunitx unit is tried in: a unit, a prefix or a power, in the unit argument of \SI or \unit. */
export const UNIT_SHAPES: ReadonlyArray<(name: string) => string> = [
  (n) => `\\SI{1}{\\${n}}`, (n) => `\\unit{\\${n}}`, (n) => `\\unit{\\${n}\\metre}`, (n) => `\\unit{\\metre\\${n}}`,
  (n) => `\\unit{\\metre\\${n}{3}}`,
];

/** Shapes an environment is tried in: bare, with a column or count argument, with a position. */
export const ENVIRONMENT_SHAPES: ReadonlyArray<(name: string) => string> = [
  (e) => `\\begin{${e}} x \\end{${e}}`, (e) => `\\begin{${e}} x & y \\\\ z & w \\end{${e}}`, (e) => `\\begin{${e}}{cc} x & y \\end{${e}}`,
  (e) => `\\begin{${e}}{2} x & y \\end{${e}}`, (e) => `\\begin{${e}}[t]{cc} x & y \\end{${e}}`, (e) => `\\begin{${e}}[c] x & y \\end{${e}}`,
  (e) => `\\begin{${e}}{c} x \\end{${e}}`, (e) => `\\begin{${e}} x @>>> y \\end{${e}}`,
];

/** Environment names to try beyond those listed: LaTeX's, amsmath's, mathtools' and others'. */
const ENVIRONMENT_CANDIDATES = `
  array darray subarray matrix pmatrix bmatrix Bmatrix vmatrix Vmatrix smallmatrix psmallmatrix bsmallmatrix
  cases dcases rcases drcases numcases aligned alignedat gathered split align alignat gather multline flalign
  eqnarray equation CD multlined lgathered rgathered spreadlines xalignat xxalignat subequations
  tabular minipage center verbatim math displaymath document
`.split(/\s+/).filter(Boolean).flatMap((n) => [n, `${n}*`]);

// Formulas per document given to the math reader, and how many formulas
// may be asked at once, in documents read side by side.
const BATCH = 2000;
const AT_ONCE = 4 * BATCH;

// A reading of an empty paper, for its pandoc-api-version, read once.
let blank: ReturnType<typeof readWithPandoc> | undefined;

/**
 * The names for which one of `shapes` is a formula Pandoc's math reader
 * converts, asked the way the exporter asks (mathPandocCannotRead): a shape is
 * tried only for the names no earlier shape converted, and once every shape
 * left fits AT_ONCE formulas for the names left, those shapes are asked
 * together (a name is converted when any shape converts it, so the answer is
 * the same).
 */
export async function namesPandocConverts(names: Iterable<string>, shapes: ReadonlyArray<(name: string) => string>): Promise<Set<string>> {
  const empty = await (blank ??= readWithPandoc('x'));
  if (empty.status !== 'read') throw new Error(`Pandoc could not be asked: ${empty.status === 'failed' ? empty.why : 'it is not installed'}`);
  const converted = new Set<string>();
  let left = [...new Set(names)];
  for (let s = 0; s < shapes.length && left.length > 0;) {
    const now = left.length * (shapes.length - s) <= AT_ONCE ? shapes.slice(s) : [shapes[s]!];
    const asked = left.flatMap((name) => now.map((shape) => ({ name, tex: shape(name) })));
    const batches = Array.from({ length: Math.ceil(asked.length / BATCH) }, (_, i) => asked.slice(i * BATCH, (i + 1) * BATCH));
    await Promise.all(batches.map(async (batch) => {
      const read = await mathPandocCannotRead({ ...empty, math: batch.map(({ tex }) => ({ display: false, tex })) });
      if (read.status !== 'read') throw new Error(`Pandoc could not read the math: ${read.why}`);
      for (const { name, tex } of batch) if (!read.unread.has(tex)) converted.add(name);
    }));
    s += now.length;
    left = left.filter((n) => !converted.has(n));
  }
  return converted;
}

/** The installed Pandoc, as the first line of `pandoc --version` names it (`pandoc 3.1.3`). */
export async function pandocVersion(): Promise<string> {
  return (await runPandoc(['--version'], { cwd: tmpdir() })).stdout.split('\n')[0]!.trim();
}

// A name in a compiled string: `\name` anywhere, or a whole string of letters
// (the reader also matches a command by its name alone, without the backslash).
const NAME_IN_BINARY = /\\([A-Za-z]+)|(?<![\x20-\x7e])([A-Za-z]+)\x00/g;

/** Every name written in the file at `path`, read in chunks that overlap by more than any name. */
function namesInBinary(path: string): Set<string> {
  const names = new Set<string>();
  const fd = openSync(path, 'r');
  const chunk = Buffer.alloc(16 * 1024 * 1024);
  const overlap = 256;
  try {
    for (let pos = 0; ;) {
      const n = readSync(fd, chunk, 0, chunk.length, pos);
      if (n === 0) break;
      for (const m of chunk.toString('latin1', 0, n).matchAll(NAME_IN_BINARY)) names.add((m[1] ?? m[2])!);
      if (n < chunk.length) break;
      pos += n - overlap;
    }
  } finally {
    closeSync(fd);
  }
  return names;
}

/** `names` sorted and wrapped into lines of a template literal. */
function wrapped(names: Iterable<string>): string {
  const lines: string[] = [];
  let line = '';
  for (const n of [...names].sort()) {
    if (line && line.length + n.length + 1 > 100) {
      lines.push(line);
      line = '';
    }
    line = line ? `${line} ${n}` : n;
  }
  if (line) lines.push(line);
  return lines.join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const binary = process.argv[2];
  const candidates = new Set([...MATH_COMMANDS, ...(binary ? namesInBinary(binary) : [])]);
  const general = await namesPandocConverts(candidates, COMMAND_SHAPES);
  const unitOnly = await namesPandocConverts([...candidates].filter((n) => !general.has(n)), UNIT_SHAPES);
  const listed = (names: Iterable<string>): string[] => [...names].filter((n) => !definesCommand(`\\${n}`));
  const commands = listed([...general, ...unitOnly]);
  const units = listed(unitOnly);
  const environments = [...await namesPandocConverts([...MATH_ENVIRONMENTS, ...ENVIRONMENT_CANDIDATES], ENVIRONMENT_SHAPES)];
  const version = await pandocVersion();
  const out = `// bin/lib/tex-math-names.ts — written by \`npx tsx scripts/tex-math-names.ts\`; do not edit.
//
// The TeX commands and environments Pandoc's math reader (texmath) converts,
// as probed in ${version}. A pdf or .tex export passes TeX math to TeX as
// written, and the exporter refuses a formula holding any other command or
// environment (unlistedMathCommands in tex-math.ts), and the citation
// grammar reads math holding one, or a unit outside a unit's argument
// (unitsOutsideUnitArgument), as the text Pandoc prints. The script says
// how the names were found.

/** The Pandoc whose math reader was asked, as \`pandoc --version\` names it. */
export const PROBED_PANDOC = '${version}';

/** Command names, without the backslash. */
export const MATH_COMMANDS: ReadonlySet<string> = new Set(\`
${wrapped(commands)}
\`.split(/\\s+/).filter(Boolean));

/**
 * The commands of MATH_COMMANDS the reader converts only as a siunitx unit,
 * prefix or power, in a unit's argument (\`\\SI{3}{\\metre}\`): anywhere else
 * it cannot convert the formula, and Pandoc prints it as typed.
 */
export const MATH_UNITS: ReadonlySet<string> = new Set(\`
${wrapped(units)}
\`.split(/\\s+/).filter(Boolean));

/** Environment names, as \`\\begin{…}\` takes them. */
export const MATH_ENVIRONMENTS: ReadonlySet<string> = new Set(\`
${wrapped(environments)}
\`.split(/\\s+/).filter(Boolean));
`;
  writeFileSync(new URL('../bin/lib/tex-math-names.ts', import.meta.url), out);
  console.log(`bin/lib/tex-math-names.ts: ${commands.length} commands (${units.length} only as units), ${environments.length} environments (from ${candidates.size} candidate commands)`);
}

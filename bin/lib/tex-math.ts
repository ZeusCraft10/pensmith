// bin/lib/tex-math.ts — the commands of a TeX formula, read as TeX reads
// them, that Pandoc's math reader does not convert.
//
// Pandoc's math reader (texmath) converts a formula only when it knows every
// command in it. Otherwise Pandoc warns and passes the formula on as typed:
// a docx prints the TeX as text, and a pdf or .tex hands it to TeX, which
// runs it. In some argument positions the reader takes a command's letters
// one by one (`\genfrac\input{…}` passes as six one-character delimiters),
// so asking it is not enough: the formula is read here as TeX reads it, and
// each command is looked up in the reader's own vocabulary
// (tex-math-names.ts). The exporter refuses a pdf or .tex of a formula with
// any other command, and the citation grammar reads such a formula as the
// text Pandoc prints. The reader converts siunitx's units only in a unit's
// argument, so the grammar also reads a formula with a unit anywhere else
// as typed (unitsOutsideUnitArgument).

import { MATH_COMMANDS, MATH_ENVIRONMENTS, MATH_UNITS } from './tex-math-names.js';

// A command as TeX reads it: a backslash and every letter after it (a
// control word), or a backslash and the one character after it (a control
// symbol, such as `\\` or `\{`). pdfTeX counts only A-Z and a-z as letters;
// XeTeX and LuaTeX count every letter, so a word runs on through any letter
// here, and one with a letter outside ASCII is on no list.
const TEX_COMMAND = /\\([\p{L}\p{M}]+|[\s\S])/gu;
const LETTER = /^[\p{L}\p{M}]/u;
// What \begin and \end take, as TeX reads it: a name in braces, after any spaces.
const ENVIRONMENT_NAME = /^\s*\{([A-Za-z]+\*?)\}/;

/**
 * Every command in formula `tex`, as TeX reads it, that is not one Pandoc's
 * math reader converts (MATH_COMMANDS), and every \begin or \end whose
 * environment it does not know (MATH_ENVIRONMENTS), in order, each once.
 * The reader is not asked here: in some argument positions it takes a
 * command's letters one by one as arguments (`\genfrac\input{…}` passes it
 * as six one-character delimiters), and TeX then runs a command the reader
 * never read. A comment is read too, so a command after a `%` counts.
 */
export function unlistedMathCommands(tex: string): string[] {
  const out = new Set<string>();
  for (const m of tex.matchAll(TEX_COMMAND)) {
    const name = m[1]!;
    if (!LETTER.test(name)) continue;
    if (name === 'begin' || name === 'end') {
      const env = ENVIRONMENT_NAME.exec(tex.slice(m.index + m[0].length));
      if (!env || !MATH_ENVIRONMENTS.has(env[1]!)) out.add(env ? `\\${name}{${env[1]!}}` : `\\${name}`);
    } else if (!MATH_COMMANDS.has(name)) {
      out.add(`\\${name}`);
    }
  }
  return [...out];
}

// siunitx's commands that take a unit, and which of their braced arguments
// holds it (an option list in brackets may stand before any of them).
const UNIT_ARGUMENT: ReadonlyMap<string, number> = new Map([['si', 1], ['unit', 1], ['SI', 2], ['qty', 2], ['SIrange', 3], ['qtyrange', 3]]);

/** Just past the `}` that closes the group opening at `open`, or the `]` that closes an option list there; -1 if none does. */
function argumentEnd(tex: string, open: number): number {
  let depth = 0;
  for (let i = open; i < tex.length; i += 1) {
    const ch = tex[i]!;
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}' && --depth < 0) return -1;
    if (depth === 0 && ch === (tex[open] === '[' ? ']' : '}')) return i + 1;
  }
  return -1;
}

/** The unit argument of each siunitx command in `tex` that takes one, from its `{` to just past its `}`. */
function unitArguments(tex: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const m of tex.matchAll(TEX_COMMAND)) {
    const which = UNIT_ARGUMENT.get(m[1]!);
    if (which === undefined) continue;
    let at = m.index + m[0].length;
    for (let seen = 0; ;) {
      while (/\s/.test(tex[at] ?? '')) at += 1;
      if (tex[at] !== '{' && tex[at] !== '[') break;
      const end = argumentEnd(tex, at);
      if (end < 0) break;
      if (tex[at] === '{' && ++seen === which) {
        out.push([at, end]);
        break;
      }
      at = end;
    }
  }
  return out;
}

/** Whether offset `at` of `tex` stands in the group that opens at `open` itself, not in a group inside it. */
function directlyIn(tex: string, open: number, at: number): boolean {
  let depth = 0;
  for (let i = open + 1; i < at; i += 1) {
    if (tex[i] === '\\') i += 1;
    else if (tex[i] === '{') depth += 1;
    else if (tex[i] === '}') depth -= 1;
  }
  return depth === 0;
}

/**
 * Every siunitx unit, prefix or power in formula `tex` (MATH_UNITS) that
 * stands anywhere but directly in the unit argument of \SI, \si, \qty,
 * \unit, \SIrange or \qtyrange, in order, each once. Pandoc's math reader
 * converts these only there (`\SI{3}{\metre}`); a formula with one anywhere
 * else (`\metre 10.1234/abcd`) it cannot convert, and Pandoc prints it as
 * typed. unlistedMathCommands takes them for listed wherever they stand.
 */
export function unitsOutsideUnitArgument(tex: string): string[] {
  const args = unitArguments(tex);
  const out = new Set<string>();
  for (const m of tex.matchAll(TEX_COMMAND)) {
    if (!MATH_UNITS.has(m[1]!)) continue;
    if (!args.some(([open, end]) => m.index > open && m.index < end && directlyIn(tex, open, m.index))) out.add(`\\${m[1]!}`);
  }
  return [...out];
}

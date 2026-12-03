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
// text Pandoc prints.

import { MATH_COMMANDS, MATH_ENVIRONMENTS } from './tex-math-names.js';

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

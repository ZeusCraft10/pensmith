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
// as typed (unitsOutsideUnitArgument), and one with a `\\` the reader cannot
// read as a line break or a brace it cannot pair, a `%` comment's taken
// into account (lineBreakOutsideRows). A command that defines a
// command is never listed, whatever the reader does with it (definesCommand).

import { MATH_COMMANDS, MATH_ENVIRONMENTS, MATH_UNITS } from './tex-math-names.js';

// A command, not preceded by an escaped backslash (`\\def` is a line break
// and the letters d, e, f).
export const commandPattern = (names: string): RegExp => new RegExp(String.raw`(?<!\\)(?:\\\\)*\\(?:${names})(?![A-Za-z])`, 'g');

// Pandoc's math reader accepts a definition (\newcommand and its kin)
// without reading the body of a macro the formula does not use, and a
// definition may change a command Pandoc's LaTeX writes after the formula,
// its closing `\)` among them, which then runs the body. So every command
// that defines a command, assigns to TeX's state or builds a command from its
// name is left off the list (scripts/tex-math-names.ts), and the exporter
// refuses a formula holding any command not on it (unlistedMathCommands):
// those the reader does not know too (another version may know them). A
// formula never needs one.
const TEX_DEFINITION = commandPattern(
  [
    '(?:re)?newcommand', 'providecommand', '(?:re)?newenvironment', 'provideenvironment',
    'Declare[A-Za-z]*', '(?:New|Renew|Provide)[A-Za-z]*', 'newif',
    '[gex]?def', '(?:char|mathchar|count|dimen|skip|muskip|toks)def', 'let', 'futurelet',
    'global', 'long', 'outer', 'protected', 'every[a-z]+', 'after(?:group|assignment)',
    'catcode', '[lu]ccode', 'mathcode', 'delcode', 'sfcode',
    'csname', 'expandafter', 'noexpand', 'scantokens',
  ].join('|'),
);

/** Whether TeX `tex` holds a command that defines a command, assigns to TeX's state or builds one from its name. */
export function definesCommand(tex: string): boolean {
  return tex.search(TEX_DEFINITION) !== -1;
}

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

// The environments whose rows Pandoc's math reader breaks at a `\\`: every
// listed one but `equation`, which holds a single row.
const ROW_ENVIRONMENTS: ReadonlySet<string> = new Set([...MATH_ENVIRONMENTS].filter((e) => !/^equation\*?$/.test(e)));
// The listed commands whose `[…]` the reader takes as an option, so a `\\`
// in it is no line break, and where it takes one: each `m` is an argument
// in braces, and an `o` before it one option in brackets, an `O` any number
// of them (\genfrac takes a bracket as a delimiter and what follows as its
// arguments). A bracket anywhere else is a plain one, after the last
// argument above all (`\sqrt{x} [0, 1)`). Where Pandoc prints the formula as
// typed with a plain bracket there too (between \SIrange's arguments, after
// \numrange's), an option is allowed, which errs toward typed.
// tests/tex-math-names.test.ts asks Pandoc.
const OPTION_COMMANDS: ReadonlyMap<string, string> = new Map([
  ['sqrt', 'om'], ['surd', 'om'], ['xleftarrow', 'om'], ['xrightarrow', 'om'], ['hyperref', 'Om'], ['genfrac', 'OmOmOmOmmm'],
  ['SI', 'OmOm'], ['si', 'Om'], ['qty', 'OmOm'], ['unit', 'Om'], ['num', 'Om'], ['numlist', 'Om'], ['numrange', 'OmOmO'],
  ['SIrange', 'OmOmOm'], ['qtyrange', 'OmOmOm'], ['ang', 'Om'],
]);
// The commands whose argument in braces the reader reads as text: a `%`
// there is a percent sign, and a group in it is text too, but `$…$` or
// `\(…\)` in it is math again, where a `%` is a comment.
const TEXT_COMMANDS: ReadonlySet<string> = new Set(['text', 'textrm', 'textbf', 'textit', 'textsf', 'texttt', 'mbox']);
// What \label and \tag (and \tag*) take: their argument as it stands, up to
// the first `}`, a `%`, a `$` or a `{` in it included (so the `}` that would
// close that `{` closes nothing). The group holds the `}`, if there is one.
const AS_IT_STANDS = /\s*\*?\s*\{[^}]*(\})?/y;
// A command as TeX reads it, a brace, a closing bracket, a comment, or a `$`.
const ROW_TOKEN = /\\([\p{L}\p{M}]+|[\s\S])|[{}\]%$]/gu;
// A brace or bracket after any spaces, read where the scan stands.
const ARGUMENT_OPENS = /\s*([{[])/y;
// The end of TeX that may still want an argument: a `^` or `_`, a command,
// or an argument in braces or brackets after one (how many arguments each
// command takes is not known here), but not \end and its environment.
const ARGUMENT_DUE = /(?<!\\)(?:\\\\)*(?:[\^_}\]]|\\[\p{L}\p{M}]+)$/u;
const ENVIRONMENT_ENDS = /(?<!\\)(?:\\\\)*\\end\s*\{[A-Za-z]+\*?\}$/;

/**
 * Whether formula `tex` holds a `\\` that Pandoc's math reader cannot read
 * as a line break, or a brace, bracket or environment it cannot pair, so it
 * cannot convert the formula and Pandoc prints it as typed. The reader breaks
 * a line only between the rows of an environment (ROW_ENVIRONMENTS) or of
 * \substack's argument, and only at their own level: not at the top of a
 * formula, nor in a group, between \left and \right, in an option in brackets
 * or as the argument of ^ or _. Like TeX, it reads `\\ref` as a line break
 * and the letters r, e, f, so in the rows of `aligned` it converts that, and
 * anywhere else it cannot. A `}`, \end or \right that closes nothing open
 * and a group, option or environment still open at the end it cannot read
 * either (a \left still open it can). A `%` is a percent sign in a text
 * command's argument (TEXT_COMMANDS) and in \label's or \tag's, and a comment
 * anywhere else, up to the end of its line, and in `inline` math up to the
 * end of the formula: Pandoc reads an inline formula's line breaks as spaces.
 * A comment that runs to the end of the formula leaves the reader only what
 * stands before it, which is read as typed if it ends where an argument may
 * be due (ARGUMENT_DUE): that errs toward typed after a command that takes
 * none (`\alpha % …`).
 */
export function lineBreakOutsideRows(tex: string, { inline = false } = {}): boolean {
  // The groups open where the scan stands, innermost last: what closes each,
  // whether a `\\` directly in it breaks a row, for an argument of an
  // OPTION_COMMANDS command the arguments that may follow it, and for text,
  // whether math is open in it.
  const open: Array<{ closer: string; rows: boolean; rest?: string; text?: boolean; math?: boolean }> = [];
  const token = new RegExp(ROW_TOKEN);
  // The brace or bracket that opens after any spaces where the scan stands.
  const opener = (): { ch: string; end: number } | null => {
    ARGUMENT_OPENS.lastIndex = token.lastIndex;
    const next = ARGUMENT_OPENS.exec(tex);
    return next ? { ch: next[1]!, end: ARGUMENT_OPENS.lastIndex } : null;
  };
  // Open the argument of a command that stands here, of those its signature
  // says may still come (OPTION_COMMANDS).
  const argumentNext = (signature: string): void => {
    for (let sig = signature; sig !== ''; sig = sig.slice(1)) {
      const option = sig[0] !== 'm';
      const next = opener();
      if (next?.ch === (option ? '[' : '{')) {
        token.lastIndex = next.end;
        open.push({ closer: option ? ']' : '}', rows: false, rest: sig[0] === 'O' ? sig : sig.slice(1) });
        return;
      }
      // An argument not in braces is one token, whose end is not read here.
      if (!option) return;
    }
  };
  // Whether `closer` closes the innermost group, which it then closes. A `]`
  // that does not is a plain bracket.
  const close = (closer: string): boolean => {
    if (open.at(-1)?.closer !== closer) return false;
    const { rest } = open.pop()!;
    if (rest !== undefined) argumentNext(rest);
    return true;
  };
  for (let m = token.exec(tex); m; m = token.exec(tex)) {
    const name = m[1];
    const top = open.at(-1);
    const inText = top?.text === true && top.math !== true;
    if (m[0] === '%') {
      if (inText) continue;
      const end = inline ? -1 : tex.indexOf('\n', m.index);
      if (end >= 0) {
        token.lastIndex = end;
        continue;
      }
      const before = tex.slice(0, m.index).trimEnd();
      if (tex.slice(m.index + 1).trim() !== '' && ARGUMENT_DUE.test(before) && !ENVIRONMENT_ENDS.test(before)) return true;
      break;
    } else if (m[0] === '$') {
      if (top?.text === true) top.math = !top.math;
    } else if (name === undefined) {
      if (m[0] === '{') open.push({ closer: '}', rows: false, text: inText });
      else if (m[0] === ']') close(']');
      else if (top?.math === true || !close('}')) return true;
    } else if (name === '(' || name === ')') {
      if (top?.text === true) top.math = name === '(';
    } else if (name === '\\') {
      let before = m.index;
      while (before > 0 && /\s/.test(tex[before - 1]!)) before -= 1;
      if (top?.rows !== true || tex[before - 1] === '^' || tex[before - 1] === '_') return true;
    } else if (name === 'begin' || name === 'end') {
      const env = ENVIRONMENT_NAME.exec(tex.slice(token.lastIndex));
      if (env) token.lastIndex += env[0].length;
      const closer = `end{${env?.[1] ?? ''}}`;
      if (name === 'begin') open.push({ closer, rows: env !== null && ROW_ENVIRONMENTS.has(env[1]!) });
      else if (!close(closer)) return true;
    } else if (name === 'left') {
      open.push({ closer: 'right', rows: false });
    } else if (name === 'right') {
      if (!close('right')) return true;
    } else if (name === 'substack') {
      // Only a braced argument holds rows; a bracket after it is read as text.
      const next = opener();
      if (next?.ch === '{') {
        token.lastIndex = next.end;
        open.push({ closer: '}', rows: true });
      }
    } else if (TEXT_COMMANDS.has(name)) {
      const next = opener();
      if (next?.ch === '{') {
        token.lastIndex = next.end;
        open.push({ closer: '}', rows: false, text: true });
      }
    } else if (name === 'label' || name === 'tag') {
      AS_IT_STANDS.lastIndex = token.lastIndex;
      const argument = AS_IT_STANDS.exec(tex);
      if (argument) {
        if (argument[1] === undefined) return true;
        token.lastIndex = AS_IT_STANDS.lastIndex;
      }
    } else {
      const signature = OPTION_COMMANDS.get(name);
      if (signature !== undefined) argumentNext(signature);
    }
  }
  return open.some((g) => g.closer !== 'right');
}

// siunitx's commands that take a unit, and which of their braced arguments
// holds it (an option list in brackets may stand before any of them).
const UNIT_ARGUMENT: ReadonlyMap<string, number> = new Map([['si', 1], ['unit', 1], ['SI', 2], ['qty', 2], ['SIrange', 3], ['qtyrange', 3]]);

/** Just past the `}` that closes the group opening at `open`, or the `]` that closes an option list there; -1 if none does. */
export function argumentEnd(tex: string, open: number): number {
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

/**
 * The offset of each command in `tex` that stands directly in the unit
 * argument of a siunitx command that takes one, not in a group inside it.
 */
function commandsInUnitArguments(tex: string): Set<number> {
  const out = new Set<number>();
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
        let depth = 0;
        for (let i = at + 1; i < end - 1; i += 1) {
          if (tex[i] === '\\') {
            if (depth === 0) out.add(i);
            i += 1;
          } else if (tex[i] === '{') depth += 1;
          else if (tex[i] === '}') depth -= 1;
        }
        break;
      }
      at = end;
    }
  }
  return out;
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
  const direct = commandsInUnitArguments(tex);
  const out = new Set<string>();
  for (const m of tex.matchAll(TEX_COMMAND)) if (MATH_UNITS.has(m[1]!) && !direct.has(m.index)) out.add(`\\${m[1]!}`);
  return [...out];
}

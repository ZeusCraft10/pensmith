// bin/lib/verify/work-match.ts — does a bibliography entry describe the work a
// registry returned for its identifier?
//
// A DOI that resolves proves the DOI exists, not that the entry citing it is
// right: an entry can carry a real DOI with another paper's title, an invented
// co-author or the wrong year, and all of that is printed in the reference
// list. So Pass 1 compares the entry with the registry's record:
//
//   title    the same words in the same order, after markup, entities, case,
//            punctuation, hyphenation and British/US spelling are set aside;
//            a missing subtitle on either side is fine; every number and roman
//            numeral must match ("Part I" is not "Part II", "K-12" not "K-13"),
//            but one a title prints apart from its word ("CO 2") is the same
//            number when the other prints it inside the word ("CO2");
//            a formula is read as it prints, whether TeX ($B^0_s\to\mu^+\mu^-$),
//            MathML or text ("Bs0 →µ+µ−"), and a different formula is a
//            different title ($\sqrt{s}=8$ is not 7 TeV);
//            a stopword may be left out but not swapped for another ("to"
//            for "from"); one slip (two letters swapped, one left out) is
//            forgiven in a word of seven letters or more, but not one letter
//            in place of another, which is how "conformation" becomes
//            "confirmation";
//   authors  the first author is the record's first author, and every other
//            author the entry names is an author of the work; surnames are
//            compared without particles ("van der Walt" is "Walt"), and
//            corporate authors by their distinctive words, never with a
//            person's surname; a consortium the registry lists only by its
//            people is its author when it calls itself one and the work's
//            title names it: in capitals (ATLAS), as the acronym of title
//            words (GBD), or printed whole as a name of two words or more,
//            backed by capitals of its own in a sentence-case title (the
//            Global Burden of Disease Study 2013) or by a consortium-sized
//            list of people (Daya Bay's 271, under a Title Case title);
//   year     within one year of a year the record gives (online-first and
//            print dates differ), or any year up to the latest version's for
//            a record that names every version of a work (a Zenodo concept
//            DOI), whose first release it does not date;
//   journal  for a journal article, the entry's journal shares a word or an
//            abbreviation with the record's. This catches a different journal,
//            not a sister one: "Nature" passes for "Nature Physics", "Cell"
//            for "Cell Reports" and "Phys. Rev." for any Physical Review
//            journal, because a stricter test would block the many real ways
//            proceedings and long journal names are written.
//
// Raw string similarity was the wrong tool: Jaro-Winkler on whole titles let
// sibling papers that differ by one word through, and blocked real ones whose
// registry title carried <i> tags or whose surname had a particle.

import { CHARACTER_REFERENCE, decodeEntities as readReference } from '../csl-html.js';
import { levenshtein } from '../fuzzy.js';
import { nfkcNormalize } from '../normalize.js';
import { cslDateYear, cslNames, firstString, namesVolumeOrEdition, NAMESPACE_PREFIX, SCRIPT_INDENTATION, SCRIPT_NAME, str, TAG_END, wholeTitle, type WorkName, type WorkRecord } from '../sources/work-record.js';
import { TEXT_COMMANDS } from '../tex-math.js';
import { oneLine } from './verdict-rows.js';

/** What a bibliography entry says about the work it cites. */
export interface ClaimedWork {
  title: string;
  /**
   * Another reading of the same title, when `title` is one of two: a title
   * with dollars in it is a formula to a TeX reader and plain text to
   * citation-js, and nothing in the field says which the author meant ("The
   * $100 {Laptop} in US$ terms"). The entry names the record's work when
   * either reading is its title, and the second is looked at only when the
   * first is not.
   */
  alsoTitle?: string;
  /** The entry's authors, or its editors when it has no authors. */
  authors: WorkName[];
  year?: number;
  venue?: string;
  /** The `collaboration` field of the entry, as typed: the group a paper by a collaboration is cited under. */
  collaboration?: string;
}

/** The fields of a bibliography entry, as citation-js reads it (CSL-JSON), that say which work it cites. */
export interface CitedEntry {
  title?: string | string[];
  author?: unknown;
  editor?: unknown;
  issued?: unknown;
  'container-title'?: unknown;
}

/**
 * What the entry says about the work: title, authors (or editors), year, journal,
 * and, from the entry's raw BibTeX `fields` (which CSL-JSON does not carry), its collaboration.
 * Code that checks an entry reads it with claimedFromEntry (claimed-work.ts),
 * which reads the title as well; this is the part of that reading that needs
 * no parser.
 */
export function claimedWork(entry: CitedEntry, fields?: Readonly<Record<string, string>>): ClaimedWork {
  const authors = cslNames(entry.author);
  const claimed: ClaimedWork = {
    title: firstString(entry.title) ?? '',
    authors: authors.length > 0 ? authors : cslNames(entry.editor),
  };
  const year = cslDateYear(entry.issued);
  if (year !== undefined) claimed.year = year;
  const venue = firstString(entry['container-title']);
  if (venue) claimed.venue = venue;
  const collaboration = str(fields?.['collaboration']);
  if (collaboration) claimed.collaboration = collaboration;
  return claimed;
}

export interface WorkMatch {
  ok: boolean;
  /** What does not match, one plain sentence each. */
  problems: string[];
  /** Notes that do not block (a check the record gave nothing to run against). */
  notes: string[];
  /** Share of the title's content words that matched, 0..1. */
  titleScore: number;
  /** Share of the entry's authors found among the work's authors, 0..1; null when no author was compared with anyone. */
  authorScore: number | null;
}

// ---------------------------------------------------------------------------
//   Text normalization
// ---------------------------------------------------------------------------

// The names a title reads its own way: every dash is a hyphen, every quote a
// plain one, and a non-breaking or thin space an ordinary space. Any other
// name is read as the library reads it when it stores a registry's text (every
// name HTML5 defines, and the same pattern of a reference), so the entry it
// writes and the record Pass 1 compares it with give the same letters and digits.
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-',
  minus: '-', hellip: '...', lsquo: "'", rsquo: "'", ldquo: '"', rdquo: '"', thinsp: ' ',
};

// The library's decoder reads the rest: a numeric reference and any other
// name. It returns a reference that names no character (`&#0;`, `&bogus;`) as
// typed, which a decoded one never is, and this reads that as a space.
function decodeEntities(s: string): string {
  return s.replace(CHARACTER_REFERENCE, (m, g: string) => {
    const read = NAMED_ENTITIES[g.toLowerCase()] ?? readReference(m);
    return read === m ? ' ' : read;
  });
}

// The grammar of a tag, written once for every reader of it (TAG_END is in
// work-record.ts, where the library's own reader of it lives): stripMarkup, the
// check for a script tag below and the cut of a retraction label. A tag's
// closing slash is read one way only ("<br />" is a space and a slash that its
// attributes hold, "<br/>" a slash on its own), so a run of tags that is
// followed by a failure is not retried once per way to read each of them.
// Only ANY_TAG captures the name, which tagText reads. TAG, which sits inside
// the starred group of PRINTED_LABEL, holds no capture group: V8 saves and
// clears a group on every iteration of a loop, which would cost the cut of a
// label from a very long title its stack well before the title is as long as
// the one it could read.
const TAG_NAME = String.raw`[A-Za-z][\w:.-]*`;
const TAG = String.raw`<\/?${TAG_NAME}${TAG_END}`;
const ANY_TAG = new RegExp(String.raw`<\/?(${TAG_NAME})${TAG_END}`, 'g');

// A sub- or superscript prints as part of the word it is attached to:
// CO<sub>2</sub> is CO2, as the Unicode CO₂ a bibliography may hold reads
// under NFKC. Its tags join under any namespace prefix, or chain of them
// (<jats:sub>, or the <ns1:sub> a generic XML serialiser writes); any other
// tag is a word break. SCRIPT_NAME and SCRIPT_INDENTATION are in work-record.ts.
const SCRIPT_TAG = new RegExp(`^${SCRIPT_NAME}$`, 'i');

// Pass 1 reads the indentation SCRIPT_INDENTATION finds as nothing at all.
const withoutIndentation = (white: string): string => (/[\r\n]/.test(white) ? '' : white);

const tagText = (_m: string, name: string): string => (SCRIPT_TAG.test(name) ? '' : ' ');

// A formula in MathML is one run of symbols: `<mml:mi>J</mml:mi><mml:mo>/</mml:mo>
// <mml:mi>ψ</mml:mi>` prints "J/ψ", and the line breaks and indentation between
// its elements are the XML's, not spaces. `<mml:mspace/>` is a space, and a space
// that a text node holds is its own. The same tags outside a formula are word
// breaks, as every other tag is.
const MATH_NAME = new RegExp(`^${NAMESPACE_PREFIX}math$`, 'i');
const SPACE_NAME = new RegExp(`^${NAMESPACE_PREFIX}mspace$`, 'i');
const MATH_TAG = new RegExp(String.raw`(<\/?${NAMESPACE_PREFIX})math(?=[\s/>])`, 'gi');

/**
 * `s` with each MathML formula replaced by its text, in one run. The tags are
 * read one after the other, so a long title is read once. A formula that is
 * never closed is left as it was written.
 */
function formulasAsText(s: string): string {
  let out = '';
  let copied = 0; // the first character of `s` not yet copied or replaced
  let depth = 0;
  let from = 0; // where the last tag inside the formula ended
  let formula = '';
  for (const m of s.matchAll(ANY_TAG)) {
    const tag = m[0];
    const name = m[1]!;
    const start = m.index!;
    const closing = tag[1] === '/';
    const selfClosing = tag.endsWith('/>');
    const math = MATH_NAME.test(name);
    if (depth === 0) {
      if (!math || closing || selfClosing) continue;
      out += s.slice(copied, start);
      copied = start; // an unclosed formula is copied from here, as it was written
      depth = 1;
      formula = '';
    } else {
      const text = s.slice(from, start);
      formula += /\S/.test(text) ? text : '';
      if (math && !selfClosing) depth += closing ? -1 : 1;
      else if (!closing && SPACE_NAME.test(name)) formula += ' ';
      if (depth === 0) {
        out += formula;
        copied = start + tag.length;
      }
    }
    from = start + tag.length;
  }
  return out + s.slice(copied);
}

/**
 * `title` with its MathML formulas read as any other markup is, each element a
 * word break ("Λ b 0 → J / ψ"): how OpenAlex prints a formula, and how an
 * entry that copied it types it. A title is read this way too, beside the
 * formula as one run, so an entry typed either way is the registry's title.
 */
const formulasApart = (title: string): string => title.replace(MATH_TAG, '$1mrow');

/**
 * `s` without comments and tags. A sub- or superscript tag goes without a
 * trace and any other tag leaves a space. With `joinScripts` the indentation
 * beside a script tag goes too, so the script joins its word.
 */
function withoutTags(s: string, joinScripts: boolean): string {
  const bare = formulasAsText(s.replace(/<!--[\s\S]*?-->/g, ' '));
  return (joinScripts ? bare.replace(SCRIPT_INDENTATION, withoutIndentation) : bare).replace(ANY_TAG, tagText);
}

/**
 * `s` without HTML, JATS or MathML tags, comments and entities. Crossref titles
 * carry `<i>Escherichia coli</i>`, `CO<sub>2</sub>` and whole `<mml:math>`
 * blocks; citation-js turns `\textit{}` into `<i>` and `\textsubscript{}` into
 * `<sub>`. Only tag-shaped text is removed, so "p < 0.05" keeps its words.
 * The tag grammar is wider than csl-html.ts's MARKUP_TAG: a name may hold
 * colons anywhere (`<ns:_x>`, `<x:1>`), so a label such as "RETRACTED:"
 * behind such a tag is still read.
 */
export function stripMarkup(s: string): string {
  return decodeEntities(withoutTags(s, true));
}

// A formula in a title that TeX would set: LaTeX's `\(…\)`, or `$…$`, which it is
// only as Pandoc reads it: not an escaped dollar, a non-space right after the
// opening one and right before the closing one, and no digit after the closing
// one ("from $5 to $10" holds no formula). A formula is short, and may be
// wrapped onto the next line by a BibTeX tool but not across a blank one.
const MATH_SPAN = /\\\(((?:\\[^]|[^\\]){1,200}?)\\\)|\\[^]|\$(?=\S)((?:\\[^]|\n(?![ \t\r]*\n)|[^$\\\n]){1,200})(?<!\s)\$(?!\d)/g;
// What marks the body of a formula as TeX; a body with none is its own text.
const TEX_MARKER = /[\\^_{}]/;

const GREEK_LETTERS: Readonly<Record<string, string>> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ',
  vartheta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', varpi: 'π', rho: 'ρ',
  varrho: 'ρ', sigma: 'σ', varsigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ',
  omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ',
  Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
};
// The symbols a registry prints as characters. A symbol is no word, so no title token is one.
const TEX_SYMBOLS: Readonly<Record<string, string>> = {
  to: '→', rightarrow: '→', longrightarrow: '→', Rightarrow: '→', mapsto: '→', leftarrow: '←', gets: '←',
  longleftarrow: '←', leftrightarrow: '↔', pm: '±', mp: '∓', times: '×', cdot: '·', leq: '≤', le: '≤', geq: '≥',
  ge: '≥', approx: '≈', sim: '∼', infty: '∞', ell: 'ℓ', hbar: 'ħ',
};
// The commands that print a word, which a plain spelling of the title writes as
// that word ("O(n log n)", "x in R^n"): the names of operators and the relation
// "in". Each is set apart from the symbols around it, as TeX sets it. Any other
// command is a symbol or a style, and prints no word.
const TEX_WORDS: Readonly<Record<string, string>> = Object.fromEntries([
  ...[
    'log', 'ln', 'lg', 'exp', 'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'sinh', 'cosh', 'tanh', 'coth', 'arcsin', 'arccos',
    'arctan', 'max', 'min', 'sup', 'inf', 'lim', 'liminf', 'limsup', 'det', 'dim', 'ker', 'gcd', 'deg', 'arg', 'Pr', 'hom',
    'mod', 'in',
  ].map((name) => [name, name] as const),
  ['bmod', 'mod'], ['pmod', 'mod'],
]);
// The spacing a formula prints: a thin space, a quad, a forced line break.
const TEX_SPACES: ReadonlySet<string> = new Set([',', ';', ':', ' ', '\\', 'quad', 'qquad', 'enspace', 'thinspace', 'medspace', 'thickspace']);
// The commands that set their argument as text, in which a space is a space.
const TEX_TEXT: ReadonlySet<string> = new Set([...TEXT_COMMANDS, 'textnormal', 'textup', 'hbox']);
const TEX_NAME = /[A-Za-z]+\s*/y;
// What each command that prints something prints. The three tables above share
// no name, and a Map holds no name every object has ("constructor").
const TEX_PRINTS: ReadonlyMap<string, string> = new Map([
  ...Object.entries(GREEK_LETTERS),
  ...Object.entries(TEX_SYMBOLS),
  ...Object.entries(TEX_WORDS).map(([name, word]) => [name, ` ${word} `] as const),
]);

/** Whether a command prints nothing of its own, so that the group after it is what it sets (`\mathrm{s}`, `\hat{p}`). */
const printsNothing = (name: string): boolean =>
  name !== 'sqrt' && !TEX_TEXT.has(name) && !TEX_SPACES.has(name) && !TEX_PRINTS.has(name);

/** The command name that starts at `at`, just after its backslash, and where it ends, the space after it included; null for `\,` and the like. */
function commandNameAt(tex: string, at: number): { name: string; end: number } | null {
  TEX_NAME.lastIndex = at;
  const found = TEX_NAME.exec(tex);
  return found ? { name: found[0].trim(), end: at + found[0].length } : null;
}

/** A formula's body and where the reader of it is. */
interface TexReader {
  tex: string;
  at: number;
}

const skipSpace = (r: TexReader): void => {
  while (/\s/.test(r.tex[r.at] ?? '')) r.at++;
};

/**
 * One piece of a formula: a character, a `{group}`, or a command and what it
 * prints. A command that prints nothing is dropped and its argument stays, so
 * `\mathrm{CO}` and `\hat{p}` read "CO" and "p". What comes out holds no
 * character that TeX, BibTeX or markup reads as one, so it can be set into a
 * title again.
 */
function texAtom(r: TexReader, text: boolean): string {
  const c = r.tex[r.at++];
  if (c === undefined || c === '}') return '';
  if (c === '{') return texRun(r, text, true);
  if (c === '\\') return texCommand(r);
  if (c === '~') return ' ';
  if (text) return /[\n\r\t]/.test(c) ? ' ' : /[$%#&_^<>]/.test(c) ? '' : c;
  return /[\s$%#&<>]/.test(c) ? '' : c;
}

function texCommand(r: TexReader): string {
  const command = commandNameAt(r.tex, r.at);
  if (!command) {
    const symbol = r.tex[r.at++] ?? '';
    return TEX_SPACES.has(symbol) ? ' ' : '';
  }
  r.at = command.end;
  const { name } = command;
  if (TEX_TEXT.has(name)) return texAtom(r, true);
  if (name === 'sqrt') {
    if (r.tex[r.at] === '[') r.at = r.tex.indexOf(']', r.at) + 1 || r.tex.length;
    return `√${texArgument(r)}`;
  }
  if (TEX_SPACES.has(name)) return ' ';
  return TEX_PRINTS.get(name) ?? '';
}

/**
 * What a `_`, a `^` or a root sign takes: a group, a command, or one character.
 * A command that prints nothing of its own takes the group after it with it,
 * as `_\mathrm{s}` is the subscript "s", not the base that comes next.
 */
function texArgument(r: TexReader): string {
  skipSpace(r);
  if (r.tex[r.at] === '}') return '';
  const next = r.tex[r.at] === '\\' ? commandNameAt(r.tex, r.at + 1) : null;
  const style = next !== null && printsNothing(next.name);
  const argument = texAtom(r, false);
  if (!style) return argument;
  skipSpace(r);
  return r.tex[r.at] === '{' ? argument + texAtom(r, false) : argument;
}

/**
 * A formula as it prints, up to the `}` that closes a group. A base's
 * subscript comes before its superscript whichever order was typed, the way a
 * registry prints them: `B^0_s` and `B_s^0` are both "Bs0". The spaces a
 * formula is typed with are nothing, as TeX sets it, except where a command
 * sets one.
 */
function texRun(r: TexReader, text: boolean, group: boolean): string {
  let out = '';
  while (r.at < r.tex.length) {
    if (r.tex[r.at] === '}') {
      r.at++;
      if (group) return out;
      continue;
    }
    if (text) {
      out += texAtom(r, true);
      continue;
    }
    const script = r.tex[r.at] === '_' || r.tex[r.at] === '^';
    const base = script ? '' : texAtom(r, false);
    let sub = '';
    let sup = '';
    for (;;) {
      skipSpace(r);
      const mark = r.tex[r.at];
      if (mark !== '_' && mark !== '^') break;
      r.at++;
      if (mark === '_') sub += texArgument(r);
      else sup += texArgument(r);
    }
    // A word (an operator) is set apart from its scripts as well: "log 2 n".
    out += base.length > 2 && base.startsWith(' ') && base.endsWith(' ') && sub + sup !== '' ? `${base}${sub}${sup} ` : base + sub + sup;
  }
  return out;
}

const readTex = (body: string): string => texRun({ tex: body, at: 0 }, false, false).replace(/ {2,}/g, ' ');

/**
 * `s` with `read(body, whole)` in place of each formula, `whole` being the
 * formula as it was typed, delimiters and all; an escaped character stays as it was.
 */
function replaceFormulas(s: string, read: (body: string, whole: string) => string): string {
  return s.replace(MATH_SPAN, (m, parens: string | undefined, dollars: string | undefined) => {
    const body = parens ?? dollars;
    return body === undefined ? m : read(body, m);
  });
}

/**
 * `s` with each TeX formula read as it prints. arXiv and DataCite keep the
 * authors' TeX in a title (CO$_2$, $^{13}$C, $B^0_s\to\mu^+\mu^-$), where a
 * registry prints "CO2", "13C" and "Bs0 →µ+µ−", and a bibliography types it
 * the same way. A body with no TeX in it is left as it was, less its dollars.
 */
const texMath = (s: string): string => replaceFormulas(s, (body) => (TEX_MARKER.test(body) ? readTex(body) : body));

/**
 * The raw `title` field of a BibTeX entry with each formula that holds TeX
 * replaced by the text it prints, or null when it holds none. citation-js reads
 * a formula as it can, which is not as it prints: `\Lambda_b^0 \to J/\psi K^- p`
 * becomes "Λ<sub>b</sub>⁰ \to J/ψK⁻ p" and `\sqrt{s}=7` becomes "\sqrts=7". The
 * rest of the field, with its accents and braces, is left for citation-js.
 */
export function texMathTitle(raw: string): string | null {
  const title = replaceFormulas(raw, (body, whole) => (TEX_MARKER.test(body) ? readTex(body) : whole));
  return title === raw ? null : title;
}

/** `s` as plain text: markup removed, TeX formulas read, NFKC-normalized. */
const plain = (s: string): string => nfkcNormalize(stripMarkup(texMath(s)));

/**
 * `s` with each `$…$` formula's scripts attached and its commands left in the
 * text, to be read as the words they are named: "L$^\infty$" is "L\infty", as
 * the same title typed without its dollars ("L^\infty") is. A title is read
 * this way beside the way the formula prints, so a formula in dollars is the
 * title of an entry or a record that typed the same commands as words.
 */
const commandsAsWords = (s: string): string =>
  s.replace(/\$([^$\n]{1,200})\$/g, (_m, body: string) =>
    body.replace(/\\(?:mathrm|mathit|mathbf|mathsf|textrm|text|rm)\b\s*/g, '').replace(/[_^{}]/g, ''));

/**
 * `title` as it is read, and on one line, and with its MathML formulas apart,
 * when each reads differently. A registry's pretty-printed title
 * ("C\n  <sub>4</sub>\n  F\n  <sub>7</sub>\n  N") is the formula "C4F7N" with its
 * indentation dropped. The library keeps the same title on one line
 * ("C <sub>4</sub> F <sub>7</sub> N") and OpenAlex prints it "C 4 F 7 N", and it
 * prints a MathML formula the same way ("B s 0"), so an entry may hold it
 * either way, and either way is the registry's title. A title with a TeX
 * formula is read with its commands as words too. A title that two readings
 * make of one run of tokens is one reading.
 */
function readings(title: string): string[] {
  const candidates = new Set<string>();
  for (const whole of [title, formulasApart(title)]) {
    for (const reading of [whole, oneLine(whole)]) {
      candidates.add(reading);
      candidates.add(commandsAsWords(reading));
    }
  }
  // A title that no reading changes is tokenized by the caller alone.
  if (candidates.size === 1) return [title];
  const read = new Map<string, string>();
  for (const reading of candidates) {
    const key = tokens(reading).join(' ');
    if (!read.has(key)) read.set(key, reading);
  }
  return [...read.values()];
}

// A retraction label's words, with `gap` standing wherever the text may hold
// space between them.
const retractionLabel = (gap: string): RegExp =>
  new RegExp(String.raw`^${gap}*(?:retracted|withdrawn)(?:${gap}+article)?${gap}*[:：]\s*`, 'i');

/**
 * "RETRACTED: …", "Retracted Article: …", "WITHDRAWN: …", in any case, after
 * any markup is stripped, as Elsevier, Springer and others relabel a retracted
 * work. A notice's own title ("Retraction: …", "Retraction notice to …") is
 * not a label and does not match. bin/lib/verify/retraction.ts reads the label
 * as a retraction.
 */
export const RETRACTION_LABEL = retractionLabel(String.raw`\s`);

// A label cut from the title as it was printed: any markup or comment may stand
// around its words, but not an entity, which only stripMarkup decodes. A tag
// is read as TAG reads it.
const MARKUP_OR_SPACE = String.raw`(?:\s|<!--(?:(?!-->)[\s\S])*-->|${TAG})`;
const PRINTED_LABEL = retractionLabel(MARKUP_OR_SPACE);

/**
 * `title` without a leading retraction label, so the label is not read as a
 * title mismatch. The rest of the title stays as it was printed, line breaks
 * and sub- and superscript tags in it, because the comparison reads such a
 * title two ways (with the registry's indentation dropped, and on one line)
 * and a title that had been through stripMarkup has only the first. It is
 * markup for the caller to strip: a closing tag that belonged to the label
 * ("<i>RETRACTED:</i> A study") stays in front of what is left.
 */
export function withoutRetractionLabel(title: string): string {
  if (!RETRACTION_LABEL.test(stripMarkup(title))) return title;
  const printed = title.replace(PRINTED_LABEL, '');
  if (printed !== title) {
    // A title that reads differently when read a second time (markup typed
    // as character references, "&amp;amp;") was read twice over, once here
    // and once by the comparison, and an entry matched it that way; it still
    // is, by the path below.
    const once = stripMarkup(printed);
    if (stripMarkup(once) === once) return printed;
  }
  // A label that only reads as one once the entities are decoded, or a title
  // typed twice over: the tags go and the line breaks stay, so a break beside
  // a script tag is not told from the publisher's spacing.
  return decodeEntities(withoutTags(title, false)).replace(RETRACTION_LABEL, '');
}

const GREEK: Readonly<Record<string, string>> = {
  α: 'alpha', β: 'beta', γ: 'gamma', δ: 'delta', ε: 'epsilon', ζ: 'zeta', η: 'eta', θ: 'theta',
  ι: 'iota', κ: 'kappa', λ: 'lambda', μ: 'mu', ν: 'nu', ξ: 'xi', ο: 'omicron', π: 'pi', ρ: 'rho',
  σ: 'sigma', ς: 'sigma', τ: 'tau', υ: 'upsilon', φ: 'phi', χ: 'chi', ψ: 'psi', ω: 'omega',
};

// Scripts written without spaces between words: each character is a token, so
// two titles in them are compared character by character.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
// One unspaced character, or a run of anything else.
const UNSPACED_PARTS = new RegExp(`${UNSPACED.source}|[^${UNSPACED.source.slice(1, -1)}]+`, 'gu');

/** Lowercase word and number tokens of `s`, markup and punctuation removed. */
function tokens(s: string): string[] {
  let t = plain(s).toLowerCase();
  t = t.replace(/[αβγδεζηθικλμνξοπρσςτυφχψω]/g, (c) => ` ${GREEK[c] ?? c} `);
  t = t.replace(/√/g, ' sqrt ');
  t = t.replace(/&/g, ' and ').replace(/['’`]/g, '');
  // Runs of unspaced script split into characters; Latin runs stay whole.
  return t.split(/[^\p{L}\p{N}]+/u).filter(Boolean).flatMap((w) => w.match(UNSPACED_PARTS) ?? []);
}

const ROMAN = /^(?=[ivxl]+$)l?x{0,3}(?:ix|iv|v?i{0,3})$/;
const ROMAN_VALUE: Readonly<Record<string, number>> = { i: 1, v: 5, x: 10, l: 50 };

function romanToNumber(t: string): number {
  let n = 0;
  for (let i = 0; i < t.length; i++) {
    const v = ROMAN_VALUE[t[i]!]!;
    const next = ROMAN_VALUE[t[i + 1] ?? ''] ?? 0;
    n += v < next ? -v : v;
  }
  return n;
}

// British spellings that neither the general rules below nor the typo
// allowance reach: a letter in place of another ("defence", "sceptic"), which
// is never forgiven as a typo; a word too short for the typo allowance
// ("grey", "fibre"); or more than one letter ("sulphur", "programme").
// Without them a correct citation in the other spelling is MIS-CITED.
const SPELLING_VARIANTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(defen|offen|licen|preten)c/, '$1s'], // defence, offences, licensed, pretence
  [/^practis/, 'practic'], // practise, practising
  [/^artefact/, 'artifact'],
  [/^sceptic/, 'skeptic'],
  [/^leuco/, 'leuko'], // leucocyte, leucopenia
  [/^mollusc/, 'mollusk'],
  [/^enquir/, 'inquir'],
  [/^despatch/, 'dispatch'],
  [/^grey/, 'gray'], // grey matter, greyscale
  [/sulph/, 'sulf'], // sulphur, disulphide
  [/^fibre/, 'fiber'],
  [/^plough/, 'plow'],
  [/^programme(s?)$/, 'program$1'],
  [/^ageing$/, 'aging'],
  [/^haem(s?)$/, 'heme$1'],
];

/**
 * The comparison key of a title word: roman numerals as numbers, and British
 * and US spellings and plurals folded together, so "Modelling tumours" and
 * "modeling tumor" agree while "increase" and "decrease" do not.
 */
function wordKey(word: string): string {
  const t = word === 'vs' ? 'versus' : word;
  if (ROMAN.test(t)) return String(romanToNumber(t));
  if (/^\d+$/.test(t) || UNSPACED.test(t)) return t;
  let k = t;
  for (const [uk, us] of SPELLING_VARIANTS) k = k.replace(uk, us);
  k = k
    .replace(/our/g, 'or')
    // -ise and -yse before any ending they take: organisational, recognisable, analysable.
    .replace(/([iy])s(e[ds]?|ing|ers?|ations?|ational(?:ly)?|abl[ey]|abilit(?:y|ies))$/, '$1z$2')
    .replace(/ll(ed|ing|er|ers)$/, 'l$1')
    .replace(/tre(s?)$/, 'ter$1')
    .replace(/ogue$/, 'og')
    .replace(/ae|oe/g, 'e');
  if (k.length > 3 && k.endsWith('s') && !k.endsWith('ss')) k = k.slice(0, -1);
  return k;
}

/**
 * `a` and `b` differ by one slip of the keyboard: two adjacent letters
 * swapped, or one letter left out or added. One letter typed in place of
 * another is not a slip here: it turns real words into other real ones
 * ("conformation" and "confirmation", "afferent" and "efferent").
 */
function oneSlip(a: string, b: string): boolean {
  if (a.length === b.length) {
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    return i + 1 < a.length && a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  if (l.length - s.length !== 1) return false;
  let i = 0;
  while (i < s.length && s[i] === l[i]) i++;
  return s.slice(i) === l.slice(i + 1);
}

/** Two word keys name the same word: equal, or one slip apart in a long word. */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (/\d/.test(a) || /\d/.test(b) || a.length < 7 || b.length < 7) return false;
  return oneSlip(a, b);
}

// Words a title can gain or lose without becoming another title.
const TITLE_STOPWORDS: ReadonlySet<string> = new Set([
  'a', 'an', 'the', 'of', 'and', 'or', 'in', 'on', 'at', 'for', 'to', 'with', 'by', 'from', 'as',
  'via', 'into', 'its', 'de', 'la', 'le', 'les', 'el', 'der', 'die', 'das', 'und', 'et', 'du', 'des',
]);
// Stopwords that may also stand in for one another ("A theory" and "The
// theory"). Any other stopword may be left out, but swapping it for another
// changes the title ("Learning to rank", "Learning from rank").
const ARTICLES: ReadonlySet<string> = new Set(['a', 'an', 'the', 'la', 'le', 'les', 'el', 'der', 'die', 'das']);
// The word a symbol is read as. A registry prints the root of a formula as the
// element and no sign in its text (MathML's msqrt), or as the sign "√", and an
// entry types "sqrt" or "√", so the word may be on either side or on neither:
// it is no content word, and it takes the place of no other word.
const SYMBOL_WORDS: ReadonlySet<string> = new Set(['sqrt']);

// ---------------------------------------------------------------------------
//   Titles
// ---------------------------------------------------------------------------

interface TitleAlignment {
  /** Content words on either side left without a counterpart, plus stopwords swapped for others. */
  unmatched: number;
  content: number;
}

// Which sides have left a stopword (other than an article) unmatched since
// the last pair of matched words.
const SKIP_A = 1;
const SKIP_B = 2;

/**
 * Align two titles word by word. Words match 1:1, or one word matches two
 * adjacent words joined ("pretraining" and "pre-training", "alphasynuclein"
 * and "alpha synuclein"). A stopword may go unmatched; a content word may not.
 * Between two matched words, stopwords left out on both sides are one
 * stopword swapped for another, which counts as an unmatched word, unless
 * they are articles.
 */
function alignTitles(a: string[], b: string[]): TitleAlignment {
  const n = a.length;
  const m = b.length;
  const ka = a.map(wordKey);
  const kb = b.map(wordKey);
  // The keys of each word joined with the next one.
  const ka2 = a.map((w, i) => (i + 1 < n ? wordKey(w + a[i + 1]!) : ''));
  const kb2 = b.map((w, j) => (j + 1 < m ? wordKey(w + b[j + 1]!) : ''));
  // What each word is, found once: a content word (0), a word that goes
  // unmatched at no cost, an article or a symbol's name (1), or another stopword (2).
  const kind = (t: string): 0 | 1 | 2 => (!TITLE_STOPWORDS.has(t) && !SYMBOL_WORDS.has(t) ? 0 : ARTICLES.has(t) || SYMBOL_WORDS.has(t) ? 1 : 2);
  const kindA = a.map(kind);
  const kindB = b.map(kind);
  // dp[f][i][j]: fewest unmatched words aligning a[i..] with b[j..], when the
  // stopwords skipped since the last match are those flagged in f.
  const dp: number[][][] = [0, 1, 2, 3].map(() => Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0)));
  // Leave word t of one side unmatched: its cost and the flags it leaves.
  const skip = (k: 0 | 1 | 2, f: number, mine: number, theirs: number): [number, number] => {
    if (k === 0) return [1, f];
    if (k === 1) return [0, f];
    return [f === theirs ? 1 : 0, f | mine];
  };
  for (let i = n; i >= 0; i--) {
    for (let j = m; j >= 0; j--) {
      if (i === n && j === m) continue;
      // Matching words resets the flags, so it costs the same whatever f is.
      let pair = Infinity;
      if (i < n && j < m) {
        if (sameWord(ka[i]!, kb[j]!)) pair = Math.min(pair, dp[0]![i + 1]![j + 1]!);
        if (j + 1 < m && sameWord(ka[i]!, kb2[j]!)) pair = Math.min(pair, dp[0]![i + 1]![j + 2]!);
        if (i + 1 < n && sameWord(ka2[i]!, kb[j]!)) pair = Math.min(pair, dp[0]![i + 2]![j + 1]!);
      }
      for (let f = 0; f < 4; f++) {
        let best = pair;
        if (i < n) {
          const [c, g] = skip(kindA[i]!, f, SKIP_A, SKIP_B);
          best = Math.min(best, dp[g]![i + 1]![j]! + c);
        }
        if (j < m) {
          const [c, g] = skip(kindB[j]!, f, SKIP_B, SKIP_A);
          best = Math.min(best, dp[g]![i]![j + 1]! + c);
        }
        dp[f]![i]![j] = best;
      }
    }
  }
  const words = Math.max(kindA.filter((k) => k === 0).length, kindB.filter((k) => k === 0).length);
  return { unmatched: dp[0]![0]![0]!, content: words };
}

/** The numbers a title states, roman numerals included, sorted. */
function titleNumbers(t: string[]): string {
  return t.map(wordKey).filter((k) => /^\d+$/.test(k)).sort().join(' ');
}

/**
 * What a title's numbers amount to: how many it states of each value, and how
 * many times it prints each word-and-number apart ("co" and "2" as "co2").
 */
type NumberTally = Map<string, { stated: number; joins: Map<string, number> }>;

/**
 * The numbers of a title by value, and the joined key of each one that stands
 * right after a word that ends in a letter and is not a stopword: "CO 2",
 * "Part II". A registry may print such a number inside the word ("CO2",
 * "PartII"), and an entry may too. A number after a stopword or at the start
 * ("from 2020", "2020 vision") is not part of any word's spelling.
 */
function numberTally(t: string[]): NumberTally {
  const tally: NumberTally = new Map();
  t.forEach((word, i) => {
    const value = wordKey(word);
    if (!/^\d+$/.test(value)) return;
    const before = t[i - 1];
    const counts = tally.get(value) ?? { stated: 0, joins: new Map<string, number>() };
    counts.stated++;
    if (before !== undefined && /\p{L}$/u.test(before) && !TITLE_STOPWORDS.has(before)) {
      const key = wordKey(before + word);
      counts.joins.set(key, (counts.joins.get(key) ?? 0) + 1);
    }
    tally.set(value, counts);
  });
  return tally;
}

/** How many words of `t` have each comparison key. */
function keyCounts(t: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const key of t.map(wordKey)) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

/**
 * How many numbers of each value `x` sets apart from their word without `y`
 * printing them inside it. `y` prints a number inside its word when it holds
 * a word whose key is that of the number and the word before it ("co2" for
 * "CO 2"), and each such word that `x` has no counterpart for ("co2" in `x`
 * too is its own) accounts for one number.
 */
function setApartOnly(x: NumberTally, xWords: Map<string, number>, yWords: Map<string, number>): Map<string, number> {
  const apart = new Map<string, number>();
  for (const [value, { stated, joins }] of x) {
    let inside = 0;
    for (const [key, times] of joins) inside += Math.min(times, Math.max(0, (yWords.get(key) ?? 0) - (xWords.get(key) ?? 0)));
    apart.set(value, stated - inside);
  }
  return apart;
}

/**
 * Whether two titles whose words all match have the same numbers, or differ in
 * them only because one prints a number apart from its word ("CO 2") and the
 * other inside it ("CO2"). Tokens that differ ("CO2", "CO3") never reach this,
 * as the alignment already counts them unmatched. The alignment also pairs a word
 * and a numeral that follows it with the bare word when the word is long
 * enough to forgive a slip ("annexin" and "v" with "annexin"), so the numbers
 * are told apart here: each title's numbers that the other does not print
 * inside a word of its own, the very word the two would make ("annexinv"),
 * must be the same, value for value. Counting only what each title has left
 * after the other's words are set aside is what keeps a number that is apart
 * in one place and inside a word in another, once each way, from hiding a
 * numeral that only one title has.
 */
function numbersAgree(a: string[], b: string[]): boolean {
  const wa = keyCounts(a);
  const wb = keyCounts(b);
  const apartA = setApartOnly(numberTally(a), wa, wb);
  const apartB = setApartOnly(numberTally(b), wb, wa);
  for (const value of new Set([...apartA.keys(), ...apartB.keys()])) {
    if ((apartA.get(value) ?? 0) !== (apartB.get(value) ?? 0)) return false;
  }
  return true;
}

/**
 * A title cut at its subtitle separator: the main title before it, of at least
 * `minWords` words, and the rest from the separator on (plain-text, as
 * compared). Null when the title has no separator or its main title is shorter.
 */
function splitTitle(title: string, minWords: number): { main: string; rest: string } | null {
  const s = plain(title);
  const m = /\s*:\s|\s+-\s+|[?!]\s+/.exec(s);
  if (!m || m.index === 0) return null;
  const main = s.slice(0, m.index);
  return tokens(main).length >= minWords ? { main, rest: s.slice(m.index) } : null;
}

/**
 * How well `claimed` matches a registry title, 0..1, and whether it matches.
 * The title may lack its subtitle on either side, but two titles that share
 * only a main title before different subtitles are different works. `claimed`
 * may be several readings of the entry's one title (ClaimedWork.alsoTitle):
 * it matches when any reading does, and otherwise scores as the closest.
 */
export function matchTitle(claimed: string | readonly string[], record: Pick<WorkRecord, 'title' | 'subtitle' | 'altTitles' | 'catalogue'>): { ok: boolean; score: number } {
  // The record's whole titles. A subtitle kept in a field of its own
  // (Crossref, DataCite, Open Library) belongs to the whole title, so the
  // bare `title` is only the record's main title.
  const wholeTitles = readings(wholeTitle(record));
  const recordTitles = [...wholeTitles, ...(record.altTitles ?? []).flatMap(readings)];
  // A one-word main title ("BERT") is too little to stand for a whole title
  // the entry cut short; the entry's own main title may be one word.
  const keptApart = record.subtitle && tokens(record.title).length >= 2 ? readings(record.title) : [];
  const splits = recordTitles.flatMap((t) => splitTitle(t, 2) ?? []);
  const recordMains = [...keptApart, ...splits.map((x) => x.main)];
  // The main titles of a catalogue's record that are compared with the entry's
  // own main title: those whose subtitle does not name a volume or an edition.
  const catalogueMains = !record.catalogue ? [] : [
    ...(record.subtitle && namesVolumeOrEdition(record.subtitle) ? [] : keptApart),
    ...splits.filter((x) => !namesVolumeOrEdition(x.rest)).map((x) => x.main),
  ];
  // The entry may leave out the record's subtitle (claimed against a record
  // main title), or the record may lack the entry's (the entry's main title
  // against a whole record title). Two different subtitles pair neither way.
  const pairs: Array<[string, string]> = [claimed].flat().flatMap(readings).flatMap((c): Array<[string, string]> => {
    const split = splitTitle(c, 1);
    // An entry whose own subtitle may name a volume or an edition is a claim
    // about that book, which the title a catalogue's record has once its series
    // is cut (an alternative reading of it, no title the cataloguer printed)
    // does not hold: the entry's main title is compared with the record's
    // whole title only.
    const volumed = record.catalogue === true && split !== null && namesVolumeOrEdition(split.rest);
    const claimedMain = split?.main;
    const mainAgainst = volumed ? wholeTitles : recordTitles;
    // A library catalogue words a book's subtitle as its cataloguer did, so
    // two subtitles do not tell two books apart there: the main titles, of
    // two words or more on both sides, are what is compared. Not when either
    // subtitle may name a volume or an edition, which is what does tell two
    // books with one main title apart.
    const catalogued = record.catalogue && split && tokens(split.main).length >= 2 && !volumed ? split.main : null;
    return [
      ...recordTitles.map((r): [string, string] => [c, r]),
      ...recordMains.map((r): [string, string] => [c, r]),
      ...(claimedMain ? mainAgainst.map((r): [string, string] => [claimedMain, r]) : []),
      ...(catalogued ? catalogueMains.map((r): [string, string] => [catalogued, r]) : []),
    ];
  });
  let best = 0;
  for (const [c, r] of pairs) {
    const tc = tokens(c);
    const tr = tokens(r);
    if (tc.length === 0 || tr.length === 0) continue;
    const { unmatched, content } = alignTitles(tc, tr);
    const score = content === 0 ? 1 : Math.max(0, 1 - unmatched / content);
    const sameNumbers = titleNumbers(tc) === titleNumbers(tr);
    if (unmatched === 0 && numbersAgree(tc, tr)) return { ok: true, score: 1 };
    // A number mismatch caps the score: the words alone may all agree.
    best = Math.max(best, sameNumbers ? score : Math.min(score, 0.5));
  }
  return { ok: false, score: best };
}

/**
 * Whether `a` and `b` are the same whole title, word for word as matchTitle
 * compares them, with no allowance for a missing subtitle. A PDF prints its
 * whole title, so the record that names it must have all of it: "Deep
 * learning" is not "Deep learning: a review".
 */
export function sameWholeTitle(a: string, b: string): boolean {
  const theirs = readings(withoutRetractionLabel(b)).map(tokens).filter((tb) => tb.length > 0);
  return readings(withoutRetractionLabel(a)).some((ra) => {
    const ta = tokens(ra);
    return ta.length > 0 && theirs.some((tb) => alignTitles(ta, tb).unmatched === 0 && numbersAgree(ta, tb));
  });
}

// ---------------------------------------------------------------------------
//   Names
// ---------------------------------------------------------------------------

const PARTICLES: ReadonlySet<string> = new Set([
  'van', 'von', 'de', 'den', 'der', 'del', 'della', 'dei', 'di', 'da', 'dos', 'do', 'du', 'la', 'le',
  'el', 'al', 'bin', 'ben', 'ter', 'te', 'zu', 'vom', 'zur', 'ten', 'y', 'e', 'st',
]);
const SUFFIXES: ReadonlySet<string> = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'v', '2nd', '3rd', 'phd', 'md']);

// Words that end only a collective's name. {ATLAS Collaboration} written
// without its braces reads to BibTeX as a person, given name "ATLAS".
const COLLECTIVE_ENDINGS: ReadonlySet<string> = new Set([
  'collaboration', 'collaborators', 'consortium', 'investigators', 'contributors',
]);
// Words by which a consortium names itself as a study's author ("ISIS-2
// Collaborative Group", "Heart Protection Study Collaborative Group"); "study
// group" counts too, but "group" or "team" alone does not.
const COLLECTIVE_WORDS: ReadonlySet<string> = new Set([...COLLECTIVE_ENDINGS, 'collaborative', 'trialists']);
// "Group" says what kind of body a name is only after these words: the
// Scandinavian Simvastatin Survival Study Group is the "Scandinavian
// Simvastatin Survival Study" in a title, while a "Learning Group" or a
// "Research Group" is a group.
const GROUP_KINDS: ReadonlySet<string> = new Set(['study', 'collaborative']);

/** Whether the name word at `i` is one by which a collective names itself: a COLLECTIVE_WORD, or "group" after a GROUP_KIND. */
function collectiveWordAt(words: readonly string[], i: number): boolean {
  const w = words[i]!;
  return COLLECTIVE_WORDS.has(w) || (w === 'group' && GROUP_KINDS.has(words[i - 1] ?? ''));
}

// Words that say a name is an organization, and that two organizations share
// without being the same one ("ATLAS Collaboration", "CMS Collaboration").
const ORG_WORDS: ReadonlySet<string> = new Set([
  ...COLLECTIVE_WORDS, 'group', 'team', 'committee', 'organization', 'organisation', 'association',
  'society', 'institute', 'university', 'project', 'network', 'council', 'agency', 'foundation',
  'initiative', 'alliance', 'working', 'study', 'board', 'office', 'department', 'centre', 'center',
  'program', 'programme',
]);

interface NameKey {
  /** Distinctive tokens: surname parts for a person, telling words for an organization. */
  tokens: string[];
  /** Given-name tokens of a structured personal name, for a registry that swapped the parts. */
  given?: string[];
  /** An organization's whole name, stopwords aside; set on every corporate key (orgKey). */
  whole?: string[];
  corporate: boolean;
  shown: string;
}

/** Transliteration-insensitive form of a name token: "mueller" and "müller" agree. */
function foldName(t: string): string {
  return t.replace(/ae/g, 'a').replace(/oe/g, 'o').replace(/ue/g, 'u');
}

function nameTokens(s: string): string[] {
  return nfkcNormalize(s).toLowerCase().replace(/['’`]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

function orgKey(name: string): NameKey {
  const all = nameTokens(name).filter((t) => !TITLE_STOPWORDS.has(t));
  const telling = all.filter((t) => !ORG_WORDS.has(t));
  return { tokens: (telling.length > 0 ? telling : all).map(foldName), whole: all.map(foldName), corporate: true, shown: name };
}

function surnameKey(surname: string, shown: string): NameKey {
  const all = nameTokens(surname);
  // One-letter tokens are initials, except in scripts where a surname is one character.
  const core = all.filter((t) => !PARTICLES.has(t) && !SUFFIXES.has(t) && (t.length > 1 || UNSPACED.test(t)));
  return { tokens: (core.length > 0 ? core : all).map(foldName), corporate: false, shown };
}

function isEtAl(s: string): boolean {
  return /^(?:others|et\.?\s*al\.?)$/i.test(s.trim());
}

/**
 * "others" or "et al." where a name should be: a truncated list, whether the
 * entry's BibTeX gave it as `others` or `et al.` (which citation-js reads as a
 * family "al." with the particle "et").
 */
function isEtAlName(n: WorkName): boolean {
  if (n.literal) return isEtAl(n.literal);
  if (n.family) return isEtAl(n.family) || (!n.given && isEtAl([n.particle, n.family].filter(Boolean).join(' ')));
  return n.text !== undefined && isEtAl(n.text);
}

/** The comparison key of a name, or null for "others" / "et al." and empty names. */
function nameKey(n: WorkName): NameKey | null {
  if (isEtAlName(n)) return null;
  if (n.literal) return orgKey(n.literal);
  if (n.family) {
    const words = nameTokens(n.family).filter((t) => !PARTICLES.has(t));
    // A family name with no given name and several words ({World Health
    // Organization} in BibTeX) or an organization word is a corporate author.
    if (!n.given && !n.particle && (words.length >= 2 || words.some((w) => ORG_WORDS.has(w)))) return orgKey(n.family);
    if (n.given && COLLECTIVE_ENDINGS.has(words[words.length - 1] ?? '')) return orgKey(`${n.given} ${n.family}`);
    const key = surnameKey([n.particle, n.family].filter(Boolean).join(' '), n.family);
    const given = n.given ? nameTokens(n.given).filter((t) => t.length > 1 || UNSPACED.test(t)).map(foldName) : [];
    return given.length > 0 ? { ...key, given } : key;
  }
  const text = n.text?.trim();
  if (!text) return null;
  if (nameTokens(text).some((t) => ORG_WORDS.has(t))) return orgKey(text);
  const comma = text.indexOf(',');
  if (comma > 0) return surnameKey(text.slice(0, comma), text.slice(0, comma).trim());
  // A display name in unknown order ("Ashish Vaswani", "Vaswani A", "Li Wang"):
  // every word but initials may be the surname.
  const raw = text.split(/\s+/);
  const hasLower = raw.some((w) => /\p{Ll}/u.test(w));
  const kept = raw.filter((w) => !(hasLower && /^\p{Lu}{1,3}\.?$/u.test(w)) && !/^\p{L}\.$/u.test(w));
  const key = surnameKey(kept.join(' '), text);
  // Given name first ("Quoc V. Le", "Weinan E"): the last word is the surname
  // even when it is also a particle or one letter, which surnameKey drops. The
  // reading above stays, so "Vaswani A" still has its Vaswani.
  if (!raw.slice(0, -1).some((w) => /\p{Ll}/u.test(w))) return key;
  const last = nameTokens(raw[raw.length - 1]!).map(foldName).filter((t) => !key.tokens.includes(t));
  return last.length > 0 ? { ...key, tokens: [...key.tokens, ...last] } : key;
}

/** Two name tokens are the same name: equal, or in names of six letters or more one edit or one swap apart. */
function sameNameToken(a: string, b: string): boolean {
  return a === b || (a.length >= 6 && b.length >= 6 && (levenshtein(a, b) <= 1 || oneSlip(a, b)));
}

const within = (xs: string[], ys: string[]): boolean => xs.length > 0 && xs.every((x) => ys.some((y) => sameNameToken(x, y)));

/** Whether two names can be the same person or organization. */
function namesMatch(a: NameKey, b: NameKey): boolean {
  // An organisation is not a person, though its name may hold a surname
  // ("Adams Research Group" is not Adams). Only the same name read both ways
  // matches: a body BibTeX or a registry read as a person, split into given
  // and family names ("World Bank": given World, family Bank) or taken whole
  // for a surname ({UNESCO}). Every word of each must be in the other.
  if (a.corporate !== b.corporate) {
    const person = a.corporate ? b : a;
    const org = a.corporate ? a : b;
    const read = [...(person.given ?? []), ...person.tokens].filter((t) => !TITLE_STOPWORDS.has(t));
    const whole = org.whole!;
    return within(read, whole) && within(whole, read);
  }
  const shared = a.tokens.filter((t) => b.tokens.some((u) => sameNameToken(t, u))).length;
  // A registry may give family and given name the other way round (common
  // for Chinese, Japanese and Korean names): "Li, Wang" for "Wang, Li".
  if (shared === 0) return !a.corporate && within(a.tokens, b.given ?? []) && within(b.tokens, a.given ?? []);
  if (!a.corporate) return true;
  // Organizations: one name's telling words inside the other's, or most of them shared.
  const union = new Set([...a.tokens, ...b.tokens]).size;
  return shared >= Math.min(a.tokens.length, b.tokens.length) || shared / union >= 0.5;
}

/** Whether an organisation's name says it is the collective that wrote a study. */
function isCollective(name: string): boolean {
  const words = nameTokens(name);
  return words.some((_, i) => collectiveWordAt(words, i));
}

// Words a Title Case title may print in lower case besides the stopwords:
// conjunctions and prepositions, which some styles leave in lower case
// whatever their length ("Talking about Large Language Models", "Learning
// without Forgetting under Domain Shift"), those formed from a participle
// among them ("Questions regarding Image Recognition"). In lower case they
// are printed alike in Title Case and sentence case, so they say nothing
// about which the title is in. They are not TITLE_STOPWORDS, which a title
// may gain or lose and stay the same title.
const TITLE_CASE_SMALL: ReadonlySet<string> = new Set([
  'but', 'nor', 'so', 'yet', 'if', 'than', 'vs', 'versus', 'per', 'like', 'plus', 'minus', 'circa',
  'aboard', 'about', 'above', 'across', 'after', 'against', 'along', 'alongside', 'amid', 'amidst', 'among',
  'amongst', 'around', 'atop', 'before', 'behind', 'below', 'beneath', 'beside', 'besides', 'between',
  'beyond', 'despite', 'down', 'during', 'except', 'inside', 'near', 'off', 'onto', 'opposite', 'out',
  'outside', 'over', 'past', 'since', 'through', 'throughout', 'till', 'toward', 'towards', 'under',
  'underneath', 'unlike', 'until', 'unto', 'up', 'upon', 'within', 'without',
  'regarding', 'concerning', 'including', 'excluding', 'following', 'considering', 'notwithstanding',
  'pending', 'barring', 'save',
]);

/**
 * The small words that count neither way when a title's case is judged: the
 * stopwords and TITLE_CASE_SMALL. docs/guide/verifier-rules.md lists exactly these.
 */
export const WORDS_THAT_DO_NOT_VOTE: readonly string[] = [...TITLE_STOPWORDS, ...TITLE_CASE_SMALL];

/** A word of a title as printed, with what its place and capitals say about it. */
interface PrintedWord {
  key: string;
  /** Printed with a capital, or a number: a word a name may hold. */
  capital: boolean;
  number: boolean;
  stop: boolean;
  /** Capitalised for where it stands: the title's first word, or a sentence's or subtitle's. */
  opens: boolean;
  /** A capital of its own: a word, not a number, capitalised for itself and not for standing first. */
  own: boolean;
  /** A comma, colon, bracket or full stop comes before it, so no name runs on into it. */
  afterBreak: boolean;
  /** Two capitals or more (ATLAS, BHF): an acronym of its own, not part of the name after it. */
  acronym: boolean;
  /**
   * The case it shows the title is set in, or null for a word that is
   * capitalised alike in Title Case and sentence case or may be lower case in
   * either: a stopword, a conjunction or preposition (TITLE_CASE_SMALL), a
   * number, an acronym, a single letter, a word that opens the title or a
   * sentence, and the part of a hyphenated word after the hyphen
   * ("Back-propagating").
   */
  style: 'upper' | 'lower' | null;
}

function printedWords(title: string): PrintedWord[] {
  const text = plain(title).replace(/['’`]/g, '');
  const out: PrintedWord[] = [];
  let last = 0;
  for (const m of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    const w = m[0];
    const gap = text.slice(last, m.index);
    last = m.index + w.length;
    const lower = w.toLowerCase();
    const number = /^\d+$/.test(w) || ROMAN.test(lower);
    const capitals = (w.match(/\p{Lu}/gu) ?? []).length;
    const capital = /^\p{Lu}/u.test(w) || (/^\p{N}/u.test(w) && capitals > 0);
    const stop = TITLE_STOPWORDS.has(lower);
    const opens = out.length === 0 || /[:.?!]/.test(gap);
    const plainWord = !number && !stop && !TITLE_CASE_SMALL.has(lower) && !opens && capitals < 2 && /^\p{L}{2,}$/u.test(w) && !/[-‐‑]$/.test(gap);
    out.push({
      key: wordKey(foldName(lower)),
      capital,
      number,
      stop,
      opens,
      own: capital && !number && !opens,
      afterBreak: out.length === 0 || /[,;:.?!()[\]{}"“”]/.test(gap),
      acronym: capitals >= 2,
      style: plainWord ? (capital ? 'upper' : 'lower') : null,
    });
  }
  return out;
}

// Words that end the full name of an experiment or study, which the body that
// runs it shortens: the Daya Bay Collaboration runs the Daya Bay Reactor
// Neutrino Experiment, the Pierre Auger Collaboration the Pierre Auger Observatory.
const NAME_ENDS: ReadonlySet<string> = new Set([
  'experiment', 'detector', 'observatory', 'telescope', 'survey', 'study', 'trial', 'project', 'mission',
  'array', 'satellite', 'spectrometer', 'facility', 'collaboration', 'consortium', 'programme', 'program',
  'initiative', 'network',
].map(wordKey));

/**
 * The words a title must print for a collective's name: all of it but the
 * collective words at its end ("Collaboration", "Collaborative Group",
 * "Collaborators"). Every other word, "Network", "Study" or "University" too,
 * is part of the name. The words are trimmed as written, before folding: a
 * word of the name that only folds into one ("Teaem" into "team") stays a
 * word the title must print.
 */
function collectiveName(orgName: string): string[] {
  const named = nameTokens(orgName).filter((t) => !TITLE_STOPWORDS.has(t));
  while (named.length > 0 && collectiveWordAt(named, named.length - 1)) named.pop();
  return named;
}

/** A place where a title prints a name. */
interface PrintedName {
  /** The name's words, as the title prints them. */
  name: PrintedWord[];
  /** How the title is cased outside the name (caseVote). */
  vote: number;
}

/**
 * Each place where the title prints the name `want` as a name of its own: its
 * words in one run, in order, each capitalised or a number, and not as part
 * of a longer name: "Standard Model" of "Standard Model Higgs", or, in a
 * title not in Title Case, "Disease Study" of "the Global Burden of Disease
 * Study" (endsLongerName). A capital a word has only for standing first is no
 * evidence. A longer name may add an acronym in front (the MRC/BHF Heart
 * Protection Study) or end in a word for an experiment or study (the Daya Bay
 * Reactor Neutrino Experiment).
 */
function printedNames(want: string[], title: string): PrintedName[] {
  const words = printedWords(title);
  const content = words.flatMap((w, i) => (w.stop ? [] : [i]));
  const found: PrintedName[] = [];
  for (let s = 0; s + want.length <= content.length; s++) {
    const at = content.slice(s, s + want.length);
    const first = at[0]!;
    const last = at[at.length - 1]!;
    if (!at.every((i, k) => words[i]!.key === want[k])) continue;
    if (words.slice(first + 1, last + 1).some((w) => w.afterBreak)) continue;
    const name = at.map((i) => words[i]!);
    if (!name.every((w) => w.capital || w.number)) continue;
    if (!name.some((w) => w.own)) continue;
    // The word before is no part of the name unless it is a capitalised word
    // of its own that does not merely open a sentence.
    const before = words[first - 1];
    if (before && !words[first]!.afterBreak && !before.stop && before.own && !before.acronym) continue;
    // A capitalised word after it makes a longer name, which must end in a
    // word for an experiment or study.
    let end = last + 1;
    let tail: PrintedWord | undefined;
    while (end < words.length && !words[end]!.afterBreak && !words[end]!.stop && (words[end]!.capital || words[end]!.number)) {
      if (!words[end]!.number) tail = words[end];
      end++;
    }
    if (tail && !NAME_ENDS.has(tail.key)) continue;
    const vote = caseVote(words, first, end);
    if (vote >= 0 && endsLongerName(words, first)) continue;
    found.push({ name, vote });
  }
  return found;
}

/**
 * How the title is cased, judged by its words outside the printed name, which
 * runs from `first` to just before `end` (past the longer name it begins, the
 * Daya Bay Reactor Neutrino Experiment): the number in lower case less the
 * number capitalised. Above zero, the title is in sentence case and a capital
 * marks a name. Below zero, it is in Title Case, which gives every word a
 * capital, so a capital says nothing. At zero, as when there is no other word
 * to judge by, it is read both ways at once, the stricter in each test.
 */
function caseVote(words: PrintedWord[], first: number, end: number): number {
  let vote = 0;
  words.forEach((w, i) => {
    if (i < first || i >= end) vote += w.style === 'lower' ? 1 : w.style === 'upper' ? -1 : 0;
  });
  return vote;
}

/**
 * Whether the name printed from `first` is the tail of a longer name joined
 * by "of" ("Disease Study" of "the Global Burden of Disease Study"): a
 * capitalised word stands before an "of", or "of the", right before it. Only a
 * title not in Title Case shows this; there every word is capitalised ("First
 * Results of the Daya Bay Experiment").
 */
function endsLongerName(words: PrintedWord[], first: number): boolean {
  let i = first - 1;
  if (words[i]?.key === 'the') i--;
  const of = words[i];
  return of?.key === 'of' && !words[first]!.afterBreak && !of.afterBreak && words[i - 1]?.own === true;
}

// The number of people a consortium's paper lists, as the records of the ATLAS
// (2932), Daya Bay (271) and GBD (679) papers do, while a small group's lists a few.
const CONSORTIUM_PEOPLE = 50;

const countPeople = (n: number): string => `${n} ${n === 1 ? 'person' : 'people'}`;

/**
 * The words a title prints as names, in lower case: those with two capitals or
 * more (ATLAS, LHCb, IceCube), roman numerals aside.
 */
function capitalNames(title: string): string[] {
  return plain(title).split(/[^\p{L}\p{N}]+/u)
    .filter((w) => (w.match(/\p{Lu}/gu) ?? []).length >= 2 && !ROMAN.test(w.toLowerCase()))
    .map((w) => foldName(w.toLowerCase()));
}

/**
 * Why the record's title does not name the consortium `org`, in words, or null
 * when it does. A registry that lists a consortium's paper only by its people
 * (Crossref, for Elsevier's and the APS's deposits) leaves this as the
 * evidence that the consortium is the author, so it must be strong: any
 * number of groups can be named from a title's ordinary words ("Deep Learning
 * Group"), and from its capitalised ones ("Image Recognition Consortium").
 * The organisation calls itself a collective, and the title names it:
 * - each of its telling words is a title word or an acronym of title words,
 *   and one is printed with two capitals or more (ATLAS, CMS) or is an acronym
 *   of three title words or more (GBD, "Global Burden of Disease"); or
 * - the title prints its name whole, two words or more, as a name
 *   (printedNames), and something a made-up group cannot supply backs it: two
 *   of its words have capitals of their own in a sentence-case title ("the
 *   Global Burden of Disease Study 2013"), or the record lists a consortium's
 *   people, `people` of 50 or more (Daya Bay's 271, under a Title Case title).
 * A title in capitals throughout prints no word as a name, so only an acronym
 * of its words counts there.
 */
function whyTitleDoesNotName(org: NameKey, record: WorkRecord, people: number): string | null {
  if (org.tokens.length === 0 || !isCollective(org.shown)) {
    return `${org.shown} does not call itself a collaboration, consortium or study group`;
  }
  const titles = [wholeTitle(record), ...(record.altTitles ?? [])];
  const cased = titles.filter((t) => /\p{Ll}/u.test(plain(t)));
  const words = titles.flatMap(tokens).map((w) => foldName(w));
  const keys = new Set(words.map(wordKey));
  const content = words.filter((w) => !TITLE_STOPWORDS.has(w));
  const acronym = (t: string): boolean =>
    /^\p{L}{3,6}$/u.test(t) && content.some((_, i) => i + t.length <= content.length && initials(content.slice(i, i + t.length)) === t);
  const names = new Set(cased.flatMap(capitalNames));
  // A word the title has, or an acronym of title words.
  const inTitleWord = (t: string): boolean => keys.has(wordKey(t)) || acronym(t);
  const inTitle = org.tokens.every(inTitleWord);
  if (inTitle && org.tokens.some((t) => names.has(t) || acronym(t))) return null;
  const name = collectiveName(org.shown);
  const folded = name.map(foldName);
  const want = folded.map(wordKey);
  const lettered = name.filter((t) => /\p{L}/u.test(t)).length;
  const printed = lettered > 0 ? cased.flatMap((t) => printedNames(want, t)) : [];
  if (printed.length === 0) {
    return folded.every(inTitleWord)
      ? `the work's title has the words of ${org.shown} but does not print them as a name`
      : `the work's title does not name ${org.shown}`;
  }
  if (lettered < 2) {
    return `${org.shown} is named by one word, which any title can supply`;
  }
  const sentence = printed.filter((p) => p.vote > 0);
  if (people >= CONSORTIUM_PEOPLE || sentence.some((p) => p.name.filter((w) => w.own).length >= 2)) return null;
  const few = `${countPeople(people)} ${people === 1 ? 'is' : 'are'} too few for a consortium's paper (${CONSORTIUM_PEOPLE} or more)`;
  return sentence.length > 0
    ? `the work's title gives only one word of ${org.shown} a capital of its own, and ${few}`
    : `the work's title capitalises too many of its words for its capitals to show that ${org.shown} is a name, and ${few}`;
}

/** The names a record lists: its authors, or, with none, its editors. */
function listedNames(record: Pick<WorkRecord, 'authors' | 'editors'>): WorkName[] {
  return record.authors.length > 0 ? record.authors : (record.editors ?? []);
}

/** The comparison keys of the people (or, with no authors, the editors) a record lists. */
function listedKeys(record: Pick<WorkRecord, 'authors' | 'editors'>): NameKey[] {
  return listedNames(record).map(nameKey).filter((k): k is NameKey => k !== null);
}

/** Whether a record lists no author and no editor, so an entry's authors have nothing to be compared with. */
export function listsNoAuthors(record: Pick<WorkRecord, 'authors' | 'editors'>): boolean {
  return listedNames(record).every((n) => nameKey(n) === null);
}

/**
 * The groups an entry's `collaboration` field names, one key for each: the
 * field may name several ("CMS and LHCb"). A part of braces or spaces, or of
 * the one word every such name ends in ("Collaboration"), names no group that
 * a record could list, and is left out.
 */
function collaborationKeys(field: string | undefined): NameKey[] {
  return (field ?? '').replace(/[{}]/g, '').split(/\s*(?:[,;&]|\band\b)\s*/i).map((name) => name.trim())
    .filter((name) => nameTokens(name).some((t) => !ORG_WORDS.has(t) && !TITLE_STOPWORDS.has(t)))
    .map(orgKey);
}

/** `names` as a sentence lists them, the first three. */
function listed(names: readonly string[]): string {
  return names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
}

function checkAuthors(claimed: WorkName[], record: WorkRecord, problems: string[], notes: string[], collaboration?: string): number | null {
  const mine = claimed.map(nameKey).filter((k): k is NameKey => k !== null);
  const theirs = listedKeys(record);
  // An entry that names nobody but "others" has nothing to compare.
  if (mine.length === 0) {
    notes.push('the entry names no author to compare');
    return null;
  }
  const second = record.authorsFrom;
  if (theirs.length === 0) {
    const asked = second?.answer === 'none' ? `, and ${second.registry} lists none either`
      : second?.answer === 'unavailable' ? `, and ${second.registry} could not be asked for them` : '';
    notes.push(`${record.registry} lists no authors to compare${asked}`);
    return null;
  }
  // The people a second registry listed, when this one listed none: the reasons name it.
  const from = second?.answer === 'listed' ? second.registry : record.registry;
  if (second?.answer === 'listed') notes.push(`${record.registry} lists no authors, so ${from}'s were compared`);
  const [first, ...rest] = mine as [NameKey, ...NameKey[]];
  const firstPerson = theirs.find((k) => !k.corporate);
  // A record that names no organisation lists a consortium's paper by its
  // people alone: a corporate author is then taken as the author when the
  // title names it, and only then.
  const peopleOnly = !theirs.some((k) => k.corporate);
  // A record that lists collectives and no person (arXiv's "The ATLAS
  // Collaboration", Crossref's "CMS Collaboration" and "LHCb Collaboration")
  // gives a person nothing to be compared with: the people are the
  // collaboration, which the registry did not spell out. The entry that cites
  // the paper under its lead author says so by ending in "others", or names
  // the collaboration in a field of its own that the record lists: its first
  // person is then left uncompared, and the note says so. Without either, a
  // person is an author the record does not list. A record whose one author is
  // another kind of organisation (a ministry, a standards body, a publisher's
  // editorial office) is not such a paper: its people are who they are, and a
  // person the entry names is not that organisation.
  const groupsOnly = theirs.every((k) => k.corporate && isCollective(k.shown));
  const collabs = groupsOnly ? collaborationKeys(collaboration) : [];
  const collabListed = collabs.length > 0 && collabs.every((c) => theirs.some((t) => namesMatch(c, t)));
  const endsInOthers = isEtAlName(claimed[claimed.length - 1]!);
  const uncompared = groupsOnly && !first.corporate && (endsInOthers || collabListed);
  const accepted: string[] = [];
  // Why the title does not name each corporate author the record does not list.
  const unnamed = new Map<NameKey, string>();
  const isAuthor = (k: NameKey): boolean => {
    if (theirs.some((t) => namesMatch(k, t))) return true;
    if (!k.corporate || !peopleOnly) return false;
    const why = whyTitleDoesNotName(k, record, theirs.length);
    if (why !== null) {
      unnamed.set(k, why);
      return false;
    }
    accepted.push(k.shown);
    return true;
  };
  // A consortium is often listed after the people, so a corporate first author
  // may match any author; a person must be the record's first author.
  const firstOk = uncompared || (first.corporate
    ? isAuthor(first)
    : namesMatch(first, theirs[0]!) || (firstPerson !== undefined && namesMatch(first, firstPerson)));
  // A group the record does not list, against a record of people only: say so,
  // why the title is no evidence, and that the people are what to cite.
  const notListed = (k: NameKey): string =>
    `${k.shown} is not an author ${from} lists: it lists ${countPeople(theirs.length)} (first ${theirs[0]!.shown}) and no group, ` +
    `and ${unnamed.get(k)!}; the entry can cite the people ${from} lists instead`;
  if (uncompared) {
    notes.push(`${from} lists only groups (${listed(theirs.map((k) => k.shown))}), so first author ${first.shown} was not compared` +
      (collabListed ? `; the entry's collaboration ${collaboration!.replace(/[{}]/g, '').trim()} ${collabs.length > 1 ? 'names only groups among them' : 'is one of them'}` : ''));
  } else if (!firstOk) {
    problems.push(first.corporate && peopleOnly
      ? `first author ${notListed(first)}`
      : `first author ${first.shown} is not the first author ${from} lists (${theirs[0]!.shown})`);
  }
  const strangers = rest.filter((k) => !isAuthor(k));
  if (accepted.length > 0) {
    notes.push(`${from} lists no organisation for this work, only its people; ${accepted.join(', ')} was taken as its author because the title names it`);
  }
  const groups = strangers.filter((k) => unnamed.has(k));
  const others = strangers.filter((k) => !unnamed.has(k));
  for (const k of groups) problems.push(notListed(k));
  if (others.length > 0) {
    const shown = listed(others.map((k) => k.shown));
    problems.push(`${shown} ${others.length === 1 ? 'is not an author' : 'are not authors'} of this work in ${from}`);
  }
  // The authors that were compared: all the entry names, but a first person
  // the record gave nothing to compare with, and the collaboration the entry
  // names in its place, which the record lists.
  const compared = mine.length - (uncompared && !collabListed ? 1 : 0);
  if (compared === 0) return null;
  return (compared - strangers.length - (firstOk ? 0 : 1)) / compared;
}

// ---------------------------------------------------------------------------
//   Journals
// ---------------------------------------------------------------------------

const VENUE_STOPWORDS: ReadonlySet<string> = new Set(['a', 'an', 'the', 'of', 'and', 'in', 'on', 'for', 'de', 'la', 'und', 'fur', 'et']);
const VENUE_GENERIC: ReadonlySet<string> = new Set([
  'journal', 'journals', 'proceedings', 'international', 'conference', 'transactions', 'letters',
  'review', 'reviews', 'annals', 'bulletin', 'acta', 'research', 'studies', 'quarterly', 'magazine',
  'series', 'reports', 'advances', 'archives', 'communications', 'j', 'proc', 'trans', 'lett', 'rev',
]);

function venueTokens(s: string): string[] {
  const raw = tokens(s);
  // "U.S.A." arrives as u, s, a: rejoin runs of single letters.
  const out: string[] = [];
  let run = '';
  for (const t of raw) {
    if (t.length === 1 && /\p{L}/u.test(t)) { run += t; continue; }
    if (run) { out.push(run); run = ''; }
    out.push(t);
  }
  if (run) out.push(run);
  return out.filter((t) => !VENUE_STOPWORDS.has(t));
}

function isSubsequence(short: string, long: string): boolean {
  let i = 0;
  for (const c of long) if (c === short[i]) i++;
  return i === short.length;
}

/**
 * One word abbreviates the other: it is the word cut short ("phys",
 * "physical"), or it keeps the word's first and last letters and some
 * between ("natl", "national"; "mgmt", "management"). Any subsequence would
 * also let "neuron" stand for "neuroscience".
 */
function abbreviates(a: string, b: string): boolean {
  if (a === b) return true;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  if (s.length < 3 || s[0] !== l[0]) return false;
  return l.startsWith(s) || (s[s.length - 1] === l[l.length - 1] && isSubsequence(s, l));
}

function initials(t: string[]): string {
  return t.map((w) => w[0] ?? '').join('');
}

/**
 * A journal's name without the place or qualifier in parentheses and without
 * the subtitle after a colon ("Research (Washington, D.C.)" is "Research",
 * "SERIEs: Journal of the Spanish Economic Association" is "SERIEs"), or null
 * when the name was not cut: it has no such part, or what comes before it
 * leaves nothing a journal is called by.
 */
function venueHead(name: string): string | null {
  const at = name.search(/[(:]/);
  if (at < 0) return null;
  const head = name.slice(0, at);
  return venueTokens(head).length > 0 ? head : null;
}

/** Whether the journal names `claimed` and `registry` are one name, abbreviated, as an acronym, or in the same words. */
function sameVenue(claimed: string, registry: string): boolean {
  const c = venueTokens(claimed);
  const r = venueTokens(registry);
  if (c.length === 0 || r.length === 0) return true;
  const telling = (t: string[]): string[] => {
    const x = t.filter((w) => !VENUE_GENERIC.has(w));
    return x.length > 0 ? x : t;
  };
  const tc = telling(c);
  const tr = telling(r);
  if (tc.some((a) => tr.some((b) => abbreviates(a, b)))) return true;
  // An acronym for the other name: PNAS, JAMA, NEJM, JACS. It counts the words
  // the other name is made of, generic ones too (Proceedings of the National
  // Academy of Sciences).
  const acronymOf = (one: string[], other: string[]): boolean =>
    one.length === 1 && one[0]!.length >= 2 && one[0]!.length <= 8 && one[0] === initials(other);
  const acronym = (a: string[], b: string[]): boolean => acronymOf(a, b) || acronymOf(b, a);
  if (acronym(c, r)) return true;
  // Or it counts the telling words only, when a generic word stands beside the
  // acronym as well (ILR Review, MIS Quarterly, Proceedings of the IRE). The
  // generic words are part of the name, so both names must hold the same ones:
  // "MIS Quarterly" is not "Journal of Management Information Systems", "AI
  // Magazine" is not "Artificial Intelligence Review", and a bare "MIS" names
  // neither.
  if (!acronym(tc, tr)) return false;
  const genericWords = (t: string[]): string[] => t.filter((w) => VENUE_GENERIC.has(w));
  const gc = genericWords(c);
  const gr = genericWords(r);
  return gc.every((a) => gr.some((b) => abbreviates(a, b))) && gr.every((b) => gc.some((a) => abbreviates(a, b)));
}

/**
 * `cut` is `whole` with a place, a qualifier or a subtitle after it: the name
 * `cut` has before its "(" or ":" is the very words of `whole`, which has no
 * such part itself. A name of generic words only ("Research", "Proceedings")
 * cannot be told apart from another journal that holds them ("Research
 * Policy"), except by the punctuation that sets the rest apart. Two names that
 * were both cut are not compared by what is left: the qualifier is what tells
 * "Proceedings (MDPI)" from "Proceedings: Biological Sciences".
 */
function isQualifiedForm(cut: string, whole: string): boolean {
  const head = venueHead(cut);
  return head !== null && venueHead(whole) === null && venueTokens(head).join(' ') === venueTokens(whole).join(' ');
}

/** Whether a bibliography's journal name can be the registry's. */
export function venuesMatch(claimed: string, registry: string): boolean {
  return sameVenue(claimed, registry) || isQualifiedForm(claimed, registry) || isQualifiedForm(registry, claimed);
}

const PREPRINT_VENUE = /\b(?:arxiv|biorxiv|medrxiv|chemrxiv|psyarxiv|ssrn|research square|preprints?)\b/i;

// ---------------------------------------------------------------------------
//   The whole match
// ---------------------------------------------------------------------------

/**
 * The entry's year is within one of a year the record gives (online-first and
 * print dates differ). A record that stands for every version of a work is
 * dated by its latest, and says nothing of when the first came out: any year
 * up to the latest's may be a version's, and only a later one is refuted.
 */
function checkYear(year: number, record: WorkRecord, problems: string[], notes: string[]): void {
  const latest = Math.max(...record.years);
  const near = record.years.some((y) => Math.abs(y - year) <= 1);
  if (record.everyVersion) {
    if (year <= latest + 1) notes.push(`${record.registry}'s record names every version of the work and gives no first version's year, so the year was checked only against its latest, ${latest}`);
    else problems.push(`the year ${year} is after ${latest}, the year of the latest version ${record.registry} gives`);
  } else if (record.catalogue) {
    // A catalogue dates a book by the printing it holds, which may be a later
    // one than the entry cites: an earlier year cannot be told from a first
    // edition's, and only a later one is refuted.
    if (year > latest + 1) problems.push(`the year ${year} is after ${latest}, the year ${record.registry} gives`);
    else if (!near) notes.push(`${record.registry}'s date, ${latest}, may be a later printing's`);
  } else if (!near) {
    problems.push(`the year ${year} is not within a year of ${record.years.join(' or ')}, the year ${record.registry} gives`);
  }
}

/** Compare a bibliography entry with the record a registry returned for its identifier. */
export function matchWork(claimed: ClaimedWork, record: WorkRecord): WorkMatch {
  const problems: string[] = [];
  const notes: string[] = [];

  // A title neither reading matches reports the score of the closer one.
  const claimedTitle = claimed.alsoTitle === undefined ? claimed.title : [claimed.title, claimed.alsoTitle];
  const title = matchTitle(claimedTitle, record);
  if (!title.ok) {
    const theirs = plain(oneLine(wholeTitle(record)));
    problems.push(`the title is not the one ${record.registry} gives ("${theirs}")`);
  } else if (record.catalogue && !matchTitle(claimedTitle, { title: record.title, ...(record.subtitle ? { subtitle: record.subtitle } : {}) }).ok) {
    // Matched only through the catalogue's allowances (a series cut, a
    // subtitle of its own wording): the reader is told what it prints.
    notes.push(`${record.registry} prints the title as "${plain(oneLine(wholeTitle(record)))}"`);
  }

  const authorScore = checkAuthors(claimed.authors, record, problems, notes, claimed.collaboration);

  if (claimed.year !== undefined && record.years.length > 0) checkYear(claimed.year, record, problems, notes);

  const venue = claimed.venue?.trim();
  if (venue && record.journalArticle && record.venues.length > 0 && !PREPRINT_VENUE.test(venue)
    && !record.venues.some((v) => venuesMatch(venue, v))) {
    problems.push(`the journal "${venue}" is not "${plain(record.venues[0]!)}", the journal ${record.registry} gives`);
  }

  return { ok: problems.length === 0, problems, notes, titleScore: title.score, authorScore };
}

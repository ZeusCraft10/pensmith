// tests/export-sandbox.test.ts — Pandoc and TeX never read a local file or
// fetch an address for an export.
//
// The export ran `pandoc --from markdown` on the compiled text, which is
// model-written or hand-edited, with raw TeX on and no sandbox. So
// `\input{/some/file}` in a draft made pdflatex put that file's text in
// DRAFT.pdf, where the trace scan cannot see it (page streams are
// compressed); an image's local path embedded that file in a docx; and an
// image URL made Pandoc fetch it, outside bin/lib/http.ts (its SSRF checks,
// offline mode) with paper words in the URL.
//
// Now raw TeX and raw-format blocks are read as text, and a docx or pdf
// export of a text with an image is refused before anything is fetched:
// Pandoc would read the image from wherever its address points. TeX math is
// the one text Pandoc passes to TeX as written, so a pdf or .tex of math that
// Pandoc's own math reader cannot read (an unknown command such as \input)
// or passes over unread (a definition, a \tag's argument, TeX's ^^
// character codes, a command it reads as separate letters, such as \input
// as \genfrac's delimiters) is refused on any TeX engine; and TeX Live's
// pdflatex also runs with file reads and writes kept to its own folder and
// no shell. Pandoc's reading of the text for these checks runs in its
// sandbox.
//
// These need Pandoc and pdflatex, so they run in the export CI lane
// (PENSMITH_REQUIRE_EXPORT_TOOLS=1).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { exportDraft, ExportError, pandocRefusal, runExportPandoc } from '../bin/lib/exporter.js';
import { PANDOC_READER, runPandoc } from '../bin/lib/pandoc.js';
import { mathPandocCannotRead, readWithPandoc } from '../bin/lib/verify/pandoc-reading.js';
import { docxParts } from './lib/docx-fixture.js';
import { compiledPaper, needsTool, runCli } from './lib/export-fixture.js';

// Letters only: in TeX math a hyphen prints as a minus sign and the letters
// are spaced, so the text is compared squeezed, which these survive.
const SECRET = 'HOSTSECRETWORDSQZJ';

/** `s` with its spacing, hyphens and minus signs taken out, so a secret set in TeX math still reads as one word. */
const squeezed = (s: string): string => s.normalize('NFKC').replace(/[\s−-]/g, '');

/** A file outside every folder the export may read, holding SECRET. */
function secretFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-secret-'));
  const p = join(dir, 'secret.txt');
  writeFileSync(p, `${SECRET}\n`);
  return p;
}

/** A local HTTP server that counts the requests it gets. */
async function listen(): Promise<{ url: string; hits: string[]; server: Server }> {
  const hits: string[] = [];
  const server = createServer((req, res) => { hits.push(req.url ?? ''); res.statusCode = 404; res.end(); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, hits, server };
}

function paper(md: string): { root: string; inputPath: string } {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-export-sandbox-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  const inputPath = join(root, '.paper', 'DRAFT.md');
  writeFileSync(inputPath, md);
  writeFileSync(join(root, '.paper', 'CITATIONS.bib'), '');
  return { root, inputPath };
}

/** The words of an exported file: the docx body or the PDF's text. */
async function textOf(file: string): Promise<string> {
  if (file.endsWith('.docx')) return [...(await docxParts(file)).values()].join('\n');
  const r = spawnSync('pdftotext', [file, '-'], { encoding: 'utf8' });
  return `${r.stdout}\n${readFileSync(file).toString('latin1')}`;
}

const tools = (): { skip: string | false } => {
  const p = needsTool('pandoc');
  return p.skip ? p : needsTool('pdflatex');
};

/**
 * Whether the .tex Pandoc writes for `body`, compiled by a TeX that may read
 * any file (MiKTeX, or TeX Live as installed) and goes on past errors, shows
 * SECRET: that a formula pensmith refuses would really read the file.
 */
async function compiledShowsSecret(body: string, form: string): Promise<boolean> {
  const stage = mkdtempSync(join(tmpdir(), 'pensmith-tex-compile-'));
  writeFileSync(join(stage, 'manuscript.md'), `# Paper\n\n${body}\n`);
  await runPandoc(['manuscript.md', ...PANDOC_READER, '--to', 'latex', '--standalone', '--output', 'out.tex'], { cwd: stage });
  const tex = spawnSync('pdflatex', ['-interaction=nonstopmode', 'out.tex'], {
    cwd: stage, encoding: 'utf8', env: { ...process.env, openin_any: 'a' },
  });
  assert.ok(existsSync(join(stage, 'out.pdf')), `${form}: ${tex.stdout.slice(-500)}`);
  return squeezed(await textOf(join(stage, 'out.pdf'))).includes(SECRET);
}

test('export: raw TeX in the text cannot make TeX read a local file into a pdf', tools(), async () => {
  const secret = secretFile();
  for (const [form, body] of [
    ['raw TeX in prose', `The data are in \\input{${secret}} here.`],
    ['a raw LaTeX block', `Text.\n\n\`\`\`{=latex}\n\\input{${secret}}\n\`\`\``],
    ['raw LaTeX inline', `Text \`\\input{${secret}}\`{=latex} here.`],
    ['TeX in math', `A formula $\\input{${secret}}$ here.`],
  ] as const) {
    const { root, inputPath } = paper(`# Paper\n\n## Data\n\n${body}\n`);
    let out: string | null = null;
    try {
      out = (await exportDraft({ inputPath, format: 'pdf', paperRoot: root })).outputPath;
    } catch (err) {
      assert.ok(err instanceof ExportError, `${form}: ${String(err)}`);
      assert.notEqual(err.kind, 'tool-failed', `${form}: a file TeX may not read is a refusal, not a crash: ${err.message} ${err.details.join(' ')}`);
    }
    if (out !== null) assert.ok(!squeezed(await textOf(out)).includes(SECRET), `${form}: the file's text is not in the pdf`);
    else assert.ok(!existsSync(join(root, '.paper', 'export', 'DRAFT.pdf')), form);
    if (form === 'TeX in math') assert.equal(out, null, 'TeX in math that reads a file is refused');
  }
});

test("export: TeX's own sandbox refuses a file read from math, and the export says so", tools(), async () => {
  const secret = secretFile();
  const stage = mkdtempSync(join(tmpdir(), 'pensmith-tex-sandbox-'));
  writeFileSync(join(stage, 'manuscript.md'), `# Paper\n\nA formula $\\input{${secret}}$ here.\n`);
  const args = ['manuscript.md', ...PANDOC_READER, '--to', 'pdf', '--output', 'out.pdf'];
  // The case is live: without the sandbox, this TeX puts the file in the pdf.
  await runPandoc(args, { cwd: stage });
  assert.ok(squeezed(await textOf(join(stage, 'out.pdf'))).includes(SECRET), 'without the sandbox the file is read');
  // The export's own run of Pandoc refuses it, naming the read.
  await assert.rejects(
    runExportPandoc(args, stage, 'pdf'),
    (err: unknown) => err instanceof ExportError && err.kind === 'invalid-input' && /read or write a file outside the export/.test(err.message),
  );
});

test('export: TeX in math that Pandoc cannot read as math is refused for a pdf or a .tex, before any TeX runs', needsTool('pandoc'), async () => {
  const abs = secretFile();
  const refused = [
    ['a file command', `$\\input{${abs}}$`],
    ['a file command in display math', `$$\\InputIfFileExists{${abs}}{}{}$$`],
    ['an environment named for a command', `$\\begin{input}{${abs}}\\end{input}$`],
    ['a name built from parts', `$\\csname input\\endcsname{${abs}}$`],
    ['a shell command', '$\\immediate\\write18{touch pwned}$'],
    ['a pdfTeX file primitive', `$\\pdfobj file {${abs}}$`],
    ['an internal command', `$\\makeatletter\\@@input ${abs}$`],
    ['a command from character codes', `$x^^5cinput{${abs}}$`],
    ['character codes in text', `$\\text{^^5cinput{${abs}}}$`],
    ['a command called by name', `$\\UseName{input}{${abs}}$`],
    ['math in a note', `Text.^[See $\\input{${abs}}$.]`],
    ['math in a heading', `### On $\\openin1=${abs}$`],
    // Pandoc's math reader accepts a definition without reading the body of
    // a macro the formula does not use. Redefining `\)`, which Pandoc writes
    // to close the formula, runs the body there.
    ['a redefined closing delimiter', `$\\renewcommand{\\)}{\\input{${abs}}\\csname ) \\endcsname}$`],
    ['an unused new command', `$\\newcommand{\\x}{\\input{${abs}}}$`],
    ['a redefined math command', `$\\renewcommand{\\alpha}{\\input{${abs}}}$`],
    ['a new environment', `$\\newenvironment{x}{\\input{${abs}}}{}$`],
    ['a provided command', `$\\providecommand*{\\x}{\\input{${abs}}}$`],
    ['a math operator', `$\\DeclareMathOperator{\\x}{\\input{${abs}}}$`],
    ['a definition of math alone', '$\\newcommand{\\x}{\\alpha} \\x$'],
    // It takes a \tag's or \label's argument as written, too; TeX runs it,
    // and prints a \tag's in the pdf.
    ['a file command in a tag', `$$x \\tag{\\input ${abs} }$$`],
    ['a command built in a tag', `$$x \\tag*{\\csname input\\endcsname ${abs} }$$`],
    ['a file command in a label', `$x \\label{\\input ${abs} }$`],
    ['a comment in a label', '$x \\label{a%}$'],
  ] as const;
  for (const format of ['pdf', 'latex'] as const) {
    for (const [form, body] of refused) {
      const err = await pandocRefusal(`# Paper\n\n## Data\n\n${body}\n`, format);
      assert.ok(err instanceof ExportError, `${format}, ${form}: refused`);
      assert.equal(err.kind, 'invalid-input', `${format}, ${form}`);
      assert.match(err.message, /math/i, `${format}, ${form}`);
      assert.ok(err.details.some((d) => d.startsWith('math: ')), `${format}, ${form}: ${err.details.join(' | ')}`);
    }
  }
  // Ordinary math is exported; a docx never runs TeX, so its math is never refused.
  const fine = [
    'An integral $\\int_0^1 x^2\\,dx$, a fraction $\\frac{a}{b}$, $\\mathrm{input}$ and $\\text{input data}$.',
    '$$\\begin{aligned} a &= b \\\\ c &= d \\end{aligned}$$',
    'A matrix $\\begin{pmatrix} 1 & 2 \\end{pmatrix}$ and $\\sum_{i=1}^{n} \\alpha_i$.',
    '$$E = mc^2 \\tag{1.2}$$ and $$F = ma \\label{eq:newton} \\tag*{A}$$',
    'A line break before a variable: $$\\begin{aligned} a &= b \\\\def &= g \\end{aligned}$$',
  ];
  for (const format of ['pdf', 'latex'] as const) {
    for (const body of fine) assert.equal(await pandocRefusal(`# Paper\n\n${body}\n`, format), null, `${format}: ${body}`);
  }
  // A command Pandoc's math reader does not know is refused even when it is
  // harmless, as the README says: a cross-reference, a text command.
  for (const body of ['$\\eqref{eq:one}$', '$\\emph{x}$']) {
    const err = await pandocRefusal(`# Paper\n\n${body}\n`, 'latex');
    assert.ok(err instanceof ExportError && err.kind === 'invalid-input', body);
  }
  assert.equal(await pandocRefusal(`# Paper\n\n$\\input{${abs}}$\n`, 'docx'), null);
});

test('export: a .tex compiled by TeX that reads any file never gets math that redefines a command or runs one in a tag', tools(), async () => {
  const secret = secretFile();
  for (const [form, body] of [
    ['a redefined closing delimiter', `A formula $\\renewcommand{\\)}{\\input{${secret}}\\csname ) \\endcsname}$ here.`],
    ['a file command in a tag', `A formula\n\n$$x \\tag{\\input ${secret} }$$\n\nhere.`],
  ] as const) {
    // The case is live: the .tex Pandoc writes for it, compiled by a TeX that
    // may read any file (MiKTeX, or TeX Live as installed), shows the file.
    assert.ok(await compiledShowsSecret(body, form), `${form}: without the check, the file is in the pdf`);

    // The export writes no such .tex, and no such pdf: the math is refused
    // before TeX runs, not by TeX Live's sandbox or by the trace scan finding
    // the file's path (a file outside the paper's, home and temporary folders
    // has no path the scan looks for).
    for (const format of ['latex', 'pdf'] as const) {
      const { root, inputPath } = paper(`# Paper\n\n## Data\n\n${body}\n`);
      await assert.rejects(
        exportDraft({ inputPath, format, paperRoot: root }),
        (err: unknown) => err instanceof ExportError && err.kind === 'invalid-input' && err.details.some((d) => d.startsWith('math: ')),
        `${format}, ${form}`,
      );
      assert.ok(!existsSync(join(root, '.paper', 'export')), `${format}, ${form}: nothing is exported`);
    }
  }
});

test("export: a command whose letters Pandoc's math reader takes as separate arguments is refused for a pdf or a .tex", tools(), async () => {
  const secret = secretFile();
  // Pandoc's math reader takes each of \genfrac's delimiter arguments as one
  // character, so in `\genfrac\input{…}` it reads `\`, `i`, `n`, `p`, `u`
  // and `t` as arguments and converts the formula. TeX reads one token,
  // \input, which \genfrac's delimiter scan expands: it reads the file.
  const body = `A formula $\\genfrac\\input{${secret}}{}{}{}{a}{b}$ here.`;
  const reading = await readWithPandoc(`# Paper\n\n${body}\n`);
  assert.equal(reading.status, 'read');
  if (reading.status !== 'read') return;
  const math = await mathPandocCannotRead(reading);
  assert.deepEqual(math.status === 'read' ? [...math.unread] : math, [], "the math reader converts it: its check alone lets it through");
  assert.ok(await compiledShowsSecret(body, 'genfrac'), 'the case is live: compiled by TeX, the .tex shows the file');

  // The export refuses it before TeX runs, naming the command.
  for (const format of ['latex', 'pdf'] as const) {
    const { root, inputPath } = paper(`# Paper\n\n## Data\n\n${body}\n`);
    await assert.rejects(
      exportDraft({ inputPath, format, paperRoot: root }),
      (err: unknown) => err instanceof ExportError && err.kind === 'invalid-input' &&
        err.details.some((d) => d.startsWith('math: ') && d.endsWith(' (not math: \\input)')),
      format,
    );
    assert.ok(!existsSync(join(root, '.paper', 'export')), `${format}: nothing is exported`);
  }

  // So is every other command or environment TeX would find where the math
  // reader reads letters: none of these is math, and the reader converts each.
  for (const [form, formula, named] of [
    ['in display math', `$$\\genfrac\\input{${secret}}{}{}{}{a}{b}$$`, '\\input'],
    ['an environment named for a command', `$\\genfrac\\begin{input}{${secret}}{}{}{a}{b}$`, '\\begin{input}'],
    ['a file primitive', '$\\genfrac\\openin ab$', '\\openin'],
    ['a harmless command that is not math', '$\\genfrac\\jobname xy$', '\\jobname'],
  ] as const) {
    for (const format of ['pdf', 'latex'] as const) {
      const err = await pandocRefusal(`# Paper\n\n${formula}\n`, format);
      assert.ok(err instanceof ExportError && err.kind === 'invalid-input', `${format}, ${form}: refused`);
      assert.ok(err.details.some((d) => d.startsWith('math: ') && d.endsWith(` (not math: ${named})`)), `${format}, ${form}: ${err.details.join(' | ')}`);
    }
  }
});

// Math as papers write it: every formula is read by Pandoc's math reader and
// uses only its commands and environments, so none is refused, and a pdf of
// all of them compiles.
const REAL_MATH = [
  '$\\int_{-\\infty}^{\\infty} e^{-x^2}\\,\\mathrm{d}x = \\sqrt{\\pi}$',
  '$\\frac{\\partial f}{\\partial x} + \\nabla \\cdot \\mathbf{E} = \\frac{\\rho}{\\varepsilon_0}$',
  '$\\sum_{i=1}^{n} \\alpha_i x_i \\leq \\prod_{j=1}^{m} \\beta_j$',
  '$\\lim_{n \\to \\infty} \\left(1 + \\frac{1}{n}\\right)^n = e$',
  '$\\hat{\\beta} = (X^\\top X)^{-1} X^\\top y$ and $\\bar{x} \\pm \\tilde{\\sigma}$',
  '$\\operatorname*{arg\\,max}_{\\theta} \\log p(\\mathbf{x} \\mid \\theta)$ and $\\arg\\max_k f(k)$',
  '$\\mathrm{Var}(X) = \\mathbb{E}[X^2] - (\\mathbb{E}[X])^2$ and $X \\sim \\mathcal{N}(\\mu, \\sigma^2)$',
  '$\\Pr(A \\mid B) = \\dfrac{\\Pr(B \\mid A)\\Pr(A)}{\\Pr(B)}$, $\\tfrac{1}{2}$ and $\\binom{n}{k}$',
  '$\\genfrac{(}{)}{0pt}{}{n}{k}$ and $\\sqrt[3]{x}$ and $\\mathcal{O}(n \\log n)$',
  '$\\left\\langle x, y \\right\\rangle$, $\\lVert x \\rVert_2$, $\\lvert z \\rvert$, $\\lfloor x \\rfloor$, $\\lceil x \\rceil$',
  '$\\forall \\epsilon > 0 \\; \\exists \\delta > 0 : |x - a| < \\delta \\implies |f(x) - f(a)| < \\epsilon$',
  '$A \\subseteq B \\cup C$, $A \\cap B = \\emptyset$, $x \\in \\mathbb{R}^n$, $\\{ x \\mid x > 0 \\}$, $A \\setminus B$',
  '$f : X \\to Y$, $x \\mapsto x^2$, $P \\Rightarrow Q$, $P \\iff Q$, $g \\circ f$, $a \\equiv b \\pmod{n}$',
  '$\\hbar \\omega$, $\\ell^2$, $\\Re(z)$, $\\Im(z)$, $\\aleph_0$, $\\infty$, $f\'(x)$, $\\Delta t$, $\\Gamma(\\tfrac{1}{2})$',
  '$\\vec{v} \\times \\vec{w}$, $\\dot{x}$, $\\ddot{x}$, $\\overline{AB}$, $\\widehat{ABC}$, $A \\otimes B \\oplus C$',
  '$\\overbrace{a + b}^{n}$, $\\underbrace{x + y}_{m}$, $\\overset{!}{=}$, $\\stackrel{\\text{def}}{=}$, $\\xrightarrow{f}$',
  '$\\big( \\Big[ \\bigg\\{ x \\bigg\\} \\Big] \\big)$, $\\approx$, $\\propto$, $\\neq$, $\\geq$, $\\ll$, $\\perp$, $\\neg p \\land q \\lor r$',
  '$\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}$, $\\begin{bmatrix} a \\\\ b \\end{bmatrix}$, $\\det\\begin{vmatrix} a & b \\\\ c & d \\end{vmatrix}$',
  '$|x| = \\begin{cases} x & \\text{if } x \\geq 0 \\\\ -x & \\text{otherwise} \\end{cases}$',
  '$$\\begin{aligned} f(x) &= (x + 1)^2 \\\\ &= x^2 + 2x + 1 \\end{aligned}$$',
  '$$\\begin{array}{lcr} a & b & c \\\\ 1 & 2 & 3 \\end{array}$$',
  '$$\\mathcal{L}(\\theta) = -\\frac{1}{N} \\sum_{i=1}^{N} \\log p_\\theta(y_i \\mid x_i) \\tag{1}$$',
  '$$E = mc^2 \\label{eq:energy} \\tag{2}$$',
  '$$\\boxed{\\displaystyle \\oint_C \\mathbf{F} \\cdot d\\mathbf{r} = \\iint_S (\\nabla \\times \\mathbf{F}) \\cdot d\\mathbf{S}}$$',
  '$\\textbf{w}^{(t+1)} = \\textbf{w}^{(t)} - \\eta \\nabla_{\\mathbf{w}} \\mathcal{L}$, $\\mathfrak{g}$, $\\mathsf{T}$, $\\mathtt{x}$',
  '$\\sum_{\\substack{i < j \\\\ i, j \\in S}} a_{ij}$, $\\max_{x} \\min_{y}$, $\\sup$, $\\inf$, $\\limsup$, $\\exp(-\\lambda t)$, $\\sin \\theta \\cos \\phi$',
  '$\\phantom{x}$, $a \\quad b \\qquad c \\, d \\: e \\; f \\! g$, $50\\%$, $\\#S$, $\\ldots$, $\\cdots$, $\\vdots$, $\\ddots$',
] as const;

// Nor are siunitx's quantities, which the math reader converts. Pandoc's own
// preamble does not load siunitx, so only a .tex compiled with it loaded
// prints them; the pdf exported below holds none.
const SIUNITX_MATH = [
  '$\\SI{3}{\\metre}$', '$\\unit{\\kilo\\gram\\per\\second\\squared}$', '$\\SIrange{1}{2}{\\milli\\metre}$', '$\\numrange{1}{2}$',
  '$\\qtyrange{1}{2}{\\metre\\tothe{3}}$',
] as const;

test('export: math as papers write it is not refused, and a pdf and a .tex of it export', tools(), async () => {
  // Each formula is read once, and that reading is checked for both formats,
  // one formula after another, so no Pandoc run waits on others for its time.
  for (const formula of [...REAL_MATH, ...SIUNITX_MATH]) {
    const md = `# Paper\n\n${formula}\n`;
    const reading = await readWithPandoc(md);
    for (const format of ['pdf', 'latex'] as const) {
      const err = await pandocRefusal(md, format, reading);
      assert.equal(err, null, `${format}: ${formula}: ${err?.details.join(' | ') ?? ''}`);
    }
  }
  for (const format of ['pdf', 'latex'] as const) {
    const { root, inputPath } = paper(`# Paper\n\n## Model\n\n${REAL_MATH.join('\n\n')}\n`);
    const res = await exportDraft({ inputPath, format, paperRoot: root });
    assert.ok(existsSync(res.outputPath), format);
  }
});

test('export: a docx or pdf of a text with an image is refused, and nothing is read or fetched', tools(), async () => {
  const secret = secretFile();
  const srv = await listen();
  try {
    for (const format of ['docx', 'pdf'] as const) {
      for (const [form, img] of [
        ['a URL', `![Figure 1](${srv.url}/p.png?topic=tidal-barrages)`],
        ['a local path', `![Figure 2](${secret})`],
        ['a relative path out of the paper', '![Figure 3](../../secret.png)'],
      ] as const) {
        const { root, inputPath } = paper(`# Paper\n\n## Results\n\nAs shown below.\n\n${img}\n`);
        await assert.rejects(
          exportDraft({ inputPath, format, paperRoot: root }),
          (err: unknown) => err instanceof ExportError && err.kind === 'invalid-input' && /image/i.test(err.message),
          `${format}, ${form}`,
        );
        assert.ok(!existsSync(join(root, '.paper', 'export')), `${format}, ${form}: nothing is exported`);
      }
    }
    assert.deepEqual(srv.hits, [], 'Pandoc fetched nothing');
  } finally {
    srv.server.close();
  }
});

test('export: the details of a refused image or formula show no control or format character of the paper', needsTool('pandoc'), async () => {
  // An escape, a bidirectional override and a joiner in an image's address or a formula would reach the terminal as typed.
  const odd = (s: string): boolean => /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s);
  const image = await pandocRefusal('# Paper\n\n![x](a\u001b[31mb\u202ec\u200dd.png)\n', 'docx');
  assert.ok(image instanceof ExportError && image.kind === 'invalid-input', String(image));
  assert.deepEqual(image.details, ['image: a %5B31mb c d.png']);
  const math = await pandocRefusal('# Paper\n\n$\\input{a\u001b[31mb\u202ec\u200dd}$\n', 'pdf');
  assert.ok(math instanceof ExportError && math.kind === 'invalid-input', String(math));
  assert.deepEqual(math.details, ['math: \\input{a [31mb c d} (not math: \\input)']);
  assert.ok(![...image.details, ...math.details].some(odd), 'no detail holds one');
});

test('export: a docx still embeds no file for an image written as raw HTML, and fetches nothing', needsTool('pandoc'), async () => {
  const srv = await listen();
  try {
    const { root, inputPath } = paper(`# Paper\n\n## Results\n\nText <img src="${srv.url}/raw.png"> here.\n`);
    const res = await exportDraft({ inputPath, format: 'docx', paperRoot: root });
    const zip = await JSZip.loadAsync(readFileSync(res.outputPath));
    assert.deepEqual(Object.keys(zip.files).filter((n) => n.startsWith('word/media/')), []);
    assert.deepEqual(srv.hits, []);
  } finally {
    srv.server.close();
  }
});

test('done --format docx: a paper with an image is refused before the audit, and nothing is fetched', needsTool('pandoc'), async () => {
  const srv = await listen();
  try {
    const root = await compiledPaper({
      title: 'Tidal Barrages', bib: '',
      sections: [{ slug: 'results', title: 'Results', draft: `As shown below.\n\n![Figure 1](${srv.url}/p.png?topic=tidal)\n` }],
    });
    // No terminal and no --yolo: before the audit, done would keep a pending confirmation (exit 3).
    const r = runCli(['done', '--raw', '--format', 'docx'], root);
    assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
    assert.match(r.stdout + r.stderr, /image/i);
    assert.ok(!existsSync(join(root, '.paper', 'gates', 'export.json')), 'no audit was kept: it was refused before');
    assert.ok(!existsSync(join(root, '.paper', 'export')) || readdirSync(join(root, '.paper', 'export')).length === 0);
    assert.deepEqual(srv.hits, []);
    // Markdown keeps the image as written: nothing is read or fetched for it.
    const md = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
    assert.equal(md.status, 0, `stdout=${md.stdout}\nstderr=${md.stderr}`);
    assert.deepEqual(srv.hits, []);
  } finally {
    srv.server.close();
  }
});

test('done --format latex: TeX in math that reads a file is refused before the audit, and nothing is exported', needsTool('pandoc'), async () => {
  const root = await compiledPaper({
    title: 'Tidal Barrages', bib: '',
    sections: [{ slug: 'data', title: 'Data', draft: `The model is $\\input{${secretFile()}}$ here.\n` }],
  });
  // No terminal and no --yolo: past the check, done would keep a pending confirmation (exit 3).
  const r = runCli(['done', '--raw', '--format', 'latex'], root);
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stdout + r.stderr, /math/i);
  assert.ok(!existsSync(join(root, '.paper', 'gates', 'export.json')), 'no audit was kept: it was refused before');
  assert.ok(!existsSync(join(root, '.paper', 'export')) || readdirSync(join(root, '.paper', 'export')).length === 0);
});

// TeX's sandbox refuses a path with a part that starts with a dot, and
// Pandoc writes its input.tex in a folder of the system temporary folder, so
// a TMPDIR under a dot folder (~/.cache/tmp) made every PDF fail, and fail
// with the accusation that the paper's math asks TeX to read a file.
test('done --format pdf: a TMPDIR under a dot folder still makes the PDF, and the PDF names no part of the temporary path', tools(), async () => {
  const dotted = join(mkdtempSync(join(tmpdir(), 'pensmith-dot-tmp-')), 'home', '.cache', 'tmp');
  mkdirSync(dotted, { recursive: true });
  const root = await compiledPaper({
    title: 'Tidal Barrages',
    bib: '@article{alpha2019, author = {Alpha, Al}, title = {Barrage Effects}, journal = {K}, year = {2019}, doi = {10.1000/alpha}}\n',
    sections: [{ slug: 'intro', title: 'Introduction', draft: 'Barrages change estuaries in measurable ways [@alpha2019].\n', sources: ['alpha2019'] }],
  });
  const r = runCli(['done', '--yolo', '--raw', '--no-score', '--format', 'pdf'], root, { TMPDIR: dotted });
  assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  const pdf = join(root, '.paper', 'export', 'DRAFT.pdf');
  assert.ok(existsSync(pdf), 'the PDF is made');
  assert.ok(!readFileSync(pdf).toString('latin1').includes('.cache'), 'the PDF names no part of the temporary path');
});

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
// Now raw TeX and raw-format blocks are read as text, TeX runs with file
// reads and writes kept to its own folder and no shell, and a docx or pdf
// export of a text with an image is refused before anything is fetched:
// Pandoc would read the image from wherever its address points. Pandoc's
// reading of the text for that check runs in its sandbox.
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
import { exportDraft, ExportError } from '../bin/lib/exporter.js';
import { compiledPaper, needsTool, runCli } from './lib/export-fixture.js';

const SECRET = 'HOST-SECRET-WORDS-7d2f';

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
  if (file.endsWith('.docx')) {
    const zip = await JSZip.loadAsync(readFileSync(file));
    const parts = await Promise.all(Object.values(zip.files).filter((f) => !f.dir).map((f) => f.async('string')));
    return parts.join('\n');
  }
  const r = spawnSync('pdftotext', [file, '-'], { encoding: 'utf8' });
  return `${r.stdout}\n${readFileSync(file).toString('latin1')}`;
}

const tools = (): { skip: string | false } => {
  const p = needsTool('pandoc');
  return p.skip ? p : needsTool('pdflatex');
};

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
    if (out !== null) assert.doesNotMatch(await textOf(out), new RegExp(SECRET), `${form}: the file's text is not in the pdf`);
    else assert.ok(!existsSync(join(root, '.paper', 'export', 'DRAFT.pdf')), form);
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

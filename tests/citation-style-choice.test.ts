// tests/citation-style-choice.test.ts — the citation style the user chose is the
// one the export uses.
//
// The intake clarifier asks which of eight styles to use, but done picked the
// style from a hard-coded discipline map with four values, so AMA, Vancouver,
// Harvard and Chicago notes could never be chosen, and disciplines.json (the
// presets PRD §8 defines) was never read. The style now comes from, in order:
// config.toml `[project] citation_style` (written by `pensmith new
// --citation-style`, or edited by hand), a "Citation style:" answer in
// INTAKE.md, then the discipline's preset in disciplines.json.
//
// A config.toml that cannot be read is not "no choice": the export used to
// print the whole paper in APA, with no word, over a file that held the
// user's choice of IEEE. It refuses instead (exit 2) and exports nothing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INTAKE_ANSWERS } from './lib/intake-answers.js';
import { parse as parseToml } from 'smol-toml';
import { normalizeStyleName, resolveStyleName, SUPPORTED_STYLES } from '../bin/lib/citations.js';
import { compiledPaper, nothingExported, runCli } from './lib/export-fixture.js';
import { ProjectConfigError } from '../bin/lib/project-config.js';
import { resolveCitationStyle } from '../bin/lib/citation-style.js';

const BIB = [
  '@article{zeta2020, author = {Zeta, Zed}, title = {Tidal Sediment Transport}, journal = {J}, year = {2020}, doi = {10.1000/zeta}}',
  '@article{alpha2019, author = {Alpha, Al}, title = {Barrage Effects}, journal = {K}, year = {2019}, doi = {10.1000/alpha}}',
  '',
].join('\n');

async function paper(extra: { intake?: string; configToml?: string }): Promise<string> {
  return compiledPaper({
    bib: BIB,
    ...extra,
    sections: [{ slug: 'intro', title: 'Introduction', draft: 'Barrages trap sediment [@zeta2020]. Beds change [@alpha2019].\n', sources: ['zeta2020', 'alpha2019'] }],
  });
}

function exported(root: string): string {
  const r = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
  assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  return readFileSync(join(root, '.paper', 'export', 'DRAFT.md'), 'utf8');
}

test('config.toml citation_style is honoured over the discipline default', async () => {
  // Psychology defaults to APA; the user chose Vancouver.
  const md = exported(await paper({ intake: 'Discipline: psychology\n', configToml: '[project]\ncitation_style = "vancouver"\n' }));
  assert.match(md, /trap sediment \(1\)\. Beds change \(2\)\./, md);
  assert.doesNotMatch(md, /\(Zeta, 2020\)/);
});

test('a "Citation style:" answer in INTAKE.md is honoured', async () => {
  const md = exported(await paper({ intake: 'Discipline: computer science\nCitation style: Chicago (Author-Date)\n' }));
  assert.match(md, /\(Zeta 2020\)/, md);
});

test('with no choice, the discipline preset from disciplines.json is used (CS → IEEE)', async () => {
  const md = exported(await paper({ intake: 'Discipline: computer science\n' }));
  assert.match(md, /trap sediment \[1\]\. Beds change \[2\]\./, md);
});

test('an unsupported style is named in a warning and the discipline default is used', async () => {
  const root = await paper({ intake: 'Discipline: history\n', configToml: '[project]\ncitation_style = "turabian"\n' });
  const r = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
  assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stderr, /citation style 'turabian' is not supported/);
  // History defaults to Chicago notes-bibliography (PRD §8): footnotes.
  assert.match(readFileSync(join(root, '.paper', 'export', 'DRAFT.md'), 'utf8'), /\[\^1\]/);
});

test('disciplines.json matches PRD §8 and is the only source of discipline defaults', () => {
  const presets = JSON.parse(readFileSync(new URL('../templates/presets/disciplines.json', import.meta.url), 'utf8')) as Record<string, { defaultCitationStyle: string }>;
  // PRD §8: Biology "AMA or Vancouver", History "Chicago Notes-Bibliography".
  assert.ok(['ama', 'vancouver'].includes(presets['biology']!.defaultCitationStyle), presets['biology']!.defaultCitationStyle);
  assert.equal(presets['history']!.defaultCitationStyle, 'chicago-notes-bib');
  assert.equal(presets['computer-science']!.defaultCitationStyle, 'ieee');
  for (const [discipline, preset] of Object.entries(presets)) {
    assert.ok(SUPPORTED_STYLES.includes(preset.defaultCitationStyle), `${discipline}: ${preset.defaultCitationStyle} has no CSL file`);
    assert.equal(resolveStyleName(discipline), preset.defaultCitationStyle, discipline);
  }
  assert.equal(resolveStyleName('unknown-field'), presets['other']!.defaultCitationStyle);
});

test('the clarifier\'s eight style names all map to a shipped style', () => {
  for (const name of ['APA', 'MLA', 'Chicago NB', 'Chicago AD', 'Chicago (Notes-Bibliography)', 'Chicago (Author-Date)', 'IEEE', 'AMA', 'Vancouver', 'Harvard']) {
    assert.ok(normalizeStyleName(name), `${name} must map to a style`);
  }
  assert.equal(normalizeStyleName('turabian'), null);
});

test('a style name with an edition, "style" or "referencing" maps too; Chicago\'s two systems stay apart', () => {
  const cases: Array<[string, string]> = [
    ['APA 7th edition', 'apa'], ['APA (7th ed.)', 'apa'], ['APA, 7th ed.', 'apa'], ['apa 7th ed', 'apa'],
    ['MLA 9th edition', 'mla'], ['MLA (9th edition)', 'mla'], ['MLA 8th ed.', 'mla'],
    ['IEEE style', 'ieee'], ['IEEE citation style', 'ieee'], ['Vancouver style', 'vancouver'], ['Harvard referencing', 'harvard'],
    ['Chicago (Author-Date)', 'chicago-author-date'], ['Chicago author-date style', 'chicago-author-date'],
    ['Chicago notes-bibliography style', 'chicago-notes-bib'], ['Chicago 17th edition', 'chicago-notes-bib'],
  ];
  for (const [name, key] of cases) assert.equal(normalizeStyleName(name), key, name);
  assert.equal(normalizeStyleName('Turabian 9th edition'), null);
  assert.equal(normalizeStyleName('style'), null);
});

test('pensmith new --citation-style answers the style question and persists it to .paper/config.toml; an unknown style is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-style-new-'));
  const { citation_style: _given, ...rest } = INTAKE_ANSWERS;
  void _given;
  const r = runCli(['new', '--citation-style', 'AMA', '--answers', JSON.stringify({ assignment: 'Write about tidal energy.', ...rest })], dir);
  assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  const cfg = parseToml(readFileSync(join(dir, '.paper', 'config.toml'), 'utf8')) as { project?: { citation_style?: string } };
  assert.equal(cfg.project?.citation_style, 'ama');

  const bad = mkdtempSync(join(tmpdir(), 'pensmith-style-bad-'));
  const b = runCli(['new', '--citation-style', 'turabian'], bad);
  assert.equal(b.status, 2, `stdout=${b.stdout}\nstderr=${b.stderr}`);
  assert.match(b.stderr, /turabian/);
});

// An unclosed string on line 3, after the citation style the user chose.
const BROKEN_CONFIG = '[project]\ncitation_style = "ieee"\ntitle = "Coastal wetlands\n';

test('a config.toml that does not parse refuses the export with its line and column, and exports nothing', async () => {
  const root = await paper({ intake: 'Discipline: psychology\n', configToml: BROKEN_CONFIG });
  const r = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stderr, /REFUSED — \.paper\/config\.toml is not valid TOML \(line 3, column \d+/, r.stderr);
  assert.match(r.stderr, /citation style is unknown/);
  assert.doesNotMatch(r.stdout + r.stderr, /\(apa citations\)|\n\s+at /);
  nothingExported(root);
  // The same file with the string closed is the user's choice, kept.
  const fixed = await paper({ intake: 'Discipline: psychology\n', configToml: BROKEN_CONFIG.replace('wetlands\n', 'wetlands"\n') });
  const ok = runCli(['done', '--yolo', '--raw', '--format', 'md'], fixed);
  assert.equal(ok.status, 0, `stdout=${ok.stdout}\nstderr=${ok.stderr}`);
  assert.match(ok.stdout, /\(ieee citations\)/);
  assert.match(readFileSync(join(fixed, '.paper', 'export', 'DRAFT.md'), 'utf8'), /trap sediment \[1\]\. Beds change \[2\]\./);
});

test('resolveCitationStyle refuses a config.toml that cannot be read, and never reads it as no choice', async () => {
  const root = await paper({ intake: 'Discipline: psychology\n', configToml: BROKEN_CONFIG });
  assert.throws(() => resolveCitationStyle(root), (e: unknown) => {
    assert.ok(e instanceof ProjectConfigError, String(e));
    assert.equal(e.exitCode, 2);
    assert.match(e.message, /^\.paper\/config\.toml is not valid TOML \(line 3, column \d+/);
    return true;
  });
  // Without a file there is no choice, and the discipline's preset is the style.
  const bare = await paper({ intake: 'Discipline: psychology\n' });
  assert.equal(resolveCitationStyle(bare).style, 'apa');
});

// tests/intake-existing-paper.test.ts — `pensmith new` never silently replaces a paper.
//
// A second `pensmith new` in a folder holding a paper rewrote PROJECT.md,
// INTAKE.raw.local, INTAKE.json and the citation style with no guard and no
// backup: a pasted assignment was gone, and the old outline, sections and
// library went on under the new intake to export. With --pii-redact, intake
// printed every raw value it redacted to stdout, which in Claude Code goes
// straight to the model the user asked to keep them from. And an image-only
// assignment.pdf printed "using the assignment in assignment.pdf", then "put
// an assignment.txt, .md or .pdf in this folder".
//
// Now intake on a finished paper refuses (exit 2) a run that would change
// its assignment or an answer, unless `--force` starts over (the old intake
// is kept in .paper/intake-replaced/); a thesis edit or a rerun that changes
// nothing still works. Redaction is reported by kind and count only. A PDF
// with no readable text is named as such.

import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAssignment } from '../bin/lib/intake-record.js';
import { runCli } from './lib/export-fixture.js';

const INTAKE_MOD = new URL('../bin/cli/intake.ts', import.meta.url).href;
const TSX_LOADER = import.meta.resolve('tsx');

const A1 = { topic: 'visible islands', discipline: 'other', length_words: '1500', citation_style: 'apa', audience: 'undergrads', counterargument: 'none' };
const A2 = { topic: '1848 revolutions', discipline: 'history', length_words: '2000', citation_style: 'mla', audience: 'seminar', counterargument: 'none' };

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'pensmith-intake-existing-'));
}

const intakeJson = (dir: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(dir, '.paper', 'INTAKE.json'), 'utf8')) as Record<string, unknown>;

/** A finished intake for MATH 340, the assignment given on the command line. */
function finished(): string {
  const dir = tmp();
  const r = runCli(['new', '--answers', JSON.stringify({ assignment: 'MATH 340 pasted assignment on visible islands.', ...A1 })], dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return dir;
}

test('a second new with another assignment and answers refuses (exit 2) and changes nothing', () => {
  const dir = finished();
  const before = {
    project: readFileSync(join(dir, '.paper', 'PROJECT.md'), 'utf8'),
    intake: readFileSync(join(dir, '.paper', 'INTAKE.json'), 'utf8'),
    config: readFileSync(join(dir, '.paper', 'config.toml'), 'utf8'),
  };
  const r = runCli(['new', '--answers', JSON.stringify({ assignment: 'HIST 210 other assignment on 1848.', ...A2 })], dir);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /already/i, 'it says a paper is already here');
  assert.match(r.stderr, /--force/, 'and how to start over');
  assert.equal(readFileSync(join(dir, '.paper', 'PROJECT.md'), 'utf8'), before.project, 'the assignment is kept');
  assert.equal(readFileSync(join(dir, '.paper', 'INTAKE.json'), 'utf8'), before.intake, 'the answers are kept');
  assert.equal(readFileSync(join(dir, '.paper', 'config.toml'), 'utf8'), before.config, 'the citation style is kept');
});

test('a second new that changes only the citation style refuses too, and says where the style is set', () => {
  const dir = finished();
  const r = runCli(['new', '--citation-style', 'chicago'], dir);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /citation_style/);
  assert.match(r.stderr, /config\.toml/);
  assert.equal(intakeJson(dir)['citation_style'], 'apa');
});

test('an assignment.txt that differs from the kept assignment is not taken in silently', () => {
  const dir = finished();
  writeFileSync(join(dir, 'assignment.txt'), 'HIST 210 other assignment on 1848.\n');
  const r = runCli(['new'], dir);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(readAssignment(dir) ?? '', /MATH 340/);
});

test('new --force starts over: the old intake is kept in .paper/intake-replaced/, then the new one is taken', () => {
  const dir = finished();
  const r = runCli(['new', '--force', '--answers', JSON.stringify({ assignment: 'HIST 210 other assignment on 1848.', ...A2 })], dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(readAssignment(dir) ?? '', /HIST 210/);
  assert.equal(intakeJson(dir)['citation_style'], 'mla');
  const kept = join(dir, '.paper', 'intake-replaced');
  const runs = readdirSync(kept);
  assert.equal(runs.length, 1);
  assert.match(readFileSync(join(kept, runs[0]!, 'PROJECT.md'), 'utf8'), /MATH 340/, 'the old assignment is kept');
  assert.equal((JSON.parse(readFileSync(join(kept, runs[0]!, 'INTAKE.json'), 'utf8')) as { citation_style: string }).citation_style, 'apa');
  assert.match(r.stdout + r.stderr, /outline/, 'it says the outline and sections were made for the old assignment');
});

test('rerunning new with what the paper already has, or with only a new thesis, still works', () => {
  const dir = finished();
  const same = runCli(['new', '--answers', JSON.stringify(A1)], dir);
  assert.equal(same.status, 0, same.stdout + same.stderr);
  const plain = runCli(['new'], dir);
  assert.equal(plain.status, 0, `the stored answers are the paper's; nothing is asked again\n${plain.stdout}${plain.stderr}`);
  const thesis = runCli(['new', '--thesis', 'Islands are rare.'], dir);
  assert.equal(thesis.status, 0, thesis.stdout + thesis.stderr);
  assert.match(readAssignment(dir) ?? '', /MATH 340[\s\S]*Thesis: Islands are rare\./);
  assert.equal(intakeJson(dir)['topic'], A1.topic);
});

test('--pii-redact reports what it redacted by kind and count, never the values', () => {
  const dir = tmp();
  writeFileSync(
    join(dir, 'assignment.txt'),
    'Student: Jane Doe, jane.doe@example.edu, phone 555-123-4567.\n' +
      'Seminar tutor: José García, on +44 20 7946 0958.\n' +
      'Write a 1500-word essay on deep learning.\n',
  );
  const values = ['jane.doe@example.edu', '555-123-4567', 'Jane Doe', 'José García', '+44 20 7946 0958', '7946 0958'];
  /** Every file pensmith keeps in .paper/ except the raw copy, which is the one place the values may stay. */
  const keptFiles = (): string[] => readdirSync(join(dir, '.paper')).filter((name) => name !== 'INTAKE.raw.local');
  const assertNoneKept = (when: string): void => {
    for (const name of keptFiles()) {
      const text = readFileSync(join(dir, '.paper', name), 'utf8');
      for (const value of values) assert.ok(!text.includes(value), `${when}: .paper/${name} holds ${value}`);
    }
  };

  const first = runCli(['new', '--pii-redact'], dir);
  assert.equal(first.status, 3, first.stdout + first.stderr);
  // The questions kept for the answering run, and the assignment, are what the model is later shown.
  assert.ok(keptFiles().includes('INTAKE.pending.json') && keptFiles().includes('PROJECT.md'), keptFiles().join(', '));
  assertNoneKept('after the first run');

  const answers = { ...A1, audience: 'seminar led by José García (+44 20 7946 0958)' };
  const second = runCli(['new', '--answers', JSON.stringify(answers)], dir);
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.ok(keptFiles().includes('INTAKE.json') && keptFiles().includes('PROJECT.md'), keptFiles().join(', '));
  assertNoneKept('after the answers');
  assert.equal(intakeJson(dir)['audience'], 'seminar led by [REDACTED:NAME] ([REDACTED:PHONE])');

  for (const out of [first.stdout + first.stderr, second.stdout + second.stderr]) {
    for (const value of values) assert.ok(!out.includes(value), `the run printed ${value}`);
  }
  assert.match(first.stdout, /redacted/i);
  for (const kind of ['EMAIL', 'PHONE', 'NAME']) assert.match(first.stdout, new RegExp(kind));
  assert.match(first.stdout, /INTAKE\.raw\.local/);
  const raw = readFileSync(join(dir, '.paper', 'INTAKE.raw.local'), 'utf8');
  for (const value of ['jane.doe@example.edu', 'José García', '+44 20 7946 0958']) assert.ok(raw.includes(value), `the raw text stays local: ${value}`);
});

test('an image-only assignment.pdf is named as having no readable text, not as missing', () => {
  const dir = tmp();
  copyFileSync(fileURLToPath(new URL('./fixtures/sample-zero-trace.pdf', import.meta.url)), join(dir, 'assignment.pdf'));
  const r = runCli(['new'], dir, { PENSMITH_PYTHON: '/nonexistent' });
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /using the assignment in assignment\.pdf/);
  assert.doesNotMatch(r.stderr, /put an assignment\.txt, \.md or \.pdf in this folder/);
  assert.match(r.stderr, /assignment\.pdf has no readable text/);
  assert.doesNotMatch(r.stderr, /UNVERIFIABLE/, 'no quote-verification warning about an assignment');
  const pending = JSON.parse(r.stdout.trim().split('\n').at(-1)!) as { summary: string };
  assert.match(pending.summary, /no readable text/);
  assert.equal(existsSync(join(dir, '.paper', 'INTAKE.json')), false);
});

// `--force` copies each intake file aside, then removes the originals: the
// kept folder holds the earlier intake's own bytes, nothing is removed until
// every copy is made, and a dry run creates nothing.

/** The one run folder in .paper/intake-replaced/. */
function keptRun(dir: string): string {
  const kept = join(dir, '.paper', 'intake-replaced');
  const runs = readdirSync(kept);
  assert.equal(runs.length, 1);
  return join(kept, runs[0]!);
}

test('new --force keeps the earlier assignment itself when PROJECT.md is a symlink inside .paper/, never a link that no longer resolves', () => {
  const dir = finished();
  const project = join(dir, '.paper', 'PROJECT.md');
  writeFileSync(join(dir, '.paper', 'kept-project.md'), readFileSync(project, 'utf8'));
  rmSync(project);
  symlinkSync('kept-project.md', project);
  const r = runCli(['new', '--force', '--answers', JSON.stringify({ assignment: 'HIST 210 other assignment on 1848.', ...A2 })], dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const keptProject = join(keptRun(dir), 'PROJECT.md');
  assert.ok(lstatSync(keptProject).isFile(), 'the kept PROJECT.md is a copy of the earlier assignment, not the link');
  assert.match(readFileSync(keptProject, 'utf8'), /MATH 340/);
  assert.match(readFileSync(join(dir, '.paper', 'kept-project.md'), 'utf8'), /MATH 340/, 'the link\'s target is left as it is');
  assert.match(readAssignment(dir) ?? '', /HIST 210/);
});

test('new --force refuses a PROJECT.md that links out of .paper/, and moves nothing', () => {
  // The link could point at any of the user's files; copying it into
  // intake-replaced/ would read it. pensmith refuses before anything moves.
  const dir = finished();
  const project = join(dir, '.paper', 'PROJECT.md');
  writeFileSync(join(dir, 'kept-project.md'), readFileSync(project, 'utf8'));
  rmSync(project);
  symlinkSync('../kept-project.md', project);
  const before = intakeJson(dir);
  const r = runCli(['new', '--force', '--answers', JSON.stringify({ assignment: 'HIST 210 other assignment on 1848.', ...A2 })], dir);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /refused to read .*PROJECT\.md/, r.stdout + r.stderr);
  assert.ok(!existsSync(join(dir, '.paper', 'intake-replaced')), 'nothing was moved aside');
  assert.ok(lstatSync(project).isSymbolicLink(), 'the link stays where it is');
  assert.deepEqual(intakeJson(dir), before, 'the answers stay in place');
  assert.match(readFileSync(join(dir, 'kept-project.md'), 'utf8'), /MATH 340/, 'the link\'s target is left as it is');
});

test('new --force with a folder where an intake file belongs refuses (exit 2), names it, and moves nothing', () => {
  const dir = finished();
  const intakeMd = join(dir, '.paper', 'INTAKE.md');
  rmSync(intakeMd);
  mkdirSync(intakeMd);
  writeFileSync(join(intakeMd, 'note.txt'), 'a note\n');
  const before = intakeJson(dir);
  const r = runCli(['new', '--force', '--answers', JSON.stringify({ assignment: 'HIST 210 other assignment on 1848.', ...A2 })], dir);
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 2, out);
  assert.match(out, /pensmith new: .*INTAKE\.md is a folder/, out);
  assert.doesNotMatch(out, /EISDIR|\n\s+at /, 'a refusal, not a stack trace');
  assert.ok(!existsSync(join(dir, '.paper', 'intake-replaced')), 'nothing was moved aside');
  assert.ok(lstatSync(intakeMd).isDirectory(), 'the folder stays where it is');
  assert.equal(readFileSync(join(intakeMd, 'note.txt'), 'utf8'), 'a note\n', 'with what it holds');
  assert.deepEqual(intakeJson(dir), before, 'the answers stay in place');
  assert.match(readAssignment(dir) ?? '', /MATH 340/, 'so does the assignment');
});

test('a dry run of new --force creates nothing: no intake-replaced folder, every intake file in place', () => {
  // The CLI never runs a verb in a dry run, so the command is called directly,
  // in a process of its own (PENSMITH_DRY_RUN and the folder are process-wide):
  // atomic-write's refusal is the backstop, and it must come before any folder is made.
  const dir = tmp();
  mkdirSync(join(dir, '.paper'));
  writeFileSync(join(dir, '.paper', 'INTAKE.json'), '{"version":1,"intake":{}}\n');
  writeFileSync(join(dir, '.paper', 'PROJECT.md'), '# proj\n');
  const script = [
    `const { intakeCommand } = await import(${JSON.stringify(INTAKE_MOD)});`,
    'let thrown = null;',
    'try { await intakeCommand.run({ args: { force: true }, rawArgs: [], cmd: intakeCommand }); } catch (e) { thrown = e?.code ?? String(e); }',
    'process.stdout.write(`\\nTHROWN=${thrown}\\n`);',
  ].join('\n');
  const home = tmp();
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  for (const k of ['HOME', 'USERPROFILE', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'LOCALAPPDATA']) env[k] = home;
  env['PENSMITH_DRY_RUN'] = '1';
  env['PENSMITH_NO_LLM'] = '1';
  const r = spawnSync(process.execPath, ['--import', TSX_LOADER, '--input-type=module', '-e', script], { cwd: dir, env, encoding: 'utf8' });
  assert.match(r.stdout, /THROWN=PENSMITH_DRY_RUN/, r.stdout + r.stderr);
  assert.equal(existsSync(join(dir, '.paper', 'intake-replaced')), false, 'a dry run makes no folder');
  assert.deepEqual(readdirSync(join(dir, '.paper')).sort(), ['INTAKE.json', 'PROJECT.md']);
});

// A style the user set by hand in config.toml is the paper's own: the refusal
// above tells them to set it there, and a later `new` that goes ahead (it
// changes nothing, or only the thesis) used to write the intake's answer back
// over it. Only a run that makes the intake (a new paper, or one started over)
// writes the style; a run that keeps the paper's answers leaves it alone,
// unless config.toml holds none.

const configToml = (dir: string): string => readFileSync(join(dir, '.paper', 'config.toml'), 'utf8');

/** A finished paper (style apa) whose config.toml was then set by hand to chicago-author-date. */
function finishedWithHandSetStyle(): string {
  const dir = finished();
  const before = configToml(dir);
  assert.match(before, /citation_style\s*=\s*"apa"/, before);
  writeFileSync(join(dir, '.paper', 'config.toml'), before.replace(/citation_style\s*=\s*"apa"/, 'citation_style = "chicago-author-date"'));
  assert.match(configToml(dir), /chicago-author-date/);
  return dir;
}

test('a later new that goes ahead leaves a citation style set by hand in config.toml alone', () => {
  const dir = finishedWithHandSetStyle();
  const handSet = configToml(dir);
  const plain = runCli(['new'], dir);
  assert.equal(plain.status, 0, plain.stdout + plain.stderr);
  assert.equal(configToml(dir), handSet, 'a plain new leaves config.toml as the user set it');
  const thesis = runCli(['new', '--thesis', 'Islands are rare.'], dir);
  assert.equal(thesis.status, 0, thesis.stdout + thesis.stderr);
  assert.equal(configToml(dir), handSet, 'a thesis change leaves it too');
  assert.equal(intakeJson(dir)['citation_style'], 'apa', 'the intake keeps its own answer');
});

test('a later new that gives the stored answers again leaves the hand-set style alone', () => {
  // The paper is not new and not started over, so nothing here sets the style.
  const dir = finishedWithHandSetStyle();
  const handSet = configToml(dir);
  for (const args of [['new', '--answers', JSON.stringify(A1)], ['new', '--citation-style', 'apa']]) {
    const r = runCli(args, dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(configToml(dir), handSet, args.join(' '));
  }
});

test('a later new that sets only the goal writes the goal and leaves the hand-set style alone', () => {
  const dir = finishedWithHandSetStyle();
  const r = runCli(['new', '--goal', 'learning'], dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(configToml(dir), /goal\s*=\s*"learning"/);
  assert.match(configToml(dir), /citation_style\s*=\s*"chicago-author-date"/);
});

test('a later new puts the intake\'s style into a config.toml that holds none', () => {
  const dir = finished();
  writeFileSync(join(dir, '.paper', 'config.toml'), configToml(dir).replace(/^\s*citation_style\s*=.*$/m, ''));
  assert.doesNotMatch(configToml(dir), /citation_style/);
  const r = runCli(['new'], dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(configToml(dir), /citation_style\s*=\s*"apa"/);
});

test('a later new over a config.toml that does not parse keeps the paper\'s answers, leaves the file as it is and says so', () => {
  // The export refuses a file it cannot read (the style is the user's, and the intake's answer is no stand-in for it); the intake only
  // decides whether to write its style into the file, and a file it cannot edit is left as it is, with a warning, as it was.
  const dir = finished();
  const broken = '[project]\ncitation_style = "chicago-author-date"\ntitle = "Coastal wetlands\n';
  writeFileSync(join(dir, '.paper', 'config.toml'), broken);
  const r = runCli(['new'], dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(configToml(dir), broken, 'the file is left as the user wrote it');
  assert.match(r.stderr, /left as it is because it does not parse/);
  assert.equal(intakeJson(dir)['citation_style'], 'apa', 'the intake keeps its own answer');
});

test('new --force writes the style the user answers over a hand-set one', () => {
  const dir = finishedWithHandSetStyle();
  const r = runCli(['new', '--force', '--answers', JSON.stringify({ assignment: 'HIST 210 other assignment on 1848.', ...A2 })], dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(configToml(dir), /citation_style\s*=\s*"mla"/);
});

// tests/help-says-what-it-does.test.ts — an option does what its help says.
//
// `write --max-parallel`'s help said "Tier 2 forces 1 with a WARN"; the CLI
// ran five sections at once by default and printed "--max-parallel ignored"
// only when the user asked for 1, which it then honoured. `--show-prompts`
// promised to echo every model prompt to stderr, and echoed nothing: no code
// ever logged a prompt, so a user checking what leaves the machine saw an
// empty stderr while the assignment went to the provider. `--yolo`'s help
// named two gates, the outline and the export; the flag also takes research's
// scope and sources and rewrites a draft with a citation repair, unasked.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { scriptedCli } from './lib/cli-env.js';
import { runCli } from './lib/export-fixture.js';
import { GATE_VERBS, type GateName } from '../bin/lib/gates.js';
import { ActionSchema } from '../bin/lib/actions/types.js';

test('write --max-parallel: the help states the default the CLI uses, and an honoured value is never called ignored', async () => {
  const help = runCli(['write', '--help'], mkdtempSync(join(tmpdir(), 'pensmith-help-')));
  assert.doesNotMatch(help.stdout + help.stderr, /forces 1/);
  assert.match(help.stdout + help.stderr, /max-parallel[\s\S]*default 5/);

  const { writeOutline } = await import('../bin/lib/outline-store.js');
  const { initState } = await import('../bin/lib/state.js');
  const root = mkdtempSync(join(tmpdir(), 'pensmith-maxpar-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  await initState(root);
  await writeOutline(root, {
    title: 'T', thesis: '', sections: [{ n: 1, slug: 'a', title: 'A', purpose: '', depends_on: [], word_target: 300, assigned_sources: [], counterargument: false }],
  });
  const r = runCli(['write', '--max-parallel', '1'], root);
  assert.doesNotMatch(r.stderr, /--max-parallel ignored/);
});

test('--show-prompts echoes the prompt sent to the model on stderr', () => {
  const generator = new URL('./lib/journey-generator.ts', import.meta.url).href;
  const run = scriptedCli(generator, { PENSMITH_JOURNEY_LOG: join(mkdtempSync(join(tmpdir(), 'pensmith-show-log-')), 'journey.log') });
  const cwd = mkdtempSync(join(tmpdir(), 'pensmith-show-prompts-'));
  writeFileSync(join(cwd, 'assignment.txt'), 'Write a short paper on visible islands in planar point sets.\n');
  const r = run(cwd, ['new', '--show-prompts']);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stderr, /\[prompt\b/, `a prompt marker on stderr:\n${r.stderr}`);
  assert.match(r.stderr, /visible islands in planar point sets/, 'the text sent is shown');
});

// The word a reader finds each gate by, in the help and in the docs. Keyed by
// the gate table, so a gate added there fails the typecheck here until it has
// a word, and then fails the test until the help and the docs use it.
const GATE_WORD: Record<GateName, RegExp> = {
  outline: /\boutline\b/,
  'research-scope': /\bscope\b/,
  'research-candidates': /\bsources\b/,
  revise: /\bcitation repair\b/,
  export: /\bexport\b/,
  // --yolo settles neither of these; the text has to say so, by these words.
  'gptzero-consent': /\bGPTZero\b/,
  ack: /\bretracted\b/,
};
// Two questions --yolo also settles that are asked outside the gate table:
// they are a terminal prompt of one command each, with nothing kept to answer later.
const ASKED_BY_ONE_COMMAND: Record<string, RegExp> = { sketch: /\bsketch\b/, add: /\bremap\b/ };
const NEVER_WAIVES = /never waives a citation verdict/i;

const repoFile = (rel: string): string => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

/** Fail unless `text` names every gate in the gate table and says what --yolo never does. */
function namesEveryGate(where: string, text: string): void {
  const gates = Object.keys(GATE_VERBS) as GateName[];
  assert.ok(gates.length >= 5, 'the gate table lists the gates');
  for (const gate of gates) {
    assert.match(text, GATE_WORD[gate], `${where} must say --yolo settles the ${gate} gate of \`pensmith ${GATE_VERBS[gate]}\`:\n${text}`);
  }
  assert.match(text, NEVER_WAIVES, `${where} must say what --yolo never waives:\n${text}`);
}

/** The `--yolo` line of a command's `--help`. */
function yoloHelp(args: string[]): string {
  const r = runCli([...args, '--help'], mkdtempSync(join(tmpdir(), 'pensmith-help-yolo-')));
  const line = stripVTControlCharacters(r.stdout + r.stderr).split('\n').find((l) => /^\s*--yolo\b/.test(l));
  assert.ok(line, `pensmith ${args.join(' ')} --help lists --yolo:\n${r.stdout}${r.stderr}`);
  return line;
}

test('--yolo: the help of bare pensmith, next and resume names every gate it settles, from the gate table', () => {
  // These three run whatever step is next, so their --yolo reaches every gate.
  const root = yoloHelp([]);
  namesEveryGate('`pensmith --help`', root);
  for (const verb of ['next', 'resume']) namesEveryGate(`\`pensmith ${verb} --help\``, yoloHelp([verb]));
  // The flag is global, so the top-level help also covers the commands that ask outside the table.
  for (const [verb, word] of Object.entries(ASKED_BY_ONE_COMMAND)) {
    assert.match(root, word, `\`pensmith --help\` must say what --yolo settles in \`pensmith ${verb}\`:\n${root}`);
  }
  assert.doesNotMatch(root, /outline \+ export/, 'the two-gate wording is gone');
});

test('--yolo: the settings page and the skill name the same gates as the help', () => {
  const bullet = repoFile('docs/guide/configuration.md').split('\n').find((l) => l.startsWith('- `--yolo`:'));
  assert.ok(bullet, 'the configuration page lists --yolo among the global flags');
  namesEveryGate('docs/guide/configuration.md', bullet);
  for (const [verb, word] of Object.entries(ASKED_BY_ONE_COMMAND)) assert.match(bullet, word, `docs/guide/configuration.md must say what --yolo settles in \`pensmith ${verb}\``);

  // The skill's flag list: from "Never add `--yolo` yourself" to the next bullet. The skill never adds the flag; it tells the
  // user they can type it, and what it settles and never settles. Inside Claude Code it settles nothing yet, which it says.
  const skill = /^- Never add `--yolo` yourself[\s\S]*?(?=^- )/m.exec(repoFile('plugin/skills/pensmith/SKILL.md'))?.[0].replace(/\s+/g, ' ');
  assert.ok(skill, 'SKILL.md says the session never adds --yolo');
  assert.match(skill, /can type `\/pensmith --yolo`/, 'and that the user can type it themselves');
  assert.match(skill, /a `--yolo` on a command you run counts for nothing/, 'and that, inside Claude Code, only the typed one counts');
  assert.match(skill, /without `--yolo`/, 'and how the user turns it off');
  for (const gate of Object.keys(GATE_VERBS) as GateName[]) assert.match(skill, GATE_WORD[gate], `SKILL.md must name the ${gate} gate:\n${skill}`);
  assert.match(skill, /never waives a citation check/i);
});

test('next, status, resume and open say which paper is worked on: the nearest one at or above the current folder', () => {
  for (const verb of ['next', 'status', 'resume', 'open']) {
    const r = runCli([verb, '--help'], mkdtempSync(join(tmpdir(), 'pensmith-help-paper-')));
    const help = stripVTControlCharacters(r.stdout + r.stderr).replace(/\s+/g, ' ');
    assert.match(help, /nearest paper at or above the current folder/, `pensmith ${verb} --help:\n${help}`);
  }
});

test('the bare command says which paper it takes on: the nearest one at or above the current folder', () => {
  const r = runCli(['--help'], mkdtempSync(join(tmpdir(), 'pensmith-help-root-')));
  const help = stripVTControlCharacters(r.stdout + r.stderr).replace(/\s+/g, ' ');
  assert.match(help, /With no command, takes the steps of the nearest paper at or above the current folder/, `pensmith --help:\n${help}`);
});

test('next --help names the action types the stream can print', () => {
  const r = runCli(['next', '--help'], mkdtempSync(join(tmpdir(), 'pensmith-help-types-')));
  const json = stripVTControlCharacters(r.stdout + r.stderr).split('\n').find((l) => /^\s*--json\b/.test(l));
  assert.ok(json, r.stdout + r.stderr);
  for (const type of ActionSchema.options.map((o) => o.shape.type.value)) assert.match(json, new RegExp(`\\b${type}\\b`), `--json names ${type}: ${json}`);
});

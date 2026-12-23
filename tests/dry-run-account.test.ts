// tests/dry-run-account.test.ts — what `--dry-run` says a step contacts, writes and asks
// matches what the step does.
//
// A dry run's account is words about a real step, so each case here runs the
// real step on the same paper and holds the account to what the run did: the
// hosts it asked (EGRESS.log), the files it changed (before and after), the
// refusal it printed. tests/dry-run.test.ts holds the dry run to "changes
// nothing" and to the step it names.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REGISTRY_NAMES } from '../bin/lib/dry-run.js';
import { egressLines, egressLogOf } from './lib/egress-log.js';
import { compiledPaper, runCli } from './lib/export-fixture.js';
import { INSIDE_CLAUDE_CODE } from './lib/cli-env.js';
import { changedFiles, fileHashes } from './lib/files.js';
import { compiled, paper } from './lib/paper-stages.js';
import { citingDraft, corpusEntries, verifySection } from './lib/verify-cli.js';

/** The text of the line `label` ("Reads", "Writes", "Model", "Network", "Asks") of a dry-run report; null when it has none. */
const reportLine = (stdout: string, label: string): string | null => new RegExp(`^ {2}${label}: +(.*)$`, 'm').exec(stdout)?.[1] ?? null;

// ---- verify's Network line ----

test('`verify --dry-run` names every registry the real verify asked, and Unpaywall only with a contact address', () => {
  // Four entries, one of each identifier Pass 1 looks up: a DOI, an arXiv ID, a PubMed ID and an ISBN.
  const keys = ['numpy-braced', 'attention-eprint', 'encode-pmid', 'clrs'];
  // The spawned CLI inherits this process's environment: no contact address unless a case sets one.
  delete process.env['PENSMITH_CONTACT_EMAIL'];
  const verified = verifySection(citingDraft(keys), corpusEntries(keys));
  const asked = [...new Set(egressLines(egressLogOf(verified.root)).map((l) => l.host))].sort();
  assert.ok(asked.length >= 5, `the real run asked ${asked.join(', ')}`);

  // Every host the run asked has a name, and the dry run says it.
  const unnamed = asked.filter((host) => REGISTRY_NAMES[host] === undefined);
  assert.deepEqual(unnamed, [], 'every host a verify asks has a printed name');

  for (const [label, env] of [['in a terminal', {}], ['inside Claude Code', INSIDE_CLAUDE_CODE]] as const) {
    const dry = runCli(['verify', '1', '--dry-run'], verified.root, env);
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    const network = reportLine(dry.stdout, 'Network') ?? '';
    for (const host of asked) assert.ok(network.includes(REGISTRY_NAMES[host]!), `${label}: the line names ${REGISTRY_NAMES[host]} for ${host}\n${network}`);
    assert.ok(!network.includes('Unpaywall'), `${label}: with no contact address no one asks Unpaywall\n${network}`);
    // The model provider is named in a terminal only.
    assert.equal(network.includes('the model provider'), label === 'in a terminal', `${label}\n${network}`);
  }

  // Unpaywall is asked for the open-access text of a quoted source, and only when the contact address is set.
  for (const [label, env] of [['in a terminal', {}], ['inside Claude Code', INSIDE_CLAUDE_CODE]] as const) {
    const dry = runCli(['verify', '1', '--dry-run'], verified.root, { ...env, PENSMITH_CONTACT_EMAIL: 'reader@example.org' });
    const network = reportLine(dry.stdout, 'Network') ?? '';
    assert.ok(network.includes('Unpaywall'), `${label} with a contact address\n${network}`);
    assert.ok(!network.includes('reader@example.org'), `${label}: the address itself is not repeated\n${network}`);
  }
});

test('each name verify\'s account prints is a name of a host PRIVACY.md lists', () => {
  const privacy = readFileSync(new URL('../PRIVACY.md', import.meta.url), 'utf8');
  for (const host of Object.keys(REGISTRY_NAMES)) assert.ok(privacy.includes(`\`${host}\``), `PRIVACY.md names ${host}`);
});

// ---- done's Asks line ----

const GPTZERO_KEY = { GPTZERO_API_KEY: 'fake-gptzero-dry-run-test' };

/** The dry run of `done` with `args` in `root`: its Asks line (null when there is none). */
function doneAsks(root: string, args: readonly string[], env: Record<string, string> = {}): string | null {
  const dry = runCli(['done', '--dry-run', ...args], root, env);
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.match(dry.stdout, /^pensmith --dry-run: would run `pensmith done`\./m, dry.stdout);
  return reportLine(dry.stdout, 'Asks');
}

test('`done --dry-run --yolo` does not say it asks for the export confirmation, where --yolo is the user\'s word', async () => {
  const root = await compiledPaper({ bib: '', sections: [{ slug: 'intro', title: 'Intro', draft: 'A plain sentence that cites nothing.\n' }] });
  assert.equal(doneAsks(root, []), 'confirm the export', 'without --yolo the confirmation is asked');
  assert.equal(doneAsks(root, ['--yolo']), null, 'a terminal\'s --yolo skips it');
  // Inside Claude Code a --yolo is not the user's, so the real done still keeps the confirmation for a terminal.
  assert.equal(doneAsks(root, ['--yolo'], INSIDE_CLAUDE_CODE), 'confirm the export');
  // The real done agrees. With no terminal the confirmation is kept and done stops with the question (exit 3); --yolo exports.
  const asked = runCli(['done', '--format', 'md'], root);
  assert.equal(asked.status, 3, asked.stdout + asked.stderr);
  assert.match(asked.stdout, /"pending":/, asked.stdout);
  const yolo = runCli(['done', '--format', 'md', '--yolo'], root);
  assert.equal(yolo.status, 0, yolo.stdout + yolo.stderr);
  assert.doesNotMatch(yolo.stdout, /"pending":/, yolo.stdout);
});

test('`done --dry-run` names the GPTZero consent question whenever the real done would ask it, even under --yolo', () => {
  const root = paper();
  const consent = /GPTZero/;
  // A key, no answer kept: the question is asked, and --yolo never answers it.
  assert.match(doneAsks(root, ['--yolo'], GPTZERO_KEY) ?? '', consent);
  assert.match(doneAsks(root, [], GPTZERO_KEY) ?? '', /confirm the export/);
  assert.match(doneAsks(root, [], GPTZERO_KEY) ?? '', consent);
  // No key, --no-score, --score (which is the consent), offline, or an answer already kept: no question.
  assert.equal(doneAsks(root, ['--yolo']), null, 'no key');
  assert.equal(doneAsks(root, ['--yolo', '--no-score'], GPTZERO_KEY), null, '--no-score');
  assert.equal(doneAsks(root, ['--yolo', '--score'], GPTZERO_KEY), null, '--score');
  assert.equal(doneAsks(root, ['--yolo', '--offline'], GPTZERO_KEY), null, '--offline');
  for (const answer of ['true', 'false']) {
    const kept = paper();
    writeFileSync(join(kept, '.paper', 'config.toml'), `[honesty]\ngptzero_consent = ${answer}\n`);
    assert.equal(doneAsks(kept, ['--yolo'], GPTZERO_KEY), null, `an answer of ${answer} is kept`);
  }
  // Inside Claude Code nothing is asked of a terminal: the consent is skipped, with the way to give it.
  assert.equal(doneAsks(root, ['--yolo'], { ...INSIDE_CLAUDE_CODE, ...GPTZERO_KEY }), 'confirm the export');
});

test('a bare `pensmith --dry-run --yolo` at the export step says what `pensmith --yolo` does', async () => {
  const root = await compiled(paper());
  const bare = runCli(['--dry-run'], root);
  assert.match(bare.stdout, /the next step is `pensmith done`/, bare.stdout);
  assert.equal(reportLine(bare.stdout, 'Asks'), 'confirm the export');
  const yolo = runCli(['--dry-run', '--yolo'], root);
  assert.match(yolo.stdout, /the next step is `pensmith done`/, yolo.stdout);
  assert.equal(reportLine(yolo.stdout, 'Asks'), null, yolo.stdout);
});

// ---- status, list and doctor: what they write ----

/** The environment that points every home and data folder of a spawned CLI at `home`. */
const homeEnv = (home: string): Record<string, string> =>
  Object.fromEntries(['HOME', 'USERPROFILE', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'LOCALAPPDATA'].map((k) => [k, home]));

/** What each file the three read-only verbs leave behind is called in an account. Lock stubs are not state, and are left out. */
function namedBy(file: string): string | null {
  if (file === '.paper/SESSION.log') return '.paper/SESSION.log';
  if (/(^|\/)session\.log$/.test(file)) return 'the global session log';
  if (/(^|\/)library\/index\.json$/.test(file)) return 'the global list of papers';
  return null;
}

for (const verb of ['status', 'list', 'doctor']) {
  for (const where of ['in a paper', 'with no paper']) {
    test(`\`${verb} --dry-run\` ${where} names every file the real ${verb} writes`, () => {
      const root = where === 'in a paper' ? paper() : mkdtempSync(join(tmpdir(), 'pensmith-no-paper-'));
      const home = mkdtempSync(join(tmpdir(), 'pensmith-account-home-'));
      const env = homeEnv(home);
      const before = { root: fileHashes(root), home: fileHashes(home) };

      const dry = runCli([verb, '--dry-run'], root, env);
      assert.equal(dry.status, 0, dry.stdout + dry.stderr);
      assert.deepEqual([changedFiles(before.root, fileHashes(root)), changedFiles(before.home, fileHashes(home))], [[], []], 'a dry run changes nothing');
      const writes = reportLine(dry.stdout, 'Writes') ?? '';

      runCli([verb], root, env);
      const changed = [...changedFiles(before.root, fileHashes(root)), ...changedFiles(before.home, fileHashes(home)).filter((f) => !/(^|\/)locks\//.test(f))];
      for (const file of changed) {
        const name = namedBy(file);
        assert.ok(name !== null, `${verb} wrote ${file}, which this test has no name for`);
        assert.ok(writes.includes(name), `${verb} wrote ${file}, and the dry run says: Writes: ${writes}`);
      }
      // A step that wrote nothing says so, and one that wrote something does not.
      assert.equal(writes === 'nothing', changed.length === 0, `Writes: ${writes}; the real ${verb} wrote ${changed.join(', ') || 'nothing'}`);
    });
  }
}

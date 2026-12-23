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
import { readFileSync } from 'node:fs';
import { REGISTRY_NAMES } from '../bin/lib/dry-run.js';
import { egressLines, egressLogOf } from './lib/egress-log.js';
import { runCli } from './lib/export-fixture.js';
import { INSIDE_CLAUDE_CODE } from './lib/cli-env.js';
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

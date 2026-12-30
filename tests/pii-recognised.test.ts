// tests/pii-recognised.test.ts — what --pii-redact says it recognises is what it recognises.
//
// `--pii-redact` redacts the shapes bin/lib/pii.ts knows and nothing else; the
// rest of the assignment and the answers is stored and sent as written. The
// help, PRIVACY.md and the README each list those shapes by name, so a user
// who reads one of them is not told more than the code does.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PII_KIND_LABELS, classifyPii, type PiiKind } from '../bin/lib/pii.js';
import { POSITIVES } from './fixtures/pii-corpus.js';
import { runCli } from './lib/export-fixture.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const read = (rel: string): string => readFileSync(join(repoRoot, rel), 'utf8');
/** Prose as a reader sees it: one line, one space between words. */
const flat = (text: string): string => text.replace(/\s+/g, ' ');

const KINDS = Object.keys(PII_KIND_LABELS) as PiiKind[];
const NOT_RECOGNISED = /anything else[^.]*(stored|kept)[^.]*sent[^.]*as written/i;

/**
 * `text` names every kind by its label, and `sentence` (all of `text`, unless a shorter part of it is given) says
 * that anything else is stored and sent as written. A failure shows the first `shown` characters of `text`.
 */
function assertNamesEveryKind(where: string, text: string, sentence: string = text, shown: number = text.length): void {
  for (const kind of KINDS) assert.ok(text.includes(PII_KIND_LABELS[kind]), `${where} names ${PII_KIND_LABELS[kind]}: ${text.slice(0, shown)}`);
  assert.match(sentence, NOT_RECOGNISED);
}

test('every kind the patterns can find has a label, and every label is a kind a pattern finds', () => {
  const found = new Set<string>();
  for (const c of POSITIVES) for (const m of classifyPii(c.input)) found.add(m.kind);
  // IP and IBAN have their own corpus (pii-polish); the others are in this one.
  for (const kind of ['EMAIL', 'PHONE', 'SSN', 'ID', 'NAME', 'DATE'] as const) assert.ok(found.has(kind), `no positive of kind ${kind}`);
  assert.deepEqual([...KINDS].sort(), ['DATE', 'EMAIL', 'IBAN', 'ID', 'IP', 'NAME', 'PHONE', 'SSN']);
});

test('`new --help` lists each kind by name and says anything else is stored and sent as written', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-pii-help-'));
  const r = runCli(['new', '--help'], dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const help = flat((r.stdout + r.stderr).replace(/\u001b\[[0-9;]*m/g, ''));
  const line = help.slice(help.indexOf('--pii-redact'));
  // Every label anywhere after the option; the sentence about everything else close to it.
  assertNamesEveryKind('the help', line, line.slice(0, 700), 400);
});

test('`new --help` says the redaction is best effort, as the configuration page and PRIVACY.md do', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-pii-help-'));
  const r = runCli(['new', '--help'], dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const help = flat((r.stdout + r.stderr).replace(/\u001b\[[0-9;]*m/g, ''));
  const line = help.slice(help.indexOf('--pii-redact'), help.indexOf('--pii-redact') + 700);
  assert.match(line, /best effort/i, line);
  for (const doc of ['docs/guide/configuration.md', 'PRIVACY.md']) assert.match(flat(read(doc)), /best effort/i, `${doc} says it too`);
});

test('the check on the help finds a label anywhere after the option and the sentence about everything else only near it', () => {
  const labels = KINDS.map((kind) => PII_KIND_LABELS[kind]).join(', ');
  const sentence = 'Anything else is stored and sent as written.';
  const filler = 'filler '.repeat(150);
  const near = `${sentence} ${filler}${labels}`;
  assert.ok(near.indexOf(labels) > 700, 'the labels are past the window');
  assert.doesNotThrow(() => assertNamesEveryKind('near', near, near.slice(0, 700), 400));
  const far = `${filler}${labels} ${sentence}`;
  assert.throws(() => assertNamesEveryKind('far', far, far.slice(0, 700), 400), assert.AssertionError);
  const missing = near.replace(PII_KIND_LABELS.IBAN, 'bank numbers');
  assert.throws(() => assertNamesEveryKind('missing', missing, missing.slice(0, 700), 400), /missing names IBAN bank account numbers/);
});

test('PRIVACY.md lists each kind by name and says anything else is stored and sent as written', () => {
  const text = flat(read('PRIVACY.md'));
  const at = text.indexOf('--pii-redact');
  assert.ok(at >= 0, 'PRIVACY.md describes --pii-redact');
  const bullet = text.slice(at, text.indexOf('The session log', at));
  assertNamesEveryKind('PRIVACY.md', bullet);
  assert.match(text, /session log[\s\S]{0,200}same (kinds|list)/i, 'the session log is said to recognise the same list');
});

test('the configuration page lists each kind by name and says anything else is stored and sent as written', () => {
  const text = flat(read('docs/guide/configuration.md'));
  const at = text.indexOf("Intake's opt-in `--pii-redact`");
  assert.ok(at >= 0, 'the page describes --pii-redact in its privacy list');
  const bullet = text.slice(at, text.indexOf('See [PRIVACY.md]', at));
  assertNamesEveryKind('the configuration page', bullet);
});

test('PRIVACY.md names every title a name can start with, and each is a title the patterns read', () => {
  const titles = ['Prof.', 'Dr', 'Mr', 'Mrs', 'Ms', 'Mx', 'Miss'];
  const text = flat(read('PRIVACY.md'));
  const at = text.indexOf('Personal names:');
  assert.ok(at >= 0, 'PRIVACY.md describes personal names');
  const names = text.slice(at, text.indexOf('Full dates:', at));
  for (const title of titles) {
    assert.ok(names.includes(`\`${title}\``), `PRIVACY.md names the title ${title}: ${names}`);
    // The title is enough: a surname that is an ordinary word (Field) is still a name after one.
    const [hit] = classifyPii(`${title} Okonkwo and ${title} Field spoke.`);
    assert.deepEqual([hit?.kind, hit?.raw], ['NAME', `${title} Okonkwo`]);
    assert.ok(classifyPii(`ask ${title} Field today.`).some((m) => m.kind === 'NAME' && m.raw === `${title} Field`), `${title} Field is a name`);
  }
});

test('every phone number PRIVACY.md gives as an example is read whole', () => {
  const text = flat(read('PRIVACY.md'));
  const at = text.indexOf('Phone numbers:');
  assert.ok(at >= 0, 'PRIVACY.md describes phone numbers');
  const bullet = text.slice(at, text.indexOf('Labelled ID numbers:', at));
  // The numbers, not the prefixes the bullet names (`00`).
  const examples = [...bullet.matchAll(/`([+0][\d ()-]+)`/g)].map((m) => m[1] as string).filter((e) => e.replace(/\D/g, '').length >= 10);
  assert.ok(examples.length >= 5, `PRIVACY.md gives phone examples: ${bullet}`);
  for (const example of examples) {
    const found = classifyPii(`Reach me on ${example} today.`);
    assert.deepEqual(found.map((m) => [m.kind, m.raw]), [['PHONE', example]], example);
  }
});

test('PRIVACY.md says which spellings of the ID label are read, and what is left alone', () => {
  const text = flat(read('PRIVACY.md'));
  const at = text.indexOf('Labelled ID numbers:');
  assert.ok(at >= 0, 'PRIVACY.md describes labelled ID numbers');
  const bullet = text.slice(at, text.indexOf('Personal names:', at));
  for (const label of ['ID', 'Id', 'id']) {
    assert.ok(bullet.includes(`\`${label}\``), `PRIVACY.md names the label ${label}: ${bullet}`);
    assert.deepEqual(classifyPii(`${label}: 20231234`).map((m) => [m.kind, m.raw]), [['ID', '20231234']], label);
  }
  // The engine's own identifiers are left alone, as the bullet says.
  for (const noun of ['run', 'section', 'action', 'session']) {
    assert.ok(bullet.includes(`\`${noun}\``), `PRIVACY.md names ${noun}: ${bullet}`);
    assert.deepEqual(classifyPii(`the ${noun} id abc12345 failed`), [], noun);
  }
});

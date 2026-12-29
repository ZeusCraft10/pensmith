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
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REGISTRY_NAMES } from '../bin/lib/dry-run.js';
import { egressLines, egressLogOf } from './lib/egress-log.js';
import { compiledPaper, runCli } from './lib/export-fixture.js';
import { INSIDE_CLAUDE_CODE, TIERS } from './lib/cli-env.js';
import { sessionWithHooks } from './lib/hooks-session.js';
import { reportLine } from './lib/dry-run-report.js';
import { answer, asAgent, nextAction } from './lib/next-action.js';
import { changedBesidesSessionLog, changedFiles, fileHashes } from './lib/files.js';
import { compiled, paper, started } from './lib/paper-stages.js';
import { RESEARCH_INTAKE } from './lib/research-script.js';
import { newPaper, sectionDir } from './lib/planned-paper.js';
import { writeVerificationFixture } from './lib/verification-fixture.js';
import { citingDraft, corpusEntries, verifySection } from './lib/verify-cli.js';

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

  for (const [label, env] of TIERS) {
    const dry = runCli(['verify', '1', '--dry-run'], verified.root, env);
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    const network = reportLine(dry.stdout, 'Network') ?? '';
    for (const host of asked) assert.ok(network.includes(REGISTRY_NAMES[host]!), `${label}: the line names ${REGISTRY_NAMES[host]} for ${host}\n${network}`);
    // doi.org sends a DOI on to its agency, which the recorded answers here never do, so these names are held to the map itself.
    for (const host of ['japanlinkcenter.org', 'data.medra.org', 'ra.publications.europa.eu']) assert.ok(network.includes(REGISTRY_NAMES[host]!), `${label}: the line names ${REGISTRY_NAMES[host]} for ${host}\n${network}`);
    assert.ok(!network.includes('Unpaywall'), `${label}: with no contact address no one asks Unpaywall\n${network}`);
    // The model provider is named in a terminal only.
    assert.equal(network.includes('the model provider'), label === 'in a terminal', `${label}\n${network}`);
  }

  // Unpaywall is asked for the open-access text of a quoted source, and only when the contact address is set.
  for (const [label, env] of TIERS) {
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
  // The global flags may be typed before the verb, in either order, as the real command reads them.
  for (const words of [['--yolo', 'done', '--dry-run'], ['--dry-run', '--yolo', 'done'], ['--dry-run', 'done', '--yolo']]) {
    const dry = runCli(words, root);
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.equal(reportLine(dry.stdout, 'Asks'), null, words.join(' '));
  }
  // Inside Claude Code a --yolo on the command line is not the user's: the real done refuses it, and so does the dry run.
  const refused = runCli(['done', '--dry-run', '--yolo'], root, INSIDE_CLAUDE_CODE);
  assert.match(refused.stdout, /would be refused with exit 2 as typed/, refused.stdout + refused.stderr);
  // One the user typed skips the confirmation there too.
  assert.equal(doneAsks(root, [], sessionWithHooks({ record: { dialog_capture: true, yolo: true } }).env), null);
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
  // Inside Claude Code the consent is asked in the question dialog where a hook records it, else in a terminal; a typed --yolo answers neither.
  const asked = (where: string): string => `whether to send the paper text to GPTZero (asked once per paper, ${where})`;
  const typed = (dialog: boolean): Record<string, string> => ({ ...sessionWithHooks({ record: { dialog_capture: dialog, yolo: true } }).env, ...GPTZERO_KEY });
  assert.equal(doneAsks(root, ['--yolo'], typed(false)), asked('in a terminal that Claude Code did not start'));
  assert.equal(doneAsks(root, ['--yolo'], typed(true)), asked('in the question dialog'));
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
      const before = fileHashes(root);

      // Each run has a home folder of its own, empty to begin with: no global list of papers, no global session log.
      const dry = runCli([verb, '--dry-run'], root);
      assert.equal(dry.status, 0, dry.stdout + dry.stderr);
      assert.deepEqual([changedFiles(before, fileHashes(root)), changedFiles(new Map(), fileHashes(dry.home))], [[], []], 'a dry run changes nothing');
      const writes = reportLine(dry.stdout, 'Writes') ?? '';

      const real = runCli([verb], root);
      // A doctor with a probe that FAILs exits 1 and writes no log line, and `status` with no paper refuses (exit 2),
      // so each account is held to the run it describes, and a run that ended another way is said so.
      const expected = verb === 'status' && where === 'with no paper' ? 2 : 0;
      assert.equal(real.status, expected, `the real ${verb} exited ${real.status}, not ${expected}${verb === 'doctor' ? ' (a probe that FAILs makes it exit 1 before it logs: the build artifact a tree that was not built does not have, say)' : ''}:\n${real.stdout}${real.stderr}`);
      const changed = [...changedFiles(before, fileHashes(root)), ...changedFiles(new Map(), fileHashes(real.home)).filter((f) => !/(^|\/)locks\//.test(f))];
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

// ---- a folder where a section's DRAFT.md belongs ----

/**
 * A planned paper whose section 1 the record says is verified, and whose DRAFT.md is a folder: nothing can be kept
 * there, and the router, which read the folder as a draft that is missing, sent the user to write the section again.
 */
async function folderAtDraft(): Promise<{ root: string; draft: string }> {
  const root = await newPaper();
  const dir = sectionDir(root, 1, 'arrays');
  const plan = join(dir, 'PLAN.md');
  writeFileSync(plan, readFileSync(plan, 'utf8').replace(/^status: .*$/m, 'status: verified'));
  writeVerificationFixture(dir, { n: 1, slug: 'arrays', draft: '', assignedSources: ['numpy-braced'] });
  const draft = join(dir, 'DRAFT.md');
  mkdirSync(draft);
  return { root, draft };
}

const FOLDER_LINE = (draft: string): string => `refused to read ${draft}: it is a folder, not a file, so no draft can be kept there. Move or remove it.`;

// Each of these is held to the real command it describes.
for (const { args, real } of [
  { args: ['status'], real: ['write', '1'] },
  { args: ['next', '--json'], real: ['write', '1'] },
  { args: ['--dry-run'], real: ['write', '1'] },
  { args: ['write', '--dry-run'], real: ['write'] },
  { args: ['write', '--force', '--dry-run'], real: ['write', '--force'] },
  { args: ['write', '1', '--dry-run'], real: ['write', '1'] },
  { args: ['write', '1', '--force', '--dry-run'], real: ['write', '1', '--force'] },
]) {
  test(`\`pensmith ${args.join(' ')}\` in a terminal refuses a folder at a section's DRAFT.md, as the real \`pensmith ${real.join(' ')}\` does`, async () => {
    const { root, draft } = await folderAtDraft();
    const before = fileHashes(root);
    const refused = runCli(real, root);
    assert.equal(refused.status, 2, refused.stdout + refused.stderr);
    assert.ok(refused.stderr.includes(FOLDER_LINE(draft)), refused.stderr);

    const r = runCli(args, root);
    assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
    assert.ok(r.stderr.includes(FOLDER_LINE(draft)), `names the folder as the real write does:\n${r.stdout}${r.stderr}`);
    assert.doesNotMatch(r.stdout, /would run|write §1|has no DRAFT\.md to compile/, 'it does not offer a step that the real command refuses');
    assert.deepEqual(changedBesidesSessionLog(before, fileHashes(root)), []);
  });
}

test('a folder at a DRAFT.md: inside Claude Code `write 1 --dry-run` still says the model is refused there first, as the real write does', async () => {
  const { root } = await folderAtDraft();
  const dry = runCli(['write', '1', '--dry-run'], root, INSIDE_CLAUDE_CODE);
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.match(dry.stdout, /would be refused here/);
  assert.equal(runCli(['write', '1'], root, INSIDE_CLAUDE_CODE).status, 2);
});

test('a section whose DRAFT.md is a file, or is missing, is described as before', async () => {
  const root = await newPaper();
  const dry = runCli(['write', '1', '--dry-run'], root);
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.match(dry.stdout, /would run `pensmith write 1`/);
  const status = runCli(['status'], root);
  assert.equal(status.status, 0, status.stdout + status.stderr);
});

test('with a hand edit of OUTLINE.md not checked yet, the wave `write` refuses the outline before it reads a draft, and its dry run does not name a folder at a DRAFT.md instead', async () => {
  const { root, draft } = await folderAtDraft();
  appendFileSync(join(root, '.paper', 'OUTLINE.md'), '\nA hand edit that is not checked yet.\n');
  const real = runCli(['write'], root);
  assert.equal(real.status, 2, real.stdout + real.stderr);
  assert.match(real.stderr, /^pensmith write: no usable outline \(OUTLINE\.md was changed after the outline was written/, real.stderr);

  const dry = runCli(['write', '--dry-run'], root);
  assert.ok(!(dry.stdout + dry.stderr).includes('it is a folder'), `the dry run does not say what the wave would not reach:\n${dry.stdout}${dry.stderr}`);
  // A single section is read by the list as last checked, so there the folder is what the real write refuses and says.
  const one = runCli(['write', '1', '--dry-run'], root);
  assert.equal(one.status, 2, one.stdout + one.stderr);
  assert.ok(one.stderr.includes(FOLDER_LINE(draft)), one.stderr);
  assert.equal(runCli(['write', '1'], root).status, 2);
});

// ---- the stream does not hand in an answer that cannot be kept ----

const stream = nextAction((cwd, args, env) => runCli([...args], cwd, env));

for (const [where, env] of TIERS) {
  test(`${where}: once the drafter's answer is written, a folder at the section's DRAFT.md stops \`next --json\` instead of handing in an answer that cannot be kept`, async () => {
    const root = await newPaper();
    const action = asAgent(stream(root, [], env));
    answer(action, { draft: 'Array programming underlies scientific Python [@numpy-braced].', gaps: [] });
    assert.deepEqual((s => s.type === 'run' ? [s.verb, s.args] : s)(stream(root, [], env)), ['submit', [action.id]], 'the answer is handed in while the section can keep a draft');

    const draft = join(sectionDir(root, 1, 'arrays'), 'DRAFT.md');
    mkdirSync(draft);
    const again = runCli(['next', '--json'], root, env);
    assert.equal(again.status, 2, again.stdout + again.stderr);
    assert.equal(again.stdout, '', 'no step is handed out');
    assert.ok(again.stderr.includes(FOLDER_LINE(draft)), again.stderr);
    // The real hand-in refuses it as well, so a stream that kept handing it out would loop on a step that fails.
    assert.equal(runCli(['submit', action.id], root, env).status === 0, false);
  });
}

// ---- a scope label that cannot be typed is sent back to the worker ----

test('`submit` sends back scopes with a label that starts with a dash, and takes them with the label corrected', () => {
  const root = started({ 'INTAKE.md': RESEARCH_INTAKE });
  const proposing = asAgent(stream(root, [], INSIDE_CLAUDE_CODE));
  assert.equal(proposing.role, 'topic-disambiguator');
  answer(proposing, { scopes: [{ label: '\u2013sf6-alternatives', queries: ['sf6 alternatives'] }, { label: 'partial discharge', queries: ['partial discharge'] }] });
  const refused = runCli(['submit', proposing.id], root, INSIDE_CLAUDE_CODE);
  assert.equal(refused.status, 0, refused.stdout + refused.stderr);
  assert.equal((JSON.parse(refused.stdout) as { accepted: boolean }).accepted, false, refused.stdout);

  // The worker is told why on its second try, in the brief it reads.
  const again = asAgent(stream(root, [], INSIDE_CLAUDE_CODE));
  assert.equal(again.attempt, 2);
  assert.ok(readFileSync(again.brief, 'utf8').includes('must start with a letter or a digit'), 'the brief says what was wrong');
  answer(again, { scopes: [{ label: 'sf6 alternatives', queries: ['sf6 alternatives'] }, { label: 'partial discharge', queries: ['partial discharge'] }] });
  const taken = runCli(['submit', again.id], root, INSIDE_CLAUDE_CODE);
  assert.deepEqual(JSON.parse(taken.stdout), { accepted: true, scopes: 2 });
});

// ---- a --slug that starts with a dash names no folder ----

for (const [verb, rest] of [['plan', []], ['plan', ['--revise']], ['write', []], ['verify', []]] as const) {
  test(`\`${[verb, '1', ...rest].join(' ')} --slug --version\` with no outline is refused, and no folder is made for a slug that starts with a dash`, () => {
    const root = started();
    const before = fileHashes(root);
    for (const slug of ['--version', '-x', '-']) {
      const r = runCli([verb, '1', ...rest, '--slug', slug], root);
      assert.equal(r.status, 2, `${slug}: ${r.stdout}${r.stderr}`);
      assert.ok(r.stderr.includes(`pensmith ${verb}: --slug ${JSON.stringify(slug)} is not a section slug: it must start with a letter or a digit`), r.stderr);
      const dry = runCli([verb, '1', ...rest, '--slug', slug, '--dry-run'], root);
      assert.equal(dry.status, 0, dry.stdout + dry.stderr);
      assert.ok(dry.stdout.includes(`  Refused: ${r.stderr.trim()}\n`), dry.stdout);
    }
    assert.deepEqual(changedBesidesSessionLog(before, fileHashes(root)), [], 'nothing was written');
  });
}

// `ack` resolves the slug as the verbs above do (sectionSlugOrWhy), so it refuses the same words, with its own name in the line.
test('`ack 1 <key> --slug --version` is refused as the other section verbs refuse it, before it reads the paper\'s bibliography', () => {
  const root = started();
  const before = fileHashes(root);
  for (const slug of ['--version', '-x', '-']) {
    const r = runCli(['ack', '1', 'numpy-braced', '--reason', 'the paper reports the retraction', '--slug', slug], root);
    assert.equal(r.status, 2, `${slug}: ${r.stdout}${r.stderr}`);
    assert.equal(r.stderr, `pensmith ack: --slug ${JSON.stringify(slug)} is not a section slug: it must start with a letter or a digit.\n`);
  }
  assert.deepEqual(changedBesidesSessionLog(before, fileHashes(root)), [], 'nothing was written');
});

test('a --slug that starts with a letter or a digit still names the folder of a section with no outline', () => {
  const root = started();
  const r = runCli(['plan', '1', '--slug', '2nd-reading'], root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(changedFiles(new Map(), fileHashes(root)).some((f) => f === '.paper/sections/01-2nd-reading/PLAN.md' || f === 'sections/01-2nd-reading/PLAN.md'), 'the section folder was made');
});

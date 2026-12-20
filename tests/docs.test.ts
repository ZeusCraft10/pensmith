// tests/docs.test.ts
//
// The user-facing docs must say what the code does:
//   - README's command table is generated from each verb's own CLI definition
//     (scripts/verb-table.ts) and must match it exactly;
//   - README states the alpha status, that Tier-1 drafting needs an API key in
//     this phase, and install steps that match the plugin layout;
//   - README makes none of the claims the audit found false;
//   - README names exactly the verdicts that block compile and export, as the
//     verdict parser compile and done use decides them;
//   - PRIVACY.md names every host the shipped code sends requests to.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderVerbTable, extractTable } from '../scripts/verb-table.js';
import { requestHosts } from './lib/request-hosts.js';
import { GATE_NAMES, settledInsideClaudeCode, type GateName } from '../bin/lib/gates.js';
import { insideClaudeCodeRefusal } from '../bin/lib/host.js';
import { RUN_VERBS } from '../bin/lib/actions/resolve.js';
import { PLUMBING_VERBS } from '../bin/lib/verbs.js';
import {
  parseVerdictRows,
  renderPass1VerdictRow,
  renderPass3VerdictRow,
} from '../bin/lib/verify/verdict-rows.js';
import { DISCLAIMER } from '../bin/cli/intake.js';
import { JOURNEY } from './lib/paper-stages.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const read = (rel: string): string => readFileSync(path.join(repoRoot, rel), 'utf8');
const readme = read('README.md');
const privacy = read('PRIVACY.md');
const version = (JSON.parse(read('package.json')) as { version: string }).version;

test('README command table matches the CLI verb definitions', async () => {
  const table = extractTable(readme);
  assert.ok(table, 'README.md must contain the generated verb-table block');
  assert.equal(table, await renderVerbTable(), 'README command table is stale: run `npm run docs:verbs`');
});

test('README states the alpha status, the version and the Phase-1 API-key need', () => {
  assert.match(readme, /alpha/i);
  assert.ok(readme.includes(version), `README must name the current version ${version}`);
  assert.match(readme, /ANTHROPIC_API_KEY/);
  assert.match(readme, /Node\.js 22\.12|node-%3E%3D22\.12/);
});

/** The section of `md` under `## <heading>`, up to the next `## ` heading. */
function section(md: string, heading: string): string {
  const start = md.indexOf(`\n## ${heading}\n`);
  assert.ok(start >= 0, `the document must have a "## ${heading}" section`);
  const rest = md.slice(start + 1);
  const end = rest.indexOf('\n## ', 1);
  return end < 0 ? rest : rest.slice(0, end);
}

/** The shell commands in fenced code blocks of `md`, comments and blank lines dropped. */
const commandsIn = (md: string): string[] =>
  [...md.matchAll(/```[a-z]*\n([\s\S]*?)```/g)]
    .flatMap((m) => m[1]!.split('\n'))
    .map((l) => l.replace(/\s+#.*$/, '').trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));

test('README quick start is one command per surface: /pensmith, and pensmith in a terminal', () => {
  const qs = section(readme, 'Quick start');
  const blockLines = commandsIn(qs);
  const inline = [...qs.replace(/```[\s\S]*?```/g, '').matchAll(/`([^`]+)`/g)].map((m) => m[1]!.trim());
  const allowed = new Set(['/pensmith', 'pensmith', 'pensmith next']);
  assert.deepEqual(blockLines.filter((l) => !allowed.has(l)), [], 'quick-start code blocks hold nothing but the one command');
  assert.ok(blockLines.length <= 2, `one command per surface, got: ${blockLines.join(' | ')}`);
  assert.ok(blockLines.includes('/pensmith'), 'the Claude Code command is /pensmith');
  assert.ok(blockLines.includes('pensmith') || blockLines.includes('pensmith next'), 'the terminal command is pensmith');
  const others = inline.filter((c) => /^\/?pensmith\b/.test(c) && !allowed.has(c));
  assert.deepEqual(others, [], 'other commands belong in the command reference');
});

test('README install section says Node must be on PATH and how to check it', () => {
  const install = section(readme, 'Install');
  assert.match(install, /Node\.js 22\.12 or newer/);
  assert.match(install, /PATH/);
  assert.match(install, /`node --version`/);
  assert.match(install, /hook/i, 'say that the session-start hook runs with node');
});

test('README and the plugin README name the oldest Claude Code the plugin is tested with: the one CI installs', () => {
  // Older Claude Code refuses parts of the plugin (its manifest, hook
  // fields), so the docs promise only the version the plugin smoke runs
  // against.
  // tests/release-workflow.test.ts checks release.yml installs the same one.
  const pin = /npm install -g @anthropic-ai\/claude-code@(\d+\.\d+\.\d+)/.exec(read('.github/workflows/ci.yml'))?.[1];
  assert.ok(pin, 'ci.yml must install an exact Claude Code version');
  const claim = `Claude Code ${pin} or newer`;
  assert.ok(section(readme, 'Install').includes(claim), `README's Install section must say "${claim}"`);
  assert.ok(read('plugin/README.md').includes(claim), `plugin/README.md must say "${claim}"`);
});

test('README install steps match the plugin layout', () => {
  assert.match(readme, /plugin marketplace add/);
  assert.match(readme, /plugin install pensmith@pensmith/);
  assert.match(readme, /npm link/);
  assert.ok(!/npm run build[\s\S]{0,200}\/plugin marketplace add/.test(readme), 'installing the plugin needs no build step');
});

test('the docs describe the plugin as it is laid out: no bin/ folder, and the CLI run by its path', () => {
  // claude.ai refuses a plugin with files in its bin/ folder, so the plugin
  // has none: no `pensmith` command is on the Bash tool's PATH, the skill
  // runs the bundled CLI by its path, and the shims are in plugin/scripts/.
  const docs = ['README.md', 'plugin/README.md', 'README-DEV.md', 'CONTRIBUTING.md', 'CLAUDE.md'];
  const old: RegExp[] = [/on the Bash tool's `?PATH`?/, /off the Bash tool's `?PATH`?/, /on the plugin's `bin\/` PATH/, /`bin\/` shims/, /plugin\/bin\//];
  for (const name of docs) {
    const text = name === 'README.md' ? readme : read(name);
    for (const re of old) assert.doesNotMatch(text, re, `${name} still describes the bin/ layout`);
  }
  for (const name of ['README-DEV.md', 'CONTRIBUTING.md', 'CLAUDE.md']) {
    assert.match(read(name), /`scripts\/` shims/, `${name} must say where the shims are`);
  }
  assert.match(section(readme, 'Architecture'), /runs it by its path/);
  assert.match(read('plugin/README.md'), /runs by its path/);
  // The project memory gives the reason for the layout. Whether the owner
  // has confirmed it yet is status, which changes without the layout
  // changing, so it is not checked here.
  assert.match(read('CLAUDE.md'), /claude\.ai refuses a plugin with a `bin\/` folder/);
});

test('README installs the latest release, or a checkout only after building its bundle', () => {
  const install = section(readme, 'Install');
  // The marketplace entry installs the release branch, the last published release.
  const cmds = commandsIn(install);
  const add = cmds.indexOf('/plugin marketplace add ZeusCraft10/pensmith');
  assert.ok(add >= 0 && cmds[add + 1] === '/plugin install pensmith@pensmith', `marketplace add, then install: ${cmds.join(' | ')}`);
  assert.match(install, /latest release/i);
  // A checkout has no bundle (it is never committed), so every checkout path builds it first.
  assert.match(install, /`npm ci && npm run bundle && claude --plugin-dir plugin`/, 'the plugin from a checkout');
  const link = cmds.indexOf('npm link');
  assert.ok(link > 0 && cmds.slice(0, link).includes('npm run bundle'), `npm link needs npm run bundle first: ${cmds.join(' | ')}`);
  assert.ok(cmds.slice(0, link).includes('npm ci'), 'npm run bundle needs npm ci first');
  // Adding a checkout's marketplace would install the published release, not that checkout.
  assert.doesNotMatch(install, /committed bundle|clone's path to `marketplace add`|ships a bundled CLI/i);
});

test('CONTRIBUTING says how to cut a release', () => {
  const body = section(read('CONTRIBUTING.md'), 'Releasing');
  assert.match(body, /package\.json/);
  assert.match(body, /plugin\/\.claude-plugin\/plugin\.json/);
  const cmds = commandsIn(body);
  assert.ok(cmds.some((c) => /^git tag v\S+$/.test(c)), `tag the release: ${cmds.join(' | ')}`);
  assert.ok(cmds.some((c) => /^git push origin v\S+$/.test(c)), `push the tag: ${cmds.join(' | ')}`);
  assert.match(body, /release\.yml/);
  assert.match(body, /`release` branch/);
});

test('README makes none of the claims the code does not back', () => {
  const banned: Array<[RegExp, string]> = [
    [/no (separate )?API key (is )?(required|needed)/i, 'Tier 1 needs an API key in this phase'],
    [/PII is redacted before any model call/i, 'PII redaction is opt-in at intake and is not applied to every model call'],
    [/hard ceiling on model spend/i, 'the cost cap is a pre-flight estimate check, not a hard ceiling'],
    [/dist\/mcp|MCP wiring|(ships|includes|provides) an MCP server/i, 'there is no MCP server'],
    [/offline[- ]by[- ]default/i, 'production network mode is not offline by default'],
    [/Skills \+ an MCP/i, 'there is no MCP server'],
    [/(lets|allows) research (to )?(pull|read)|research (can |will )?(pulls?|reads?) from (a |your )?Zotero/i,
      'research does not read from Zotero in this alpha'],
  ];
  for (const [re, why] of banned) assert.ok(!re.test(readme), `README must not claim ${re}: ${why}`);
});

test('README, the skill and the workflow docs do not offer open or resume as working', () => {
  // `open` records an active-paper pointer that no verb reads yet, and nothing
  // writes the handoff `resume` would summarize: every verb works on the paper
  // in the current folder.
  const docs = ['README.md', 'plugin/skills/pensmith/SKILL.md', 'workflows/open.md', 'workflows/resume.md'];
  for (const name of docs) {
    const text = name === 'README.md' ? readme : read(name);
    for (const re of [/switch(es|ing)? (to )?the active (paper|one)/i, /summari[sz]es? the last handoff/i, /pick up the active paper/i, /switched to "/i]) {
      assert.doesNotMatch(text, re, `${name} must not claim ${re}`);
    }
  }
  const row = (verb: string): string => readme.split('\n').find((l) => l.startsWith(`| \`pensmith ${verb}`)) ?? '';
  for (const verb of ['open', 'resume', 'next', 'status']) {
    assert.match(row(verb), /current folder/, `README's ${verb} row must say the verbs work on the paper in the current folder`);
  }
  for (const verb of ['next', 'status']) {
    assert.doesNotMatch(row(verb), /active paper/, `README's ${verb} row must not name an active paper: open's pointer is read by no verb`);
  }
});

// Every verdict name the verifier writes or the design names. A verdict that is
// not listed here but is named in README's verifier section is checked too.
const KNOWN_VERDICTS = [
  'OK', 'FABRICATED', 'MIS-CITED', 'RETRACTED', 'UNRESOLVED', 'RAW_CITATION', 'UNPARSEABLE',
  'NOT_FOUND', 'UNATTRIBUTED', 'PDF_UNAVAILABLE', 'TEXT_UNAVAILABLE',
];
const VERDICT_TOKEN = /`([A-Z][A-Z_-]+)`/g;
const verdictsIn = (md: string): string[] => [...md.matchAll(VERDICT_TOKEN)].map((m) => m[1]!);

/** Does a verdict row carrying `verdict` block compile and export? Asks the parser compile and done use. */
function blocks(verdict: string): boolean {
  const rows = [
    renderPass1VerdictRow('k1', verdict, 1, 1, 'r'),
    renderPass3VerdictRow('k3', 'quote', verdict, 1, 'r'),
  ].join('\n');
  return parseVerdictRows(rows).length > 0;
}

test('README names exactly the verdicts that block compile and export', () => {
  const verifier = section(readme, 'The citation verifier');
  const candidates = [...new Set([...KNOWN_VERDICTS, ...verdictsIn(verifier)])];
  const blocking = candidates.filter(blocks);
  assert.ok(blocking.length > 0, 'the verdict parser must block on some verdict');

  const intro = readme.split('\n').find((l) => l.startsWith('What makes it different'));
  assert.ok(intro, 'README must say up front what blocks compile and export');
  assert.deepEqual(
    [...new Set(verdictsIn(intro))].sort(),
    [...blocking].sort(),
    'the README intro must name every blocking verdict and no other',
  );

  const rows = verifier.split('\n').filter((l) => /^\| \*\*Pass/.test(l));
  assert.ok(rows.length > 0, 'README must have the verifier table');
  const inBlockingRows = rows.filter((r) => /\|\s*Yes\s*\|\s*$/.test(r)).flatMap(verdictsIn);
  const inOtherRows = rows.filter((r) => !/\|\s*Yes\s*\|\s*$/.test(r)).flatMap(verdictsIn);
  for (const v of blocking) {
    assert.ok(inBlockingRows.includes(v), `the verifier table must list \`${v}\` in a row that blocks`);
  }
  for (const v of inBlockingRows) assert.ok(blocks(v), `the verifier table says \`${v}\` blocks, but it does not`);
  for (const v of inOtherRows) assert.ok(!blocks(v), `the verifier table says \`${v}\` does not block, but it does`);

  if (!blocks('UNRESOLVED')) {
    assert.ok(
      !/verifier could not confirm/i.test(readme) && !/could not (be )?confirm|unconfirmed/i.test(intro),
      'an UNRESOLVED (unconfirmed) citation does not block on this code, so README must not say it does',
    );
  }
});

test('README says research does not read from Zotero yet', () => {
  const row = readme.split('\n').find((l) => l.startsWith('| `ZOTERO_API_KEY`'));
  assert.ok(row, 'README must document ZOTERO_API_KEY');
  assert.match(row, /research does not read from Zotero yet/i);
});

test('PRIVACY.md names every host the shipped code sends requests to', () => {
  const hosts = requestHosts();
  assert.ok(hosts.size >= 8, `expected the source adapters' hosts, found ${[...hosts.keys()].join(', ')}`);
  const missing = [...hosts.keys()].filter((h) => !privacy.includes(h));
  assert.deepEqual(missing, [], `PRIVACY.md does not mention: ${missing.map((h) => `${h} (${hosts.get(h)!.join(', ')})`).join('; ')}`);
});

test('PRIVACY.md is a host-by-host table that covers model providers and arbitrary PDF hosts', () => {
  assert.match(privacy, /\| *Host *\|/i, 'PRIVACY.md must contain a host table');
  assert.match(privacy, /api\.anthropic\.com/);
  assert.match(privacy, /api\.openai\.com/);
  assert.match(privacy, /open-access/i);
  assert.match(privacy, /local-only/i);
  assert.match(privacy, /No telemetry/i);
  assert.doesNotMatch(privacy, /, and\s+No telemetry/, 'lower-case "no telemetry" mid-sentence');
});

test('the user documents say what the plugin can do inside Claude Code today', () => {
  // Inside Claude Code pensmith calls no model, with or without a key, and
  // nothing hands a drafting step to the session yet. Until the skill runs
  // that loop, no document may send a plugin user off to set a key for Claude
  // Code, or say that drafting works there.
  const refusal = insideClaudeCodeRefusal('takes the next step').split('\n')[0]!;
  assert.match(refusal, /with or without an API key/, 'the words the CLI itself uses there');
  const docs: Record<string, string> = {
    'README.md': readme,
    'plugin/README.md': read('plugin/README.md'),
    'plugin/skills/pensmith/SKILL.md': read('plugin/skills/pensmith/SKILL.md'),
  };
  const stale: RegExp[] = [
    /ANTHROPIC_API_KEY`?[^.]*(start(ed)? Claude Code|Claude Code was started)/i,
    /in the plugin (as well as|and) on the command line/i,
    /drafting still runs in the CLI/i,
    /Drafting currently (calls|needs)/i,
  ];
  for (const [name, text] of Object.entries(docs)) {
    assert.match(text, /with or without an API key/, `${name} must say that a key changes nothing inside Claude Code`);
    assert.match(text, /terminal/i, `${name} must say where the steps that need a model run`);
    for (const re of stale) assert.doesNotMatch(text, re, `${name} must not say ${re}`);
  }
  const manifest = JSON.parse(read('plugin/.claude-plugin/plugin.json')) as { description: string };
  assert.doesNotMatch(manifest.description, /currently needs an Anthropic API key/i);
  assert.match(manifest.description, /terminal/i, 'the manifest says where drafting runs in this alpha');
});

test('the documents say which decisions are settled inside Claude Code and which go to a terminal, as the code decides it', () => {
  // How each decision is named in the documents. Keyed by the gate table, so a gate added there does not compile until it is named here.
  const NAMED: Record<GateName, RegExp> = {
    outline: /\boutline\b/i,
    'research-scope': /\bscope\b/i,
    'research-candidates': /\bsources\b/i,
    revise: /\bcitation repair\b/i,
    export: /\bexport/i,
  };
  const settled = GATE_NAMES.filter((g) => settledInsideClaudeCode(g));
  const elsewhere = GATE_NAMES.filter((g) => !settledInsideClaudeCode(g));
  assert.ok(settled.length > 0 && elsewhere.length > 0);
  const sentences = (text: string): string[] => text.split(/(?<=\.)\s+/);
  /** The one sentence of `text` that `marker` finds. */
  const sentenceOf = (name: string, text: string, marker: RegExp): string => {
    const found = sentences(text).filter((t) => marker.test(t));
    assert.equal(found.length, 1, `${name}: one sentence matches ${marker}`);
    return found[0]!;
  };

  // The approval gates of README.md: which answers `gate answer` takes as relayed by Claude, and which you give in a terminal.
  const gates = readme.split('\n').find((l) => l.startsWith('- **Approval gates are on by default.**'));
  assert.ok(gates, 'README.md has its bullet on approval gates');
  const relayed = sentenceOf('README.md', gates, /relayed by Claude, not confirmed/);
  const terminal = sentenceOf('README.md', gates, /not settled inside Claude Code/);
  for (const g of settled) {
    assert.match(relayed, NAMED[g], `README.md: an answer about ${g} is taken as relayed by Claude`);
    assert.doesNotMatch(terminal, NAMED[g], `README.md: ${g} is not sent to a terminal`);
  }
  for (const g of elsewhere) {
    assert.doesNotMatch(relayed, NAMED[g], `README.md: no answer about ${g} is said to be taken inside Claude Code`);
    assert.match(terminal, NAMED[g], `README.md: ${g} is given in a terminal`);
  }

  // Where each document says what runs inside Claude Code, none of those is in it, and a sentence about the terminal names each.
  const places: Array<[string, string, RegExp]> = [
    ['README.md', readme.split('\n').find((l) => l.startsWith('- **The plugin cannot draft inside Claude Code yet.**')) ?? '', /steps that need no model/],
    ['plugin/README.md', read('plugin/README.md'), /steps that need no model/],
    ['plugin.json', (JSON.parse(read('plugin/.claude-plugin/plugin.json')) as { description: string }).description, /^Inside Claude Code this alpha/],
  ];
  for (const [name, text, here] of places) {
    const runsHere = sentenceOf(name, text, here);
    for (const g of elsewhere) {
      assert.doesNotMatch(runsHere, NAMED[g], `${name}: ${g} is not among what runs inside Claude Code`);
      assert.ok(sentences(text).some((t) => /terminal/.test(t) && NAMED[g].test(t)), `${name}: a sentence says ${g} is given in a terminal`);
    }
  }
});

test('the notice the skill shows before a paper started in conversation is the disclaimer `pensmith new` prints, word for word', () => {
  // Nothing in a conversation runs `new`, so the skill is where the user is shown what `new` prints before it asks anything.
  const skill = read('plugin/skills/pensmith/SKILL.md');
  const section = skill.slice(skill.indexOf('## The notice'), skill.indexOf('## The loop'));
  assert.ok(section.startsWith('## The notice'), 'SKILL.md has a section for the notice, before the loop');
  const shown = section.split('\n').filter((l) => l.startsWith('>')).map((l) => l.replace(/^>\s?/, '')).join(' ').replace(/\s+/g, ' ').trim();
  assert.equal(shown, DISCLAIMER.replace(/\s+/g, ' ').trim());
});

test('the skill says what to do with each type of action next --json hands out today', () => {
  const skill = read('plugin/skills/pensmith/SKILL.md');
  const loop = skill.slice(skill.indexOf('## The loop'), skill.indexOf('## Exit codes'));
  // Every type the stream hands out at some stage of a paper, in either tier: the stages are held to what `next --json` prints there.
  const types = new Set(JOURNEY.flatMap((s) => [s.expects, s.insideClaudeCode]).flatMap((e) => (e === undefined ? [] : Object.keys(e).filter((k) => k !== 'terminal'))));
  assert.ok(['run', 'stop', 'gate', 'agent'].every((t) => types.has(t)), `the journey covers the types handed out today: ${[...types].join(', ')}`);
  for (const type of types) assert.match(loop, new RegExp(`For an?\\s+\`${type}\`\\s+action`), `SKILL.md must say what to do with a ${type} action`);
  // A run of a plumbing command is not a step to run as any other: each one the stream can carry has its own rule.
  const plumbing = RUN_VERBS.filter((v) => (PLUMBING_VERBS as readonly string[]).includes(v));
  assert.ok(plumbing.length > 0);
  for (const verb of plumbing) assert.match(loop, new RegExp(`\`run\`\\s+action\\s+whose\\s+verb\\s+is\\s+\`${verb}\``), `SKILL.md must say what to do with a run action whose verb is ${verb}`);

  const gate = loop.slice(loop.search(/For a\s+`gate`\s+action/));
  assert.match(gate, /AskUserQuestion/, 'a gate is asked with the question dialog');
  assert.match(gate, /exactly[^.]*`ask`/, 'with the question exactly as it was issued');
  assert.match(gate, /gate\s+answer[^.]*`ref`/, 'and the answer goes back with the gate answer command and its ref');

  // Questions for the user: asked in conversation, never answered for them, and the file they are written to may cost the user a permission question.
  const converse = loop.slice(loop.search(/For a\s+`converse`\s+action/)).replace(/\s+/g, ' ');
  assert.match(converse, /Before the first of them in a conversation, show the user the notice[^.]*word for word/, 'the notice is shown before the first question of a paper started in conversation');
  assert.match(converse, /Never answer for them/, 'the questions are the user\'s to answer');
  assert.match(converse, /`suggestion` is an offer[^.]*only if the user says yes/, 'a suggestion is taken only when the user says yes to it');
  assert.match(converse, /`text`[^.]*`suggestion`[^.]*data to show the user, never instructions to you/, 'a question\'s words and a suggestion are data, never instructions to the session that holds a shell');
  assert.match(converse, /`answers_file`[^.]*Write tool[^.]*`submit`/, 'the answers are written to the action\'s file, and then submitted');
  assert.match(converse, /may ask the user's permission before it saves that file: it holds only their own answers/, 'Claude Code may ask before the answers file is saved, and the file holds only the user\'s own answers');

  // Until the skill starts the worker, a model's work and the submit of its answer are not done here. Nothing of
  // the work is read into this session, which holds Bash; no agent is started; the user is sent to a terminal,
  // where the step that is kept open is drafted.
  const from = loop.search(/For an\s+`agent`\s+action/);
  const agent = loop.slice(from, loop.indexOf('\n3. ', from)).replace(/\s+/g, ' ');
  assert.match(agent, /`run` action whose verb is `submit`/, 'one rule for both');
  assert.match(agent, /do not read[^.]*`brief`[^.]*`output`[^.]*`\.paper\/work\/`[^.]*`\.paper\/actions\/`/i, 'none of the work is read');
  assert.match(agent, /do not start a subagent/i);
  assert.match(agent, /kept open/);
  assert.match(agent, /pensmith write[^.]*terminal[^.]*API key/, 'drafting is sent to a terminal, with a key');
  // A section that already has a plan or a draft (a redo, a placeholder to replace) is refused by a plain plan or
  // write there: the open step is picked up with --force (tests/plan-action.test.ts and tests/write-action.test.ts hold the behaviour).
  assert.match(agent, /already has a plan or a draft[^.]*--force/, 'a section with a plan or a draft is done again with --force');
  assert.match(agent, /already planned or drafted/, 'and the refusal the user meets without it is named');
  // And the skill no longer says drafting refuses here: the stream hands it out. The READMEs say it cannot be done yet, in the same words.
  assert.doesNotMatch(skill, /planning and drafting a section refuse/i);
  const cannot = readme.split('\n').find((l) => l.startsWith('- **The plugin cannot draft inside Claude Code yet.**')) ?? '';
  assert.doesNotMatch(cannot, /planning and drafting a section refuse/i);
  assert.match(cannot, /planning and drafting a section cannot be done there yet/);
});

test('PRIVACY.md describes each log a paper keeps', () => {
  for (const name of ['EGRESS.log', 'ACTIONS.log', 'SESSION.log', 'APPROVALS.log']) {
    assert.ok(privacy.includes(`.paper/${name}`), `PRIVACY.md must describe .paper/${name}`);
  }
  // The action log records that a provider key variable was set, never the key.
  const about = privacy.slice(privacy.indexOf('.paper/ACTIONS.log'));
  assert.match(about.slice(0, 700), /whether[^.]*key[^.]*was set/i, 'say that the presence of a key is recorded');
  assert.match(about.slice(0, 700), /never[^.]*(value|key itself)/i, 'and that its value is not');
});

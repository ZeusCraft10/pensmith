// tests/egress-log.test.ts — every outbound request leaves one line in the paper's EGRESS.log.
//
// pensmith kept no record of what it asked the network for, so "inside Claude
// Code the pensmith process calls no model" could only be argued from the
// code, not read from a run. Every request now passes bin/lib/http.ts, which
// writes one JSON line before the request leaves: when, which host, which
// method, the network mode, what became of it (sent, replayed from a test
// recording, refused) and what it was for. Nothing of the request's content
// is written: no path, no query, no header, no body.
//
// The registry, source-text, search and detector cases run the real CLI on the
// recorded answers. A model provider has no recording, so those two cases run
// the real generators in this process against a MockAgent and a local server.
// That no hook can make a request at all is checked on the bundles themselves
// (tests/plugin-package.test.ts).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { complete } from '../bin/lib/anthropic.js';
import { EgressLogError, type EgressLine } from '../bin/lib/egress-log.js';
import { GenerationError, InsideClaudeCodeError } from '../bin/lib/generator.js';
import { openAiGenerator } from '../bin/lib/generators/openai.js';
import { causeChain, chokepointFetch, fetch as httpFetch, mayHaveReachedServer, RequestNotResentError, SsrfBlockedError } from '../bin/lib/http.js';
import { CassetteMissError } from '../bin/lib/http-mock.js';
import { OfflineEgressError } from '../bin/lib/network-mode.js';
import { costRows } from './lib/cost-ledger.js';
import { egressLines, egressLogOf, egressText, untimed } from './lib/egress-log.js';
import { withEnv } from './lib/env.js';
import { cli, compiledPaper } from './lib/export-fixture.js';
import { fileHashes } from './lib/files.js';
import { messageStream } from './lib/messages-stream.js';
import { withNetworkEnv } from './lib/net-harness.js';
import { writeApprovedOutline } from './lib/paper-stages.js';
import { citationVerdicts, citingDraft, corpusEntries, FABRICATED_BIB, verifySection, verifyWritten, VISIBLE_ISLANDS_BIB, writtenSection } from './lib/verify-cli.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

/** The hosts the plugin's manifest declares. */
const MANIFEST_HOSTS: ReadonlySet<string> = new Set(
  (JSON.parse(readFileSync(join(repoRoot, 'plugin', '.claude-plugin', 'plugin.json'), 'utf8')) as { network: { hosts: string[] } }).network.hosts,
);

/** What a line holds, in the order it is written, and nothing else. */
const FIELDS = ['time', 'host', 'method', 'mode', 'outcome', 'purpose', 'verb'];

/** A line says only what FIELDS names, each in its own form. */
function assertLineShape(line: EgressLine, where: string): void {
  assert.deepEqual(Object.keys(line), FIELDS, where);
  assert.match(line.time, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/, where);
  assert.match(line.host, /^[a-z0-9.-]+(:\d+)?$/, where);
  assert.match(line.method, /^(GET|HEAD|POST)$/, where);
}

/** Text that would show a request's content: its path or query, a header's name, or a value sent in one. */
function assertNoContent(file: string, also: readonly string[] = []): void {
  const text = egressText(file);
  assert.notEqual(text, '', `${file} has lines`);
  for (const s of ['?', '/', '=', 'mailto', 'user-agent', 'accept', 'authorization', 'x-api-key', 'bearer', ...also]) {
    assert.ok(!text.toLowerCase().includes(s.toLowerCase()), `${file} holds ${JSON.stringify(s)}:\n${text}`);
  }
}

/** The lines of `lines` sent to `host`. */
const toHost = (lines: readonly EgressLine[], host: string): EgressLine[] => lines.filter((l) => l.host === host);

// ---------------------------------------------------------------------------
// The real CLI on the recorded answers
// ---------------------------------------------------------------------------

test('a verify run records each registry request and nothing about its content', () => {
  const real = ['numpy-braced', 'encode-doi', 'higgs-mass'];
  const contact = 'egress-reader@example.org';
  const v = verifySection(
    citingDraft([...real, 'smith2024attention']),
    `${corpusEntries(real)}\n${FABRICATED_BIB}`,
    { PENSMITH_CONTACT_EMAIL: contact },
  );
  // The fabricated work blocks the section: the log is written whatever verify decides.
  assert.equal(v.status, 2, v.out);
  assert.equal(citationVerdicts(v.record)['smith2024attention'], 'FABRICATED', v.out);

  const file = egressLogOf(v.root);
  const lines = egressLines(file);
  assert.ok(lines.length >= real.length + 1, `a line for each request, got ${lines.length}:\n${egressText(file)}`);
  for (const [i, line] of lines.entries()) {
    const where = `line ${i + 1}: ${JSON.stringify(line)}`;
    assertLineShape(line, where);
    assert.ok(MANIFEST_HOSTS.has(line.host), `${line.host} is not in the manifest's network.hosts (${where})`);
    assert.equal(line.mode, 'cassette', where);
    assert.ok(line.outcome === 'replayed' || line.outcome === 'refused', where);
    assert.equal(line.purpose, 'registry', where);
    assert.equal(line.verb, 'verify', where);
  }
  assert.ok(lines.some((l) => l.outcome === 'replayed'), 'the recorded answers were replayed');
  assert.ok(toHost(lines, 'api.crossref.org').length > 0 && toHost(lines, 'api.openalex.org').length > 0, 'the registries verify asks are in the log');
  assert.ok(!lines.some((l) => l.purpose === 'model'), 'verify asked no model');
  // The requests carried DOIs, a query and the contact address; none of it is here.
  assertNoContent(file, [contact, 'example.org', '10.1109', '10.99999', 'works', 'filter', 'doi:']);
});

test('in a terminal a judge\'s model request is in the log; inside Claude Code there is none', () => {
  // The real CLI with a key and no stand-in for the model: verify's support
  // judge asks a model in a terminal and is not run inside Claude Code.
  const key = 'sk-ant-egress-test-key-not-logged';
  const env = { ANTHROPIC_API_KEY: key, PENSMITH_NO_LLM: '0' };
  const verified = (host: Record<string, string>): { out: string; file: string; lines: EgressLine[] } => {
    const paper = writtenSection(citingDraft(['numpy-braced']), corpusEntries(['numpy-braced']));
    // Its outline is an approved one: inside Claude Code no section of a table no one has approved is checked.
    const pdir = join(paper.root, '.paper');
    writeApprovedOutline(pdir, readFileSync(join(pdir, 'OUTLINE.md'), 'utf8'));
    const v = verifyWritten(paper, { ...env, ...host });
    assert.equal(v.status, 0, v.out);
    assert.deepEqual(citationVerdicts(v.record), { 'numpy-braced': 'OK' }, v.out);
    const file = egressLogOf(v.root);
    return { out: v.out, file, lines: egressLines(file) };
  };

  // The check a no-key run is held to: no line for a model, none to the Anthropic API.
  const inside = verified({ CLAUDECODE: '1' });
  assert.ok(inside.lines.some((l) => l.purpose === 'registry' && l.outcome === 'replayed'), inside.out);
  assert.deepEqual(inside.lines.filter((l) => l.purpose === 'model' || l.host === 'api.anthropic.com'), [], inside.out);

  // The same run in a terminal fails that check: the request is there, refused
  // only because a test run has no recording of a provider.
  const terminal = verified({});
  const asked = terminal.lines.filter((l) => l.purpose === 'model');
  assert.ok(asked.length > 0, `the judge's request is in the log:\n${egressText(terminal.file)}`);
  for (const line of untimed(asked)) {
    assert.deepEqual(line, { host: 'api.anthropic.com', method: 'POST', mode: 'cassette', outcome: 'refused', purpose: 'model', verb: 'verify' });
  }
  assert.deepEqual(terminal.lines.filter((l) => l.host === 'api.anthropic.com' && l.purpose !== 'model'), []);
  assertNoContent(terminal.file, [key, 'sk-ant', 'messages']);
});

test('a line names the step that ran, not the `next` that chose it', () => {
  // `next` and bare `pensmith` are the same loop, and one run takes several steps.
  for (const argv of [['next'], []]) {
    const paper = writtenSection(citingDraft(['numpy-braced']), corpusEntries(['numpy-braced']));
    // With its state file the folder is a paper the loop can route.
    writeFileSync(
      join(paper.root, '.paper', 'STATE.json'),
      JSON.stringify({ $schemaVersion: 2, paperId: 'egress-fixture', createdAt: new Date().toISOString(), sections: [{ n: 1, slug: 'intro' }] }),
    );
    const file = egressLogOf(paper.root);

    // Research, the section's verification, compile and the export, up to the question that stops it.
    const run = cli(paper.root, argv);
    assert.equal(run.status, 3, run.out);
    assert.match(run.out, /→ pensmith research/, run.out);
    assert.match(run.out, /→ pensmith verify 1/, run.out);
    const lines = egressLines(file);
    const verbs = [...new Set(lines.map((l) => l.verb))];
    assert.deepEqual(verbs.slice(0, 2), ['research', 'verify'], `${run.out}\n${egressText(file)}`);
    for (const line of lines) {
      // The export's plagiarism probe is a web search; everything else here is a registry. No model is asked.
      assert.equal(line.purpose, line.host === 'html.duckduckgo.com' ? 'search' : 'registry', JSON.stringify(line));
      assert.ok(['research', 'verify', 'compile', 'done'].includes(String(line.verb)), JSON.stringify(line));
    }
    // The topic has no recorded search: a request with no recording is refused, and the line says so.
    assert.ok(lines.some((l) => l.verb === 'research' && l.outcome === 'refused' && l.mode === 'cassette'), egressText(file));
    assertNoContent(file);
  }
});

test('the text of a source, a web search and the detector are each logged for what they are', async () => {
  // Pass 3 reads the quoted work's open-access PDF, which a registry record links to.
  const quoted = verifySection(
    '# Introduction\n\nAs the authors put it, "In this paper, we study a relaxed version of this question by replacing holes with visible islands" [@islands, p. 2].\n',
    VISIBLE_ISLANDS_BIB('islands'),
  );
  assert.equal(quoted.status, 0, quoted.out);
  assert.deepEqual(quoted.record.quotes.map((q) => q.verdict), ['OK'], quoted.out);
  const pass3 = egressLines(egressLogOf(quoted.root));
  const pdf = pass3.filter((l) => l.purpose === 'document');
  assert.ok(pdf.length > 0, `the PDF's download is in the log:\n${egressText(egressLogOf(quoted.root))}`);
  for (const line of pdf) {
    assert.equal(line.host, 'arxiv.org', JSON.stringify(line));
    assert.equal(line.outcome, 'replayed', JSON.stringify(line));
  }
  assert.ok(pass3.some((l) => l.purpose === 'registry'), 'and so are the lookups that found it');
  assertNoContent(egressLogOf(quoted.root), ['pdf', '2109']);

  // done searches the web for the paper's phrases and, with a key and consent, has the detector score it.
  const hit = 'Tidal lagoons store water behind a sea wall for later release.';
  const unrecorded = 'Saltmarsh accretion rates outpace sea level rise in sheltered bays.';
  const key = 'gptzero-test-key-not-sent';
  const paper = await compiledPaper({ sections: [{ slug: 'intro', title: 'Intro', draft: `${hit}\n\n${unrecorded}\n` }], bib: '' });
  const done = cli(paper, ['done', '--format', 'md', '--yolo', '--score'], { GPTZERO_API_KEY: key, PENSMITH_COST_CAP_USD: '100' });
  assert.equal(done.status, 0, done.out);
  const exported = egressLines(egressLogOf(paper));
  const detector = toHost(exported, 'api.gptzero.me');
  assert.deepEqual(detector.map((l) => [l.method, l.outcome, l.purpose, l.verb]), [['POST', 'replayed', 'detector', 'done']]);
  const searches = toHost(exported, 'html.duckduckgo.com');
  // One phrase has a recorded answer; the other has none, and a request with no recording is refused.
  assert.deepEqual(searches.map((l) => [l.method, l.outcome, l.purpose]).sort(), [['GET', 'refused', 'search'], ['GET', 'replayed', 'search']]);
  assert.deepEqual(exported.filter((l) => l.purpose === 'detector' || l.purpose === 'search').length, detector.length + searches.length, 'no other host got either label');
  assert.ok(!exported.some((l) => l.purpose === 'model'));
  assertNoContent(egressLogOf(paper), [key, 'predict', 'Tidal', 'lagoons', 'sea wall']);

  // The page `add` is given is the user's: a document, on a host no list names.
  const added = mkdtempSync(join(tmpdir(), 'pensmith-egress-add-'));
  mkdirSync(join(added, '.paper'));
  const add = cli(added, ['add', 'http://example.org/pensmith-numpy-article', '--yolo']);
  assert.equal(add.status, 0, add.out);
  const page = egressLines(egressLogOf(added));
  const hops = toHost(page, 'example.org');
  assert.ok(hops.length >= 2, `the page and the redirect to it are each a request: ${JSON.stringify(hops)}`);
  for (const line of hops) assert.deepEqual([line.method, line.outcome, line.purpose, line.verb], ['GET', 'replayed', 'document', 'add'], JSON.stringify(line));
  assert.ok(page.some((l) => l.purpose === 'registry' && l.verb === 'add'), 'the DOI the page names is then looked up');
  assertNoContent(egressLogOf(added), ['pensmith-numpy-article', 'http:']);
});

test('a dry run writes no line; every other run adds its lines to the log', () => {
  const paper = writtenSection(citingDraft(['numpy-braced']), corpusEntries(['numpy-braced']));
  const file = egressLogOf(paper.root);

  // A dry run changes no file of the paper, this log included.
  const before = fileHashes(join(paper.root, '.paper'));
  const dry = cli(paper.root, ['verify', '1', '--dry-run']);
  assert.equal(dry.status, 0, dry.out);
  assert.deepEqual(fileHashes(join(paper.root, '.paper')), before, 'a dry run wrote nothing');
  assert.equal(existsSync(file), false);

  assert.equal(cli(paper.root, ['verify', '1']).status, 0);
  const first = egressText(file);
  const lines = egressLines(file);
  assert.ok(lines.length > 0);

  assert.equal(cli(paper.root, ['verify', '1', '--dry-run']).status, 0);
  assert.equal(egressText(file), first, 'a dry run after it leaves the log as it is');

  assert.equal(cli(paper.root, ['verify', '1']).status, 0);
  assert.ok(egressText(file).startsWith(first), 'the log is appended to, never rewritten');
  assert.equal(egressLines(file).length, 2 * lines.length, 'the second run asked the same again');
});

test('a run whose requests cannot be logged makes none of them: every citation is UNRESOLVED', () => {
  const paper = writtenSection(citingDraft(['numpy-braced', 'smith2024attention']), `${corpusEntries(['numpy-braced'])}\n${FABRICATED_BIB}`);
  // A folder where the log's file would be: no line can be appended.
  mkdirSync(egressLogOf(paper.root));
  const r = cli(paper.root, ['verify', '1']);
  assert.equal(r.status, 2, r.out);
  const record = JSON.parse(readFileSync(join(paper.section, 'VERIFICATION.json'), 'utf8')) as Parameters<typeof citationVerdicts>[0];
  // Not OK and not FABRICATED: no registry was asked, so neither is known.
  assert.deepEqual(citationVerdicts(record), { 'numpy-braced': 'UNRESOLVED', smith2024attention: 'UNRESOLVED' }, r.out);
  assert.doesNotMatch(r.out, /\n\s+at .*\(.*:\d+:\d+\)/, `no stack trace:\n${r.out}`);
  // Each verdict says only that the registry gave no answer, so the run says why once.
  assert.equal(r.out.split('was not sent: its line could not be written to').length - 1, 1, r.out);
  assert.match(r.out, /pensmith: WARN — the request to api\.[a-z]+\.org was not sent: its line could not be written to \S+EGRESS\.log \(E[A-Z]+\)/, r.out);
});

// ---------------------------------------------------------------------------
// In this process: the model providers, and the chokepoint against a local server
// ---------------------------------------------------------------------------

/**
 * Run `fn` in a new folder as the current one, on the live transport with no
 * proxy, with pensmith's own data in a folder of its own and no log named by
 * the environment. With `paper`, the folder holds a `.paper/`.
 */
async function inFolder<T>(paper: boolean, fn: (root: string) => Promise<T>): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-egress-'));
  if (paper) mkdirSync(join(root, '.paper'));
  const data = mkdtempSync(join(tmpdir(), 'pensmith-egress-data-'));
  const cwd = process.cwd();
  process.chdir(root);
  try {
    return await withEnv(
      { HOME: data, USERPROFILE: data, XDG_DATA_HOME: data, XDG_CACHE_HOME: data, LOCALAPPDATA: data, PENSMITH_EGRESS_LOG: undefined, PENSMITH_NO_LLM: undefined, PENSMITH_DRY_RUN: undefined },
      () => withNetworkEnv({}, () => fn(root)),
    );
  } finally {
    process.chdir(cwd);
  }
}

interface LocalServer { url: string; host: string; hits: () => number; close: () => Promise<void> }

/** A server on 127.0.0.1 that answers each request with what `answer` writes; it counts them. */
async function localServer(answer: (n: number, req: IncomingMessage, res: ServerResponse) => void): Promise<LocalServer> {
  let hits = 0;
  const server = createServer((req, res) => {
    hits += 1;
    const n = hits;
    req.resume();
    req.on('end', () => answer(n, req, res));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: `http://${host}`,
    host,
    hits: () => hits,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

test('a provider request leaves a line with purpose model', async () => {
  const key = 'sk-ant-egress-test-key-not-logged';
  await inFolder(true, async (root) => {
    // The Anthropic API, answered by a MockAgent: the SDK streams through the chokepoint.
    const previous = getGlobalDispatcher();
    const agent = new MockAgent();
    agent.disableNetConnect();
    setGlobalDispatcher(agent);
    try {
      agent.get('https://api.anthropic.com').intercept({ path: (p) => p.startsWith('/v1/messages'), method: 'POST' })
        .reply(200, messageStream({ blocks: [{ type: 'text', text: 'A sentence.' }], stopReason: 'end_turn' }), { headers: { 'content-type': 'text/event-stream' } });
      const answer = await withEnv({ ANTHROPIC_API_KEY: key }, () => complete({
        system: 'You write one sentence.',
        messages: [{ role: 'user', content: 'Write it.' }],
        maxTokens: 64,
      }));
      assert.equal(answer.text, 'A sentence.');
      // Inside Claude Code the same call, with the same key, is refused before any request: no line.
      await withEnv({ ANTHROPIC_API_KEY: key, CLAUDECODE: '1' }, () => assert.rejects(
        complete({ system: 'You write one sentence.', messages: [{ role: 'user', content: 'Write it.' }], maxTokens: 64 }),
        InsideClaudeCodeError,
      ));
    } finally {
      setGlobalDispatcher(previous);
      await agent.close();
    }
    const lines = egressLines(egressLogOf(root));
    assert.equal(lines.length, 1, egressText(egressLogOf(root)));
    assertLineShape(lines[0]!, JSON.stringify(lines[0]));
    assert.deepEqual(untimed(lines), [{ host: 'api.anthropic.com', method: 'POST', mode: 'live', outcome: 'sent', purpose: 'model', verb: null }]);
    assertNoContent(egressLogOf(root), [key, 'messages', 'sk-ant', 'sentence']);
  });

  // An OpenAI-compatible endpoint can be on any host: the purpose is what marks it.
  const openaiKey = 'sk-egress-openai-key-not-logged';
  const server = await localServer((_n, _req, res) => json(res, 200, {
    model: 'local-model',
    choices: [{ message: { role: 'assistant', content: 'A sentence.' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 3, completion_tokens: 2 },
  }));
  try {
    await inFolder(true, async (root) => {
      const result = await openAiGenerator({ apiKey: openaiKey, baseUrl: `${server.url}/v1` }).generate({
        model: 'local-model', system: 'You write one sentence.', messages: [{ role: 'user', content: 'Write it.' }], maxTokens: 64,
      });
      assert.equal(result.text, 'A sentence.');
      assert.equal(server.hits(), 1);
      assert.deepEqual(
        untimed(egressLines(egressLogOf(root))),
        [{ host: server.host, method: 'POST', mode: 'live', outcome: 'sent', purpose: 'model', verb: null }],
      );
      assertNoContent(egressLogOf(root), [openaiKey, 'chat', 'completions', 'sentence']);
    });
  } finally {
    await server.close();
  }
});

test('each attempt on the wire is a line; an answer from the cache is none; a blocked address is refused', async () => {
  // Busy once, then an answer the cache keeps.
  const server = await localServer((n, _req, res) => (n === 1 ? json(res, 503, { busy: true }) : json(res, 200, { ok: true })));
  try {
    await inFolder(true, async (root) => {
      const file = egressLogOf(root);
      const ask = (): ReturnType<typeof httpFetch> => httpFetch(`${server.url}/record?id=7`, { source: 'crossref' });
      assert.equal((await ask()).status, 200);
      assert.equal(server.hits(), 2, 'the busy answer was retried');
      const sent = { host: server.host, method: 'GET', mode: 'live', outcome: 'sent', purpose: 'registry', verb: null };
      assert.deepEqual(untimed(egressLines(file)), [sent, sent]);

      const again = await ask();
      assert.equal(again.cached, true);
      assert.equal(server.hits(), 2, 'the cache answered');
      assert.equal(egressLines(file).length, 2, 'nothing left the machine, so there is no line');

      // A link a record names that points at this machine is never asked.
      await assert.rejects(httpFetch(`${server.url}/private?token=abc`, { source: 'generic' }), SsrfBlockedError);
      assert.equal(server.hits(), 2);
      assert.deepEqual(
        untimed(egressLines(file).slice(2)),
        [{ host: server.host, method: 'GET', mode: 'live', outcome: 'refused', purpose: 'document', verb: null }],
      );
      assertNoContent(file, ['record', 'private', 'token', 'abc']);
    });
  } finally {
    await server.close();
  }
});

test('a request that cannot be logged is not sent; a refused one is still refused for its own reason', async () => {
  const server = await localServer((_n, _req, res) => json(res, 200, { ok: true }));
  try {
    await inFolder(true, async (root) => {
      mkdirSync(egressLogOf(root));
      const ask = (): ReturnType<typeof httpFetch> =>
        httpFetch(`${server.url}/v1/score`, { method: 'POST', body: '{"text":"the paper"}', source: 'generic', untrusted: false, noCache: true, purpose: 'detector' });
      await assert.rejects(ask(), (e: unknown) => {
        assert.ok(e instanceof EgressLogError, `got ${String(e)}`);
        assert.equal(e.code, 'PENSMITH_EGRESS_LOG');
        assert.match(e.message, /was not sent/);
        assert.ok(e.message.includes(server.host) && e.message.includes('EGRESS.log'), e.message);
        assert.ok(!e.message.includes('score') && !e.message.includes('the paper'), e.message);
        return true;
      });
      assert.equal(server.hits(), 0, 'nothing reached the server');

      // Offline nothing leaves either way, and the caller is told it is offline.
      await withEnv({ PENSMITH_OFFLINE: '1' }, async () => {
        await assert.rejects(ask(), OfflineEgressError);
      });
      assert.equal(server.hits(), 0);
    });

    // A paper folder someone shared can hold a link where the log goes. Nothing
    // is appended to the file it points at, and so nothing is sent.
    await inFolder(true, async (root) => {
      const theirs = join(mkdtempSync(join(tmpdir(), 'pensmith-egress-theirs-')), 'notes.txt');
      writeFileSync(theirs, 'mine\n');
      symlinkSync(theirs, egressLogOf(root));
      await assert.rejects(httpFetch(`${server.url}/lookup`, { source: 'openalex', noCache: true }), (e: unknown) => {
        assert.ok(e instanceof EgressLogError, `got ${String(e)}`);
        assert.match(e.message, /was not sent/);
        assert.match(e.message, /symbolic link/);
        return true;
      });
      assert.equal(readFileSync(theirs, 'utf8'), 'mine\n');
      assert.equal(server.hits(), 0);
    });
  } finally {
    await server.close();
  }
});

test('a model POST whose line cannot be written is refused as unlogged every time, never as one that may have arrived', async () => {
  // A POST that may have reached the server is not sent again, and the model
  // call it belongs to is charged to the paper's cost ledger as one that may
  // be billed. A POST held back because its line could not be written never
  // left, so the SDK's retry of it must get the same refusal, not that one.
  const server = await localServer((_n, _req, res) => json(res, 200, { ok: true }));
  try {
    await inFolder(true, async (root) => {
      mkdirSync(egressLogOf(root));
      // One fetch for one request, as an SDK is given it: its first try, then its retry.
      const sdkFetch = chokepointFetch({ source: 'generic', timeoutMs: 5_000, maxBodyBytes: 1024, untrusted: false });
      for (const attempt of ['the first try', 'the retry']) {
        const err: unknown = await sdkFetch(`${server.url}/v1/messages`, { method: 'POST', body: '{"prompt":"draft section 3"}' }).then(() => null, (e: unknown) => e);
        assert.ok(err instanceof EgressLogError, `${attempt}: got ${String(err)}`);
        assert.ok(!(err instanceof RequestNotResentError), attempt);
        assert.equal(mayHaveReachedServer(err), false, attempt);
      }
      assert.equal(server.hits(), 0, 'nothing reached the server');

      // The real provider call on the same paper: the SDK retries through one such fetch.
      const previous = getGlobalDispatcher();
      const agent = new MockAgent();
      agent.disableNetConnect();
      setGlobalDispatcher(agent);
      try {
        const failed: unknown = await withEnv({ ANTHROPIC_API_KEY: 'sk-ant-egress-test-key-not-logged' }, () => complete({
          system: 'You write one sentence.',
          messages: [{ role: 'user', content: 'Write it.' }],
          maxTokens: 64,
        })).then(() => null, (e: unknown) => e);
        assert.ok(failed instanceof GenerationError, `got ${String(failed)}`);
        assert.equal(failed.mayHaveBilled, false, failed.message);
        assert.equal(mayHaveReachedServer(failed), false, failed.message);
        const causes = causeChain(failed);
        assert.ok(causes.some((e) => e instanceof EgressLogError), failed.message);
        assert.ok(!causes.some((e) => e instanceof RequestNotResentError), failed.message);
        assert.doesNotMatch(failed.message, /may have reached|may still be billed/i);
      } finally {
        setGlobalDispatcher(previous);
        await agent.close();
      }
      assert.deepEqual(costRows(root), [], 'COSTS.jsonl has no row: nothing was sent, so nothing can have been billed');
    });
  } finally {
    await server.close();
  }
});

test('a POST nobody labelled is logged as a model call, so it cannot pass a check for "no model was asked"', async () => {
  const server = await localServer((_n, _req, res) => json(res, 200, { ok: true }));
  try {
    await inFolder(true, async (root) => {
      // No `purpose`, and no registry named: only the method says what this may be.
      const res = await httpFetch(`${server.url}/v1/anything`, { method: 'POST', body: '{"text":"the paper"}', source: 'generic', untrusted: false, noCache: true });
      assert.equal(res.status, 200);
      assert.equal(server.hits(), 1);
      assert.deepEqual(untimed(egressLines(egressLogOf(root))), [{ host: server.host, method: 'POST', mode: 'live', outcome: 'sent', purpose: 'model', verb: null }]);
    });
  } finally {
    await server.close();
  }
});

test('a request that is not made is refused in the log: offline, a POST that may have arrived, no recording', async () => {
  // A server that reads the request and hangs up without an answer.
  const server = await localServer((_n, req) => { req.socket.destroy(); });
  try {
    await inFolder(true, async (root) => {
      const file = egressLogOf(root);
      const post = { host: server.host, method: 'POST', purpose: 'model', verb: null };

      // The fetch an SDK is given. Its POST leaves and gets no answer, so the SDK's retry of it is refused.
      const sdkFetch = chokepointFetch({ source: 'generic', timeoutMs: 5_000, maxBodyBytes: 1024, untrusted: false });
      const ask = (url = `${server.url}/v1/messages`): Promise<Response> => sdkFetch(url, { method: 'POST', body: '{"prompt":"draft section 3"}' });
      await assert.rejects(ask());
      await assert.rejects(ask(), RequestNotResentError);
      assert.equal(server.hits(), 1, 'the POST was sent once');
      assert.deepEqual(untimed(egressLines(file)), [{ ...post, mode: 'live', outcome: 'sent' }, { ...post, mode: 'live', outcome: 'refused' }]);

      await withEnv({ PENSMITH_OFFLINE: '1' }, async () => {
        await assert.rejects(ask(), OfflineEgressError);
        await assert.rejects(httpFetch(`${server.url}/works?query=arrays`, { source: 'crossref' }), OfflineEgressError);
        // A dry run is offline as well, and changes no file.
        await withEnv({ PENSMITH_DRY_RUN: '1' }, () => assert.rejects(httpFetch(`${server.url}/works?query=arrays`, { source: 'crossref' }), OfflineEgressError));
      });
      assert.deepEqual(untimed(egressLines(file).slice(2)), [
        { ...post, mode: 'offline', outcome: 'refused' },
        { host: server.host, method: 'GET', mode: 'offline', outcome: 'refused', purpose: 'registry', verb: null },
      ]);

      // On the test recordings a provider has none, so a model call is refused there too.
      await withEnv({ PENSMITH_TEST_CASSETTES: '1' }, () => assert.rejects(
        chokepointFetch({ source: 'generic', timeoutMs: 5_000, maxBodyBytes: 1024, untrusted: false })('https://api.anthropic.com/v1/messages', { method: 'POST', body: '{}' }),
        CassetteMissError,
      ));
      assert.deepEqual(untimed(egressLines(file).slice(4)), [{ ...post, host: 'api.anthropic.com', mode: 'cassette', outcome: 'refused' }]);
      assert.equal(server.hits(), 1);
      assertNoContent(file, ['messages', 'works', 'query', 'arrays', 'draft']);
    });
  } finally {
    await server.close();
  }
});

test('with no paper nothing is written, unless PENSMITH_EGRESS_LOG names a file; a paper keeps its own log too', async () => {
  const server = await localServer((_n, _req, res) => json(res, 200, { ok: true }));
  const ask = (): ReturnType<typeof httpFetch> => httpFetch(`${server.url}/lookup`, { source: 'openalex', noCache: true });
  const one = [{ host: server.host, method: 'GET', mode: 'live', outcome: 'sent', purpose: 'registry', verb: null }];
  try {
    await inFolder(false, async (root) => {
      assert.equal((await ask()).status, 200);
      assert.deepEqual([...fileHashes(root).keys()], [], 'no .paper/ and no log was made in a folder that holds no paper');

      // Named by the environment: a path of its own, relative to the current folder.
      const named = join(root, 'logs', 'egress.jsonl');
      await withEnv({ PENSMITH_EGRESS_LOG: join('logs', 'egress.jsonl') }, async () => {
        assert.equal((await ask()).status, 200);
      });
      assert.deepEqual(untimed(egressLines(named)), one);
      assert.equal(existsSync(join(root, '.paper')), false);
    });

    await inFolder(true, async (root) => {
      const named = join(mkdtempSync(join(tmpdir(), 'pensmith-egress-named-')), 'egress.jsonl');
      await withEnv({ PENSMITH_EGRESS_LOG: named }, async () => {
        assert.equal((await ask()).status, 200);
      });
      // The variable adds a file. It never takes a line away from the paper's own log.
      assert.deepEqual(untimed(egressLines(named)), one);
      assert.deepEqual(untimed(egressLines(egressLogOf(root))), one);
    });
  } finally {
    await server.close();
  }
});

test('a folder named .paper at the project root gets the log, also one that holds only another tool\'s file', async () => {
  // The rule is the folder's name and place, not what is in it: every verb takes such a folder for the paper, so
  // a request made there is one of that paper's, and "no line means no request" has to hold for it as well.
  const server = await localServer((_n, _req, res) => json(res, 200, { ok: true }));
  try {
    await inFolder(true, async (root) => {
      const theirs = join(root, '.paper', 'their-file.txt');
      writeFileSync(theirs, 'kept here by another tool\n');
      assert.equal((await httpFetch(`${server.url}/lookup`, { source: 'openalex', noCache: true })).status, 200);
      assert.deepEqual(untimed(egressLines(egressLogOf(root))), [{ host: server.host, method: 'GET', mode: 'live', outcome: 'sent', purpose: 'registry', verb: null }]);
      assert.deepEqual([...fileHashes(join(root, '.paper')).keys()].sort(), ['EGRESS.log', 'their-file.txt'], 'the log is the one file added');
      assert.equal(readFileSync(theirs, 'utf8'), 'kept here by another tool\n', 'the other tool\'s file is as it was');
    });
  } finally {
    await server.close();
  }
});

// tests/one-path.test.ts — a model's text reaches a paper by one path.
//
// Inside Claude Code the worker agent's answer is taken in by `submit`; in a
// terminal runAgentAction (bin/lib/actions/run-agent.ts) asks the provider and
// hands the answer in through the same submitAction. Both then hold it to the
// same checks. A call that sends a prompt to a provider from anywhere else
// would be a second path, with checks of its own.
//
// scripts/model-call-sites.mjs lists the places that may still call one: the
// provider door, the one path, and the call sites that have not moved onto the
// path (each says what moves it). This test reads the shipped code (bin/ and hooks/) and
// holds the list to it both ways, counting each call. The lint rule in
// eslint.config.js refuses a new call as it is typed, in any file the list does
// not name, and refuses an import of the Anthropic SDK or of a generator
// outside the files that build them: the net that holds when a call is spelled
// some way the rule does not know. Its own tests are below, against the
// project's own config.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import ts from 'typescript';
import { filesUnder } from './lib/files.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const eslint = new ESLint({ cwd: REPO });

interface Site { kind: 'door' | 'runner' | 'exception'; file: string; calls: string[]; in: string; why?: string; what?: string; until?: string }
const { MODEL_CALL_NAMES, MODEL_CALL_IMPORT_NAMES, MODEL_CALL_SITES, MODEL_CALL_FILES } = await import(new URL('../scripts/model-call-sites.mjs', import.meta.url).href) as {
  MODEL_CALL_NAMES: string[];
  MODEL_CALL_IMPORT_NAMES: string[];
  MODEL_CALL_SITES: Site[];
  MODEL_CALL_FILES: string[];
};

/** A place the code asks a model: the file, what is called, and the function it is called in. */
const place = (file: string, call: string, fn: string | null): string => `${file}: ${call} in ${fn ?? 'the top of the file'}`;

/**
 * The model calls in `text`, as places, one for each time the code reaches for
 * one: a call of `complete` or `generate`; a member of
 * those names read off anything, `x.generate` and `x['generate']`, whether or
 * not it is called on the spot; a name taken out of an object,
 * `const { generate } = g`; and an import or an export of `complete` under
 * another name. Comments, strings and a key in an
 * object literal hold none. A function that asks twice is two places.
 */
function modelCalls(file: string, text: string): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const names = new Set(MODEL_CALL_NAMES);
  const found: string[] = [];
  const named = (node: ts.Node | undefined): string | null => (node !== undefined && (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && names.has(node.text) ? node.text : null);
  const visit = (n: ts.Node, fn: string | null): void => {
    let here = fn;
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name && ts.isIdentifier(n.name)) here = n.name.text;
    else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) here = n.name.text;
    let call: string | null = null;
    if (ts.isCallExpression(n)) call = ts.isIdentifier(n.expression) ? named(n.expression) : null;
    else if (ts.isPropertyAccessExpression(n)) call = named(n.name);
    else if (ts.isElementAccessExpression(n)) call = named(n.argumentExpression);
    else if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent)) call = named(n.propertyName ?? n.name);
    else if (ts.isImportSpecifier(n) && n.propertyName !== undefined) {
      // A call of the import under its own name is seen as a call; under another name it would not be.
      const imported = n.propertyName.text;
      if (MODEL_CALL_IMPORT_NAMES.includes(imported)) call = `${imported} as ${n.name.text}`;
    } else if (ts.isExportSpecifier(n)) {
      const local = named(n.propertyName ?? n.name);
      if (local !== null) call = n.propertyName === undefined ? local : `${local} as ${n.name.text}`;
    }
    if (call !== null) found.push(place(file, call, here));
    ts.forEachChild(n, (c) => visit(c, here));
  };
  visit(sf, null);
  return found;
}

/** The `.ts` files under `dir` that ship, by path from the repository root with `/`. */
function shipped(dir: string): string[] {
  return filesUnder(join(REPO, dir), { keep: (name) => name.endsWith('.ts') && !name.endsWith('.d.ts') }).map((f) => relative(REPO, f).split(sep).join('/'));
}

/** The places the list allows: each of its sites, once for each time it names a call. */
function listed(): string[] {
  return MODEL_CALL_SITES.flatMap((s) => s.calls.map((c) => place(s.file, c, s.in)));
}

/** What `found` holds beyond `allowed` and what `allowed` holds beyond `found`, each place as often as it exceeds. */
function unmatched(found: readonly string[], allowed: readonly string[]): { unlisted: string[]; stale: string[] } {
  const rest = [...allowed];
  const unlisted: string[] = [];
  for (const p of found) {
    const at = rest.indexOf(p);
    if (at === -1) unlisted.push(p);
    else rest.splice(at, 1);
  }
  return { unlisted, stale: rest };
}

test('the detector finds a call, a member call and an import under another name, and nothing in a comment or a string', () => {
  const probe = (code: string): string[] => modelCalls('probe.ts', code);
  assert.deepEqual(probe('async function f() { return await complete({}); }'), ['probe.ts: complete in f']);
  assert.deepEqual(probe('const f = async () => complete({});'), ['probe.ts: complete in f']);
  assert.deepEqual(probe('class A { async m() { return generator.generate(req); } }'), ['probe.ts: generate in m']);
  assert.deepEqual(probe('function f() { return llm.complete({}); }'), ['probe.ts: complete in f']);
  assert.deepEqual(probe("import { complete as ask } from './anthropic.js';\nfunction f() { return ask({}); }"), ['probe.ts: complete as ask in the top of the file']);
  assert.deepEqual(probe("import { complete } from './anthropic.js';"), [], 'the call is what is seen, not the import');
  assert.deepEqual(probe("// complete({}) is the door\nconst s = 'generate({})';\nconst d = { complete: 1 };"), []);
});

test('the detector finds a member read by name or by string, a name taken out of an object and an export under another name', () => {
  const probe = (code: string): string[] => modelCalls('probe.ts', code);
  assert.deepEqual(probe("function f(g: { generate(r: unknown): unknown }) { return g['generate']({}); }"), ['probe.ts: generate in f']);
  assert.deepEqual(probe("async function f() { const m = await import('./anthropic.js'); const ask = m['complete']; return ask({}); }"), ['probe.ts: complete in f']);
  assert.deepEqual(probe("export { complete as ask2 } from './anthropic.js';"), ['probe.ts: complete as ask2 in the top of the file']);
  assert.deepEqual(probe("export { complete } from './anthropic.js';"), ['probe.ts: complete in the top of the file']);
  assert.deepEqual(probe("function f() { const run = anthropicGenerator({}).generate; return run({}); }"), ['probe.ts: generate in f'], 'read, not called');
  assert.deepEqual(probe('function f(g: { generate: unknown }) { const { generate } = g; return 1; }'), ['probe.ts: generate in f']);
  assert.deepEqual(probe("function f(g: object) { const { generate: ask } = g as never; const { 'complete': c } = g as never; return [ask, c]; }"), ['probe.ts: generate in f', 'probe.ts: complete in f']);
  assert.deepEqual(probe('function f({ generate }: { generate: unknown }) { return generate; }'), ['probe.ts: generate in f'], 'a parameter taken apart');
  assert.deepEqual(probe("const s = { generate: 1 }; const t = { 'complete': 2 }; function f(g: { generate: number }) { return g.name; }"), [], 'a key in an object literal is not a read');
  // Each time the code reaches for one is a place of its own.
  assert.deepEqual(probe('async function f() { await complete({}); await complete({}); }'), ['probe.ts: complete in f', 'probe.ts: complete in f']);
  assert.deepEqual(probe('function f(g: { generate(r: unknown): unknown }) { return g.generate({}); }'), ['probe.ts: generate in f'], 'a member that is called is one place, not two');
});

test('a second call in a listed function is not covered by the entry for the first', () => {
  // The claim-support judge stays on the list until Phase 3, longer than any other exception.
  const file = 'bin/lib/verify/pass2.ts';
  const entries = listed().filter((p) => p.startsWith(`${file}:`));
  assert.deepEqual(entries, [place(file, 'complete', 'runPass2')], 'the list has the claim-support judge once');
  const calls = (n: number): string[] => modelCalls(file, `async function runPass2() { ${'await complete({}); '.repeat(n)}}`);
  assert.deepEqual(unmatched(calls(1), entries), { unlisted: [], stale: [] });
  assert.deepEqual(unmatched(calls(2), entries), { unlisted: entries, stale: [] }, 'the second call is outside the list');
  assert.deepEqual(unmatched(calls(0), entries), { unlisted: [], stale: entries });
  // The list names a call once for each time it is made.
  assert.deepEqual(unmatched(calls(2), [...entries, ...entries]), { unlisted: [], stale: [] });
});

test('complete and generate are called only from runAgentAction, the provider door and the listed call sites', () => {
  const found = [...shipped('bin'), ...shipped('hooks')].flatMap((f) => modelCalls(f, readFileSync(join(REPO, f), 'utf8')));
  const { unlisted, stale } = unmatched(found, listed());
  assert.deepEqual(unlisted, [], 'a model call outside the one path: move it onto an agent action, or list it in scripts/model-call-sites.mjs with the task that moves it');
  assert.deepEqual(stale, [], 'a listed call that the code no longer makes: take its entry out of scripts/model-call-sites.mjs');
});

test('intake asks its clarifier through the one path: its verb and the modules it is built from make no model call and have no entry', () => {
  const files = ['bin/cli/intake.ts', 'bin/lib/intake-request.ts', 'bin/lib/intake-pending.ts', 'bin/lib/intake-save.ts', 'bin/lib/intake-stage.ts', 'bin/lib/actions/converse.ts'];
  assert.deepEqual(MODEL_CALL_SITES.filter((s) => files.includes(s.file)), [], 'no listed call site');
  for (const file of files) assert.deepEqual(modelCalls(file, readFileSync(join(REPO, file), 'utf8')), [], `${file} calls no model`);
});

test('beside the provider door and the one path, only the two verification judges may ask a model', () => {
  const rest = MODEL_CALL_SITES.filter((s) => s.kind !== 'door' && s.kind !== 'runner');
  assert.deepEqual(rest.map((s) => `${s.kind} ${place(s.file, s.calls.join(', '), s.in)}`), [
    'exception bin/lib/verify/pass2.ts: complete in runPass2',
    'exception bin/lib/verify/pass4.ts: complete in runPass4',
  ]);
  assert.deepEqual([...shipped('bin'), ...shipped('hooks')].filter((f) => f.endsWith('/structured-call.ts')), [], 'the wrapper with its own repair round is gone');
});

test('the list names what each call site is and what moves it', () => {
  for (const s of MODEL_CALL_SITES) {
    assert.ok(s.calls.length > 0 && s.calls.every((c) => MODEL_CALL_NAMES.includes(c)), `${s.file} names the calls it makes`);
    if (s.kind === 'exception') assert.ok(s.what && s.until, `${s.file}: an exception says what it is and what moves it`);
  }
  assert.equal(MODEL_CALL_SITES.filter((s) => s.kind === 'runner').length, 1, 'there is one path');
  assert.equal(MODEL_CALL_SITES.find((s) => s.kind === 'runner')?.in, 'runAgentAction');
});

// ---- the lint rule, as the project's own config applies it ----

/** The messages the project's ESLint config gives `code` as the file `file` of the repository. */
async function lint(file: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: join(REPO, ...file.split('/')) });
  return (result?.messages ?? []).map((m) => `${m.ruleId}: ${m.message}`);
}

const MODEL_CALL = /a model call goes through runAgentAction/i;
const refused = (messages: string[]): boolean => messages.some((m) => MODEL_CALL.test(m));

test('the lint rule refuses a new call, a member call and an import of a model call in a file the list does not name', async () => {
  const where = 'bin/lib/a-new-step.ts';
  assert.ok(!MODEL_CALL_FILES.includes(where));
  for (const code of [
    "import { complete } from './anthropic.js';\nexport const f = () => complete({} as never);\n",
    'export const f = (g: { generate(r: unknown): unknown }) => g.generate({});\n',
    "import { complete as ask } from './anthropic.js';\nexport const f = ask;\n",
    'export const f = (llm: { complete(r: unknown): unknown }) => llm.complete({});\n',
  ]) assert.ok(refused(await lint(where, code)), `not refused:\n${code}`);
  // A hook is production code too.
  assert.ok(refused(await lint('hooks/a-new-hook.ts', 'export const f = (g: { generate(r: unknown): unknown }) => g.generate({});\n')));
});

test('the lint rule refuses the other ways to reach a model call: a member by string, an export under another name, a read that is not a call, a name taken out of an object', async () => {
  const where = 'bin/lib/a-new-step.ts';
  for (const code of [
    "export const f = (g: { generate(r: unknown): unknown }) => g['generate']({});\n",
    "export const f = async () => { const m = await import('./anthropic.js'); const ask = m['complete']; return ask({} as never); };\n",
    "export { complete as ask2 } from './anthropic.js';\n",
    "import { anthropicGenerator } from './generators/anthropic.js';\nexport const f = () => { const run = anthropicGenerator({} as never).generate; return run({} as never); };\n",
    'export const f = (g: { generate(r: unknown): unknown }) => { const { generate } = g; return generate({}); };\n',
    'export const f = ({ complete }: { complete(r: unknown): unknown }) => complete({});\n',
    'export const f = (g: { generate: unknown }) => g.generate;\n',
    'export const f = (g: { generate: unknown }) => g?.generate;\n',
    'export const f = (g: Record<string, unknown>) => g[`generate`];\n',
  ]) assert.ok(refused(await lint(where, code)), `not refused:\n${code}`);
  // What is not a read of a model call is not refused: a key of an object literal, a template with a hole, another name.
  for (const code of [
    'export const f = { generate: 1, complete: 2 };\n',
    "export const f = (g: Record<string, unknown>, k: string) => g[k] ?? g['name'] ?? g[`${k}`];\n",
  ]) assert.ok(!refused(await lint(where, code)), `refused:\n${code}`);
});

const SDK_IMPORT = /only bin\/lib\/generators\/anthropic\.ts imports the Anthropic SDK/i;
const GENERATOR_IMPORT = /only bin\/lib\/anthropic\.ts imports a provider's generator/i;

test('only the Anthropic generator imports the SDK, and only the provider door imports a generator', async () => {
  const sdk = "import Anthropic from '@anthropic-ai/sdk';\nexport const client = () => new Anthropic();\n";
  const sdkSub = "import { Stream } from '@anthropic-ai/sdk/streaming';\nexport const s = Stream;\n";
  const sdkLazy = "export const load = () => import('@anthropic-ai/sdk');\n";
  const typeOnly = "import type Anthropic from '@anthropic-ai/sdk';\nexport type Client = Anthropic;\n";
  for (const where of ['bin/lib/a-new-step.ts', 'hooks/a-new-hook.ts', 'bin/cli/plan.ts', 'bin/lib/anthropic.ts', 'bin/lib/http.ts', 'bin/lib/pdf-text.ts', 'bin/lib/citations.ts']) {
    for (const code of [sdk, sdkSub, sdkLazy]) assert.ok((await lint(where, code)).some((m) => SDK_IMPORT.test(m)), `${where} imports the SDK and is not refused:\n${code}`);
    assert.ok(!(await lint(where, typeOnly)).some((m) => SDK_IMPORT.test(m)), `${where}: a type-only import is not a way to call it`);
  }
  assert.ok(!(await lint('bin/lib/generators/anthropic.ts', sdk)).some((m) => SDK_IMPORT.test(m)), 'the generator that builds the client may import the SDK');

  const generator = "import { anthropicGenerator } from './generators/anthropic.js';\nexport const g = anthropicGenerator;\n";
  const sibling = "import { openAiGenerator } from '../lib/generators/openai.js';\nexport const g = openAiGenerator;\n";
  const lazy = "export const load = () => import('./generators/openai.js');\n";
  const types = "import type { Generator } from './generators/anthropic.js';\nexport type G = Generator;\n";
  for (const where of ['bin/lib/a-new-step.ts', 'hooks/a-new-hook.ts', 'bin/cli/plan.ts', 'bin/lib/generators/anthropic.ts', 'bin/lib/generator.ts']) {
    for (const code of [generator, sibling, lazy]) assert.ok((await lint(where, code)).some((m) => GENERATOR_IMPORT.test(m)), `${where} imports a generator and is not refused:\n${code}`);
    assert.ok(!(await lint(where, types)).some((m) => GENERATOR_IMPORT.test(m)), `${where}: a type-only import is not a way to call one`);
  }
  assert.ok(!(await lint('bin/lib/anthropic.ts', generator)).some((m) => GENERATOR_IMPORT.test(m)), 'the provider door builds the generators');
  // llm-config.ts reads the default address of an OpenAI-compatible server from its generator, and nothing else.
  const constant = "import { OPENAI_DEFAULT_BASE_URL } from './generators/openai.js';\nexport const base = OPENAI_DEFAULT_BASE_URL;\n";
  assert.ok(!(await lint('bin/lib/llm-config.ts', constant)).some((m) => GENERATOR_IMPORT.test(m)));
  for (const code of [generator, "import * as g from './generators/openai.js';\nexport const x = g;\n", "import { openAiGenerator } from './generators/openai.js';\nexport const x = openAiGenerator;\n"]) {
    assert.ok((await lint('bin/lib/llm-config.ts', code)).some((m) => GENERATOR_IMPORT.test(m)), `llm-config.ts imports more than the constant:\n${code}`);
  }
});

test('the lint rule lets the listed files call a model, and still holds them to the other chokepoints', async () => {
  const call = "import { complete } from '../anthropic.js';\nexport const f = () => complete({} as never);\n";
  for (const file of MODEL_CALL_FILES) assert.ok(!refused(await lint(file, call)), `${file} is listed and is refused`);
  // The same file is held to the home-folder chokepoint: the exemption is for model calls only.
  const homedir = "import os from 'node:os';\nexport const home = os.homedir();\n";
  assert.ok((await lint('bin/lib/actions/run-agent.ts', homedir)).some((m) => /chokepoint \(D-41\)/.test(m)), 'the home folder is still read through paths.ts');
  assert.ok((await lint('bin/cli/plan.ts', homedir)).some((m) => /chokepoint \(D-41\)/.test(m)));
});

test('every shipped file is refused a model call unless it is listed, and a lazy import of a provider in all, whatever block of its own the config gives it', async () => {
  const call = 'export const f = (g: { generate(r: unknown): unknown }) => g.generate({});\n';
  const lazy = "export const sdk = () => import('@anthropic-ai/sdk');\nexport const gen = () => import('./generators/openai.js');\n";
  for (const file of [...shipped('bin'), ...shipped('hooks')]) {
    const messages = await lint(file, call + lazy);
    assert.equal(refused(messages), !MODEL_CALL_FILES.includes(file), `${file}: ${MODEL_CALL_FILES.includes(file) ? 'is listed and is refused a model call' : 'may call a model'}`);
    assert.ok(messages.some((m) => SDK_IMPORT.test(m)) && messages.some((m) => GENERATOR_IMPORT.test(m)), `${file} may import a provider lazily`);
  }
});

test('bin/lib/atomic-write.ts, whose block of the config turns other rules off, is refused a model call and both lazy imports of a provider, under the ids of the one-path bans', async () => {
  const where = 'bin/lib/atomic-write.ts';
  assert.ok(!MODEL_CALL_FILES.includes(where), 'atomic-write.ts is not a file that may call a model');
  const call = await lint(where, 'export const f = (g: { generate(r: unknown): unknown }) => g.generate({});\n');
  assert.ok(call.some((m) => m.startsWith('pensmith/no-model-call: ') && MODEL_CALL.test(m)), `atomic-write.ts may call a model:\n${call.join('\n')}`);
  const sdk = await lint(where, "export const load = () => import('@anthropic-ai/sdk');\n");
  assert.ok(sdk.some((m) => m.startsWith('pensmith/no-provider-import: ') && SDK_IMPORT.test(m)), `atomic-write.ts may import the SDK lazily:\n${sdk.join('\n')}`);
  const generator = await lint(where, "export const load = () => import('./generators/openai.js');\n");
  assert.ok(generator.some((m) => m.startsWith('pensmith/no-provider-import: ') && GENERATOR_IMPORT.test(m)), `atomic-write.ts may import a generator lazily:\n${generator.join('\n')}`);
});

test('a comment that disables no-restricted-syntax does not take the bans on a model call and on a lazy import of a provider with it', async () => {
  // Other chokepoints ride on no-restricted-syntax, and a file that must be let off one of them disables it by that name: the one-path bans have ids of their own, so that does not reach them.
  const where = 'bin/lib/a-new-step.ts';
  const call = await lint(where, '// eslint-disable-next-line no-restricted-syntax\nexport const f = (g: { generate(r: unknown): unknown }) => g.generate({});\n');
  assert.ok(refused(call), `a model call is let through by a no-restricted-syntax disable:\n${call.join('\n')}`);
  const wholeFile = await lint(where, "/* eslint-disable no-restricted-syntax */\nexport const f = (g: { generate(r: unknown): unknown }) => g.generate({});\nexport const load = () => import('@anthropic-ai/sdk');\n");
  assert.ok(refused(wholeFile) && wholeFile.some((m) => SDK_IMPORT.test(m)), `a file-wide no-restricted-syntax disable lets a model call or a provider import through:\n${wholeFile.join('\n')}`);
  // The ban is switched off under its own id, which is how a call site that is listed would be let off.
  assert.ok(!refused(await lint(where, '/* eslint-disable pensmith/no-model-call */\nexport const f = (g: { generate(r: unknown): unknown }) => g.generate({});\n')));
});

test('the files the lint rule leaves alone are the files of the list', () => {
  const onDisk = new Set([...shipped('bin'), ...shipped('hooks')]);
  for (const f of MODEL_CALL_FILES) assert.ok(onDisk.has(f), `${f.split('/').join(sep)} is in the list and is not a file`);
});

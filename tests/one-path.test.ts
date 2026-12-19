// tests/one-path.test.ts — a model's text reaches a paper by one path.
//
// Inside Claude Code the worker agent's answer is taken in by `submit`; in a
// terminal runAgentAction (bin/lib/actions/run-agent.ts) asks the provider and
// hands the answer in through the same submitAction. Both then hold it to the
// same checks. A call that sends a prompt to a provider from anywhere else
// would be a second path, with checks of its own.
//
// scripts/model-call-sites.mjs lists the places that may still call one: the
// provider door, the one path, the wrapper that goes with the last of its
// callers, and the call sites that have not moved onto the path (each names the
// task that moves it). This test reads the shipped code (bin/ and hooks/) and
// holds the list to it both ways. The lint rule in eslint.config.js refuses a
// new call as it is typed, in any file the list does not name; its own tests
// are below, against the project's own config.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import ts from 'typescript';

const REPO = fileURLToPath(new URL('..', import.meta.url));

interface Site { kind: 'door' | 'runner' | 'wrapper' | 'exception'; file: string; calls: string[]; in: string; why?: string; what?: string; until?: string }
const { MODEL_CALL_NAMES, MODEL_CALL_SITES, MODEL_CALL_FILES } = await import(new URL('../scripts/model-call-sites.mjs', import.meta.url).href) as {
  MODEL_CALL_NAMES: string[];
  MODEL_CALL_SITES: Site[];
  MODEL_CALL_FILES: string[];
};

/** A place the code asks a model: the file, what is called, and the function it is called in. */
const place = (file: string, call: string, fn: string | null): string => `${file}: ${call} in ${fn ?? 'the top of the file'}`;

/**
 * The model calls in `text`, as places: a call of `complete` or `completeChecked`,
 * a `.generate(…)` or a `.complete(…)` on anything, and the import of one of the
 * first two under another local name. Comments and strings hold none.
 */
function modelCalls(file: string, text: string): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const names = new Set(MODEL_CALL_NAMES);
  const found = new Set<string>();
  const visit = (n: ts.Node, fn: string | null): void => {
    let here = fn;
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name && ts.isIdentifier(n.name)) here = n.name.text;
    else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) here = n.name.text;
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      if (ts.isIdentifier(callee) && names.has(callee.text)) found.add(place(file, callee.text, here));
      else if (ts.isPropertyAccessExpression(callee) && names.has(callee.name.text)) found.add(place(file, callee.name.text, here));
    } else if (ts.isImportSpecifier(n) && n.propertyName !== undefined) {
      // A call of the import under its own name is seen as a call; under another name it would not be.
      const imported = n.propertyName.text;
      if (imported === 'complete' || imported === 'completeChecked') found.add(place(file, `${imported} as ${n.name.text}`, here));
    }
    ts.forEachChild(n, (c) => visit(c, here));
  };
  visit(sf, null);
  return [...found];
}

/** The `.ts` files under `dir` that ship, by path from the repository root with `/`. */
function shipped(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(REPO, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) out.push(...shipped(rel));
    else if (rel.endsWith('.ts') && !rel.endsWith('.d.ts')) out.push(rel);
  }
  return out;
}

/** The places the list allows: each of its sites, for each name it calls. */
function listed(): string[] {
  return MODEL_CALL_SITES.flatMap((s) => s.calls.map((c) => place(s.file, c, s.in)));
}

test('the detector finds a call, a member call and an import under another name, and nothing in a comment or a string', () => {
  const probe = (code: string): string[] => modelCalls('probe.ts', code);
  assert.deepEqual(probe('async function f() { return await complete({}); }'), ['probe.ts: complete in f']);
  assert.deepEqual(probe('const f = async () => completeChecked({});'), ['probe.ts: completeChecked in f']);
  assert.deepEqual(probe('class A { async m() { return generator.generate(req); } }'), ['probe.ts: generate in m']);
  assert.deepEqual(probe('function f() { return llm.complete({}); }'), ['probe.ts: complete in f']);
  assert.deepEqual(probe("import { complete as ask } from './anthropic.js';\nfunction f() { return ask({}); }"), ['probe.ts: complete as ask in the top of the file']);
  assert.deepEqual(probe("import { complete } from './anthropic.js';"), [], 'the call is what is seen, not the import');
  assert.deepEqual(probe("// complete({}) is the door\nconst s = 'completeChecked({})';\nconst d = { complete: 1 };"), []);
});

test('complete, completeChecked and generate are called only from runAgentAction, the provider door and the listed call sites', () => {
  const found = [...shipped('bin'), ...shipped('hooks')].flatMap((f) => modelCalls(f, readFileSync(join(REPO, f), 'utf8')));
  const allowed = listed();
  const unlisted = found.filter((p) => !allowed.includes(p));
  assert.deepEqual(unlisted, [], 'a model call outside the one path: move it onto an agent action, or list it in scripts/model-call-sites.mjs with the task that moves it');
  const stale = allowed.filter((p) => !found.includes(p));
  assert.deepEqual(stale, [], 'a listed call that the code no longer makes: take its entry out of scripts/model-call-sites.mjs');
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
  const eslint = new ESLint({ cwd: REPO });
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
    "import { completeChecked } from './structured-call.js';\nexport const f = () => completeChecked({} as never);\n",
    'export const f = (g: { generate(r: unknown): unknown }) => g.generate({});\n',
    "import { complete as ask } from './anthropic.js';\nexport const f = ask;\n",
    'export const f = (llm: { complete(r: unknown): unknown }) => llm.complete({});\n',
  ]) assert.ok(refused(await lint(where, code)), `not refused:\n${code}`);
  // A hook is production code too.
  assert.ok(refused(await lint('hooks/a-new-hook.ts', 'export const f = (g: { generate(r: unknown): unknown }) => g.generate({});\n')));
});

test('the lint rule lets the listed files call a model, and still holds them to the other chokepoints', async () => {
  const call = "import { complete } from '../anthropic.js';\nexport const f = () => complete({} as never);\n";
  for (const file of MODEL_CALL_FILES) assert.ok(!refused(await lint(file, call)), `${file} is listed and is refused`);
  // The same file is held to the home-folder chokepoint: the exemption is for model calls only.
  const homedir = "import os from 'node:os';\nexport const home = os.homedir();\n";
  assert.ok((await lint('bin/lib/actions/run-agent.ts', homedir)).some((m) => /chokepoint \(D-41\)/.test(m)), 'the home folder is still read through paths.ts');
  assert.ok((await lint('bin/cli/plan.ts', homedir)).some((m) => /chokepoint \(D-41\)/.test(m)));
});

test('the lint rule holds in the files that have a block of their own in the config', async () => {
  const call = 'export const f = (g: { generate(r: unknown): unknown }) => g.generate({});\n';
  for (const file of ['bin/lib/doi.ts', 'bin/lib/paths.ts', 'bin/lib/lock.ts', 'bin/lib/doctor/probes/a-probe.ts', 'bin/lib/doctor/probes/runtime-config-presence.ts']) {
    assert.ok(refused(await lint(file, call)), `${file} may call a model`);
  }
});

test('the files the lint rule leaves alone are the files of the list', () => {
  const onDisk = new Set([...shipped('bin'), ...shipped('hooks')]);
  for (const f of MODEL_CALL_FILES) assert.ok(onDisk.has(f), `${f.split('/').join(sep)} is in the list and is not a file`);
  assert.equal(relative(REPO, join(REPO, 'scripts', 'model-call-sites.mjs')).split(sep).join('/'), 'scripts/model-call-sites.mjs');
});

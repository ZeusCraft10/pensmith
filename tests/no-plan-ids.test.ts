// tests/no-plan-ids.test.ts — nothing pensmith prints or writes names a plan item.
//
// Messages carried the IDs of the planning documents they came from: "(D-16)"
// after the Semantic Scholar notice, "(ARCH-11)" on the --yolo refusal,
// "GATE-04 BLOCKED" from done, "## Source Freshness (RSCH-10)" in a report.
// They mean nothing to the person reading. The scan below reads every string
// in bin/ and hooks/ (comments are not strings, so they may keep them), and
// the CLI cases check output a user actually sees.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { runCli } from './lib/export-fixture.js';
import { INTAKE_ANSWERS_JSON } from './lib/intake-answers.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));

/** A plan or decision ID (D-16, ARCH-11, T-3-12), a plan phase, or an audit number. */
const PLAN_ID = /\b[A-Z][A-Z0-9]{0,6}-\d+[a-z]?(?:-\d+)*\b|\bPhase \d|\bPlan \d{2}-\d{2}|audit #\d/g;
/** Standard names that look like one. */
const NOT_AN_ID = new Set(['UTF-8', 'SHA-256', 'SHA-1', 'ISO-8601', 'ISBN-10', 'ISBN-13']);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return p.endsWith('.ts') && !p.endsWith('.d.ts') ? [p] : [];
  });
}

/** Every plan ID found in a string (or template text) in `file`, with its line. */
function idsInStrings(file: string): string[] {
  const src = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)
    ) {
      for (const m of node.text.matchAll(PLAN_ID)) {
        if (NOT_AN_ID.has(m[0])) continue;
        const line = src.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        found.push(`${file.slice(REPO.length)}:${line}: ${m[0]} in "${node.text.trim().slice(0, 80)}"`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  return found;
}

test('no string in bin/ or hooks/ carries a plan or decision ID', () => {
  const found = [...sourceFiles(join(REPO, 'bin')), ...sourceFiles(join(REPO, 'hooks'))].flatMap(idsInStrings);
  assert.deepEqual(found, [], `user-facing text names plan items:\n${found.join('\n')}`);
});

test('the scan sees an ID in a string and ignores one in a comment', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-plan-ids-'));
  const file = join(dir, 'sample.ts');
  writeFileSync(file, "// D-16 is fine here\nconst a = 'keyless mode (D-16)';\nconst b = `GATE-04 ${a} BLOCKED`;\nconst c = 'UTF-8';\n");
  const found = idsInStrings(file);
  assert.equal(found.length, 2, found.join('\n'));
  assert.match(found[0] ?? '', /D-16/);
  assert.match(found[1] ?? '', /GATE-04/);
});

test('research prints no plan ID', () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-plan-ids-paper-'));
  writeFileSync(join(root, 'assignment.txt'), 'Write a 2000-word essay on attention mechanisms.\n');
  assert.equal(runCli(['new', '--answers', INTAKE_ANSWERS_JSON], root).status, 0);
  const r = runCli(['research'], root);
  const ids = [...`${r.stdout}${r.stderr}`.matchAll(PLAN_ID)].map((m) => m[0]).filter((id) => !NOT_AN_ID.has(id));
  assert.deepEqual(ids, [], r.stdout + r.stderr);
});

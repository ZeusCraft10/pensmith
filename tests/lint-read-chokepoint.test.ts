// tests/lint-read-chokepoint.test.ts — production code reads files only
// through bin/lib/atomic-write.ts.
//
// The guarded readers refuse a path under .paper/ whose real path leaves the
// paper folder (a shared paper can link DRAFT.md to ~/.netrc). They protect
// only the reads that go through them, so eslint.config.js bans every other
// way production code can reach a node:fs reader. A typo in one of those
// selectors would switch the ban off without a sound; this test runs the
// project's own config over each form, as a file under bin/, and checks it
// is flagged, and that atomic-write.ts itself and the tests are left alone.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ESLint } from 'eslint';

// Each line is one way to read a file without the guard; every one must be flagged.
const FORMS = [
  "import { readFileSync } from 'node:fs';",
  "import { readdirSync } from 'fs';",
  "import { readFile } from 'node:fs/promises';",
  "import { readdir as list } from 'fs/promises';",
  "import { createReadStream } from 'node:fs';",
  "import { opendir } from 'node:fs/promises';",
  "fs.readFileSync('/x');",
  "fs.readdirSync('/x');",
  "fs.promises.readFile('/x');",
  "fsp.readdir('/x');",
  "fs.createReadStream('/x');",
  "fs.opendirSync('/x');",
  'const { readFileSync: read } = fs;',
];

async function projectEslint(): Promise<ESLint> {
  const config = (await import(new URL('../eslint.config.js', import.meta.url).href) as { default: Record<string, unknown>[] }).default;
  return new ESLint({ overrideConfigFile: true, overrideConfig: config as never });
}

/** The read-chokepoint messages for `code` linted as if it were the file `filePath`. */
async function readFindings(eslint: ESLint, code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? [])
    .filter((m) => /Read files only through bin\/lib\/atomic-write\.ts/.test(m.message))
    .map((m) => `${m.line}: ${m.ruleId}`);
}

test('the project config flags every unguarded node:fs read in production code', async () => {
  const eslint = await projectEslint();
  for (const file of ['bin/lib/read-probe.ts', 'bin/cli/read-probe.ts', 'hooks/read-probe.ts']) {
    for (const form of FORMS) {
      const found = await readFindings(eslint, `${form}\n`, file);
      assert.equal(found.length, 1, `${file}: \`${form}\` must be flagged once; got ${JSON.stringify(found)}`);
    }
  }
});

test('paths.ts may not import a reader either', async () => {
  const eslint = await projectEslint();
  for (const form of FORMS.filter((f) => f.startsWith('import') || f.startsWith('const'))) {
    const found = await readFindings(eslint, `${form}\n`, 'bin/lib/paths.ts');
    assert.equal(found.length, 1, `bin/lib/paths.ts: \`${form}\` must be flagged; got ${JSON.stringify(found)}`);
  }
});

test('atomic-write.ts, which holds the guarded readers, and the tests read node:fs directly', async () => {
  const eslint = await projectEslint();
  const code = `${FORMS.join('\n')}\n`;
  assert.deepEqual(await readFindings(eslint, code, 'bin/lib/atomic-write.ts'), []);
  assert.deepEqual(await readFindings(eslint, code, 'tests/read-probe.test.ts'), []);
});

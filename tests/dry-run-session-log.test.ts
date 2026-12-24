// tests/dry-run-session-log.test.ts — the dry run of status, list and doctor names the session log
// without needing the folder the global one lives in.
//
// With no `.paper/` folder the three write the global session log, which lives in the user's data
// folder. A dry run is a safe preview, so it says so from the fact that there is no paper, and does
// not resolve that folder: where it cannot be resolved (Windows with LOCALAPPDATA unset, a host with
// no home folder) the real `list` still runs, and its dry run must not fail where it does not.
// tests/dry-run-account.test.ts holds the account to what the real verbs write; this holds that the
// account is made with no data folder.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describeStep } from '../bin/lib/dry-run.js';
import { pensmithDataDir } from '../bin/lib/paths.js';
import { sessionLogTarget } from '../bin/lib/session-log.js';

/** `fn` run as on Windows with LOCALAPPDATA unset, where pensmith's data folder cannot be resolved. */
function withNoDataFolder<T>(fn: () => T): T {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const localAppData = process.env['LOCALAPPDATA'];
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  delete process.env['LOCALAPPDATA'];
  try {
    return fn();
  } finally {
    Object.defineProperty(process, 'platform', platform);
    if (localAppData !== undefined) process.env['LOCALAPPDATA'] = localAppData;
  }
}

const emptyFolder = (): string => mkdtempSync(join(tmpdir(), 'pensmith-dry-log-'));
const paperFolder = (): string => {
  const root = emptyFolder();
  mkdirSync(join(root, '.paper'));
  return root;
};

const GLOBAL_LOG = 'the global session log';
const LIST_OF_PAPERS = 'the global list of papers (made when there is none)';
const WRITES_WITH_NO_PAPER = { status: [], list: [GLOBAL_LOG, LIST_OF_PAPERS], doctor: [GLOBAL_LOG] } as const;

test('the stand-in has no data folder to resolve, and the session log of a folder with no paper is the global one all the same', () => {
  const root = emptyFolder();
  assert.throws(() => withNoDataFolder(() => pensmithDataDir()), /LOCALAPPDATA is unset/, 'the control: the data folder does not resolve here');
  assert.deepEqual(sessionLogTarget(root), { global: true });
  assert.deepEqual(withNoDataFolder(() => sessionLogTarget(root)), { global: true });
});

for (const verb of ['status', 'list', 'doctor'] as const) {
  for (const tier of [1, 2] as const) {
    test(`\`${verb} --dry-run\` in a folder with no paper says what it writes even where the data folder cannot be resolved (tier ${tier})`, () => {
      const root = emptyFolder();
      const normal = describeStep({ verb, args: {} }, root, tier);
      assert.deepEqual(normal.writes, WRITES_WITH_NO_PAPER[verb], 'the account where the data folder resolves');
      const step = withNoDataFolder(() => describeStep({ verb, args: {} }, root, tier));
      assert.deepEqual(step, normal, 'the same account with no data folder to resolve');
    });

    test(`\`${verb} --dry-run\` in a paper names the paper's own session log, with or without a data folder (tier ${tier})`, () => {
      const root = paperFolder();
      const normal = describeStep({ verb, args: {} }, root, tier);
      assert.equal(normal.writes[0], '.paper/SESSION.log');
      assert.deepEqual(withNoDataFolder(() => describeStep({ verb, args: {} }, root, tier)), normal);
    });
  }
}

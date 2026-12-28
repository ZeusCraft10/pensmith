// tests/lib/hooks-session.ts — a Claude Code session whose hooks record the user's answers.
//
// Not a test file (the runner collects only *.test.ts).

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pensmithDataDir } from '../../bin/lib/paths.js';

/** The environment of such a session, its id, and the file that holds its record. */
export interface HooksSession {
  env: Record<string, string>;
  session: string;
  record: string;
}

/**
 * A Claude Code session whose hooks keep their record and record the answers
 * given in the dialog (no shipped hook does the second yet): a question about the
 * export or the outline is then handed to the user's own dialog, as `pensmith
 * done` prints it and as the action stream hands it out. The record is where
 * the engine looks for it, worked out as it does for `env`.
 */
export function sessionWithHooks(): HooksSession {
  const data = mkdtempSync(join(tmpdir(), 'pensmith-data-'));
  const session = 'a1b2c3d4-0000-4000-8000-123456789abc';
  const home = { HOME: data, XDG_DATA_HOME: data, LOCALAPPDATA: data };
  const env = { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: session, USERPROFILE: data, ...home };
  const sessions = join(pensmithDataDir(process.platform, home), 'sessions');
  mkdirSync(sessions, { recursive: true });
  const record = join(sessions, `${session}.json`);
  writeFileSync(record, `${JSON.stringify({ $schemaVersion: 1, session_id: session, hooks: true, dialog_capture: true, yolo: false })}\n`);
  return { env, session, record };
}

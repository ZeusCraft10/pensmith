// tests/lib/hooks-session.ts — a Claude Code session whose hooks record the user's answers.
//
// Not a test file (the runner collects only *.test.ts).

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pensmithDataDir } from '../../bin/lib/paths.js';

/** The environment of such a session, its id, the folder of the records and the file that holds its own. */
export interface HooksSession {
  env: Record<string, string>;
  session: string;
  sessions: string;
  record: string;
  /** Write the session's record as a hook of it would have left it, with `over` on it. */
  keep: (over?: Record<string, unknown>) => void;
}

/**
 * A Claude Code session with a data folder of its own. Unless told otherwise,
 * its hooks keep their record and record the answers given in the dialog (the
 * plugin's capture hook does both): a question about the export or the outline
 * is then handed to the user's own dialog, as `pensmith done` prints it and as
 * the action stream hands it out. The record is where the engine looks for it,
 * worked out as it does for `env`. `record` is what is on it at the start;
 * null writes none.
 */
export function sessionWithHooks({
  id: session = 'a1b2c3d4-0000-4000-8000-123456789abc',
  record: kept = { dialog_capture: true },
}: { id?: string; record?: Record<string, unknown> | null } = {}): HooksSession {
  const data = mkdtempSync(join(tmpdir(), 'pensmith-data-'));
  const home = { HOME: data, XDG_DATA_HOME: data, LOCALAPPDATA: data };
  const env = { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: session, USERPROFILE: data, ...home };
  const sessions = join(pensmithDataDir(process.platform, home), 'sessions');
  const record = join(sessions, `${session}.json`);
  const keep = (over: Record<string, unknown> = {}): void => {
    mkdirSync(sessions, { recursive: true });
    writeFileSync(record, `${JSON.stringify({ $schemaVersion: 1, session_id: session, hooks: true, dialog_capture: false, yolo: false, ...over })}\n`);
  };
  if (kept !== null) keep(kept);
  return { env, session, sessions, record, keep };
}

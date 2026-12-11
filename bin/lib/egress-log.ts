// bin/lib/egress-log.ts — one line for every request pensmith makes, in the paper's EGRESS.log.
//
// "This run called no model" was something only the code could say. Every
// request leaves through bin/lib/http.ts, and http.ts calls recordEgress() for
// each one: before it sends it, when it answers it from a test recording, and
// when it refuses it. Each call is one JSON line:
//
//   {"time":"2026-12-11T09:30:00.000Z","host":"api.crossref.org","method":"GET",
//    "mode":"live","outcome":"sent","purpose":"registry","verb":"verify"}
//
// Nothing of a request's content is written: no path, no query, no header and
// no body. A DOI, a search phrase, the contact address and an API key all
// travel in those.
//
// Where: `.paper/EGRESS.log` of the paper the command runs in, when that
// `.paper/` folder is there (a request never makes one). PENSMITH_EGRESS_LOG
// names one more file, for a run with no paper or one that collects several
// papers' lines. It adds a file and never takes a line from the paper's own
// log, so nothing set on a command line empties the log a paper is checked by.
//
// A line is written before its request leaves, and a request whose line cannot
// be written is not sent (EgressLogError): the log is worth reading only if
// "no line" means "no request". A refused request is refused either way, so a
// line that cannot be written for one is dropped and the caller sees the
// refusal itself. That covers a dry run, which is offline and may change no
// file: its requests are refused, and no line is written for them.
//
// A line is one attempt on the wire: each retry and each redirect hop is its
// own, and an answer served from the cache is none. `sent` says pensmith
// handed the request to the network, not that a server answered it.

import { statSync } from 'node:fs';
import path from 'node:path';
import { atomicAppendFile } from './atomic-write.js';
import { networkMode, type NetworkMode } from './network-mode.js';
import { paperEgressLog } from './paths.js';

/**
 * What a request is for.
 *   model     a generation by a model provider
 *   registry  a scholarly registry or index: a record, a search of one, a DOI
 *   search    the web search for the paper's own phrases
 *   detector  the AI-detector score
 *   document  a PDF or page that a record or the user names, on whatever host has it
 */
export type EgressPurpose = 'model' | 'registry' | 'search' | 'detector' | 'document';

/** What became of a request: handed to the network, answered from a test recording, or not made. */
export type EgressOutcome = 'sent' | 'replayed' | 'refused';

/** One line of the log, its fields in the order they are written. */
export interface EgressLine {
  /** When, ISO 8601 in UTC. */
  time: string;
  /** The host asked, with its port when that is not the scheme's own. */
  host: string;
  method: string;
  mode: NetworkMode;
  outcome: EgressOutcome;
  purpose: EgressPurpose;
  /** The command that asked; null when none is running (a call from a library or a test). */
  verb: string | null;
}

/** A request's line could not be written, so the request was not sent. */
export class EgressLogError extends Error {
  readonly code = 'PENSMITH_EGRESS_LOG';
  constructor(readonly host: string, readonly file: string, cause: unknown) {
    super(
      `the request to ${host} was not sent: its line could not be written to ${file} (${reasonOf(cause)}). ` +
        'pensmith sends no request it cannot log. Make that file writable, or move what is in its place.',
      { cause },
    );
    this.name = 'EgressLogError';
  }
}

/** Why a write failed, in a few words: the system's error code when it has one. */
function reasonOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^E[A-Z0-9]+$/.test(code)) return code;
  return err instanceof Error ? err.message : String(err);
}

let currentVerb: string | null = null;

/**
 * Name the command whose requests follow. Returns the name it replaces, for a
 * caller that runs one command inside another to put back.
 */
export function setEgressVerb(verb: string | null): string | null {
  const previous = currentVerb;
  currentVerb = verb;
  return previous;
}

/** The host a URL names, and nothing else of it. */
function hostOf(url: string): string {
  try {
    return new URL(url).host || '(no host)';
  } catch {
    return '(invalid URL)';
  }
}

function isFolder(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** The files a line goes to now: the paper's own log, and the one the environment names. */
function logFiles(): string[] {
  const files: string[] = [];
  const paper = paperEgressLog();
  if (isFolder(path.dirname(paper))) files.push(paper);
  const named = process.env['PENSMITH_EGRESS_LOG'];
  if (named) {
    const file = path.resolve(named);
    if (!files.includes(file)) files.push(file);
  }
  return files;
}

let warned = false;

/** Say once, on stderr, why requests are being held back: most callers report only "no answer". */
function warnOnce(err: EgressLogError): void {
  if (warned) return;
  warned = true;
  process.stderr.write(`pensmith: WARN — ${err.message}\n`);
}

/**
 * Write the line for one request. Call it before the request leaves. Throws
 * EgressLogError when `outcome` is `sent` or `replayed` and a line cannot be
 * written: the caller must then not make the request. Never throws for
 * `refused`.
 */
export async function recordEgress(
  request: { url: string; method: string; purpose: EgressPurpose },
  outcome: EgressOutcome,
): Promise<void> {
  const files = logFiles();
  if (files.length === 0) return;
  const host = hostOf(request.url);
  const entry: EgressLine = {
    time: new Date().toISOString(),
    host,
    method: request.method.toUpperCase(),
    mode: networkMode(),
    outcome,
    purpose: request.purpose,
    verb: currentVerb,
  };
  const line = `${JSON.stringify(entry)}\n`;
  for (const file of files) {
    try {
      // No fsync: a line has to outlive the process, which an append does,
      // and a flush to disk for each request would slow every lookup.
      await atomicAppendFile(file, line, { fsync: false });
    } catch (cause) {
      if (outcome === 'refused') continue;
      const err = new EgressLogError(host, file, cause);
      warnOnce(err);
      throw err;
    }
  }
}

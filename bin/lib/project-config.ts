// bin/lib/project-config.ts — read a table of the paper's config.toml.
//
// Most readers of a paper's settings (goal, class, title, PII opt-in) read
// .paper/config.toml (PRD §10) the same best-effort way: a missing or
// malformed file means "nothing configured", never an error. Two settings are
// the exception, because falling back to a default would change what the paper
// does without a word: the cost cap is a safety limit, so a file that does not
// parse must stop every model call rather than quietly lift the cap to the
// default; and the citation style decides how the export prints every
// citation, so a file that does not parse must stop the export rather than
// print it in APA (readPaperConfigStrict, readPaperConfigDocumentStrict).
// A config.toml that is a link out of .paper/ is refused by every reader
// (PaperLinkError), never read as "nothing configured": that would quietly
// turn off a setting such as PII redaction. A config.toml in the project root
// is the user's own file and is never read here (an older pensmith's is moved
// by migrations/layout.ts, which can also say what that move will bring, for a
// caller that names the next step without moving it).

import { existsSync } from 'node:fs';
import { PaperLinkError, readFileGuardedSync } from './atomic-write.js';
import { parse as parseToml } from 'smol-toml';
import { paperConfigFile } from './paths.js';

/** A config.toml that exists but could not be read or parsed. */
export class ConfigFileError extends Error {
  /** What is wrong with the file, without its path. */
  readonly detail: string;
  constructor(file: string, detail: string, options?: { cause?: unknown }) {
    super(`${file}: ${detail}`, options);
    this.name = 'ConfigFileError';
    this.detail = detail;
  }
}

/**
 * The paper's citation style cannot be known, because the `[project]` table of
 * .paper/config.toml cannot be read. The export is refused (exit 2) rather
 * than made in a style the user did not choose. It is worded as the cost
 * cap's refusal is (CostCapConfigError).
 */
export class ProjectConfigError extends Error {
  readonly exitCode = 2;
  constructor(err: ConfigFileError) {
    super(
      `.paper/config.toml ${err.detail}, so the paper's citation style is unknown. ` +
      'Fix the file (the style is citation_style under [project]) and run the step again.',
      { cause: err },
    );
    this.name = 'ProjectConfigError';
  }
}

/** The `[table]` table of a parsed document, or {} when it has none. */
function tableOf(doc: Record<string, unknown>, table: string): Record<string, unknown> {
  const value = doc[table];
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Where and why smol-toml refused the text: its first line, with the line and column it gives. */
export function parseDetail(err: unknown): string {
  const e = err as { message?: unknown; line?: unknown; column?: unknown };
  const first = String(e.message ?? err).split('\n')[0]!.replace(/^Invalid TOML document:\s*/i, '');
  const at = typeof e.line === 'number' && typeof e.column === 'number' ? `line ${e.line}, column ${e.column}: ` : '';
  return `${at}${first}`;
}

/**
 * The whole document of the config.toml at `file`. Empty when the file is
 * missing.
 *
 * @throws ConfigFileError — the file exists but cannot be read or is not TOML
 * @throws PaperLinkError — the file is a link out of .paper/
 */
export function readConfigDocumentStrict(file: string): Record<string, unknown> {
  if (!existsSync(file)) return {};
  let text: string;
  try {
    text = readFileGuardedSync(file, 'utf8');
  } catch (e) {
    if (e instanceof PaperLinkError) throw e;
    throw new ConfigFileError(file, `could not be read (${(e as Error).message})`, { cause: e });
  }
  try {
    return parseToml(text) as Record<string, unknown>;
  } catch (e) {
    throw new ConfigFileError(file, `is not valid TOML (${parseDetail(e)})`, { cause: e });
  }
}

/**
 * The `[table]` table of the config.toml at `file`. Empty when the file is
 * missing or has no such table.
 *
 * @throws ConfigFileError — the file exists but cannot be read or is not TOML
 * @throws PaperLinkError — the file is a link out of .paper/
 */
export function readConfigTableStrict(file: string, table: string): Record<string, unknown> {
  return tableOf(readConfigDocumentStrict(file), table);
}

/**
 * The `[table]` table of the config.toml at `file`. Empty when the file is
 * missing, unreadable or malformed, or has no such table. Never throws, except
 * to refuse a link out of .paper/ (PaperLinkError).
 */
export function readConfigTable(file: string, table: string): Record<string, unknown> {
  try {
    return readConfigTableStrict(file, table);
  } catch (e) {
    if (e instanceof PaperLinkError) throw e;
    return {};
  }
}

/** The `[table]` table of the paper at `root`'s .paper/config.toml (see readConfigTable). */
export function readPaperConfig(root: string, table: string): Record<string, unknown> {
  return readConfigTable(paperConfigFile(root), table);
}

/** The `[table]` table of the paper at `root`'s .paper/config.toml (see readConfigTableStrict). */
export function readPaperConfigStrict(root: string, table: string): Record<string, unknown> {
  return readConfigTableStrict(paperConfigFile(root), table);
}

/** The whole of the paper at `root`'s .paper/config.toml (see readConfigDocumentStrict). */
export function readPaperConfigDocumentStrict(root: string): Record<string, unknown> {
  return readConfigDocumentStrict(paperConfigFile(root));
}

/** The `[project]` table of the paper at `root`. */
export function readProjectConfig(root: string): Record<string, unknown> {
  return readPaperConfig(root, 'project');
}

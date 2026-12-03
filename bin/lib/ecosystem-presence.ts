// bin/lib/ecosystem-presence.ts
//
// Shared ecosystem-presence detection for the doctor probes, the capability
// facts and the Zotero source adapter. Every function is a read-only query
// (path checks, JSON reads, `pandoc --version`): no writes, no locks.
//
// It lives apart from capabilities.ts so the doctor probes can use it without
// an import cycle (probes/ -> probes.ts -> capabilities.ts -> probes/).
//
// Claude Code keeps MCP servers and skills in these places, and these are the
// places we look:
//   - user config: $CLAUDE_CONFIG_DIR/.claude.json, else ~/.claude.json
//     (top-level `mcpServers` = user scope; `projects[<dir>].mcpServers` =
//     local scope); user skills under $CLAUDE_CONFIG_DIR/skills, else
//     ~/.claude/skills;
//   - the project: <cwd>/.mcp.json and <cwd>/.claude/skills;
//   - installed plugins: each installPath in
//     <config dir>/plugins/installed_plugins.json (its .mcp.json, its
//     plugin.json `mcpServers`, its skills/).

import { execFileSync } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { readdirGuardedSync, readFileGuardedSync } from './atomic-write.js';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { claudeConfigDir, claudeJsonPath, isInsideSyncFolder, paperDir } from './paths.js';

/**
 * The program `bin` in the first absolute PATH folder that holds it, or null.
 * A bare name is never handed to the system to look up: on Windows that looks
 * in the current folder (the paper's, which may have come from someone else)
 * before PATH, and an empty or relative PATH entry does the same anywhere.
 */
function onPath(bin: string): string | null {
  // Windows runs only .com and .exe files without a shell, as a bare-name lookup did.
  const names = process.platform === 'win32' ? [`${bin}.com`, `${bin}.exe`] : [bin];
  for (const entry of (process.env['PATH'] ?? '').split(delimiter)) {
    const dir = entry.replace(/^"(.*)"$/, '$1');
    if (!isAbsolute(dir)) continue;
    for (const name of names) {
      const file = join(dir, name);
      try {
        accessSync(file, constants.X_OK);
        if (statSync(file).isFile()) return file;
      } catch {
        // not here
      }
    }
  }
  return null;
}

/** Whether `bin` is in a PATH folder and answers `--version`. */
function answersVersion(bin: string): boolean {
  const file = onPath(bin);
  if (file === null) return false;
  try {
    // execFileSync — NEVER exec (shell-interpolation risk).
    execFileSync(file, ['--version'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: 5000,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Probe whether `pandoc` is on PATH and answers `--version`.
 * D-15 mapping: PASS -> present=true, WARN -> present=false.
 */
export function isPandocPresent(): boolean {
  return answersVersion('pandoc');
}

/**
 * Probe whether `pdflatex`, the TeX engine Pandoc makes a PDF with, is on
 * PATH and answers `--version`.
 */
export function isPdfEnginePresent(): boolean {
  return answersVersion('pdflatex');
}

function readJson(p: string): unknown {
  try {
    return JSON.parse(readFileGuardedSync(p, 'utf8')) as unknown;
  } catch {
    return undefined; // absent or malformed: treat as "nothing configured here"
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Server names under an `mcpServers` object, or [] when it is not one. */
function serverNames(container: unknown): string[] {
  if (!isRecord(container)) return [];
  const servers = container['mcpServers'];
  return isRecord(servers) ? Object.keys(servers) : [];
}

/** installPath of every installed plugin (all scopes). */
function installedPluginDirs(): string[] {
  const registry = readJson(join(claudeConfigDir(), 'plugins', 'installed_plugins.json'));
  if (!isRecord(registry) || !isRecord(registry['plugins'])) return [];
  const dirs: string[] = [];
  for (const installs of Object.values(registry['plugins'])) {
    if (!Array.isArray(installs)) continue;
    for (const inst of installs) {
      if (isRecord(inst) && typeof inst['installPath'] === 'string' && isAbsolute(inst['installPath'])) {
        dirs.push(inst['installPath']);
      }
    }
  }
  return dirs;
}

/** The project's and the installed plugins' MCP configs for a session in `cwd` (the user config aside). */
function otherMcpConfigs(cwd: string): string[] {
  const plugins = installedPluginDirs().flatMap((dir) => [join(dir, '.mcp.json'), join(dir, '.claude-plugin', 'plugin.json')]);
  return [join(cwd, '.mcp.json'), ...plugins];
}

/** Every MCP config Claude Code would read for a session in `cwd`. */
export function zoteroMcpConfigLocations(cwd: string = process.cwd()): string[] {
  return [claudeJsonPath(), ...otherMcpConfigs(cwd)];
}

const isZotero = (name: string): boolean => /zotero/i.test(name);

/** Whether the user config at `file` has a Zotero server at user scope, or at local scope for `cwd`. */
function userConfigHasZotero(file: string, cwd: string): boolean {
  const userConfig = readJson(file);
  if (serverNames(userConfig).some(isZotero)) return true;
  if (!isRecord(userConfig) || !isRecord(userConfig['projects'])) return false;
  const here = resolve(cwd);
  return Object.entries(userConfig['projects']).some(([dir, entry]) => resolve(dir) === here && serverNames(entry).some(isZotero));
}

/**
 * The MCP configs a session in `cwd` reads (`checked`, for the doctor's
 * detail) and whether any of them configures a Zotero server, in one pass.
 * Best-effort: absence is a WARN, never a FAIL.
 */
export function zoteroMcpScan(cwd: string = process.cwd()): { checked: string[]; present: boolean } {
  const userFile = claudeJsonPath();
  const others = otherMcpConfigs(cwd);
  const present = userConfigHasZotero(userFile, cwd) || others.some((p) => serverNames(readJson(p)).some(isZotero));
  return { checked: [userFile, ...others], present };
}

/** Whether a Zotero MCP server is configured for a session in `cwd`, in any scope Claude Code reads. */
export function isZoteroMcpPresent(cwd: string = process.cwd()): boolean {
  return zoteroMcpScan(cwd).present;
}

/** Every directory a `humanizer` skill could be loaded from for a session in `cwd`. */
export function humanizerSkillLocations(cwd: string = process.cwd()): string[] {
  return [
    join(claudeConfigDir(), 'skills', 'humanizer'),
    join(cwd, '.claude', 'skills', 'humanizer'),
    ...installedPluginDirs().map((dir) => join(dir, 'skills', 'humanizer')),
  ];
}

/** The humanizer skill locations for `cwd`, and whether any is a non-empty directory, in one pass. */
export function humanizerSkillScan(cwd: string = process.cwd()): { locations: string[]; present: boolean } {
  const locations = humanizerSkillLocations(cwd);
  const present = locations.some((dir) => {
    try {
      // Throws for a missing directory or a file, so only a non-empty directory counts.
      return readdirGuardedSync(dir).length > 0;
    } catch {
      return false;
    }
  });
  return { locations, present };
}

/** Whether a non-empty `humanizer` skill directory exists in any of those places. */
export function isHumanizerSkillPresent(cwd: string = process.cwd()): boolean {
  return humanizerSkillScan(cwd).present;
}

/**
 * Detect whether the current paper directory is inside a known cloud-sync
 * folder. Returns `{ detected, match, dir }` where `detected` is the boolean
 * for capabilities.ts (`onedrive_detected`) and `match` is the absolute
 * paper-dir path that matched (or null) for capabilities.ts
 * (`sync_folder_match`, per WR-02 — string|null, not boolean).
 *
 * The paper is the one the current folder belongs to (projectRoot), the
 * same one every verb writes to. No environment variable points it
 * elsewhere: one did, and it turned the warning into a PASS while the paper
 * stayed in the synced folder.
 */
export function detectSyncFolder(): { detected: boolean; match: string | null; dir: string } {
  const dir = paperDir();
  const detected = isInsideSyncFolder(dir);
  return { detected, match: detected ? dir : null, dir };
}

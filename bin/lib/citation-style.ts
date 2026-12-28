// bin/lib/citation-style.ts — which citation style a paper uses.
//
// The user's choice wins. In order:
//   1. .paper/config.toml `[project] citation_style` (written by intake from
//      the user's answer, or edited by hand as PRD §8 allows);
//   2. the answer stored in .paper/INTAKE.json, or a "Citation style: …" line
//      in an INTAKE.md an older intake wrote;
//   3. the discipline's preset in templates/presets/disciplines.json.
// A choice pensmith has no CSL file for is reported and the preset is used.
// A config.toml that cannot be read is not "no choice": the export would print
// every citation in a style the user did not choose, so resolveCitationStyle
// refuses it (ProjectConfigError) instead of going on to the next source.

import { normalizeStyleName, resolveStyleName, SUPPORTED_STYLES } from './citations.js';
import { readIntake } from './intake-record.js';
import { ConfigFileError, ProjectConfigError, readPaperConfigStrict, readProjectConfig } from './project-config.js';

export interface ResolvedStyle {
  /** A style key with a bundled CSL file. */
  style: string;
  /** Where it came from. */
  source: 'config.toml' | 'INTAKE.json' | 'INTAKE.md' | 'discipline preset';
  /** Set when the user's choice could not be used. */
  warning?: string;
}

/** The style a `[project]` table names, or null. */
function styleOf(project: Record<string, unknown>): string | null {
  const v = project['citation_style'];
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/**
 * `[project] citation_style` from .paper/config.toml, if any. A file that
 * cannot be read gives no choice here, and a link out of .paper/ is refused.
 * This is for a caller that only asks whether the user set one (the intake
 * does not write over it); the export reads it by resolveCitationStyle, which
 * refuses a file that cannot be read.
 */
export function configuredStyle(paperRoot: string): string | null {
  return styleOf(readProjectConfig(paperRoot));
}

/** The style config.toml names, read strictly: a file that cannot be read is refused, not read as no choice. */
function strictConfiguredStyle(paperRoot: string): string | null {
  try {
    return styleOf(readPaperConfigStrict(paperRoot, 'project'));
  } catch (e) {
    if (e instanceof ConfigFileError) throw new ProjectConfigError(e, { what: 'citation style', fix: 'the style is citation_style under [project]' });
    throw e;
  }
}

/**
 * The citation style for the paper at `paperRoot`.
 *
 * @throws ProjectConfigError — .paper/config.toml exists but cannot be read or parsed
 * @throws PaperLinkError — it is a link out of .paper/
 */
export function resolveCitationStyle(paperRoot: string): ResolvedStyle {
  return pickStyle(paperRoot, strictConfiguredStyle);
}

/** The first usable choice in the order above, with config.toml read by `configured`. */
function pickStyle(paperRoot: string, configured: (paperRoot: string) => string | null): ResolvedStyle {
  // The intake's answer: INTAKE.json's, or (for a paper an older intake
  // wrote) INTAKE.md's "Citation style:" line (intake-record.ts readIntake).
  const stored = readIntake(paperRoot);
  const warnings: string[] = [];
  const choices: Array<[string | null, ResolvedStyle['source']]> = [
    [configured(paperRoot), 'config.toml'],
    [stored?.citation_style ?? null, stored?.intake ? 'INTAKE.json' : 'INTAKE.md'],
  ];
  for (const [choice, source] of choices) {
    if (!choice) continue;
    const style = normalizeStyleName(choice);
    if (style) return { style, source, ...(warnings.length > 0 ? { warning: warnings.join(' ') } : {}) };
    warnings.push(
      `citation style '${choice}' is not supported (from ${source}); supported styles: ${SUPPORTED_STYLES.join(', ')}.`,
    );
  }
  // Only when no usable choice was made is the discipline preset looked up.
  const preset = resolveStyleName(stored?.discipline ?? 'other');
  return {
    style: preset,
    source: 'discipline preset',
    ...(warnings.length > 0 ? { warning: `${warnings.join(' ')} Using '${preset}', the discipline default.` } : {}),
  };
}

/**
 * The paper's style for the checks that read it as they read a draft (an
 * author-page citation blocks under `mla`), which refuse nothing over it: a
 * config.toml that cannot be read gives the intake's style or the
 * discipline's, and undefined when none can be read. The export reads the
 * style by resolveCitationStyle, which refuses such a file.
 */
export function styleForChecks(paperRoot: string): string | undefined {
  const configured = (): string | null => {
    try {
      return configuredStyle(paperRoot);
    } catch {
      return null; // a link out of .paper/: the export refuses it, the checks go on
    }
  };
  try {
    return pickStyle(paperRoot, configured).style;
  } catch {
    return undefined;
  }
}

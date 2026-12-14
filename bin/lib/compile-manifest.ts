// bin/lib/compile-manifest.ts — what the last compile was built from.
//
// compile writes .paper/COMPILE-MANIFEST.json beside the manuscript it
// writes: the SHA-256 of .paper/DRAFT.md, of each section's DRAFT.md and
// VERIFICATION.json, and of each CITATIONS.bib entry the manuscript cites.
// done checks every one of them against the files before it exports, so a
// manuscript edited after compile, a section redone without a recompile, or a
// bibliography entry pointed at another work is refused, not exported.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { PaperLinkError, readFileGuardedSync, readFileOrNullSync } from './atomic-write.js';
import { z } from 'zod';
import { writeJsonRecord } from './json-record.js';
import { readOutline } from './outline-read.js';
import { compileManifestPath, paperDir, sectionDraft, sectionVerificationRecord, SLUG_RE } from './paths.js';
import { bibEntryHashes, fileSha256, HEX64, sha256 } from './verify/verification-record.js';
import type { Bib } from './verify/pass1.js';

// done joins n and slug into the section's paths, so they must name a folder
// under .paper/sections (the rule paths.ts's validateSlug applies).
const ManifestSectionSchema = z.object({
  n: z.number().int().min(1).max(99),
  slug: z.string().regex(SLUG_RE),
  draft_sha256: HEX64,
  verification_sha256: HEX64,
  /** compile re-checked the section because it changed after verify. */
  re_verified: z.boolean(),
}).strict();

export const CompileManifestSchema = z.object({
  $schemaVersion: z.literal(1),
  compiled_at: z.string().min(1),
  /** .paper/DRAFT.md, as compile wrote it. */
  draft_sha256: HEX64,
  sections: z.array(ManifestSectionSchema),
  /** Each key the manuscript cites → the hash of its CITATIONS.bib entry (bibEntryHashes). */
  bib_entries: z.record(z.string(), HEX64),
  /**
   * The whole CITATIONS.bib compile read (bibFileSha256), null when there was
   * none. The router compares it without parsing the file, to send the user
   * back to compile after any change to the bibliography.
   */
  bib_sha256: HEX64.nullable().optional(),
}).strict();

export type CompileManifest = z.infer<typeof CompileManifestSchema>;
export type ManifestSection = z.infer<typeof ManifestSectionSchema>;

/** The manifest's `bib_entries`: the entry hash of each of `keys` that CITATIONS.bib holds. */
export function manifestBibEntries(keys: Iterable<string>, bib: Bib): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, hash] of Object.entries(bibEntryHashes(keys, bib))) {
    if (hash !== null) out[key] = hash;
  }
  return out;
}

/** The hash the manifest records for CITATIONS.bib's text (readBibText), or null when there is none. */
export function bibFileSha256(bibText: string | null): string | null {
  return bibText === null ? null : sha256(bibText);
}

export async function writeCompileManifest(paperRoot: string, manifest: CompileManifest): Promise<void> {
  await writeJsonRecord(compileManifestPath(paperRoot), CompileManifestSchema, manifest);
}

/**
 * The manifest of the last compile, with the SHA-256 of the bytes it was
 * read from, or why there is none to trust. Never throws, except to refuse a
 * link out of .paper/ (PaperLinkError).
 */
export function readCompileManifest(paperRoot: string): { ok: true; manifest: CompileManifest; sha256: string } | { ok: false; why: string } {
  const file = compileManifestPath(paperRoot);
  if (!existsSync(file)) return { ok: false, why: 'no .paper/COMPILE-MANIFEST.json' };
  try {
    const bytes = readFileGuardedSync(file);
    const parsed = CompileManifestSchema.safeParse(JSON.parse(bytes.toString('utf8')));
    return parsed.success ? { ok: true, manifest: parsed.data, sha256: sha256(bytes) } : { ok: false, why: '.paper/COMPILE-MANIFEST.json does not match its schema' };
  } catch (err) {
    if (err instanceof PaperLinkError) throw err;
    return { ok: false, why: '.paper/COMPILE-MANIFEST.json could not be read' };
  }
}

/** The paper as it is now, as far as a compile read it. Each part is read only when it is compared. */
export interface PaperNow {
  /** The outline's sections. */
  sections: ReadonlyArray<{ n: number; slug: string }>;
  /** The SHA-256 of a listed section's DRAFT.md; null or undefined when there is none to compare. */
  draftSha256(s: ManifestSection): string | null | undefined;
  /** The SHA-256 of a listed section's VERIFICATION.json; null or undefined when there is none to compare. */
  verificationSha256(s: ManifestSection): string | null | undefined;
  /** CITATIONS.bib's text, null when there is none. */
  bibText(): string | null;
}

/** The first way the paper differs from what a compile read from it. */
export type CompileDrift =
  | { what: 'sections' }
  | { what: 'draft' | 'verification'; section: ManifestSection }
  | { what: 'bib' };

/**
 * How the paper (`now`) has moved on from the compile `m`, apart from an
 * edit to the compiled DRAFT.md itself, or null when it has not: the outline
 * lists other sections, a listed section's DRAFT.md or VERIFICATION.json is
 * not the one compile read, or CITATIONS.bib is not. The router sends a paper
 * back to compile for exactly these (router.ts compileDue), and an export
 * confirmation is bound to a compile only while there are none
 * (currentCompileSha256), so the two cannot disagree.
 */
export function compileDrift(m: CompileManifest, now: PaperNow): CompileDrift | null {
  const key = (xs: ReadonlyArray<{ n: number; slug: string }>): string => xs.map((s) => `${s.n}-${s.slug}`).sort().join(',');
  if (key(now.sections) !== key(m.sections)) return { what: 'sections' };
  for (const s of m.sections) {
    if (now.draftSha256(s) !== s.draft_sha256) return { what: 'draft', section: s };
    if (now.verificationSha256(s) !== s.verification_sha256) return { what: 'verification', section: s };
  }
  if (m.bib_sha256 !== undefined && bibFileSha256(now.bibText()) !== m.bib_sha256) return { what: 'bib' };
  return null;
}

/**
 * The hash of .paper/COMPILE-MANIFEST.json while the compiled .paper/DRAFT.md
 * is what that compile wrote from the paper as it is now: DRAFT.md is the one
 * it wrote, and the paper has not moved on from it (compileDrift). Null
 * otherwise. The router compares the same files to send a paper back to
 * verify or compile, so a decision about the compiled draft (the export)
 * bound to this hash is dropped exactly when the router has moved on from
 * that compile. `held` gives DRAFT.md's bytes, and CITATIONS.bib's text,
 * where the caller has read them already. Never throws, except to refuse a
 * link out of .paper/.
 */
export function currentCompileSha256(paperRoot: string, held: { draft?: Buffer; bibText?: () => string | null } = {}): string | null {
  const read = readCompileManifest(paperRoot);
  if (!read.ok) return null;
  const pDir = paperDir(paperRoot);
  const draft = held.draft === undefined ? fileSha256(join(pDir, 'DRAFT.md')) : sha256(held.draft);
  if (draft !== read.manifest.draft_sha256) return null;
  const outline = readOutline(paperRoot);
  if (!outline.ok) return null;
  const drift = compileDrift(read.manifest, {
    sections: outline.outline.sections,
    draftSha256: (s) => fileSha256(sectionDraft(s.n, s.slug, paperRoot)),
    verificationSha256: (s) => fileSha256(sectionVerificationRecord(s.n, s.slug, paperRoot)),
    bibText: held.bibText ?? (() => readFileOrNullSync(join(pDir, 'CITATIONS.bib'), 'utf8')),
  });
  return drift === null ? read.sha256 : null;
}

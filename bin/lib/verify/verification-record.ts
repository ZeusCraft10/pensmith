// bin/lib/verify/verification-record.ts — a section's verdicts as data.
//
// `pensmith verify <n>` records what it found in the section's
// VERIFICATION.json, and compile and done gate on that record, never on the
// Markdown report: VERIFICATION.md is rendered from the record for people to
// read, so rewording or reformatting it changes nothing a gate decides.
//
// The record says what the verdicts are about, so a gate can tell whether
// they still apply:
//   - draft_sha256 / draft_hash: the DRAFT.md bytes verify read (once) and
//     checked, alone and with the section's assigned sources (the hash PLAN.md
//     keeps as verified_against_draft_hash);
//   - bib_entries: a hash of each cited CITATIONS.bib entry, as verify read it;
//   - acknowledgements_sha256: the section's ACKNOWLEDGEMENTS.json;
//   - citation_style: the style the draft was read under, which decides what
//     typed text is a citation;
//   - verifier_version and network_mode: which verifier ran (compile checks a
//     record from another version again), and whether it could reach the
//     registries.
// A record with `checked: false` is a refusal: verify stopped before any pass
// ran, and `reason` says why. It never lets a section through.

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { z } from 'zod';
import { atomicWriteFile, PaperLinkError, readFileGuardedSync, readFileOrNullSync } from '../atomic-write.js';
import { networkMode } from '../network-mode.js';
import { VERSION } from '../version.generated.js';
import { computeDraftHash } from '../draft-hash.js';
import { sectionAcknowledgements } from '../paths.js';
import type { Bib, Pass1Result, Pass1Verdict } from './pass1.js';
import type { Pass3Result, Pass3Verdict } from './pass3.js';
import {
  blockingReasons,
  citationWarnings,
  isBlockingVerdict,
  renderPass1VerdictRow,
  renderPass3VerdictRow,
  unattributedWarning,
  uncheckedQuoteWarning,
} from './verdict-rows.js';

/** A SHA-256, in lowercase hex. */
export const HEX64 = z.string().regex(/^[0-9a-f]{64}$/);

const PASS1_VERDICTS = [
  'OK', 'MIS-CITED', 'FABRICATED', 'UNRESOLVED', 'RAW_CITATION', 'UNPARSEABLE',
  'RETRACTED', 'RETRACTED_ACKNOWLEDGED', 'EXPRESSION_OF_CONCERN',
] as const satisfies readonly Pass1Verdict[];
const PASS3_VERDICTS = [
  'OK', 'NOT_FOUND', 'PDF_UNAVAILABLE', 'TEXT_UNAVAILABLE', 'UNATTRIBUTED',
] as const satisfies readonly Pass3Verdict[];

const CitationVerdictSchema = z.object({
  /** The citekey, or for RAW_CITATION / UNPARSEABLE the text the verdict is about. */
  citekey: z.string(),
  verdict: z.enum(PASS1_VERDICTS),
  reason: z.string(),
  /** How well the entry's title and authors matched the registry's record (0..1). */
  title_score: z.number().min(0).max(1),
  /** Null when no author was compared with anyone (the registry lists none): the row prints it as n/a. */
  author_score: z.number().min(0).max(1).nullable(),
  /** On UNRESOLVED: a registry did not answer (or none was asked), so verify again may decide it. */
  retry: z.literal(true).optional(),
}).strict();

const QuoteVerdictSchema = z.object({
  /** The first 12 hex digits of the SHA-256 of the quotation's text. */
  quote_id: z.string().min(1),
  /** The work the quotation was checked against, or NO_CITATION_KEY. */
  citekey: z.string(),
  /** The start of the quotation, for people to find it. */
  quote: z.string(),
  verdict: z.enum(PASS3_VERDICTS),
  reason: z.string(),
}).strict();

export const VerificationRecordSchema = z.object({
  $schemaVersion: z.literal(1),
  section: z.number().int().min(1),
  slug: z.string().min(1),
  status: z.enum(['verified', 'failed', 'unverifiable']),
  /** False when verify refused before checking anything. */
  checked: z.boolean(),
  /** Why the section has this status, when the verdicts alone do not say. */
  reason: z.string().optional(),
  verifier_version: z.string().min(1),
  network_mode: z.enum(['live', 'cassette', 'offline']),
  verified_at: z.string().min(1),
  draft_sha256: HEX64.nullable(),
  draft_hash: HEX64.nullable(),
  assigned_sources: z.array(z.string()),
  /** Each key the draft cites → the hash of its CITATIONS.bib entry, or null when it has none. */
  bib_entries: z.record(z.string(), HEX64.nullable()),
  acknowledgements_sha256: HEX64.nullable(),
  /** Null when verify could read none; absent from a record made before it was kept. */
  citation_style: z.string().nullable().optional(),
  citations: z.array(CitationVerdictSchema),
  quotes: z.array(QuoteVerdictSchema),
  /** The advisory sections (freshness, Pass 2, Pass 4) as rendered; nothing gates on them. */
  advisory_markdown: z.string(),
}).strict();

export type VerificationRecord = z.infer<typeof VerificationRecordSchema>;
export type VerificationStatus = VerificationRecord['status'];

export const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

/** The SHA-256 of the bytes at `file`, or null when there is none or it cannot be read. Never throws, except to refuse a link out of .paper/ (PaperLinkError). */
export function fileSha256(file: string): string | null {
  const bytes = readFileOrNullSync(file);
  return bytes === null ? null : sha256(bytes);
}

/**
 * Whether section `n`'s ACKNOWLEDGEMENTS.json changed since `record` was made
 * by a verify that checked the section: a source may have been kept that the
 * report does not say is kept. The hash is the one verify and compile bind
 * (readAcknowledgements' sha256: null when there is no file to read).
 * acknowledgements.ts is not imported here: it would bring the registry
 * adapters into the SessionStart hook's bundle.
 */
export function keptSinceVerified(record: VerificationRecord, n: number, slug: string, root: string): boolean {
  return record.checked && record.acknowledgements_sha256 !== fileSha256(sectionAcknowledgements(n, slug, root));
}

/** `value` as JSON with every object's keys sorted, so equal data always hashes the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * The hash of each of `keys`' CITATIONS.bib entry, as Pass 1 reads it: the
 * CSL fields and the raw BibTeX fields CSL has no slot for. Null for a key
 * with no entry. citation-js's `_graph` holds the whole file, so it is left
 * out: an entry's hash changes only when that entry does.
 */
export function bibEntryHashes(keys: Iterable<string>, bib: Bib): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const key of keys) {
    const entry = bib.entries.get(key);
    if (!entry) {
      out[key] = null;
      continue;
    }
    const csl = Object.fromEntries(Object.entries(entry).filter(([k]) => !k.startsWith('_')));
    out[key] = sha256(canonicalJson({ csl, fields: bib.fields.get(key) ?? {} }));
  }
  return out;
}

/** The id of a quotation: the start of the SHA-256 of its text. */
export function quoteId(text: string): string {
  return sha256(text).slice(0, 12);
}

/** The facts a section's status is decided from, and the decision. */
export interface StatusInput {
  section: number;
  pass1: readonly Pass1Result[];
  pass3: readonly Pass3Result[];
  /** The keys the draft cites (pass1CitedKeys). */
  citedKeys: readonly string[];
  assignedSources: readonly string[];
  bibIsEmpty: boolean;
}

export interface StatusDecision {
  status: VerificationStatus;
  reason?: string;
  /** Quotations whose source text could not be read. */
  sourceTextMissing: boolean;
  /** Quotations that cite nothing. */
  unattributed: number;
  /** Nothing cited, nothing quoted, and an empty library. */
  nothingToCheck: boolean;
}

/**
 * A section's status from its verdicts. Any blocking verdict fails it. A
 * draft that cites none of the sources its plan assigns fails too, though it
 * cites other works: none of its claims was checked against what it was
 * meant to rest on (PRD §7.6). A quotation nothing could check (no source
 * text, or no citation) leaves it unverifiable, as does a draft citing
 * nothing against an empty library. Otherwise it is verified.
 */
export function decideStatus(input: StatusInput): StatusDecision {
  const hasFail = [...input.pass1, ...input.pass3].some((r) => isBlockingVerdict(r.verdict));
  const sourceTextMissing = input.pass3.some((r) => UNCHECKED_QUOTE.has(r.verdict));
  const unattributed = input.pass3.filter((r) => r.verdict === 'UNATTRIBUTED').length;
  const assigned = new Set(input.assignedSources);
  const uncited = assigned.size > 0 && !input.citedKeys.some((k) => assigned.has(k));
  const nothingToCheck = input.bibIsEmpty && input.pass1.length === 0 && input.pass3.length === 0;
  const status: VerificationStatus = hasFail || uncited
    ? 'failed'
    : (sourceTextMissing || unattributed > 0 || nothingToCheck ? 'unverifiable' : 'verified');
  const decision: StatusDecision = { status, sourceTextMissing, unattributed, nothingToCheck };
  if (uncited) {
    const others = [...new Set(input.citedKeys)];
    const instead = others.length > 0
      ? ` (it cites only ${others.join(', ')}, which its plan does not assign)`
      : '';
    decision.reason =
      `the draft cites none of its assigned sources (${input.assignedSources.join(', ')})${instead}, so none of its claims was checked ` +
      `against what the section rests on — redraft it with citations (\`pensmith write ${input.section} --force\`), or change ` +
      'assigned_sources in PLAN.md to the works the section does rest on';
  }
  return decision;
}

export interface VerificationInput {
  section: number;
  slug: string;
  status: VerificationStatus;
  checked: boolean;
  reason?: string;
  /** The DRAFT.md bytes the verdicts are about, or null when there was no draft to read. */
  draftBytes: Buffer | null;
  assignedSources: readonly string[];
  bibEntries?: Record<string, string | null>;
  acknowledgementsSha256?: string | null;
  citationStyle?: string | null;
  pass1?: readonly Pass1Result[];
  pass3?: readonly Pass3Result[];
  advisoryMarkdown?: string;
}

/** A schema-valid record of one verify run. */
export function buildVerificationRecord(input: VerificationInput): VerificationRecord {
  const clamp = (x: number): number => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);
  return VerificationRecordSchema.parse({
    $schemaVersion: 1,
    section: input.section,
    slug: input.slug,
    status: input.status,
    checked: input.checked,
    ...(input.reason ? { reason: input.reason } : {}),
    verifier_version: VERSION,
    network_mode: networkMode(),
    verified_at: new Date().toISOString(),
    draft_sha256: input.draftBytes ? sha256(input.draftBytes) : null,
    draft_hash: input.draftBytes && input.checked ? computeDraftHash(input.draftBytes, [...input.assignedSources]) : null,
    assigned_sources: [...input.assignedSources],
    bib_entries: input.bibEntries ?? {},
    acknowledgements_sha256: input.acknowledgementsSha256 ?? null,
    ...(input.citationStyle !== undefined ? { citation_style: input.citationStyle } : {}),
    citations: (input.pass1 ?? []).map((r) => ({
      citekey: r.citekey, verdict: r.verdict, reason: r.reason, title_score: clamp(r.titleJW),
      author_score: r.authorJW === null ? null : clamp(r.authorJW),
      ...(r.retryable ? { retry: true as const } : {}),
    })),
    quotes: (input.pass3 ?? []).map((r) => ({
      quote_id: r.quoteId, citekey: r.citekey, quote: r.quoteSnippet, verdict: r.verdict, reason: r.reason,
    })),
    advisory_markdown: input.advisoryMarkdown ?? '',
  });
}

/** VERIFICATION.md, rendered from the record. */
export function renderVerificationMd(r: VerificationRecord): string {
  const head = `# VERIFICATION (Section ${r.section}, ${r.slug})`;
  if (!r.checked) return `${head}\n\nStatus: ${r.status}\nReason: ${r.reason ?? ''}\n`;
  return [
    head,
    '',
    `Status: ${r.status}`,
    ...(r.reason ? [`Reason: ${r.reason}`] : []),
    '',
    '## Pass-1 (citation integrity, deterministic)',
    '',
    ...r.citations.map((c) => renderPass1VerdictRow(c.citekey, c.verdict, c.title_score, c.author_score, c.reason)),
    '',
    '## Pass-3 (quote integrity, deterministic)',
    '',
    ...r.quotes.map((q) => renderPass3VerdictRow(q.citekey, q.quote, q.verdict, q.verdict === 'OK' ? 1 : 0, q.reason)),
    '',
    r.advisory_markdown,
    '',
  ].join('\n');
}

/**
 * Write the record to `jsonPath` and the report rendered from it to `mdPath`.
 * The record goes first: it is what the gates read.
 */
export async function writeVerification(jsonPath: string, mdPath: string, record: VerificationRecord): Promise<void> {
  await atomicWriteFile(jsonPath, `${JSON.stringify(record, null, 2)}\n`);
  await atomicWriteFile(mdPath, renderVerificationMd(record));
}

export type ReadVerification =
  | { ok: true; record: VerificationRecord; sha256: string }
  | { ok: false; problem: 'missing' | 'unreadable'; detail: string };

/** The record at `jsonPath`, with the hash of its bytes. Never throws, except to refuse a link out of .paper/ (PaperLinkError). */
export function readVerificationRecord(jsonPath: string): ReadVerification {
  if (!existsSync(jsonPath)) return { ok: false, problem: 'missing', detail: 'no VERIFICATION.json' };
  let bytes: Buffer;
  try {
    bytes = readFileGuardedSync(jsonPath);
  } catch (err) {
    if (err instanceof PaperLinkError) throw err;
    return { ok: false, problem: 'unreadable', detail: (err as NodeJS.ErrnoException).code ?? String(err) };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    return { ok: false, problem: 'unreadable', detail: 'VERIFICATION.json is not JSON' };
  }
  const result = VerificationRecordSchema.safeParse(parsed);
  if (!result.success) {
    const first = result.error.issues[0];
    return { ok: false, problem: 'unreadable', detail: `VERIFICATION.json does not match its schema (${first?.path.join('.') || 'record'}: ${first?.message ?? 'invalid'})` };
  }
  return { ok: true, record: result.data, sha256: sha256(bytes) };
}

/** Quote verdicts that mean the quotation could not be checked against its source. */
export const UNCHECKED_QUOTE: ReadonlySet<string> = new Set<string>(['PDF_UNAVAILABLE', 'TEXT_UNAVAILABLE']);

/**
 * The record as compile and done gate it: a refusal reason for a section verify
 * did not pass (not checked, failed, or any blocking verdict, whatever the
 * status says), and a warning for each thing that passes but must not look
 * clean. `where` names the section. `uncheckedQuotes` is how many quotations
 * no source text could check, the count behind the warning that says so.
 */
export function verificationGate(record: VerificationRecord, where: string): { reasons: string[]; warnings: string[]; uncheckedQuotes: number } {
  const reasons: string[] = [];
  if (!record.checked) {
    reasons.push(`${where}: not verified — ${record.reason ?? 'verify did not check it'}`);
  } else if (record.status === 'failed') {
    reasons.push(`${where}: verify failed this section${record.reason ? ` — ${record.reason}` : ''}`);
  }
  reasons.push(...blockingReasons([...record.citations, ...record.quotes], where));
  const warnings = citationWarnings(record.citations, where);
  const unattributed = record.quotes.filter((q) => q.verdict === 'UNATTRIBUTED').length;
  if (unattributed > 0) warnings.push(unattributedWarning(where, unattributed));
  const unchecked = record.quotes.filter((q) => UNCHECKED_QUOTE.has(q.verdict)).length;
  if (unchecked > 0) warnings.push(uncheckedQuoteWarning(where, unchecked));
  return { reasons, warnings, uncheckedQuotes: unchecked };
}

/** What the record's verdicts are compared against: the section as it is now. */
export interface SectionNow {
  draftBytes: Buffer;
  assignedSources: readonly string[];
  bib: Bib;
  acknowledgementsSha256: string | null;
  /** The paper's citation style as the checks read it, or null when none can be read. */
  citationStyle: string | null;
  /** The styles there are. A record's own word for its style is repeated only when it is one. */
  knownStyles: readonly string[];
}

/** One reason a record no longer describes its section: what changed, and the words that say so. */
export interface Staleness {
  cause: 'verifier' | 'no-style' | 'style' | 'content';
  text: string;
}

/** How a refusal says why a section was checked again. */
export function reverifiedBecause(why: readonly Staleness[]): string {
  const style = why.some((w) => w.cause === 'style');
  const other = why.some((w) => w.cause === 'verifier' || w.cause === 'content');
  if (style) return other ? 're-verified since it and the citation style changed' : 're-verified since the citation style changed';
  return other ? 're-verified since it changed' : 're-verified because its record names no citation style';
}

/**
 * Why the record's verdicts no longer describe the section: another version of
 * the verifier recorded them, or the paper's citation style, its draft or
 * assigned sources, a cited CITATIONS.bib entry, or its acknowledgements
 * changed since verify. Empty when they still apply.
 */
export function verificationStaleness(record: VerificationRecord, now: SectionNow): Staleness[] {
  const why: Staleness[] = [];
  const stale = (cause: Staleness['cause'], text: string): void => {
    why.push({ cause, text });
  };
  // An older verifier may have passed what this one blocks, so its verdicts
  // are checked again rather than trusted.
  if (record.verifier_version !== VERSION) {
    stale('verifier', `verified by pensmith ${record.verifier_version}, not by this verifier (${VERSION})`);
  }
  // What one style reads as text another reads as a citation typed by hand.
  if (record.citation_style === undefined) {
    stale('no-style', 'its record names no citation style');
  } else if (record.citation_style !== now.citationStyle) {
    const named = (style: string | null): string => (style === null ? 'none' : now.knownStyles.includes(style) ? style : 'another style');
    stale('style', `the citation style changed since verify (${named(record.citation_style)}, now ${named(now.citationStyle)})`);
  }
  // draft_hash binds the draft and the assigned sources together, as verify
  // hashed them; draft_sha256 only says which of the two changed.
  if (record.draft_hash !== computeDraftHash(now.draftBytes, [...now.assignedSources])) {
    const draftNow = sha256(now.draftBytes);
    stale('content', record.draft_sha256 === draftNow
      ? "PLAN.md's assigned sources changed since verify"
      : `DRAFT.md changed since verify (${(record.draft_sha256 ?? 'none').slice(0, 12)} → ${draftNow.slice(0, 12)})`);
    return why;
  }
  const current = bibEntryHashes(Object.keys(record.bib_entries), now.bib);
  for (const [key, hash] of Object.entries(record.bib_entries)) {
    if (current[key] !== hash) stale('content', `the CITATIONS.bib entry for [@${key}] changed since verify`);
  }
  if (record.acknowledgements_sha256 !== now.acknowledgementsSha256) stale('content', 'ACKNOWLEDGEMENTS.json changed since verify');
  return why;
}

// bin/lib/gate-binding.ts — what each waiting decision is about, said once.
//
// A decision kept for the user (gates.ts) is bound to the files it was made
// for: the hashes are written into its record, and an answer is applied only
// while they still match. The step that owns a gate checks that when it
// applies the answer. The action stream has to know it too, before it asks:
// a question about an outline that has since changed is not the user's to
// answer. So each gate's binding is worked out here, by the step that keeps
// the decision and by whoever asks whether it still applies.
//
// Reading only. Nothing here throws, except to refuse a link out of .paper/
// (PaperLinkError), as every read of the paper does.

import { join } from 'node:path';
import { PaperLinkError, readFileOrNullSync } from './atomic-write.js';
import { currentCompileSha256 } from './compile-manifest.js';
import { gateStillApplies, type GateRecord } from './gates.js';
import { paperDir, paperFinalStagedFile, paperIntakeFile, paperOutlineFile, sectionAcknowledgements, sectionDraft, sectionVerification, sectionVerificationRecord, SLUG_RE } from './paths.js';
import { resolveSectionSlug } from './section-slug.js';
import { fileSha256, sha256 } from './verify/verification-record.js';
import type { ActionRecord } from './actions/records.js';

type Binding = GateRecord['binding'];

/**
 * What an outline proposal is about: the intake it was written for, and the
 * outline it would replace (none, or the one `--force` asked to redo).
 */
export function outlineBinding(root: string): { intake_sha256: string | null; outline_json_sha256: string | null; outline_md_sha256: string | null } {
  return {
    intake_sha256: fileSha256(paperIntakeFile(root)),
    outline_json_sha256: fileSha256(paperOutlineFile(root)),
    outline_md_sha256: fileSha256(join(paperDir(root), 'OUTLINE.md')),
  };
}

/** What research's two choices are about: the intake research was asked for. */
export function researchBinding(root: string): { intake_sha256: string | null } {
  return { intake_sha256: fileSha256(paperIntakeFile(root)) ?? fileSha256(join(paperDir(root), 'INTAKE.md')) };
}

/**
 * What a proposed citation repair of section `n` is about: its draft and
 * verification report as the proposal was made for them, and the retracted
 * works the user has said they cite knowingly. One they keep after the
 * proposal is not to be repaired away: the section is verified again first.
 * No such record leaves its hash out.
 */
export function reviseBinding(
  root: string, n: number, slug: string, draftMd: string, verificationMd: string,
): { draft_sha256: string; verification_sha256: string; acknowledgements_sha256?: string } {
  const kept = fileSha256(sectionAcknowledgements(n, slug, root));
  return { draft_sha256: sha256(draftMd), verification_sha256: sha256(verificationMd), ...(kept === null ? {} : { acknowledgements_sha256: kept }) };
}

/**
 * What an export confirmation is about: the compiled draft, the
 * bibliography, how it is exported, the humanized text staged for it
 * (`stagedSha256`, the hash of its bytes; null when none is staged), and the
 * compile it is of (`compileSha256`, currentCompileSha256). A confirmation
 * is about one compile of the paper as it was: once a section is changed or
 * verified again, or the paper compiled again, it is about nothing that is
 * there to export, and done would refuse what it confirmed.
 */
export function exportBinding(
  draft: Buffer,
  bibText: string,
  format: string,
  raw: boolean,
  stagedSha256: string | null,
  compileSha256: string | null,
): { draft_sha256: string; bib_sha256: string; format: string; raw: string; staged_sha256: string | null; compile_sha256: string | null } {
  return { draft_sha256: sha256(draft), bib_sha256: sha256(bibText), format, raw: String(raw), staged_sha256: stagedSha256, compile_sha256: compileSha256 };
}

/** What a question about a retracted source is about: the section's recorded verdicts and the bibliography they judged. */
export function ackBinding(root: string, n: number, slug: string): { verification_sha256: string | null; bib_sha256: string | null } {
  return { verification_sha256: fileSha256(sectionVerificationRecord(n, slug, root)), bib_sha256: fileSha256(join(paperDir(root), 'CITATIONS.bib')) };
}

/** What the question about sending the text to GPTZero is about: the compile whose text it would send. */
export function consentBinding(compileSha256: string): { compile_sha256: string } {
  return { compile_sha256: compileSha256 };
}

/** What a repair of section `n` is about as its files are now; null when its draft or its report is not there to read. */
function repairNow(paperRoot: string, n: number, slug: string): ReturnType<typeof reviseBinding> | null {
  const draft = readFileOrNullSync(sectionDraft(n, slug, paperRoot), 'utf8');
  const verification = readFileOrNullSync(sectionVerification(n, slug, paperRoot), 'utf8');
  return draft === null || verification === null ? null : reviseBinding(paperRoot, n, slug, draft, verification);
}

/**
 * Whether the open agent action `record` is still wanted as the paper is now.
 * A plan or a draft is, when a file it was made from changes: it is asked for
 * again. A repair of a flagged citation is not, once the user has mended the
 * draft, kept the source or verified the section: what comes next is then the
 * router's to say.
 */
export function workAppliesNow(paperRoot: string, record: Pick<ActionRecord, 'role' | 'section' | 'binding'>): boolean {
  if (record.role !== 'revise-swap' || record.section === null) return true;
  const now = repairNow(paperRoot, record.section.n, record.section.slug);
  if (now === null) return false;
  // An action binds its sources and its prompt too; the rest is the repair's, compared as a kept question's is.
  const repair = Object.fromEntries(Object.entries(record.binding).filter(([key]) => key !== 'assigned_sources' && key !== 'first_prompt'));
  return gateStillApplies({ binding: repair }, now);
}

/** The section a kept decision's args name; null when they name none. */
export function sectionOfGate(record: Pick<GateRecord, 'args'>): { n: number; slug: string } | null {
  const { n, slug } = record.args;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && typeof slug === 'string' && SLUG_RE.test(slug) ? { n, slug } : null;
}

/** The binding of `record` as the paper's files are now; null when a file it is about is not there to read. */
function bindingNow(paperRoot: string, record: GateRecord): Binding | null {
  switch (record.gate) {
    case 'outline':
      return outlineBinding(paperRoot);
    case 'research-scope':
    case 'research-candidates':
      return researchBinding(paperRoot);
    case 'revise':
    case 'ack': {
      const section = sectionOfGate(record);
      if (section === null) return null;
      const { n, slug } = section;
      // An acknowledgement goes in the folder of the section the outline has at that number now.
      if (record.gate === 'ack') return resolveSectionSlug(paperRoot, n) === slug ? ackBinding(paperRoot, n, slug) : null;
      return repairNow(paperRoot, n, slug);
    }
    case 'gptzero-consent': {
      const draft = readFileOrNullSync(join(paperDir(paperRoot), 'DRAFT.md'));
      const compiled = draft === null ? null : currentCompileSha256(paperRoot, { draft });
      return compiled === null ? null : consentBinding(compiled);
    }
    case 'export': {
      const { format, raw } = record.args;
      const draft = readFileOrNullSync(join(paperDir(paperRoot), 'DRAFT.md'));
      // CITATIONS.bib is read once, when it is first compared or bound.
      let bib: string | null | undefined;
      const bibText = (): string | null => (bib === undefined ? (bib = readFileOrNullSync(join(paperDir(paperRoot), 'CITATIONS.bib'), 'utf8')) : bib);
      // A compiled draft the paper has moved on from is not one to confirm: the router's step comes first.
      // The compile is asked about before any check can return, so that the
      // manifest is always read, and a link out of .paper/ in it (or on the way
      // to the files it names) is refused, whatever else the record lacks.
      const compiled = currentCompileSha256(paperRoot, draft === null ? { bibText } : { draft, bibText });
      if (draft === null || typeof format !== 'string' || compiled === null) return null;
      return exportBinding(draft, bibText() ?? '', format, raw === true, fileSha256(paperFinalStagedFile(paperRoot)), compiled);
    }
  }
}

/**
 * Whether `record` is still about the paper's files as they are now. The
 * step that owns the gate checks the same before it applies an answer, and
 * drops a decision that fails it.
 */
export function gateAppliesNow(paperRoot: string, record: GateRecord): boolean {
  let now: Binding | null;
  try {
    now = bindingNow(paperRoot, record);
  } catch (e) {
    if (e instanceof PaperLinkError) throw e;
    // A record that names a section the paper cannot place is about nothing that is there now.
    return false;
  }
  return now !== null && gateStillApplies(record, now);
}

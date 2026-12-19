// bin/lib/outline-gate.ts — the outline's approval: what is kept for the user, and what a table is.
//
// A proposed outline is not the paper's outline until the user has approved
// it. What waits for the user is the outline gate (gates.ts): the checked
// proposal, bound to the intake and the outline it was made for. The outline
// author's action keeps it there when its answer is accepted (actions/roles.ts),
// and `pensmith outline` applies it once it is answered (bin/cli/outline.ts).
//
// The table in OUTLINE.md is the other thing the gate can hold. A table the
// user wrote, or edited, is checked as a proposal is and taken in as the
// paper's list; inside Claude Code it is taken in only when the user has
// approved it, so a table is no outline there until someone has said so. The
// gate then keeps the list the table would become, and what an approval
// writes is the user's own file as it is, never a rendering of it.

import { readFileGuardedSync } from './atomic-write.js';
import { outlineBinding } from './gate-binding.js';
import { gateStillApplies, openGate, type GateRecord } from './gates.js';
import { outlineRulesAt, type OutlineChecks } from './outline-request.js';
import { parseOutline } from './outline-parse.js';
import { readOutline, StoredOutlineSchema, type OutlineRead, type StoredOutline } from './outline-read.js';
import { droppedWork, numberOutline, outlineProblemList, ProposedOutlineSchema, renderOutlineMd, type Outline, type ProposedOutline } from './outline-store.js';
import { paperDir, SLUG_MAX } from './paths.js';
import path from 'node:path';

/** The outline approval's options; approving needs an explicit yes. */
export const APPROVE = 'approve';
const REJECT = 'reject';

/** The name the decision's pending line is printed under. */
export const OUTLINE_PENDING = 'outline-approval';

/** The flags a proposal was made under, kept so that the answer is applied under them too. */
export type OutlineFlags = { force: boolean; 'no-counter': boolean };

/** What approving `outline` would take out of the paper: its sections with work in them that it leaves out ('' when none). */
export function dropNote(root: string, outline: { sections: ReadonlyArray<{ slug: string }> }): string {
  const dropped = droppedWork(root, outline);
  return dropped.length === 0 ? ''
    : `It leaves out ${dropped.length} section(s) with work in them: ${dropped.join(', ')}; their folders are kept, but they are no longer part of the paper.`;
}

// ---- a table ----

/** A heading that names an objection, for an outline whose table cannot mark the counterargument section. */
const COUNTER_TITLE = /\b(counter[- ]?arguments?|objections?|rebuttals?|replies|reply|critiques?|limitations)\b/i;

/** OUTLINE.md's table taken in as the list, keeping what the table cannot hold (thesis, purposes) from `prior`. */
export function outlineFromTable(md: string, prior: StoredOutline | null): Outline {
  const parsed = parseOutline(md);
  const before = new Map((prior?.sections ?? []).map((s) => [s.slug, s]));
  return {
    title: parsed.paper_title || prior?.title || 'Untitled',
    thesis: prior?.thesis ?? '',
    sections: parsed.sections.map((s) => {
      const was = before.get(s.slug);
      return {
        n: s.n,
        slug: s.slug,
        title: s.title,
        purpose: was?.purpose ?? '',
        depends_on: s.depends_on,
        word_target: s.estimated_word_count ?? was?.word_target ?? 0,
        assigned_sources: s.assigned_sources ?? [],
        counterargument: was?.counterargument ?? COUNTER_TITLE.test(s.title),
      };
    }),
  };
}

/** A table to take in: the list it becomes, its text as the user wrote it, and the list it replaces (none for a table with no OUTLINE.json). */
export interface Table {
  outline: Outline;
  md: string;
  prior: StoredOutline | null;
}

/**
 * Whether `read` holds a table in OUTLINE.md that is to be taken in: 'new'
 * for one with no OUTLINE.json beside it, 'edited' for one changed after
 * OUTLINE.json was written (the list last checked is still the paper's until
 * then). Null for an outline in order, none yet, or one that cannot be read.
 */
export function tableKind(read: OutlineRead): 'new' | 'edited' | null {
  if (read.ok) return read.source === 'md' ? 'new' : null;
  return read.problem === 'edited' ? 'edited' : null;
}

/** The marker an outline decision carries in its args when it keeps a table and not a proposal. */
const TABLE_ARG = 'table';

/** Whether the decision `record` keeps the table of OUTLINE.md, not a proposal. */
export const isTableDecision = (record: Pick<GateRecord, 'args'>): boolean => record.args[TABLE_ARG] === true;

/**
 * The table in OUTLINE.md that is to be taken in: one with no OUTLINE.json
 * beside it, or one that was edited after OUTLINE.json was written. Null
 * when the paper has no such table (an outline in order, none yet, or one
 * that cannot be read at all); `unreadable` is the parser's own message
 * when the text holds no table. `read` is the outline as read now, when the
 * caller holds it.
 */
function readTable(root: string, read: OutlineRead = readOutline(root)): Table | { unreadable: string } | null {
  if (tableKind(read) === null) return null;
  const md = readFileGuardedSync(path.join(paperDir(root), 'OUTLINE.md'), 'utf8');
  const prior = read.ok || read.problem !== 'edited' ? null : read.stored;
  try {
    return { outline: outlineFromTable(md, prior), md, prior };
  } catch (e) {
    return { unreadable: (e as Error).message };
  }
}

/** What is wrong with a table, in the groups the stream words differently. */
export type TableProblemKind = 'table' | 'library' | 'slug' | 'counter' | 'other';

interface TableProblem {
  kind: TableProblemKind;
  /** The problem as a terminal says it. It may quote the table. */
  text: string;
}

/**
 * Every reason `outline` cannot be taken in as the paper's list, under the
 * checks `rules` hold (the library it is checked against, the counterargument
 * rule). Besides the outline's own checks: a section name longer than an
 * outline's folders can hold, and any other value outside what OUTLINE.json
 * stores. Empty when it can.
 */
function outlineUseProblems(outline: Outline, rules: OutlineChecks): TableProblem[] {
  const problems: TableProblem[] = rules.problems.map((text) => ({ kind: 'library', text }));
  if (outline.sections.length === 0) problems.push({ kind: 'table', text: 'the table has no sections' });
  problems.push(...outlineProblemList(outline, rules));
  const long = outline.sections.filter((s) => s.slug.length > SLUG_MAX);
  for (const s of long) problems.push({ kind: 'slug', text: `section ${s.n}: its name is longer than the ${SLUG_MAX} characters an outline holds` });
  if (long.length === 0 && outline.sections.length > 0 && !StoredOutlineSchema.safeParse({ $schemaVersion: 1, ...outline, outline_md_sha256: '' }).success) {
    problems.push({ kind: 'other', text: 'a value in the table (a title, a count) is outside what an outline holds' });
  }
  return problems;
}

export type TableCheck =
  | { ok: true; table: Table }
  | { ok: false; problems: string[]; kinds: ReadonlySet<TableProblemKind> };

/**
 * The table of the paper at `root` that is to be taken in, checked as a
 * proposal is, or what is wrong with it; null when there is none to take in.
 * `noCounter` waives the counterargument section the intake asks for. `read`
 * is the outline as read now, when the caller holds it.
 */
export function checkTable(root: string, noCounter: boolean, read?: OutlineRead): TableCheck | null {
  const table = readTable(root, read);
  if (table === null) return null;
  if ('unreadable' in table) return { ok: false, problems: [table.unreadable], kinds: new Set(['table']) };
  const found = outlineUseProblems(table.outline, outlineRulesAt(root, noCounter));
  if (found.length > 0) return { ok: false, problems: found.map((p) => p.text), kinds: new Set(found.map((p) => p.kind)) };
  return { ok: true, table };
}

// ---- what is kept for the user ----

/** What the gate keeps, as the verb applies it: the list, the text shown for it, and whether it is a table (whose own OUTLINE.md is kept as it is) or a proposal. */
export interface KeptOutline {
  outline: Outline;
  md: string;
  table: boolean;
}

/** A proposal as an approval would write it: numbered, and rendered. */
function proposalKept(proposal: ProposedOutline): { outline: Outline; md: string } {
  const outline = numberOutline(proposal);
  return { outline, md: renderOutlineMd(outline) };
}

/**
 * The list the kept decision `record` would write: a table's, read from the
 * file the decision is bound to, or a proposal's, numbered and rendered. Null
 * when what it keeps cannot be read as either.
 */
export function keptOutline(root: string, record: GateRecord): KeptOutline | null {
  if (isTableDecision(record)) {
    const table = readTable(root);
    return table === null || 'unreadable' in table ? null : { outline: table.outline, md: table.md, table: true };
  }
  const parsed = ProposedOutlineSchema.safeParse((record.payload as { proposal?: unknown } | null)?.proposal);
  return parsed.success ? { ...proposalKept(parsed.data), table: false } : null;
}

/**
 * Whether the decision kept in outline.json (`record`) is still about the
 * intake and the outline it was made for. The file is what makes it the
 * outline's decision, so it is judged by the outline's own binding whatever
 * its `gate` field says: a record whose field was edited is not thereby
 * judged by the files of another gate, which would let a proposal go on
 * applying over a table written since.
 */
export function outlineGateApplies(root: string, record: GateRecord): boolean {
  return gateStillApplies(record, outlineBinding(root));
}

/**
 * Keep the outline for the user's approval: a proposal (a checked
 * ProposedOutline), or a table, the list it becomes with its own text. The
 * decision is bound to the intake and the outline files as they are now, so an
 * answer to it is applied only while they are. It writes no outline and no approval.
 */
export async function keepOutline(
  root: string,
  flags: OutlineFlags,
  from: { proposal: ProposedOutline } | { table: Table },
): Promise<GateRecord> {
  const table = 'table' in from;
  const { outline, md } = table ? from.table : proposalKept(from.proposal);
  const sections = outline.sections.length;
  const dropped = dropNote(root, outline);
  const ask = table
    ? `Take in the table of ${sections} section(s) in OUTLINE.md as the paper's outline?`
    : flags.force
      ? `Replace the paper's outline with this one of ${sections} section(s)?`
      : `Approve this outline of ${sections} section(s) and write OUTLINE.md?`;
  return openGate(root, {
    gate: 'outline',
    args: table ? { ...flags, [TABLE_ARG]: true } : flags,
    summary: ask + (dropped ? ` ${dropped}` : ''),
    options: [APPROVE, REJECT],
    default: [REJECT],
    binding: outlineBinding(root),
    payload: { proposal: table ? from.table.outline : from.proposal },
    shown: { pending: OUTLINE_PENDING, extra: { outline: md } },
  });
}

// bin/lib/drafter-input.ts — the section drafter's contract.
//
// In: a DrafterInput, built in code from the outline entry, the section's
// PLAN.md and the works LIBRARY.json holds for the sources it assigns. The
// prompt is rendered from that one object (renderDrafterPrompt), after it is
// checked (assertDrafterInput): no field beyond the schema's, and no source
// the section was not assigned (PRD §7.6), so what is checked is what is sent.
//
// Out: JSON to SectionDraftSchema: the draft, and the claims the plan asks for
// that no source supports ("gaps"), which stay out of the draft and are shown
// to the author. draftProblems gives every reason a draft cannot be saved: it
// is empty, cites a key outside the section's sources, cites none of them
// when it has some, writes a citation as text, holds a metadata block, or
// names the tool or echoes the prompt's data marker, which the export would
// refuse as a trace. write.ts sends a failing draft back once, then refuses.

import { z } from 'zod/v4';
import {
  citedKeys,
  findCitations,
  findRawCitations,
  findUnparseableCitations,
} from './citation-grammar.js';
import { findMetadataBlocks } from './metadata-block.js';
import { interpolate, loadPrompt } from './prompt-loader.js';
import { renderSourceContext, SourceContextEntrySchema } from './source-context.js';
import { FENCE_ID, promptText } from './untrusted-fence.js';

/** Everything the drafter prompt is rendered from, and nothing else. */
export const DrafterInputSchema = z.object({
  section: z.object({
    number: z.number().int().min(1),
    slug: z.string().regex(/^[a-z0-9-]+$/),
    title: z.string().min(1),
    purpose: z.string(),
    depends_on: z.array(z.string()),
    word_target: z.number().int().positive().nullable(),
  }).strict(),
  paper: z.object({ title: z.string(), thesis: z.string() }).strict(),
  /** PLAN.md's body (the brief, the voice line, the claims), without its frontmatter. */
  brief: z.string().min(1),
  voice: z.string().min(1),
  /** The works the section's PLAN.md assigns that LIBRARY.json holds. */
  sources: z.array(SourceContextEntrySchema),
}).strict();
export type DrafterInput = z.infer<typeof DrafterInputSchema>;

/**
 * Check a drafter input. Throws on a field the schema does not have, a
 * missing or mistyped field, or a source that is not one of
 * `assignedSources` (or is listed twice).
 */
export function assertDrafterInput(input: unknown, assignedSources: readonly string[]): asserts input is DrafterInput {
  const parsed = DrafterInputSchema.parse(input);
  const assigned = new Set(assignedSources);
  const seen = new Set<string>();
  for (const s of parsed.sources) {
    if (!assigned.has(s.citekey)) throw new Error(`drafter input: source ${s.citekey} is not one the section's PLAN.md assigns`);
    if (seen.has(s.citekey)) throw new Error(`drafter input: source ${s.citekey} is listed twice`);
    seen.add(s.citekey);
  }
}

/** How much of PLAN.md's body the drafter is shown. */
const BRIEF_CHARS = 12_000;

/** The drafter's system prompt, from `input` alone, once it is checked. */
export function renderDrafterPrompt(input: unknown, assignedSources: readonly string[]): string {
  assertDrafterInput(input, assignedSources);
  return interpolate(loadPrompt('section-drafter'), {
    section: promptText(JSON.stringify(input.section)),
    paper: promptText(JSON.stringify(input.paper)),
    brief: promptText(input.brief.slice(0, BRIEF_CHARS)),
    voice: promptText(input.voice),
    sources: renderSourceContext(input.sources),
  });
}

/** What the drafter returns. */
export const SectionDraftSchema = z.object({
  draft: z.string(),
  gaps: z.array(z.object({ claim: z.string(), reason: z.string() }).strict()),
}).strict();
export type SectionDraft = z.infer<typeof SectionDraftSchema>;

/** How a problem quotes the text it is about. */
const QUOTED = 80;

// pensmith's own marks, which no exported paper may carry (trace-scan.ts):
// its name, and the marker round the data the prompt shows.
const TOOL_MARK = new RegExp(`pensmith|UNTRUSTED_DATA|${FENCE_ID}`, 'i');

/** Every reason `d` cannot be saved as the section's draft; empty when it can. */
export function draftProblems(d: SectionDraft, sourceKeys: readonly string[]): string[] {
  if (d.draft.trim().length === 0) return ['the draft is empty'];
  const problems: string[] = [];
  const cites = findCitations(d.draft);
  const allowed = new Set(sourceKeys);
  const cited = citedKeys(cites);
  const outside = cited.filter((k) => !allowed.has(k));
  if (outside.length > 0) {
    problems.push(
      `it cites ${outside.join(', ')}, which ${outside.length === 1 ? 'is' : 'are'} not among this section's sources ` +
        `(${sourceKeys.length > 0 ? sourceKeys.join(', ') : 'it has none'}); cite only those, ` +
        'or leave the claim out of the draft and list it in gaps',
    );
  }
  // verify fails a draft that cites none of the sources its plan assigns,
  // since none of its claims could be checked; the drafter fixes that here.
  if (sourceKeys.length > 0 && !cited.some((k) => allowed.has(k))) {
    problems.push(
      `it cites none of this section's sources (${sourceKeys.join(', ')}), so none of its claims can be checked; ` +
        'cite each source as [@citekey] where it supports a claim',
    );
  }
  for (const r of findRawCitations(d.draft, cites)) {
    problems.push(r.kind === 'reference'
      ? `it types a reference list, "${r.raw.slice(0, QUOTED)}"; leave it out (pensmith writes the reference list from the sources) and cite each source as [@citekey] where it supports a claim`
      : `it writes a citation as text, "${r.raw.slice(0, QUOTED)}"; cite a source as [@citekey], or leave the claim out and list it in gaps`);
  }
  for (const u of findUnparseableCitations(d.draft, cites)) {
    problems.push(`"${u.raw.slice(0, QUOTED)}" is not a citation pensmith can read; write [@citekey] with a key from the list`);
  }
  const mark = TOOL_MARK.exec(d.draft);
  if (mark) {
    problems.push(`it names the tool or repeats the marker round the source data ("${mark[0]}"); leave it out: the paper must carry no trace of how it was drafted`);
  }
  for (const b of findMetadataBlocks(d.draft)) {
    problems.push(`line ${b.line} opens a YAML metadata block (--- … ---), which the export would read as document metadata; leave it out, and use --- only as a rule with blank lines around it`);
  }
  return problems;
}

// bin/lib/outline-text.ts — an outline numbered, and the OUTLINE.md it is written as.
//
// Apart from the writer of the paper's section list (outline-store.ts), so
// that the session-start hook, which only reads, can tell a half-written
// outline without carrying the writer and what it imports.

import type { OutlineSection, StoredOutline } from './outline-read.js';

/** An outline ready to be written: the proposal, numbered. */
export type Outline = Omit<StoredOutline, '$schemaVersion' | 'outline_md_sha256'>;

/** The proposal with its sections numbered 1..N in reader order. */
export function numberOutline(p: { title: string; thesis: string; sections: ReadonlyArray<Omit<OutlineSection, 'n' | 'folder'>> }): Outline {
  return { title: p.title, thesis: p.thesis, sections: p.sections.map((s, i) => ({ ...s, n: i + 1 })) };
}

/** A proposal as an approval would write it: numbered, and rendered. */
export function proposalKept(proposal: Parameters<typeof numberOutline>[0]): { outline: Outline; md: string } {
  const outline = numberOutline(proposal);
  return { outline, md: renderOutlineMd(outline) };
}

/** OUTLINE.md for `outline`: the title, the thesis, the section table, and each section's purpose. */
export function renderOutlineMd(outline: Outline): string {
  const lines = [`# ${outline.title}`, ''];
  if (outline.thesis.trim()) lines.push(outline.thesis.trim(), '');
  lines.push('| # | slug | title | depends_on | word target | assigned_sources |', '| --- | --- | --- | --- | --- | --- |');
  for (const s of outline.sections) {
    lines.push(`| ${s.n} | ${s.slug} | ${s.title} | ${s.depends_on.join(', ')} | ${s.word_target} | ${s.assigned_sources.join(', ')} |`);
  }
  lines.push('', '## Sections', '');
  for (const s of outline.sections) {
    lines.push(`### ${s.n}. ${s.title}`, '');
    if (s.counterargument) lines.push('Counterargument and rebuttal.', '');
    if (s.purpose.trim()) lines.push(s.purpose.trim(), '');
  }
  return lines.join('\n');
}

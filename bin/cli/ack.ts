// bin/cli/ack.ts — `pensmith ack <n> <citekey> --reason "<text>"`.
//
// A RETRACTED citation blocks compile and export. When the paper has a reason
// to cite the retracted work anyway (it is about the retraction, or explains
// why the work was withdrawn), the author records that decision here. The
// acknowledgement goes into the section's ACKNOWLEDGEMENTS.json, bound to the
// citekey and to the work its CITATIONS.bib entry names (the hash of its DOI),
// with the author's reason. The next `pensmith verify <n>` then reports
// RETRACTED_ACKNOWLEDGED, which compile and done pass with a warning.
//
// It acknowledges one citation in one section, one its DRAFT.md still cites,
// and only one verify found RETRACTED, of the work verify judged: when the citation's CITATIONS.bib
// entry changed since, it refuses until verify has judged the entry as it is
// now. --yolo never acknowledges anything.
//
// The reason is the user's own. In a terminal they give it with --reason.
// Inside Claude Code the session holds the command line, so --reason is
// refused there before anything is read or written; the reason is the one the
// user typed into the question dialog, which pensmith's hook recorded for the
// question `next --json --ack` asks, and which `gate answer` brings here. A
// label of that question acknowledges nothing.

import { defineCommand } from 'citty';
import { readFileOrNullSync } from '../lib/atomic-write.js';
import { citedKeys, findCitations } from '../lib/citation-grammar.js';
import { sectionAcknowledgements, sectionDraft, projectRoot } from '../lib/paths.js';
import { printRefusal, sectionNumberArg, sectionSlugArg, type ArgumentChecks } from '../lib/section-slug.js';
import { EXIT_REFUSED } from '../lib/exit-codes.js';
import { readAcknowledgements, recordAcknowledgement } from '../lib/verify/acknowledgements.js';
import { retractedCitation } from '../lib/retracted-citation.js';
import { insideClaudeCode } from '../lib/host.js';
import { closeGate, reasonProblem, readGate, repairFlagged, type GateRecord } from '../lib/gates.js';
import { gateAppliesNow } from '../lib/gate-binding.js';
import { capturedByOf, recordApproval } from '../lib/approvals.js';

/** The words `ack` refuses before it reads anything (a dry run asks the same). */
export const argumentChecks: ArgumentChecks = {
  refusals: (args) =>
    insideClaudeCode() && typeof args['reason'] === 'string'
      ? 'pensmith ack: inside Claude Code a retracted source is kept only with the reason you type yourself in the question dialog, so --reason is refused here and nothing was read or written. ' +
        'Ask for that question with `pensmith next --json --ack <section> <key>`, or run `pensmith ack <section> <key> --reason "<why the paper cites it>"` in a terminal that Claude Code did not start.'
      : null,
};

export const ackCommand = defineCommand({
  meta: {
    name: 'ack',
    description: 'Acknowledge a RETRACTED citation in section <n> that the paper must cite, with your reason, so it no longer blocks.',
  },
  args: {
    n: {
      type: 'positional',
      description: 'Section number (1-based).',
      required: true,
      valueHint: '3',
    },
    citekey: {
      type: 'positional',
      description: 'The key of the RETRACTED citation.',
      required: true,
    },
    reason: {
      type: 'string',
      description: 'Why the paper cites the retracted work; it is recorded with the acknowledgement.',
    },
    slug: {
      type: 'string',
      description: "Section slug: the outline's for this section, which --slug must match. Only with no outline does it name the folder.",
    },
  },
  async run({ args }) {
    const inside = insideClaudeCode();
    const refuse = (why: string): { ok: false; status: 'refused' } => {
      process.stderr.write(`pensmith ack: ${why}\n`);
      process.exitCode = EXIT_REFUSED;
      return { ok: false, status: 'refused' };
    };
    const root = projectRoot();
    // The reason recorded is the user's own, and it is what lets compile and
    // export pass a RETRACTED verdict. Whoever types it on a command line
    // inside Claude Code is not the user, so nothing is read or written there.
    if (printRefusal(argumentChecks.refusals(args, root))) return { ok: false, status: 'refused' };
    const n = sectionNumberArg('ack', args.n);
    if (n === null) return { ok: false, status: 'invalid-input' };
    const typed = typeof args.citekey === 'string' ? args.citekey.trim() : '';
    // `@key` as the draft writes it names the same key.
    const citekey = typed.startsWith('@') ? typed.slice(1) : typed;
    if (!citekey) return refuse('name the citation to acknowledge: pensmith ack <n> <citekey> --reason "<why>"');

    // The reason: given on the command line in a terminal, else what the user
    // answered to the kept question, which `gate answer` runs this step for.
    let reason = typeof args.reason === 'string' ? args.reason.trim() : '';
    let asked: GateRecord | null = null;
    if (typeof args.reason !== 'string') {
      let held = readGate(root, 'ack', n);
      // A question kept for another citation of this section says nothing about this one.
      if (held?.args['citekey'] !== citekey) held = null;
      // A question about the paper as it no longer is goes, with any answer to it.
      if (held !== null && !gateAppliesNow(root, held)) {
        await closeGate(root, 'ack', n);
        if (inside) return refuse('the question kept for this citation was about the paper before it changed, so nothing is acknowledged. `pensmith next --json --ack <section> <key>` asks again.');
        held = null;
      }
      const answer = held?.answer;
      if (held !== null && answer !== undefined && answer.options[0] !== 'reason') {
        await closeGate(root, 'ack', n);
        process.stdout.write(`pensmith ack: nothing is acknowledged; section ${n} stays blocked while it cites [@${citekey}].\n`);
        return { ok: true, status: 'declined' };
      }
      // Inside Claude Code only what the dialog's hook recorded is the user's word.
      if (held !== null && answer !== undefined && (!inside || capturedByOf(held) === 'hook')) {
        asked = held;
        reason = answer.options[1] ?? '';
      } else if (inside) {
        // A kept answer the dialog did not give would be passed on for ever.
        if (held !== null && answer !== undefined) await closeGate(root, 'ack', n);
        return refuse('no reason of yours from the question dialog is kept for this citation, so nothing is acknowledged. `pensmith next --json --ack <section> <key>` asks for it.');
      }
    }
    const problem = reasonProblem(reason);
    if (problem !== null) {
      return refuse(
        problem === 'the reason is empty'
          ? `say why the paper cites this retracted work: pensmith ack ${n} ${citekey} --reason "<why>". The reason is recorded with the acknowledgement.`
          : `${problem}; write it on one line.`,
      );
    }

    const slug = sectionSlugArg('ack', root, n, args.slug);
    if (slug === null) return { ok: false, status: 'not-in-outline' };
    const found = await retractedCitation(root, n, slug, citekey);
    if ('refused' in found) return refuse(found.refused);
    const { binding } = found;
    // A source the draft has since dropped (a repair applied, the sentence cut) needs no keeping: recording it
    // would put a waiver and an approval on record for nothing the paper says.
    const draft = readFileOrNullSync(sectionDraft(n, slug, root), 'utf8');
    if (draft === null || !citedKeys(findCitations(draft)).includes(citekey)) {
      if (readGate(root, 'ack', n)?.args['citekey'] === citekey) await closeGate(root, 'ack', n);
      return refuse(`section ${n}'s DRAFT.md no longer cites [@${citekey}], so there is no retracted source to keep and nothing was recorded.`);
    }
    const ackPath = sectionAcknowledgements(n, slug);
    const unreadable = `${ackPath} could not be read; fix or remove it before adding to it.`;
    if (readAcknowledgements(ackPath).unreadable) return refuse(asked === null ? unreadable : `${unreadable} Your reason is kept, and is recorded once the file is fixed.`);
    // An approval given in the dialog goes on record before it is applied.
    if (asked !== null) {
      await recordApproval(root, { gate: 'ack', n, ref: asked.ref, options: ['acknowledge'], capturedBy: capturedByOf(asked), of: binding.sha256 });
    }
    const recorded = await recordAcknowledgement(ackPath, {
      kind: 'retracted',
      citekey,
      work: binding.work,
      work_sha256: binding.sha256,
      reason,
      acknowledged_at: new Date().toISOString(),
    });
    if (!recorded) return refuse(unreadable);
    // The question is settled, however the reason came; so is a repair proposed to take this source out.
    await closeGate(root, 'ack', n);
    if (repairFlagged(readGate(root, 'revise', n)) === citekey) await closeGate(root, 'revise', n);
    process.stdout.write(
      `pensmith ack: recorded that section ${n} cites the retracted work [@${citekey}] (${binding.work}) knowingly, in ${ackPath}.\n` +
      `  Run \`pensmith verify ${n}\` to apply it; compile and done will still warn about it.\n`,
    );
    return { ok: true, status: 'acknowledged', path: ackPath };
  },
});

export default ackCommand;

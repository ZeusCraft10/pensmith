// hooks/session-context.ts
//
// Builds the model context the SessionStart hook hands Claude when a session
// opens in a paper workspace. The next step comes from the router, the same
// decision `pensmith next` makes (the paper's goal included: a learning paper
// stops after research), so there is no second state source to drift.
// The text is a few sentences regardless of how many sections the paper has.
//
// A step is named by its verb and arguments, not as a `pensmith ...` command:
// the plugin puts no such command on the Bash tool's PATH. The skill spells
// the command that runs a step (the bundled CLI, by its path), and holds the
// rules for approvals, so the context sends Claude there.

import type { RouterDecision } from '../bin/lib/router.js';
import { closeSessionLog } from '../bin/lib/session-log.js';
import { routeNext } from '../bin/cli/goal-config.js';

// The router takes the state lock; if a long-running pensmith command holds it,
// do not stall session start waiting for it.
const ROUTER_TIMEOUT_MS = 3000;

function safeSlug(slug: string): string {
  return slug.replace(/[^a-z0-9-]/gi, '').slice(0, 60);
}

/** How the context names a step: the verb and arguments the skill's command takes. */
const step = (verbAndArguments: string): string => `the \`${verbAndArguments}\` step`;

/**
 * One sentence naming the next step and the verb that runs it. `stop` is
 * whether the paper's goal stops it after research (routeNext).
 */
export function describeNextStep(d: RouterDecision, stop = false): string {
  switch (d.verb) {
    case 'new':
      return `start the paper with intake (${step('new')})`;
    case 'research':
      return `find and screen sources (${step('research')})`;
    case 'outline':
      return `draft the outline, which the user must approve (${step('outline')})`;
    case 'plan':
      return d.revise
        ? `repair the citation the verifier flagged in section ${d.n} (${safeSlug(d.slug)}), which the user must approve (${step(`plan ${d.n} --revise`)})`
        : `plan section ${d.n} (${safeSlug(d.slug)}) (${step(`plan ${d.n}`)})`;
    case 'write':
      return d.force
        ? `draft section ${d.n} (${safeSlug(d.slug)}) again (${step(`write ${d.n} --force`)})`
        : `draft section ${d.n} (${safeSlug(d.slug)}) (${step(`write ${d.n}`)})`;
    case 'verify':
      return `verify the citations in section ${d.n} (${safeSlug(d.slug)}) (${step(`verify ${d.n}`)})`;
    case 'compile':
      return `compile the verified sections into one draft (${step('compile')})`;
    case 'done':
      return `run the final audit and export, which the user must confirm (${step('done')})`;
    case 'status':
      if (d.reason === 'done') {
        // A learning paper is through once research is done; say so, not that it is complete.
        return stop
          ? `nothing more: research is done, and this paper stops after research (${step('status')} summarises it)`
          : `nothing: the paper is complete (${step('status')} summarises it)`;
      }
      return d.section
        ? `look at section ${d.section.n} (${safeSlug(d.section.slug)}), which needs attention (${step('status')})`
        : `look at the workspace, which needs attention (${step('status')})`;
    case 'resume':
      return `continue where the last session stopped (${step('next')})`;
  }
}

async function nextStepWithin(projectDir: string, ms: number): Promise<Awaited<ReturnType<typeof routeNext>> | null> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([routeNext(projectDir), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The additionalContext text for a session that opened in `projectDir`. */
export async function buildSessionContext(projectDir: string): Promise<string> {
  const next = await nextStepWithin(projectDir, ROUTER_TIMEOUT_MS);
  try {
    await closeSessionLog();
  } catch {
    // Logging is best-effort here; never let it block session start.
  }
  return [
    'This project contains a pensmith academic-paper workspace (.paper/).',
    next
      ? `Pensmith's next step is to ${describeNextStep(next.decision, next.stop)}.`
      : 'The `status` step shows the next step.',
    'When the user wants to work on the paper, use the pensmith skill: it gives the command that runs each step (the plugin puts no pensmith command on PATH) and relays the approval questions.',
    'Change paper files through pensmith rather than editing .paper/ by hand, so citation verification stays valid.',
  ].join(' ');
}

// hooks/hook-io.ts — how a hook takes its call from stdin and gives a
// PreToolUse decision, for the hooks on Claude's tools (guard.ts, capture.ts).

export async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  // No time limit of its own: a hook that judged half an input could let a
  // call through. Claude Code's timeout for the hook ends a read that hangs,
  // and where the hook is set to block on failure that blocks the call.
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString('utf8');
}

/** Write `text` to `stream`, then exit with `code` once it has been flushed. */
export function finish(code: number, stream?: NodeJS.WriteStream, text?: string): Promise<never> {
  return new Promise<never>(() => {
    if (stream === undefined || text === undefined) process.exit(code);
    stream.write(text, () => process.exit(code));
  });
}

/** Give a decision on the call about to run: one JSON line on stdout, and exit 0. */
export function decidePreToolUse(permissionDecision: string, permissionDecisionReason: string): Promise<never> {
  const frame = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason } };
  return finish(0, process.stdout, `${JSON.stringify(frame)}\n`);
}

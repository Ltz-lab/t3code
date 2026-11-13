import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ReplySummary } from "@t3tools/contracts";

/**
 * The one place the page reads a thread's reply summary from its shell. The
 * shell does not carry the field on every server yet, so it is read defensively.
 */
export function readThreadReplySummary(shell: EnvironmentThreadShell): ReplySummary | null {
  const summary = (shell as { readonly replySummary?: ReplySummary | null }).replySummary;
  return summary ?? null;
}

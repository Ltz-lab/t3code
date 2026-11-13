import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ReplySummary } from "@t3tools/contracts";

/** Null on servers that do not send summaries yet. */
export function readThreadReplySummary(shell: EnvironmentThreadShell): ReplySummary | null {
  return shell.replySummary ?? null;
}

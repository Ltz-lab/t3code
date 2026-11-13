import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

import { useQuietThreadProjection } from "../../state/entities";
import { Spinner } from "../ui/spinner";
import { Text } from "../ui/text";

/**
 * The newest message of `role`, read from the thread's own detail (already
 * loaded for the chat view) rather than the timeline, so no chat UI mounts.
 * The quiet projection skips streamed reasoning and turn items.
 */
function useLatestMessageText(
  shell: EnvironmentThreadShell,
  role: "user" | "assistant",
  runId: string | null,
): string | null | undefined {
  const thread = useQuietThreadProjection(scopeThreadRef(shell.environmentId, shell.id));
  if (thread === null) return undefined;
  const message = thread.projection.messages.findLast(
    (candidate) =>
      candidate.role === role &&
      (runId === null || candidate.runId === runId) &&
      candidate.text.trim().length > 0,
  );
  return message?.text ?? null;
}

function PlainText({ text }: { text: string }) {
  return (
    <Text variant="body" render={<p className="whitespace-pre-wrap wrap-break-word" />}>
      {text}
    </Text>
  );
}

/** The agent's last message in the latest run, word for word, as plain text. */
export function NeedsYouFullReply({ shell }: { shell: EnvironmentThreadShell }) {
  const text = useLatestMessageText(shell, "assistant", shell.latestRun?.runId ?? null);
  return (
    <div className="flex flex-col gap-2 rounded-card surface-card px-4 py-3.5">
      <Text variant="meta" tone="muted">
        What the agent wrote, word for word
      </Text>
      {text === undefined ? (
        <Spinner size="sm" tone="muted" />
      ) : (
        <PlainText text={text ?? "There is no reply text in this run."} />
      )}
    </div>
  );
}

/** What the user last asked a working thread. */
export function NeedsYouLastAsked({ shell }: { shell: EnvironmentThreadShell }) {
  const text = useLatestMessageText(shell, "user", null);
  if (!text) return null;
  return (
    <div className="flex flex-col gap-1">
      <Text variant="meta" tone="muted">
        You asked
      </Text>
      <Text variant="body" tone="muted" render={<p className="line-clamp-4 wrap-break-word" />}>
        {text}
      </Text>
    </div>
  );
}

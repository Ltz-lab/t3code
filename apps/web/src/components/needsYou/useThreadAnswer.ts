import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";

import { useAcknowledgeThreadWoke } from "../../hooks/useThreadActions";
import { newMessageId } from "../../lib/utils";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { toastManager } from "../ui/toast";

/**
 * Answering a thread from this page counts as reading it, so the thread
 * leaves Needs you only then, never on mere selection.
 */
export function useThreadAnswer(shell: EnvironmentThreadShell) {
  const canOperate = useEnvironmentScope(shell.environmentId, AuthOrchestrationOperateScope);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const rewriteReply = useOrchestrationCommand(threadEnvironment.rewriteReply, {
    reportFailure: false,
  });
  const canRewrite = useAtomValue(
    threadEnvironment.rewriteReply.permissionAtom(shell.environmentId),
  );
  const markVisited = useAcknowledgeThreadWoke();
  const markAnswered = () =>
    markVisited(scopeThreadRef(shell.environmentId, shell.id), new Date().toISOString());

  /** Sends `text` as the user's next message. Rejects when the send fails. */
  const sendMessage = async (text: string) => {
    const result = await startTurn({
      environmentId: shell.environmentId,
      input: {
        threadId: shell.id,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        runtimeMode: shell.runtimeMode,
        interactionMode: shell.interactionMode,
        dispatchMode: "queue",
      },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: "Could not send your reply",
        description: error instanceof Error ? error.message : undefined,
      });
      throw error instanceof Error ? error : new Error("Could not send your reply.");
    }
    markAnswered();
  };

  /** Resolves to the full message for a short answer; rejects when the rewrite fails. */
  const rewriteMessage = async (text: string) => {
    const result = await rewriteReply({
      environmentId: shell.environmentId,
      input: { threadId: shell.id, text },
    });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    return result.value.message;
  };

  return { canOperate, canRewrite, sendMessage, rewriteMessage, markAnswered };
}

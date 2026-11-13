import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  sendApprovalFeedback,
  type ThreadPendingApproval,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";

import { useAcknowledgeThreadWoke } from "../../hooks/useThreadActions";
import { newMessageId } from "../../lib/utils";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { toastManager } from "../ui/toast";
import { typedQuestionAnswers } from "./needsYou.logic";

function reportFailure(error: unknown): never {
  toastManager.add({
    type: "error",
    title: "Could not send your reply",
    description: error instanceof Error ? error.message : undefined,
  });
  throw error instanceof Error ? error : new Error("Could not send your reply.");
}

/**
 * Answering a thread from this page counts as reading it, so the thread
 * leaves Needs you only then, never on mere selection.
 */
export function useThreadAnswer(shell: EnvironmentThreadShell) {
  const canOperate = useEnvironmentScope(shell.environmentId, AuthOrchestrationOperateScope);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const respondToUserInput = useOrchestrationCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const respondToApproval = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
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
    if (result._tag === "Failure") reportFailure(squashAtomCommandFailure(result));
    markAnswered();
  };

  /** Answers the pending question with `text`, word for word. Rejects when the answer fails. */
  const answerQuestion = async (request: ThreadPendingUserInput, text: string) => {
    const answers = typedQuestionAnswers(request, text);
    if (answers === null) reportFailure(new Error("Open the thread to answer this one."));
    const result = await respondToUserInput({
      environmentId: shell.environmentId,
      input: { threadId: shell.id, requestId: request.requestId, answers },
    });
    if (result._tag === "Failure") reportFailure(squashAtomCommandFailure(result));
    markAnswered();
  };

  /** Declines the approval and sends `text` as the reason. Rejects when the decline fails. */
  const declineWithReason = async (approval: ThreadPendingApproval, text: string) => {
    const sent = await sendApprovalFeedback(approval, text, (requestId, decision, feedback) =>
      respondToApproval({
        environmentId: shell.environmentId,
        input: {
          threadId: shell.id,
          requestId,
          decision,
          ...(feedback === undefined ? {} : { feedback }),
        },
      }),
    );
    if (!sent) reportFailure(new Error("The decline did not go through."));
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

  return {
    canOperate,
    canRewrite,
    sendMessage,
    answerQuestion,
    declineWithReason,
    rewriteMessage,
    markAnswered,
  };
}

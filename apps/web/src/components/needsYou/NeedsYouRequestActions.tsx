import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { buildPendingUserInputAnswers } from "@t3tools/client-runtime/state/pending-user-input";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type {
  PendingThreadRequests,
  ThreadPendingApproval,
  ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import type { ProviderApprovalDecision } from "@t3tools/contracts";
import { useState } from "react";

import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import { Text } from "../ui/text";
import { canTapQuestionChoice, canTypeAnswer } from "./needsYou.logic";

type Answered = () => void;

function useRequestResponse(onAnswered: Answered) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (respond: () => Promise<AtomCommandResult<unknown, unknown>>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await respond();
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : "Could not send your answer.");
    } else if (result._tag === "Success") {
      onAnswered();
    }
    setBusy(false);
  };
  return { busy, error, run };
}

function ApprovalButtons({
  shell,
  approval,
  canOperate,
  onAnswered,
  declining,
  onDeclineWithReason,
}: {
  shell: EnvironmentThreadShell;
  approval: ThreadPendingApproval;
  canOperate: boolean;
  onAnswered: Answered;
  declining: boolean;
  onDeclineWithReason: () => void;
}) {
  const respond = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const { busy, error, run } = useRequestResponse(onAnswered);
  const live = approval.responseCapability === "live";
  const decide = (decision: ProviderApprovalDecision) =>
    void run(() =>
      respond({
        environmentId: shell.environmentId,
        input: { threadId: shell.id, requestId: approval.requestId, decision },
      }),
    );
  return (
    <RequestBlock
      prompt={approval.reason ?? "It wants your OK before it goes on."}
      note={live ? null : "It can no longer take an answer here. Open the thread to go on."}
      error={error}
    >
      <Button
        size="standard"
        disabled={!canOperate || !live || busy}
        onClick={() => decide("accept")}
      >
        Approve
      </Button>
      <Button
        size="standard"
        variant="secondary"
        disabled={!canOperate || !live || busy}
        onClick={() => decide("decline")}
      >
        Decline
      </Button>
      {live && approval.supportsFeedback ? (
        <Button
          size="standard"
          variant="secondary"
          disabled={!canOperate || busy || declining}
          onClick={onDeclineWithReason}
        >
          Decline and say why
        </Button>
      ) : null}
    </RequestBlock>
  );
}

function QuestionButtons({
  shell,
  request,
  canOperate,
  onAnswered,
}: {
  shell: EnvironmentThreadShell;
  request: ThreadPendingUserInput;
  canOperate: boolean;
  onAnswered: Answered;
}) {
  const respond = useOrchestrationCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const { busy, error, run } = useRequestResponse(onAnswered);
  const [question] = request.questions;
  const oneTap = canTapQuestionChoice(request);
  if (question === undefined) return null;
  const choose = (value: string) => {
    const answers = buildPendingUserInputAnswers(request.questions, {
      [question.id]: { selectedOptionValues: [value] },
    });
    if (answers === null) return;
    void run(() =>
      respond({
        environmentId: shell.environmentId,
        input: { threadId: shell.id, requestId: request.requestId, answers },
      }),
    );
  };
  return (
    <RequestBlock
      prompt={question.question}
      note={!oneTap && canTypeAnswer(request) ? "Type your answer below." : null}
      error={error}
    >
      {oneTap
        ? question.options.map((option, index) => (
            <Button
              key={option.value ?? option.label}
              size="standard"
              variant={index === 0 ? "default" : "secondary"}
              disabled={!canOperate || busy}
              onClick={() => choose(option.value ?? option.label)}
            >
              {option.label}
            </Button>
          ))
        : null}
    </RequestBlock>
  );
}

function RequestBlock({
  prompt,
  note,
  error,
  children,
}: {
  prompt: string;
  note: string | null;
  error: string | null;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <Text variant="body" render={<p />}>
        {prompt}
      </Text>
      {note === null ? null : (
        <Text variant="meta" tone="muted" render={<p />}>
          {note}
        </Text>
      )}
      <div className="flex flex-wrap gap-2">{children}</div>
      {error === null ? null : (
        <Text variant="meta" tone="destructive" render={<p role="alert" />}>
          {error}
        </Text>
      )}
    </div>
  );
}

/** Approve or decline a waiting approval, or pick an answer to a waiting question, in one tap. */
export function NeedsYouRequestActions({
  shell,
  requests,
  canOperate,
  onAnswered,
  declining,
  onDeclineWithReason,
}: {
  shell: EnvironmentThreadShell;
  requests: PendingThreadRequests | null;
  canOperate: boolean;
  onAnswered: Answered;
  /** The user chose to decline with a reason and is typing it in the composer. */
  declining: boolean;
  onDeclineWithReason: () => void;
}) {
  const approval = requests?.approvals[0];
  const userInput = requests?.userInputs[0];
  if (approval !== undefined) {
    return (
      <ApprovalButtons
        key={approval.requestId}
        shell={shell}
        approval={approval}
        canOperate={canOperate}
        onAnswered={onAnswered}
        declining={declining}
        onDeclineWithReason={onDeclineWithReason}
      />
    );
  }
  if (userInput !== undefined) {
    return (
      <QuestionButtons
        key={userInput.requestId}
        shell={shell}
        request={userInput}
        canOperate={canOperate}
        onAnswered={onAnswered}
      />
    );
  }
  return null;
}

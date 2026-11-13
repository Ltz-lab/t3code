import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { RuntimeRequestId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronUpIcon, ExternalLinkIcon } from "lucide-react";
import { useState } from "react";

import { useDeadlinePassed } from "../../hooks/useDeadline";
import { useProject } from "../../state/entities";
import { environmentThreadDetails } from "../../state/threads";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useProviderEntryByEnvironmentAndInstanceId } from "../CommandPaletteThreadItems";
import { RelativeTime } from "../RelativeTime";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Text } from "../ui/text";
import {
  currentReplySummary,
  needsYouAnswerMode,
  type NeedsYouAnswerMode,
  type NeedsYouEntry,
} from "./needsYou.logic";
import { NeedsYouComposer } from "./NeedsYouComposer";
import { NeedsYouRequestActions } from "./NeedsYouRequestActions";
import { NeedsYouSentNote } from "./NeedsYouSentNote";
import { NeedsYouReplyButtons, NeedsYouSummaryCard } from "./NeedsYouSummaryCard";
import { NeedsYouFullReply, NeedsYouLastAsked } from "./NeedsYouThreadText";
import { readThreadReplySummary } from "./replySummarySource";
import { useThreadAnswer } from "./useThreadAnswer";

/** How long after a run ends the page says a summary is coming before it stops waiting. */
const SUMMARY_WAIT_MS = 2 * 60_000;

const GROUP_BADGES = {
  "needs-you": { label: "Needs you", variant: "warning" },
  working: { label: "Working", variant: "info" },
  done: { label: "Done", variant: "quiet" },
} as const;

function DetailMeta({ entry }: { entry: NeedsYouEntry }) {
  const { shell } = entry;
  const project = useProject(scopeProjectRef(shell.environmentId, shell.projectId));
  const providers = useProviderEntryByEnvironmentAndInstanceId();
  const instanceId = shell.runtime?.providerInstanceId ?? shell.modelSelection.instanceId;
  const providerName =
    shell.runtime?.providerName ??
    providers.get(`${shell.environmentId}:${instanceId}`)?.displayName ??
    instanceId;
  const movedAt = shell.latestRun?.completedAt ?? shell.latestRun?.requestedAt ?? null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      <Text variant="meta" tone="muted" truncate>
        {providerName}
      </Text>
      {project ? (
        <Text variant="meta" tone="muted" truncate>
          {project.title}
        </Text>
      ) : null}
      {movedAt ? (
        <Text variant="meta" tone="dim">
          <RelativeTime timestamp={movedAt} />
        </Text>
      ) : null}
    </div>
  );
}

/** The composer's notice when typed text cannot go anywhere yet. */
function blockedNotice(mode: NeedsYouAnswerMode): string | null {
  switch (mode.kind) {
    case "approval":
      return mode.approval.responseCapability === "live"
        ? "Approve or decline above first."
        : "Open the thread to go on.";
    case "untypeable":
      return mode.tapChoice
        ? "Pick an answer above. This one takes no typed answer."
        : "Open the thread to answer this one.";
    case "loading":
      return "Loading what it asks.";
    default:
      return null;
  }
}

/** One thread in plain words: what happened, what it asks, and ways to answer. */
export function NeedsYouDetail({
  entry,
  active,
  onAnswered,
}: {
  entry: NeedsYouEntry;
  /** The page's pane is on screen. */
  active: boolean;
  /** The user answered this thread from the page. */
  onAnswered: () => void;
}) {
  const { shell } = entry;
  const navigate = useNavigate();
  const {
    canOperate,
    canRewrite,
    sendMessage,
    answerQuestion,
    declineWithReason,
    rewriteMessage,
    markAnswered,
  } = useThreadAnswer(shell);
  const [fullReplyOpen, setFullReplyOpen] = useState(false);
  const [declining, setDeclining] = useState<RuntimeRequestId | null>(null);
  const [sent, setSent] = useState<{ message: string; count: number } | null>(null);
  const requests = useAtomValue(
    environmentThreadDetails.pendingRequestsAtom(scopeThreadRef(shell.environmentId, shell.id)),
  );
  const summary = currentReplySummary(shell, readThreadReplySummary(shell));
  const working = entry.group === "working";
  const completedAtMs = shell.latestRun?.completedAt
    ? Date.parse(shell.latestRun.completedAt)
    : Number.NaN;
  const summaryDeadlinePassed = useDeadlinePassed(
    Number.isNaN(completedAtMs) ? null : completedAtMs + SUMMARY_WAIT_MS,
  );
  const summaryWaitOver = Number.isNaN(completedAtMs) || summaryDeadlinePassed;
  const latestReply =
    shell.source.latestVisibleMessage?.role === "assistant"
      ? shell.source.latestVisibleMessage.text.trim()
      : "";
  const hasRequest = shell.hasPendingApprovals || shell.hasPendingUserInput;
  const mode = needsYouAnswerMode(hasRequest, requests);
  const decliningApproval =
    mode.kind === "approval" && declining === mode.approval.requestId ? mode.approval : null;
  const badge = GROUP_BADGES[entry.group];
  const answered = (message: string) => {
    setSent((previous) => ({ message, count: (previous?.count ?? 0) + 1 }));
    onAnswered();
  };
  const send = async (text: string) => {
    await sendMessage(text);
    answered(text);
  };
  const composer =
    decliningApproval !== null
      ? {
          disabled: !canOperate,
          notice: "Say why you are declining. It goes with the decline.",
          placeholder: "Why not?",
          sendLabel: "Decline and send",
          onSend: async (text: string) => {
            await declineWithReason(decliningApproval, text);
            answered(text);
          },
          rewrite: null,
        }
      : mode.kind === "question"
        ? {
            disabled: !canOperate,
            notice: "What you type answers the question above, word for word.",
            placeholder: "Type your answer",
            sendLabel: "Send answer",
            onSend: async (text: string) => {
              await answerQuestion(mode.request, text);
              answered(text);
            },
            rewrite: null,
          }
        : {
            disabled: !canOperate || mode.kind !== "reply",
            notice: blockedNotice(mode),
            placeholder: "Tell it what to do next",
            sendLabel: "Send reply",
            onSend: send,
            rewrite: canRewrite ? rewriteMessage : null,
          };
  const openThread = () => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(shell.environmentId, shell.id)),
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-5 pb-6">
        <header className="flex flex-col gap-1.5">
          <DetailMeta entry={entry} />
          <div className="flex min-w-0 items-center gap-2.5">
            <Text variant="title" render={<h2 className="min-w-0 wrap-break-word" />}>
              {shell.title}
            </Text>
            <Badge variant={badge.variant} size="lg">
              {badge.label}
            </Badge>
          </div>
        </header>

        {working ? (
          <div className="flex flex-col gap-3">
            <Text variant="body" tone="muted" render={<p />}>
              It is working on this now. You can read on when it stops.
            </Text>
            <NeedsYouLastAsked shell={shell} />
          </div>
        ) : summary !== null ? (
          <>
            <NeedsYouSummaryCard summary={summary} />
            {mode.kind === "reply" && summary.requestId === null ? (
              <NeedsYouReplyButtons
                key={summary.runId}
                replies={summary.replies}
                disabled={!canOperate}
                onSend={send}
              />
            ) : null}
          </>
        ) : (
          <div className="flex flex-col gap-1.5">
            <Text variant="meta" tone="muted">
              Latest reply
            </Text>
            <Text
              variant="body"
              render={<p className="line-clamp-8 whitespace-pre-wrap wrap-break-word" />}
            >
              {latestReply || "No reply yet."}
            </Text>
            {summaryWaitOver ? null : (
              <Text variant="meta" tone="dim" render={<p />}>
                Summary on its way
              </Text>
            )}
          </div>
        )}

        {hasRequest ? (
          <NeedsYouRequestActions
            shell={shell}
            requests={requests}
            canOperate={canOperate}
            onAnswered={() => {
              markAnswered();
              onAnswered();
            }}
            declining={decliningApproval !== null}
            onDeclineWithReason={() =>
              setDeclining(mode.kind === "approval" ? mode.approval.requestId : null)
            }
          />
        ) : null}

        <Collapsible open={fullReplyOpen} onOpenChange={setFullReplyOpen}>
          <div className="flex flex-wrap items-center gap-2">
            {working ? null : (
              <CollapsibleTrigger variant="muted">
                {fullReplyOpen ? (
                  <ChevronUpIcon aria-hidden className="size-3.5" />
                ) : (
                  <ChevronDownIcon aria-hidden className="size-3.5" />
                )}
                {fullReplyOpen ? "Hide full reply" : "Show full reply"}
              </CollapsibleTrigger>
            )}
            <Button size="xs" variant="ghost-muted" onClick={openThread}>
              <ExternalLinkIcon />
              Open thread
            </Button>
          </div>
          {working ? null : (
            <CollapsiblePanel>
              <div className="pt-2">
                <NeedsYouFullReply shell={shell} />
              </div>
            </CollapsiblePanel>
          )}
        </Collapsible>
      </div>
      <div className="sticky bottom-0 mx-auto mt-auto w-full max-w-2xl px-5 pb-5">
        <NeedsYouComposer
          environmentId={shell.environmentId}
          ownerKey={`${shell.environmentId}:${shell.id}`}
          active={active}
          {...composer}
          noticeAction={
            decliningApproval === null ? null : (
              <Button size="xs" variant="ghost-muted" onClick={() => setDeclining(null)}>
                Cancel
              </Button>
            )
          }
          footer={
            sent === null ? null : <NeedsYouSentNote key={sent.count} message={sent.message} />
          }
        />
      </div>
    </div>
  );
}

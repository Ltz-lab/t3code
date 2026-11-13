import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronUpIcon, ExternalLinkIcon } from "lucide-react";
import { useState } from "react";

import { useDeadlinePassed } from "../../hooks/useDeadline";
import { useProject } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useProviderEntryByEnvironmentAndInstanceId } from "../CommandPaletteThreadItems";
import { RelativeTime } from "../RelativeTime";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Text } from "../ui/text";
import { currentReplySummary, type NeedsYouEntry } from "./needsYou.logic";
import { NeedsYouComposer } from "./NeedsYouComposer";
import { NeedsYouRequestActions } from "./NeedsYouRequestActions";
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
  const { canOperate, canRewrite, sendMessage, rewriteMessage, markAnswered } =
    useThreadAnswer(shell);
  const [fullReplyOpen, setFullReplyOpen] = useState(false);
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
  const badge = GROUP_BADGES[entry.group];
  const send = async (text: string) => {
    await sendMessage(text);
    onAnswered();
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
            <NeedsYouReplyButtons
              key={`${summary.runId}:${summary.requestId ?? ""}`}
              replies={summary.replies}
              disabled={!canOperate}
              onSend={send}
            />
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
            canOperate={canOperate}
            onAnswered={() => {
              markAnswered();
              onAnswered();
            }}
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
          disabled={!canOperate}
          onSend={send}
          rewrite={canRewrite ? rewriteMessage : null}
        />
      </div>
    </div>
  );
}

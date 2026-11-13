import { useState } from "react";

import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { ContentButton, InlineButton } from "../ui/button";
import { StatusDot } from "../ui/status-dot";
import { Text } from "../ui/text";
import {
  currentReplySummary,
  NEEDS_YOU_DONE_PREVIEW_COUNT,
  type NeedsYouEntry,
  type NeedsYouGroups,
  type NeedsYouReason,
} from "./needsYou.logic";
import { readThreadReplySummary } from "./replySummarySource";

const REASON_LINES: Record<NeedsYouReason, string> = {
  approval: "Wants your OK",
  question: "Has a question for you",
  guest: "A guest is waiting on you",
  plan: "Has a plan for you to check",
  failed: "Stopped with an error",
  limited: "Hit a usage limit",
  finished: "Finished",
};

export function needsYouEntryKey(entry: NeedsYouEntry): string {
  return `${entry.shell.environmentId}:${entry.shell.id}`;
}

function rowLine(entry: NeedsYouEntry): string {
  const summary = currentReplySummary(entry.shell, readThreadReplySummary(entry.shell));
  if (entry.group === "needs-you") {
    return (
      summary?.whatYouNeedToDo ??
      (entry.reason === null ? null : REASON_LINES[entry.reason]) ??
      "Needs you"
    );
  }
  if (entry.group === "working") return "Working";
  return summary?.whatHappened ?? "Done";
}

function rowDot(entry: NeedsYouEntry) {
  if (entry.group === "working") return "info" as const;
  if (entry.group === "done") return "neutral" as const;
  return entry.reason === "failed" || entry.reason === "limited"
    ? ("danger" as const)
    : ("warning" as const);
}

function NeedsYouRow({
  entry,
  selected,
  onSelect,
}: {
  entry: NeedsYouEntry;
  selected: boolean;
  onSelect: (entry: NeedsYouEntry) => void;
}) {
  return (
    <li className={cn("rounded-row", selected && "bg-selection-subtle")}>
      <ContentButton
        variant="inset-row-multiline"
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelect(entry)}
      >
        <span className="flex w-3 shrink-0 justify-center self-start pt-2">
          <StatusDot tone={rowDot(entry)} size="md" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <Text variant="label" truncate>
            {entry.shell.title}
          </Text>
          <Text variant="meta" tone="muted" truncate>
            {rowLine(entry)}
          </Text>
        </span>
      </ContentButton>
    </li>
  );
}

function GroupHeader({ label, count, loud }: { label: string; count: number; loud?: boolean }) {
  return (
    <div className="flex h-7 items-center gap-2 px-2">
      <h2 className={cn("text-meta", loud ? "text-warning-foreground" : "text-muted-foreground")}>
        {label}
      </h2>
      {loud && count > 0 ? (
        <Badge variant="warning" size="sm">
          {count}
        </Badge>
      ) : (
        <Text variant="meta" tone="dim" numeric>
          {count}
        </Text>
      )}
    </div>
  );
}

/** Needs you first and loudest, then Working, then the most recent Done. */
export function NeedsYouList({
  groups,
  selectedKey,
  onSelect,
}: {
  groups: NeedsYouGroups;
  selectedKey: string | null;
  onSelect: (entry: NeedsYouEntry) => void;
}) {
  const [showAllDone, setShowAllDone] = useState(false);
  const done = showAllDone ? groups.done : groups.done.slice(0, NEEDS_YOU_DONE_PREVIEW_COUNT);
  const rows = (entries: ReadonlyArray<NeedsYouEntry>) => (
    <ul className="flex flex-col gap-0.5">
      {entries.map((entry) => (
        <NeedsYouRow
          key={needsYouEntryKey(entry)}
          entry={entry}
          selected={needsYouEntryKey(entry) === selectedKey}
          onSelect={onSelect}
        />
      ))}
    </ul>
  );
  return (
    <div className="flex flex-col gap-5">
      <section
        aria-label="Needs you"
        className="flex flex-col gap-1 rounded-card bg-warning-tint p-1.5"
      >
        <GroupHeader label="Needs you" count={groups.needsYou.length} loud />
        {groups.needsYou.length > 0 ? (
          rows(groups.needsYou)
        ) : (
          <Text variant="meta" tone="muted" render={<p className="px-2 pb-1.5" />}>
            Nothing needs you right now.
          </Text>
        )}
      </section>
      {groups.working.length > 0 ? (
        <section aria-label="Working" className="flex flex-col gap-1 px-1.5">
          <GroupHeader label="Working" count={groups.working.length} />
          {rows(groups.working)}
        </section>
      ) : null}
      {groups.done.length > 0 ? (
        <section aria-label="Done" className="flex flex-col gap-1 px-1.5">
          <GroupHeader label="Done" count={groups.done.length} />
          {rows(done)}
          {groups.done.length > NEEDS_YOU_DONE_PREVIEW_COUNT ? (
            <div className="px-2 pt-1">
              <InlineButton tone="muted" onClick={() => setShowAllDone((value) => !value)}>
                <Text variant="meta" tone="inherit">
                  {showAllDone ? "Show fewer" : `Show all ${groups.done.length}`}
                </Text>
              </InlineButton>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

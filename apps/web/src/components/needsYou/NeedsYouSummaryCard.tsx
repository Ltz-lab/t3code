import type { ReplySummary } from "@t3tools/contracts";
import { HandIcon, SparklesIcon, TriangleAlertIcon, type LucideIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Text } from "../ui/text";

const BLOCK_TONES = {
  plain: { block: "", label: "text-muted-foreground", icon: "text-muted-foreground" },
  ask: {
    block: "bg-warning-tint",
    label: "text-warning-foreground",
    icon: "text-warning-foreground",
  },
  risk: { block: "bg-error-tint", label: "text-error-foreground", icon: "text-error-foreground" },
} as const;

function SummaryBlock({
  icon: Icon,
  label,
  tone,
  children,
}: {
  icon: LucideIcon;
  label: string;
  tone: keyof typeof BLOCK_TONES;
  children: ReactNode;
}) {
  const classes = BLOCK_TONES[tone];
  return (
    <section aria-label={label} className={cn("flex gap-3 px-4 py-3.5", classes.block)}>
      <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", classes.icon)} />
      <div className="flex min-w-0 flex-col gap-1">
        <h3 className={cn("text-meta", classes.label)}>{label}</h3>
        <Text variant="body" render={<p className="wrap-break-word" />}>
          {children}
        </Text>
      </div>
    </section>
  );
}

/** The plain-words summary of the latest reply: what happened, what it asks, what is risky. */
export function NeedsYouSummaryCard({ summary }: { summary: ReplySummary }) {
  return (
    <div className="flex flex-col divide-y divide-border overflow-hidden rounded-card surface-card">
      <SummaryBlock icon={SparklesIcon} label="What happened" tone="plain">
        {summary.whatHappened}
      </SummaryBlock>
      {summary.whatYouNeedToDo === null ? null : (
        <SummaryBlock icon={HandIcon} label="What you need to do" tone="ask">
          {summary.whatYouNeedToDo}
        </SummaryBlock>
      )}
      {summary.watchOut === null ? null : (
        <SummaryBlock icon={TriangleAlertIcon} label="Watch out" tone="risk">
          {summary.watchOut}
        </SummaryBlock>
      )}
    </div>
  );
}

/**
 * One-tap answers. Each button shows its short label, with the full message it
 * sends written under it. A tap locks every button, so a second tap cannot send
 * twice; a failed send unlocks them.
 */
export function NeedsYouReplyButtons({
  replies,
  disabled,
  onSend,
}: {
  replies: ReplySummary["replies"];
  disabled: boolean;
  onSend: (message: string) => Promise<void>;
}) {
  const idPrefix = useId();
  const [tapped, setTapped] = useState(false);
  if (replies.length === 0) return null;
  const send = (message: string) => {
    if (disabled || tapped) return;
    setTapped(true);
    onSend(message).catch(() => setTapped(false));
  };
  return (
    <ul className="flex flex-col gap-3">
      {replies.map((reply, index) => (
        <li key={reply.label} className="flex flex-col items-start gap-1">
          <Button
            size="standard"
            variant={index === 0 ? "default" : "secondary"}
            disabled={disabled || tapped}
            aria-describedby={`${idPrefix}-${index}`}
            onClick={() => send(reply.message)}
          >
            {reply.label}
          </Button>
          <Text
            variant="body"
            tone="muted"
            render={
              <p id={`${idPrefix}-${index}`} className="whitespace-pre-wrap wrap-break-word" />
            }
          >
            {reply.message}
          </Text>
        </li>
      ))}
    </ul>
  );
}

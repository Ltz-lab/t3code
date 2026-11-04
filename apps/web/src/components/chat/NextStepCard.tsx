import type { NextStepCard as NextStepCardData } from "@t3tools/shared/nextStep";
import { CheckIcon, CircleDotIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";

/** An agent's hand-back: a summary line, what finished, what waits on the user, and reply buttons. */
export function NextStepCard(props: {
  readonly card: NextStepCardData;
  readonly onSend: ((text: string) => Promise<void>) | undefined;
}) {
  const { card, onSend } = props;
  const [sent, setSent] = useState<string | null>(null);
  const send = (message: string) => {
    if (onSend === undefined || sent !== null) return;
    setSent(message);
    onSend(message).catch(() => setSent(null));
  };
  return (
    <div className="flex flex-col gap-2 rounded-card surface-card px-4 py-3">
      <p className="text-label text-foreground">{card.summary}</p>
      {card.done.length + card.waiting.length > 0 ? (
        <ul className="flex flex-col gap-1 text-meta">
          {card.done.map((line) => (
            <li key={`done:${line}`} className="flex items-start gap-2 text-muted-foreground">
              <CheckIcon
                aria-label="Done"
                className="mt-0.5 size-3.5 shrink-0 text-success-foreground"
              />
              {line}
            </li>
          ))}
          {card.waiting.map((line) => (
            <li key={`waiting:${line}`} className="flex items-start gap-2 text-foreground">
              <CircleDotIcon
                aria-label="Needs you"
                className="mt-0.5 size-3.5 shrink-0 text-warning-foreground"
              />
              {line}
            </li>
          ))}
        </ul>
      ) : null}
      {card.actions.length > 0 ? (
        <div className="flex flex-wrap gap-2 pt-1">
          {card.actions.map((action, index) => (
            <Button
              key={action.label}
              size="standard"
              variant={index === 0 ? "default" : "secondary"}
              disabled={onSend === undefined || sent !== null}
              title={action.message}
              onClick={() => send(action.message)}
            >
              {action.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

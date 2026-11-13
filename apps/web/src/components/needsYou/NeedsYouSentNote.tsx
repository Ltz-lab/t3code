import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { useState } from "react";

import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Text } from "../ui/text";

/** A quiet "Sent" line that opens to the exact message that went to the agent. */
export function NeedsYouSentNote({ message }: { message: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="flex items-center gap-1">
        <Text variant="meta" tone="muted">
          Sent
        </Text>
        <CollapsibleTrigger variant="muted">
          {open ? (
            <ChevronUpIcon aria-hidden className="size-3.5" />
          ) : (
            <ChevronDownIcon aria-hidden className="size-3.5" />
          )}
          Show what was sent
        </CollapsibleTrigger>
      </div>
      <CollapsiblePanel>
        <Text
          variant="body"
          render={<p className="px-2 pt-1 whitespace-pre-wrap wrap-break-word" />}
        >
          {message}
        </Text>
      </CollapsiblePanel>
    </Collapsible>
  );
}

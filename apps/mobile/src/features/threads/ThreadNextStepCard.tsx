import { CommandId, MessageId, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import type { NextStepCard } from "@t3tools/shared/nextStep";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { uuidv4 } from "../../lib/uuid";
import { enqueueThreadOutboxMessage } from "../../state/thread-outbox";

const nowIso = () => new Date().toISOString();

/** An agent's hand-back: a summary line, what finished, what waits on the user, and reply buttons. */
export function ThreadNextStepCard(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly card: NextStepCard;
}) {
  const { card } = props;
  const [sent, setSent] = useState(false);
  const send = (text: string) => {
    if (sent) return;
    setSent(true);
    enqueueThreadOutboxMessage({
      environmentId: props.environmentId,
      threadId: props.threadId,
      messageId: MessageId.make(uuidv4()),
      commandId: CommandId.make(uuidv4()),
      text,
      attachments: [],
      dispatchMode: "queue",
      createdAt: nowIso(),
    }).catch(() => setSent(false));
  };
  return (
    <View className="mb-3 gap-2 rounded-[20px] border border-border bg-card-alt p-4">
      <Text className="font-t3-bold text-base text-foreground">{card.summary}</Text>
      {card.done.map((line) => (
        <Text key={`done:${line}`} className="text-sm text-foreground-muted">
          ✓ {line}
        </Text>
      ))}
      {card.waiting.map((line) => (
        <Text key={`waiting:${line}`} className="text-sm text-foreground">
          • {line}
        </Text>
      ))}
      {card.actions.length > 0 ? (
        <View className="flex-row flex-wrap gap-2 pt-1">
          {card.actions.map((action, index) => (
            <Button
              key={action.label}
              label={action.label}
              tone={index === 0 ? "primary" : "secondary"}
              disabled={sent}
              onPress={() => send(action.message)}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

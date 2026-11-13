import type { EnvironmentId } from "@t3tools/contracts";
import { ArrowUpIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { TextFieldSpeechControls, useTextFieldSpeech } from "~/speech/useTextFieldSpeech";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";

/**
 * The single path a typed reply takes to the thread. A later step that
 * rewrites the text before sending belongs here.
 */
function sendComposerReply(text: string, send: (text: string) => Promise<void>) {
  return send(text);
}

/** Type or say a reply to the selected thread. */
export function NeedsYouComposer({
  environmentId,
  ownerKey,
  active,
  disabled,
  onSend,
}: {
  environmentId: EnvironmentId;
  /** Names the thread, so dictation for one thread never lands in another. */
  ownerKey: string;
  /** The page's pane is on screen. */
  active: boolean;
  disabled: boolean;
  onSend: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const speech = useTextFieldSpeech({
    environmentId,
    ownerKey: JSON.stringify(["needs-you-reply", ownerKey]),
    text,
    textareaRef,
    onTextChange: setText,
    disabled: !active || disabled || sending,
  });
  const { cancel } = speech;
  const closeSetup = speech.setup.setOpen;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release microphone capture and its setup dialog when the page leaves the screen.
  useEffect(() => {
    if (!active) {
      cancel();
      closeSetup(false);
    }
  }, [active, cancel, closeSetup]);

  const trimmed = text.trim();
  const blocked = disabled || sending || trimmed.length === 0 || speech.blocksSubmission;
  const submit = async () => {
    if (blocked) return;
    setSending(true);
    const sent = await sendComposerReply(trimmed, onSend).then(
      () => true,
      () => false,
    );
    if (sent) setText("");
    setSending(false);
  };

  return (
    <div className="flex flex-col gap-1 rounded-card surface-card p-2 text-prompt text-foreground">
      <Textarea
        ref={textareaRef}
        unstyled
        disabled={disabled || sending}
        readOnly={speech.freezesEditor}
        value={text}
        rows={2}
        placeholder="Tell it what to do next"
        aria-label="Your reply"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
            event.preventDefault();
            if (!event.repeat) void submit();
          }
        }}
      />
      <div className="flex items-center gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
          <TextFieldSpeechControls speech={speech} disabled={disabled || sending} />
        </div>
        <Button
          size="icon-sm-pill"
          aria-label="Send reply"
          disabled={blocked}
          onClick={() => void submit()}
        >
          <ArrowUpIcon />
        </Button>
      </div>
    </div>
  );
}

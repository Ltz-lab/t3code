import type { EnvironmentId } from "@t3tools/contracts";
import { ArrowUpIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { TextFieldSpeechControls, useTextFieldSpeech } from "~/speech/useTextFieldSpeech";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Text } from "../ui/text";
import { Textarea } from "../ui/textarea";

/**
 * The single path a typed reply takes to the thread. Returns the message that
 * was sent. A failed rewrite sends the user's own text, so it never blocks an answer.
 */
async function sendComposerReply(
  text: string,
  options: {
    rewrite: ((text: string) => Promise<string>) | null;
    asTyped: boolean;
    send: (text: string) => Promise<void>;
    onRewriting: () => void;
  },
) {
  let message = text;
  if (options.rewrite !== null && !options.asTyped) {
    options.onRewriting();
    const rewritten = await options.rewrite(text).catch(() => text);
    if (rewritten.trim().length > 0) message = rewritten;
  }
  await options.send(message);
  return message;
}

/** Type or say a reply to the selected thread. */
export function NeedsYouComposer({
  environmentId,
  ownerKey,
  active,
  disabled,
  onSend,
  rewrite,
}: {
  environmentId: EnvironmentId;
  /** Names the thread, so dictation for one thread never lands in another. */
  ownerKey: string;
  /** The page's pane is on screen. */
  active: boolean;
  disabled: boolean;
  onSend: (text: string) => Promise<void>;
  /** Turns a short answer into the full message; null when the server does not allow it. */
  rewrite: ((text: string) => Promise<string>) | null;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [rewriting, setRewriting] = useState(false);
  const [asTyped, setAsTyped] = useState(false);
  const [sent, setSent] = useState<{ ownerKey: string; message: string } | null>(null);
  const [sentOpen, setSentOpen] = useState(false);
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
    const message = await sendComposerReply(trimmed, {
      rewrite,
      asTyped,
      send: onSend,
      onRewriting: () => setRewriting(true),
    }).catch(() => null);
    if (message !== null) {
      setText("");
      setAsTyped(false);
      setSent({ ownerKey, message });
      setSentOpen(false);
    }
    setRewriting(false);
    setSending(false);
  };
  const sentMessage = sent?.ownerKey === ownerKey ? sent.message : null;

  return (
    <div className="flex flex-col gap-1 rounded-card surface-card p-2 text-prompt text-foreground">
      <Textarea
        ref={textareaRef}
        unstyled
        disabled={disabled || sending}
        readOnly={speech.freezesEditor || rewriting}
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
        {rewrite === null ? null : (
          <label className="flex cursor-pointer items-center gap-1.5">
            <Switch
              size="sm"
              checked={asTyped}
              disabled={disabled || sending}
              onCheckedChange={setAsTyped}
              aria-label="Send as typed"
            />
            <Text variant="meta" tone="muted">
              Send as typed
            </Text>
          </label>
        )}
        <Button
          size="icon-sm-pill"
          aria-label="Send reply"
          aria-busy={sending}
          disabled={blocked}
          onClick={() => void submit()}
        >
          {rewriting ? <Spinner /> : <ArrowUpIcon />}
        </Button>
      </div>
      {sentMessage === null ? null : (
        <Collapsible open={sentOpen} onOpenChange={setSentOpen}>
          <div className="flex items-center gap-1">
            <Text variant="meta" tone="muted">
              Sent
            </Text>
            <CollapsibleTrigger variant="muted">
              {sentOpen ? (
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
              {sentMessage}
            </Text>
          </CollapsiblePanel>
        </Collapsible>
      )}
    </div>
  );
}

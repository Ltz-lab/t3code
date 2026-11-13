import type { EnvironmentId } from "@t3tools/contracts";
import { ArrowUpIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { TextFieldSpeechControls, useTextFieldSpeech } from "~/speech/useTextFieldSpeech";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Text } from "../ui/text";
import { Textarea } from "../ui/textarea";

/**
 * The single path a typed reply takes to the thread. `send` gets the final
 * message. A failed rewrite sends the user's own text, so it never blocks an answer.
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
}

/** Type or say a reply to the selected thread. */
export function NeedsYouComposer({
  environmentId,
  ownerKey,
  active,
  disabled,
  notice = null,
  noticeAction = null,
  footer = null,
  placeholder = "Tell it what to do next",
  sendLabel = "Send reply",
  onSend,
  rewrite,
}: {
  environmentId: EnvironmentId;
  /** Names the thread, so dictation for one thread never lands in another. */
  ownerKey: string;
  /** The page's pane is on screen. */
  active: boolean;
  disabled: boolean;
  /** One short line above the field: where the text goes, or why it is off. */
  notice?: string | null;
  /** A control beside the notice, such as a way back out of the current mode. */
  noticeAction?: ReactNode;
  /** Shown under the controls, such as what the last answer sent. */
  footer?: ReactNode;
  placeholder?: string;
  sendLabel?: string;
  onSend: (text: string) => Promise<void>;
  /** Turns a short answer into the full message; null when the server does not allow it. */
  rewrite: ((text: string) => Promise<string>) | null;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [rewriting, setRewriting] = useState(false);
  const [asTyped, setAsTyped] = useState(false);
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
    const sent = await sendComposerReply(trimmed, {
      rewrite,
      asTyped,
      send: onSend,
      onRewriting: () => setRewriting(true),
    }).then(
      () => true,
      () => false,
    );
    if (sent) {
      setText("");
      setAsTyped(false);
    }
    setRewriting(false);
    setSending(false);
  };

  return (
    <div className="flex flex-col gap-1 rounded-card surface-card p-2 text-prompt text-foreground">
      {notice === null ? null : (
        <div className="flex flex-wrap items-center gap-2 px-1">
          <Text variant="meta" tone="muted" render={<p />}>
            {notice}
          </Text>
          {noticeAction}
        </div>
      )}
      <Textarea
        ref={textareaRef}
        unstyled
        disabled={disabled || sending}
        readOnly={speech.freezesEditor || rewriting}
        value={text}
        rows={2}
        placeholder={placeholder}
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
          aria-label={sendLabel}
          aria-busy={sending}
          disabled={blocked}
          onClick={() => void submit()}
        >
          {rewriting ? <Spinner /> : <ArrowUpIcon />}
        </Button>
      </div>
      {footer}
    </div>
  );
}

// Fork-only: the live Discord feed panel. The server relays the feed (contracts/discordFeed.ts);
// this reads its snapshot, pages older history on demand, and sends, reacts and fires bot triggers.
import type {
  DiscordFeedActionInput,
  DiscordFeedBot,
  DiscordFeedBotMode,
  DiscordFeedMessage,
  DiscordFeedState,
  EnvironmentId,
} from "@t3tools/contracts";
import { compareMessageIds } from "@t3tools/client-runtime/state/discordFeed";
import { useGT } from "gt-react";
import {
  ArrowDownIcon,
  CornerUpLeftIcon,
  HashIcon,
  LoaderCircleIcon,
  SendIcon,
  SettingsIcon,
  SmilePlusIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { discordFeedEnvironment } from "../../state/discordFeed";
import { useEnvironmentQuery } from "../../state/query";
import { readTextFromClipboard } from "../../hooks/useCopyToClipboard";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { DiscordMarkup, type DiscordMarkupContext } from "./discordMarkup";

const QUICK_REACTIONS = ["👍", "😂", "💀", "🔥", "❤️", "👀"];
const GROUP_WINDOW_MS = 5 * 60_000;
const ACTIVE_CHANNEL_KEY = "t3.discordFeed.activeChannel";
const BOT_MODE_KEY = "t3.discordFeed.botMode";

type Target = "chat" | string; // "chat" or a bot key

const timeFormatter = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dayFormatter = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
});

function messageTime(message: DiscordFeedMessage): number {
  return message.timestamp ? Date.parse(message.timestamp) : 0;
}

function formatTime(ms: number): string {
  if (!ms) return "";
  const date = new Date(ms);
  const today = new Date();
  return date.toDateString() === today.toDateString()
    ? timeFormatter.format(date)
    : `${dayFormatter.format(date)} ${timeFormatter.format(date)}`;
}

function readStored(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string) {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // Storage may be unavailable; the choice only lasts this session then.
  }
}

export function DiscordFeedPanel(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const { environmentId } = props;
  const feedSettings = useEnvironmentSettings(environmentId, (settings) => settings.discordFeed);
  const query = useEnvironmentQuery(discordFeedEnvironment.feed({ environmentId, input: null }));
  const state = query.data;
  const [editingSettings, setEditingSettings] = useState(false);

  const configured = feedSettings.url.trim() !== "" && feedSettings.token !== "";
  if (!configured || editingSettings) {
    return (
      <DiscordFeedSetup
        environmentId={environmentId}
        url={feedSettings.url}
        hasToken={feedSettings.token !== ""}
        onDone={configured ? () => setEditingSettings(false) : undefined}
      />
    );
  }
  if (state === null) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-muted-foreground text-sm">
        <LoaderCircleIcon className="size-4 animate-spin" />
        {query.error ?? gt`Connecting to the Discord feed…`}
      </div>
    );
  }
  return (
    <DiscordFeedView
      environmentId={environmentId}
      state={state}
      onEditSettings={() => setEditingSettings(true)}
    />
  );
}

function DiscordFeedSetup(props: {
  readonly environmentId: EnvironmentId;
  readonly url: string;
  readonly hasToken: boolean;
  readonly onDone: (() => void) | undefined;
}) {
  const gt = useGT();
  const updateSettings = useUpdateEnvironmentSettings(props.environmentId);
  const [url, setUrl] = useState(props.url || "http://mothership:8823");
  const [token, setToken] = useState("");
  const save = () => {
    updateSettings(
      {
        discordFeed: {
          url: url.trim(),
          ...(token.trim() ? { token: token.trim() } : {}),
        },
      },
      { onSaved: () => props.onDone?.() },
    );
  };
  return (
    <div className="flex h-full flex-col items-center justify-center p-6">
      <form
        className="grid w-full max-w-sm gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <div className="flex items-center gap-2 font-medium text-sm">
          <HashIcon className="size-4" />
          {gt`Connect the Discord feed`}
        </div>
        <p className="text-muted-foreground text-xs">
          {gt`The feed service on mothership streams #bjoc and #bot-commands. Its token is the bots' control token (~/services/shared/control-token).`}
        </p>
        <Input
          aria-label={gt`Feed URL`}
          placeholder="http://mothership:8823"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
        <Input
          aria-label={gt`Token`}
          type="password"
          placeholder={props.hasToken ? gt`Token saved (leave empty to keep it)` : gt`Token`}
          value={token}
          onChange={(event) => setToken(event.target.value)}
        />
        <div className="flex justify-end gap-2">
          {props.onDone ? (
            <Button type="button" size="sm" variant="ghost" onClick={props.onDone}>
              {gt`Cancel`}
            </Button>
          ) : null}
          <Button
            type="submit"
            size="sm"
            disabled={url.trim() === "" || (!props.hasToken && token.trim() === "")}
          >
            {gt`Connect`}
          </Button>
        </div>
      </form>
    </div>
  );
}

function DiscordFeedView(props: {
  readonly environmentId: EnvironmentId;
  readonly state: DiscordFeedState;
  readonly onEditSettings: () => void;
}) {
  const gt = useGT();
  const { environmentId, state } = props;
  const runAction = useAtomCommand(discordFeedEnvironment.action, { reportFailure: true });
  const runHistory = useAtomCommand(discordFeedEnvironment.history, { reportFailure: true });

  const [activeChannel, setActiveChannel] = useState<string>(
    () => readStored(ACTIVE_CHANNEL_KEY) ?? state.channels[0]?.id ?? "",
  );
  const channelId = state.channels.some((channel) => channel.id === activeChannel)
    ? activeChannel
    : (state.channels[0]?.id ?? "");

  // Older pages fetched on scroll, kept per channel and merged under the live window.
  const [older, setOlder] = useState<Record<string, DiscordFeedMessage[]>>({});
  const [moreOlder, setMoreOlder] = useState<Record<string, boolean>>({});
  const [loadingOlder, setLoadingOlder] = useState(false);

  // Unread markers for the channel not on screen.
  const live = state.messages[channelId] ?? [];
  const latestByChannel: Record<string, string> = Object.fromEntries(
    state.channels.map((channel) => [channel.id, state.messages[channel.id]?.at(-1)?.id ?? ""]),
  );
  const [seenIds, setSeenIds] = useState<Record<string, string>>(() => ({ ...latestByChannel }));

  const messages = mergeMessages(older[channelId] ?? [], live);

  const [replyTo, setReplyTo] = useState<DiscordFeedMessage | null>(null);
  const [target, setTarget] = useState<Target>("chat");
  const [botMode, setBotMode] = useState<DiscordFeedBotMode>(() =>
    readStored(BOT_MODE_KEY) === "silent" ? "silent" : "chat",
  );
  const [draft, setDraft] = useState("");
  const pasteSeenRef = useRef(true);
  const insertIntoDraft = (field: HTMLTextAreaElement, text: string) => {
    const start = field.selectionStart ?? field.value.length;
    const end = field.selectionEnd ?? start;
    setDraft(field.value.slice(0, start) + text + field.value.slice(end));
    const caret = start + text.length;
    requestAnimationFrame(() => field.setSelectionRange(caret, caret));
  };
  const [sending, setSending] = useState(false);

  const blocked = state.account.blocked !== null;
  const ctx: DiscordMarkupContext = {
    mentions: {},
    channels: Object.fromEntries(state.channels.map((channel) => [channel.id, channel.name])),
    selfId: state.selfId,
  };

  const act = async (input: DiscordFeedActionInput) => {
    const result = await runAction({ environmentId, input });
    return result._tag === "Success";
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || sending || !channelId) return;
    setSending(true);
    const ok =
      target === "chat"
        ? await act({
            op: "send",
            channelId,
            content: text,
            ...(replyTo ? { replyTo: replyTo.id } : {}),
          })
        : await act({
            op: "bot",
            bot: target,
            mode: botMode,
            channelId,
            prompt: text,
            ...(replyTo && botMode === "chat" ? { replyTo: replyTo.id } : {}),
          });
    setSending(false);
    if (ok) {
      setDraft("");
      setReplyTo(null);
    }
  };

  const loadOlder = async () => {
    const oldest = messages[0];
    if (!oldest || loadingOlder || moreOlder[channelId] === false) return;
    setLoadingOlder(true);
    const result = await runHistory({
      environmentId,
      input: { channelId, before: oldest.id, limit: 50 },
    });
    setLoadingOlder(false);
    if (result._tag !== "Success") return;
    setOlder((current) => ({
      ...current,
      [channelId]: mergeMessages(result.value.messages, current[channelId] ?? []),
    }));
    setMoreOlder((current) => ({ ...current, [channelId]: result.value.more }));
  };

  // Stable for the memoized rows, so a typing or bot-status update doesn't re-render every message.
  const onReply = useStableCallback((message: DiscordFeedMessage) => setReplyTo(message));
  const onReact = useStableCallback(
    (message: DiscordFeedMessage, emoji: string, remove: boolean) =>
      void act({ op: "react", channelId, messageId: message.id, emoji, remove }),
  );

  const typing = state.typing.filter(
    (entry) => entry.channelId === channelId && entry.userId !== state.selfId,
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-sm">
      <div className="flex items-center gap-1 border-border border-b px-2 py-1.5">
        {state.channels.map((channel) => {
          const unread =
            channel.id !== channelId &&
            latestByChannel[channel.id] !== "" &&
            seenIds[channel.id] !== latestByChannel[channel.id];
          return (
            <Button
              key={channel.id}
              size="xs"
              variant={channel.id === channelId ? "secondary" : "ghost-muted"}
              onClick={() => {
                // Leaving a channel marks what was on screen as read; so does entering one.
                setSeenIds((current) => ({
                  ...current,
                  [channelId]: latestByChannel[channelId] ?? "",
                  [channel.id]: latestByChannel[channel.id] ?? "",
                }));
                setActiveChannel(channel.id);
                writeStored(ACTIVE_CHANNEL_KEY, channel.id);
                setReplyTo(null);
              }}
            >
              <HashIcon className="size-3" />
              {channel.name}
              {unread ? <span className="size-1.5 rounded-full bg-info" aria-hidden /> : null}
            </Button>
          );
        })}
        <div className="ml-auto flex items-center gap-1.5">
          <ConnectionDot state={state} />
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Feed settings`}
            onClick={props.onEditSettings}
          >
            <SettingsIcon />
          </Button>
        </div>
      </div>

      <BotStrip
        bots={state.bots}
        onStop={(bot) => void act({ op: "botStop", bot })}
        onPick={(bot) => setTarget(bot)}
        target={target}
      />

      <AccountBanner state={state} onClearHalt={() => void act({ op: "clearHalt" })} />

      <MessageList
        key={channelId}
        messages={messages}
        ctx={ctx}
        selfId={state.selfId}
        canLoadOlder={moreOlder[channelId] !== false && messages.length > 0}
        loadingOlder={loadingOlder}
        onLoadOlder={() => void loadOlder()}
        onReply={onReply}
        onReact={onReact}
      />

      <div className="h-5 px-3 text-2xs text-muted-foreground">
        {typing.length > 0
          ? typing.length === 1
            ? gt`${typing[0]?.name ?? ""} is typing…`
            : gt`${typing.map((entry) => entry.name).join(", ")} are typing…`
          : null}
      </div>

      <div className="border-border border-t p-2">
        {replyTo ? (
          <div className="mb-1.5 flex items-center gap-1.5 rounded-md bg-muted/60 px-2 py-1 text-xs">
            <CornerUpLeftIcon className="size-3 shrink-0 text-muted-foreground" />
            <span className="shrink-0 font-medium">{replyTo.author.display}</span>
            <span className="min-w-0 truncate text-muted-foreground">{replyTo.content}</span>
            <Button
              className="ml-auto"
              size="icon-micro"
              variant="ghost-muted"
              aria-label={gt`Cancel reply`}
              onClick={() => setReplyTo(null)}
            >
              <XIcon />
            </Button>
          </div>
        ) : null}
        <div className="mb-1.5 flex flex-wrap items-center gap-1">
          <TargetButton active={target === "chat"} onClick={() => setTarget("chat")}>
            {gt`Chat`}
          </TargetButton>
          {state.bots.map((bot) => (
            <TargetButton
              key={bot.key}
              active={target === bot.key}
              onClick={() => setTarget(bot.key)}
              tooltip={bot.name}
            >
              {bot.trigger}
            </TargetButton>
          ))}
          {target !== "chat" ? (
            <div className="ml-auto flex items-center gap-0.5 rounded-md border border-border p-0.5">
              {(["chat", "silent"] as const).map((mode) => (
                <SharedTooltipTrigger
                  key={mode}
                  label={
                    mode === "chat"
                      ? gt`Post the trigger in chat as you`
                      : gt`Queue the turn in the bot without posting the trigger`
                  }
                  render={
                    <button
                      type="button"
                      className={cn(
                        "rounded px-1.5 py-0.5 text-2xs",
                        botMode === mode
                          ? "bg-accent text-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                      onClick={() => {
                        setBotMode(mode);
                        writeStored(BOT_MODE_KEY, mode);
                      }}
                    />
                  }
                >
                  {mode === "chat" ? gt`Post` : gt`Silent`}
                </SharedTooltipTrigger>
              ))}
            </div>
          ) : null}
        </div>
        <div className="flex items-end gap-1.5">
          <textarea
            className="field-sizing-content max-h-40 min-h-9 w-full resize-none rounded-lg border border-input bg-background px-2.5 py-1.5 text-sm outline-none focus-visible:border-ring disabled:opacity-64 dark:bg-input/32"
            rows={1}
            disabled={blocked}
            placeholder={
              blocked
                ? gt`Sending is blocked for this account`
                : target === "chat"
                  ? gt`Message #${state.channels.find((c) => c.id === channelId)?.name ?? ""}`
                  : gt`Ask ${state.bots.find((bot) => bot.key === target)?.name ?? target}…`
            }
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            // Some app-level shortcut handling can swallow the paste; insert it by hand, and if
            // no paste event follows the chord, read the clipboard directly.
            onPaste={(event) => {
              pasteSeenRef.current = true;
              const text = event.clipboardData.getData("text/plain");
              if (!text) return;
              event.preventDefault();
              event.stopPropagation();
              insertIntoDraft(event.currentTarget, text);
            }}
            onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
              if (
                (event.metaKey || event.ctrlKey) &&
                !event.altKey &&
                event.key.toLowerCase() === "v"
              ) {
                pasteSeenRef.current = false;
                const field = event.currentTarget;
                setTimeout(() => {
                  if (pasteSeenRef.current) return;
                  void readTextFromClipboard()
                    .then((text) => {
                      if (text && !pasteSeenRef.current) insertIntoDraft(field, text);
                    })
                    .catch(() => undefined);
                }, 60);
              }
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void send();
              }
              if (event.key === "Escape" && replyTo) setReplyTo(null);
            }}
          />
          <Button
            size="icon-sm"
            aria-label={gt`Send`}
            disabled={blocked || sending || draft.trim() === ""}
            onClick={() => void send()}
          >
            {sending ? <LoaderCircleIcon className="animate-spin" /> : <SendIcon />}
          </Button>
        </div>
      </div>
    </div>
  );
}

function mergeMessages(
  older: ReadonlyArray<DiscordFeedMessage>,
  newer: ReadonlyArray<DiscordFeedMessage>,
): DiscordFeedMessage[] {
  if (older.length === 0) return newer.slice();
  const byId = new Map<string, DiscordFeedMessage>();
  for (const message of older) byId.set(message.id, message);
  for (const message of newer) byId.set(message.id, message);
  return [...byId.values()].toSorted(compareMessageIds);
}

function TargetButton(props: {
  readonly active: boolean;
  readonly onClick: () => void;
  readonly tooltip?: string;
  readonly children: React.ReactNode;
}) {
  const button = (
    <button
      type="button"
      onClick={props.onClick}
      className={cn(
        "rounded-md border px-1.5 py-0.5 font-mono text-2xs transition-colors",
        props.active
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border text-muted-foreground hover:text-foreground",
      )}
    />
  );
  if (!props.tooltip) return <button {...button.props}>{props.children}</button>;
  return (
    <SharedTooltipTrigger render={button} label={props.tooltip}>
      {props.children}
    </SharedTooltipTrigger>
  );
}

function ConnectionDot(props: { readonly state: DiscordFeedState }) {
  const gt = useGT();
  const { connection, account } = props.state;
  const ok = connection.status === "connected" && account.connected;
  const label =
    connection.status !== "connected"
      ? connection.error
        ? gt`Feed: ${connection.error}`
        : gt`Feed: ${connection.status}`
      : account.connected
        ? gt`Live`
        : gt`Feed is up, Discord gateway is reconnecting`;
  return (
    <SharedTooltipTrigger
      label={label}
      render={<span className="flex items-center gap-1 text-2xs text-muted-foreground" />}
    >
      <span
        className={cn(
          "size-1.5 rounded-full",
          ok ? "bg-success" : connection.status === "error" ? "bg-destructive" : "bg-warning",
        )}
        aria-hidden
      />
      {ok ? gt`Live` : null}
    </SharedTooltipTrigger>
  );
}

function AccountBanner(props: {
  readonly state: DiscordFeedState;
  readonly onClearHalt: () => void;
}) {
  const gt = useGT();
  const { account, connection } = props.state;
  if (connection.status === "error" && connection.error) {
    return (
      <div className="border-border border-b bg-destructive/8 px-3 py-1.5 text-destructive-foreground text-xs">
        {gt`Feed unreachable: ${connection.error}. Retrying…`}
      </div>
    );
  }
  if (account.blocked) {
    return (
      <div className="border-border border-b bg-destructive/8 px-3 py-1.5 text-destructive-foreground text-xs">
        {gt`Discord blocked this account (${account.blocked}). Nothing will be sent until it is fixed by hand.`}
      </div>
    );
  }
  if (account.halted) {
    return (
      <div className="flex items-center gap-2 border-border border-b bg-warning/12 px-3 py-1.5 text-warning-foreground text-xs">
        <span className="min-w-0 flex-1">{gt`rustcord halted sends: ${account.halted}`}</span>
        <Button size="xs" variant="ghost-warning" onClick={props.onClearHalt}>
          {gt`Dismiss`}
        </Button>
      </div>
    );
  }
  return null;
}

function BotStrip(props: {
  readonly bots: ReadonlyArray<DiscordFeedBot>;
  readonly target: Target;
  readonly onStop: (bot: string) => void;
  readonly onPick: (bot: string) => void;
}) {
  const gt = useGT();
  const [now, setNow] = useState(() => Date.now());
  const anyBusy = props.bots.some((bot) => bot.turn);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a one-second clock for busy bots' elapsed time.
  useEffect(() => {
    if (!anyBusy) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [anyBusy]);
  if (props.bots.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1 border-border border-b px-2 py-1">
      {props.bots.map((bot) => {
        const busy = Boolean(bot.turn);
        const started =
          typeof bot.turn?.startedAt === "number"
            ? bot.turn.startedAt
            : bot.turn?.startedAt
              ? Date.parse(bot.turn.startedAt)
              : null;
        const elapsed = bot.turn
          ? started && Number.isFinite(started)
            ? Math.max(0, Math.round((now - started) / 1000))
            : bot.turn.elapsedSec
          : 0;
        const title = [
          bot.model,
          bot.version,
          bot.turn?.from ? gt`for ${bot.turn.from}` : null,
          bot.turn?.lastLine,
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <SharedTooltipTrigger
            key={bot.key}
            label={title || bot.name}
            render={<div />}
            className={cn(
              "flex min-w-0 max-w-full items-center gap-1.5 rounded-md border px-1.5 py-0.5 text-2xs",
              busy ? "border-info/40 bg-info/8" : "border-border",
              props.target === bot.key && "ring-1 ring-primary",
            )}
          >
            <button
              type="button"
              className="flex min-w-0 items-center gap-1.5"
              onClick={() => props.onPick(bot.key)}
            >
              <span
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  !bot.online
                    ? "bg-muted-foreground/40"
                    : bot.muted
                      ? "bg-warning"
                      : busy
                        ? "animate-pulse bg-info"
                        : "bg-success",
                )}
                aria-hidden
              />
              <span className="font-medium">{bot.name}</span>
              {!bot.online ? (
                <span className="text-muted-foreground">{gt`offline`}</span>
              ) : busy ? (
                <span className="min-w-0 truncate text-muted-foreground">
                  {elapsed}s{bot.turn?.lastLine ? ` · ${bot.turn.lastLine}` : ""}
                </span>
              ) : bot.muted ? (
                <span className="text-muted-foreground">{gt`muted`}</span>
              ) : null}
              {bot.queueLength ? (
                <span className="rounded bg-muted px-1 text-muted-foreground">
                  +{bot.queueLength}
                </span>
              ) : null}
            </button>
            {busy ? (
              <button
                type="button"
                className="text-muted-foreground hover:text-destructive"
                aria-label={gt`Stop ${bot.name}`}
                onClick={() => props.onStop(bot.key)}
              >
                <SquareIcon className="size-2.5 fill-current" />
              </button>
            ) : null}
          </SharedTooltipTrigger>
        );
      })}
    </div>
  );
}

function MessageList(props: {
  readonly messages: ReadonlyArray<DiscordFeedMessage>;
  readonly ctx: DiscordMarkupContext;
  readonly selfId: string | null;
  readonly canLoadOlder: boolean;
  readonly loadingOlder: boolean;
  readonly onLoadOlder: () => void;
  readonly onReply: (message: DiscordFeedMessage) => void;
  readonly onReact: (message: DiscordFeedMessage, emoji: string, remove: boolean) => void;
}) {
  const gt = useGT();
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const prevHeightRef = useRef(0);
  const prevFirstRef = useRef<string | undefined>(undefined);
  const [showJump, setShowJump] = useState(false);

  // Stay pinned to the bottom for new messages; keep position when older ones load above.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the scroll container's DOM position in step with the list.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const first = props.messages[0]?.id;
    if (prevFirstRef.current !== undefined && first !== prevFirstRef.current && !stickRef.current) {
      el.scrollTop += el.scrollHeight - prevHeightRef.current;
    } else if (stickRef.current) {
      el.scrollTop = el.scrollHeight;
    }
    prevFirstRef.current = first;
    prevHeightRef.current = el.scrollHeight;
  }, [props.messages]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const fromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickRef.current = fromBottom < 48;
    setShowJump(fromBottom > 400);
    prevHeightRef.current = el.scrollHeight;
    if (el.scrollTop < 80 && props.canLoadOlder && !props.loadingOlder) props.onLoadOlder();
  };

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={scrollRef} onScroll={onScroll} className="h-full overflow-y-auto py-2">
        {props.loadingOlder ? (
          <div className="flex justify-center py-1 text-muted-foreground">
            <LoaderCircleIcon className="size-3.5 animate-spin" />
          </div>
        ) : !props.canLoadOlder && props.messages.length > 0 ? (
          <div className="py-1 text-center text-2xs text-muted-foreground">
            {gt`Start of what the feed can reach`}
          </div>
        ) : null}
        {props.messages.map((message, index) => {
          const previous = props.messages[index - 1];
          const grouped =
            previous !== undefined &&
            previous.author.id === message.author.id &&
            message.reply === null &&
            messageTime(message) - messageTime(previous) < GROUP_WINDOW_MS;
          return (
            <MessageRow
              key={message.id}
              message={message}
              grouped={grouped}
              ctx={props.ctx}
              onReply={props.onReply}
              onReact={props.onReact}
            />
          );
        })}
        {props.messages.length === 0 ? (
          <div className="py-8 text-center text-muted-foreground text-xs">{gt`No messages yet`}</div>
        ) : null}
      </div>
      {showJump ? (
        <Button
          className="absolute right-3 bottom-2"
          size="icon-xs-pill"
          variant="glass"
          aria-label={gt`Jump to latest`}
          onClick={() => {
            const el = scrollRef.current;
            if (el) el.scrollTop = el.scrollHeight;
            stickRef.current = true;
            setShowJump(false);
          }}
        >
          <ArrowDownIcon />
        </Button>
      ) : null}
    </div>
  );
}

// Memoized: the list re-renders on every feed event, but a row only when its own message changes.
const MessageRow = memo(function MessageRow(props: {
  readonly message: DiscordFeedMessage;
  readonly grouped: boolean;
  readonly ctx: DiscordMarkupContext;
  readonly onReply: (message: DiscordFeedMessage) => void;
  readonly onReact: (message: DiscordFeedMessage, emoji: string, remove: boolean) => void;
}) {
  const gt = useGT();
  const { message } = props;
  const ctx: DiscordMarkupContext = { ...props.ctx, mentions: message.mentions };
  const [picking, setPicking] = useState(false);
  const time = messageTime(message);
  const mentionsMe =
    props.ctx.selfId !== null &&
    (message.mentions[props.ctx.selfId] !== undefined ||
      message.content.includes(`<@${props.ctx.selfId}>`));
  const isSystem = message.type !== 0 && message.type !== 19 && message.type !== 20;
  return (
    <div
      className={cn(
        "group relative flex gap-2.5 px-3 hover:bg-muted/40",
        props.grouped ? "py-0.5" : "mt-2 pt-0.5 pb-0.5",
        mentionsMe && "border-warning border-l-2 bg-warning/8 pl-2.5",
      )}
    >
      <div className="w-8 shrink-0">
        {props.grouped ? (
          <span className="invisible pt-0.5 text-3xs text-muted-foreground group-hover:visible">
            {time ? timeFormatter.format(new Date(time)) : ""}
          </span>
        ) : message.author.avatarUrl ? (
          <img
            src={message.author.avatarUrl}
            alt=""
            className="mt-0.5 size-8 rounded-full bg-muted"
            loading="lazy"
          />
        ) : (
          <div className="mt-0.5 size-8 rounded-full bg-muted" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        {message.reply ? (
          <div className="mb-0.5 flex min-w-0 items-center gap-1 text-2xs text-muted-foreground">
            <CornerUpLeftIcon className="size-3 shrink-0" />
            {message.reply.deleted ? (
              <span className="italic">{gt`Original message was deleted`}</span>
            ) : (
              <>
                <span className="shrink-0 font-medium">{message.reply.author}</span>
                <span className="min-w-0 truncate">{message.reply.content}</span>
              </>
            )}
          </div>
        ) : null}
        {!props.grouped ? (
          <div className="flex items-baseline gap-1.5">
            <span className="font-medium">{message.author.display}</span>
            {message.author.bot ? (
              <span className="rounded bg-primary px-1 font-semibold text-4xs text-primary-foreground uppercase">
                {gt`app`}
              </span>
            ) : null}
            <span className="text-2xs text-muted-foreground">{formatTime(time)}</span>
          </div>
        ) : null}
        <div className={cn("leading-relaxed", isSystem && "text-muted-foreground italic")}>
          {message.content ? <DiscordMarkup content={message.content} ctx={ctx} /> : null}
          {message.editedTimestamp ? (
            <span className="ml-1 text-3xs text-muted-foreground">{gt`(edited)`}</span>
          ) : null}
          {message.stickers.length > 0 ? (
            <div className="text-muted-foreground text-xs">
              {gt`Sticker: ${message.stickers.join(", ")}`}
            </div>
          ) : null}
          {message.hasComponents && !message.content ? (
            <div className="text-muted-foreground text-xs italic">{gt`(interactive card)`}</div>
          ) : null}
        </div>
        {message.attachments.map((attachment) =>
          attachment.contentType?.startsWith("image/") ? (
            <a key={attachment.url} href={attachment.url} target="_blank" rel="noreferrer noopener">
              <img
                src={attachment.url}
                alt={attachment.name}
                className="mt-1 max-h-72 max-w-full rounded-md border border-border"
                loading="lazy"
              />
            </a>
          ) : attachment.contentType?.startsWith("video/") ? (
            <video
              key={attachment.url}
              src={attachment.url}
              controls
              preload="metadata"
              className="mt-1 max-h-72 max-w-full rounded-md border border-border"
            />
          ) : (
            <a
              key={attachment.url}
              href={attachment.url}
              target="_blank"
              rel="noreferrer noopener"
              className="mt-1 block truncate text-info-foreground text-xs underline-offset-2 hover:underline"
            >
              📎 {attachment.name}
            </a>
          ),
        )}
        {message.embeds
          .filter((embed) => embed.title || embed.description || embed.image)
          .map((embed) => (
            <div
              key={`${message.id}-embed-${embed.url ?? embed.title ?? embed.image ?? ""}`}
              className="mt-1 max-w-md rounded-md border border-border border-l-4 bg-muted/40 p-2 text-xs"
              style={
                embed.color
                  ? { borderLeftColor: `#${embed.color.toString(16).padStart(6, "0")}` }
                  : undefined
              }
            >
              {embed.title ? (
                embed.url ? (
                  <a
                    href={embed.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="font-medium text-info-foreground hover:underline"
                  >
                    {embed.title}
                  </a>
                ) : (
                  <div className="font-medium">{embed.title}</div>
                )
              ) : null}
              {embed.description ? (
                <div className="mt-0.5 text-muted-foreground">
                  <DiscordMarkup content={embed.description} ctx={ctx} />
                </div>
              ) : null}
              {embed.image ? (
                <img src={embed.image} alt="" className="mt-1 max-h-48 rounded" loading="lazy" />
              ) : null}
            </div>
          ))}
        {message.reactions.length > 0 ? (
          <div className="mt-1 flex flex-wrap gap-1">
            {message.reactions.map((reaction) => {
              const emoji = reaction.emojiId
                ? `${reaction.emoji}:${reaction.emojiId}`
                : reaction.emoji;
              return (
                <button
                  key={reaction.emojiId ?? reaction.emoji}
                  type="button"
                  onClick={() => props.onReact(message, emoji, reaction.me)}
                  className={cn(
                    "flex items-center gap-1 rounded-md border px-1.5 py-px text-xs",
                    reaction.me
                      ? "border-info/60 bg-info/12"
                      : "border-border bg-muted/40 hover:border-foreground/30",
                  )}
                >
                  {reaction.emojiId ? (
                    <img
                      alt={reaction.emoji}
                      src={`https://cdn.discordapp.com/emojis/${reaction.emojiId}.webp?size=32`}
                      className="size-4"
                      loading="lazy"
                    />
                  ) : (
                    <span>{reaction.emoji}</span>
                  )}
                  <span className="text-muted-foreground">{reaction.count}</span>
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
      <div
        className={cn(
          "absolute -top-3 right-3 z-10 items-center gap-0.5 rounded-md border border-border bg-popover p-0.5 shadow-sm",
          picking ? "flex" : "hidden group-hover:flex",
        )}
      >
        {picking ? (
          QUICK_REACTIONS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              className="rounded px-1 text-sm hover:bg-accent"
              onClick={() => {
                props.onReact(message, emoji, false);
                setPicking(false);
              }}
            >
              {emoji}
            </button>
          ))
        ) : (
          <>
            <Button
              size="icon-micro"
              variant="ghost-muted"
              aria-label={gt`React`}
              onClick={() => setPicking(true)}
            >
              <SmilePlusIcon />
            </Button>
            <Button
              size="icon-micro"
              variant="ghost-muted"
              aria-label={gt`Reply`}
              onClick={() => props.onReply(message)}
            >
              <CornerUpLeftIcon />
            </Button>
          </>
        )}
        {picking ? (
          <Button
            size="icon-micro"
            variant="ghost-muted"
            aria-label={gt`Close`}
            onClick={() => setPicking(false)}
          >
            <XIcon />
          </Button>
        ) : null}
      </div>
    </div>
  );
});

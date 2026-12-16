// Fork-only: relays a Discord feed service (settings.discordFeed) to every client.
//
// The server holds the one SSE connection to the feed and its current state, so any number of
// clients (local, remote, mobile) share it and each new subscriber starts from a snapshot.
// Sends, reactions and bot triggers go back to the feed's POST /action; the feed owns pacing.
import {
  DiscordFeedError,
  type DiscordFeedActionInput,
  type DiscordFeedConnection,
  type DiscordFeedHistoryInput,
  type DiscordFeedHistoryResult,
  type DiscordFeedMessage,
  type DiscordFeedState,
  type DiscordFeedStreamEvent,
  type DiscordFeedSettings,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { forkParked } from "../serverActivation.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import * as ServerSettings from "../serverSettings.ts";

/** Messages kept per channel; the feed keeps its own window too. */
const WINDOW = 300;
const RECONNECT = "5 seconds";
const ACTION_TIMEOUT = "30 seconds";

type Listener = (event: DiscordFeedStreamEvent) => void;

export class DiscordFeed extends Context.Service<
  DiscordFeed,
  {
    /** Calls `listener` with a snapshot at once, then every change. Returns the unsubscribe. */
    readonly subscribe: (listener: Listener) => Effect.Effect<() => void>;
    readonly action: (
      input: DiscordFeedActionInput,
    ) => Effect.Effect<{ readonly ok: boolean }, DiscordFeedError>;
    readonly history: (
      input: DiscordFeedHistoryInput,
    ) => Effect.Effect<DiscordFeedHistoryResult, DiscordFeedError>;
  }
>()("t3/discordFeed/DiscordFeed") {}

const emptyState = (connection: DiscordFeedConnection): DiscordFeedState => ({
  connection,
  channels: [],
  selfId: null,
  messages: {},
  bots: [],
  account: { connected: false, blocked: null, halted: null },
  typing: [],
});

const byId = (left: DiscordFeedMessage, right: DiscordFeedMessage) =>
  left.id.length !== right.id.length
    ? left.id.length - right.id.length
    : left.id < right.id
      ? -1
      : left.id > right.id
        ? 1
        : 0;

const normalizeUrl = (url: string) => url.trim().replace(/\/+$/, "");

const isDiscordFeedError = Schema.is(DiscordFeedError);

const errorMessage = (cause: unknown) =>
  isDiscordFeedError(cause)
    ? cause.message
    : cause instanceof Error
      ? cause.message
      : String(cause ?? "unknown error");

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const ActionReply = Schema.Struct({
  ok: Schema.optional(Schema.Boolean),
  error: Schema.optional(Schema.String),
  result: Schema.optional(Schema.Unknown),
});

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const resolver = yield* SecretResolver.SecretResolver;
  const http = yield* HttpClient.HttpClient;
  const scope = yield* Effect.scope;

  let state: DiscordFeedState = emptyState({ status: "disabled", error: null });
  const listeners = new Set<Listener>();
  let endpoint: { readonly url: string; readonly token: string } | null = null;
  let connection: Fiber.Fiber<unknown, unknown> | null = null;

  const emit = (event: DiscordFeedStreamEvent) => {
    for (const listener of listeners) listener(event);
  };

  const setConnection = (next: DiscordFeedConnection) => {
    if (state.connection.status === next.status && state.connection.error === next.error) return;
    state = { ...state, connection: next };
    emit({ type: "connection", connection: next });
  };

  const upsertMessage = (message: DiscordFeedMessage) => {
    const current = state.messages[message.channelId] ?? [];
    const index = current.findIndex((entry) => entry.id === message.id);
    let next: DiscordFeedMessage[];
    if (index >= 0) {
      next = current.slice();
      next[index] = message;
    } else {
      next = [...current, message];
      if (current.length > 0 && byId(current[current.length - 1]!, message) > 0) next.sort(byId);
      if (next.length > WINDOW) next = next.slice(next.length - WINDOW);
    }
    state = { ...state, messages: { ...state.messages, [message.channelId]: next } };
  };

  /** Applies one SSE event from the feed, then relays it in the client's shape. */
  const applyFeedEvent = (event: string, data: unknown) => {
    const payload = data as Record<string, unknown>;
    switch (event) {
      // The feed sends its snapshot as `status` on connect and as `snapshot` after a gateway reconnect.
      case "status":
      case "snapshot": {
        const snapshot = payload as Partial<Omit<DiscordFeedState, "connection">>;
        state = {
          connection: state.connection,
          channels: snapshot.channels ?? [],
          selfId: snapshot.selfId ?? null,
          messages: snapshot.messages ?? {},
          bots: snapshot.bots ?? [],
          account: snapshot.account ?? state.account,
          typing: snapshot.typing ?? [],
        };
        emit({ type: "snapshot", state });
        return;
      }
      case "message": {
        const message = payload.message as DiscordFeedMessage;
        upsertMessage(message);
        emit({ type: "message", message });
        return;
      }
      case "delete": {
        const channelId = String(payload.channelId);
        const id = String(payload.id);
        const current = state.messages[channelId];
        if (current) {
          state = {
            ...state,
            messages: { ...state.messages, [channelId]: current.filter((m) => m.id !== id) },
          };
        }
        emit({ type: "delete", channelId, id });
        return;
      }
      case "typing":
        state = { ...state, typing: (payload.typing as DiscordFeedState["typing"]) ?? [] };
        emit({ type: "typing", typing: state.typing });
        return;
      case "bots":
        state = { ...state, bots: (payload.bots as DiscordFeedState["bots"]) ?? [] };
        emit({ type: "bots", bots: state.bots });
        return;
      case "account":
        state = { ...state, account: payload as unknown as DiscordFeedState["account"] };
        emit({ type: "account", account: state.account });
        return;
      default:
        return;
    }
  };

  /** One SSE session: reads events until the feed closes it, then fails so the loop reconnects. */
  const streamOnce = Effect.fn("DiscordFeed.streamOnce")(
    function* (target: { readonly url: string; readonly token: string }) {
      setConnection({ status: "connecting", error: state.connection.error });
      const response = yield* http.execute(
        HttpClientRequest.get(`${target.url}/events`).pipe(
          HttpClientRequest.bearerToken(Redacted.make(target.token)),
          HttpClientRequest.setHeader("accept", "text/event-stream"),
        ),
      );
      if (response.status !== 200) {
        return yield* new DiscordFeedError({
          message:
            response.status === 401 ? "the feed refused the token" : `HTTP ${response.status}`,
        });
      }
      setConnection({ status: "connected", error: null });
      let event = "message";
      let data: string[] = [];
      yield* response.stream.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runForEach((line) =>
          Effect.sync(() => {
            if (line === "") {
              if (data.length > 0) {
                const parsed = decodeJson(data.join("\n"));
                // A malformed frame is skipped; the next snapshot repairs state.
                if (Option.isSome(parsed)) applyFeedEvent(event, parsed.value);
              }
              event = "message";
              data = [];
            } else if (line.startsWith("event: ")) {
              event = line.slice(7);
            } else if (line.startsWith("data: ")) {
              data.push(line.slice(6));
            }
          }),
        ),
      );
      return yield* new DiscordFeedError({ message: "the feed closed the stream" });
    },
    Effect.catch((error) =>
      Effect.sync(() => {
        setConnection({ status: "error", error: errorMessage(error) });
        state = { ...state, account: { ...state.account, connected: false } };
      }).pipe(Effect.andThen(Effect.sleep(RECONNECT))),
    ),
  );

  const configure = Effect.fn("DiscordFeed.configure")(function* (feed: DiscordFeedSettings) {
    const url = normalizeUrl(feed.url);
    const token = feed.token
      ? yield* requireSettingsSecret(resolver, feed.token).pipe(Effect.orElseSucceed(() => ""))
      : "";
    if (endpoint?.url === url && endpoint.token === token) return;
    if (connection) yield* Fiber.interrupt(connection);
    connection = null;
    endpoint = url && token ? { url, token } : null;
    state = emptyState(
      endpoint
        ? { status: "connecting", error: null }
        : { status: "disabled", error: url && !token ? "Add the feed token in Settings" : null },
    );
    emit({ type: "snapshot", state });
    if (!endpoint) return;
    connection = yield* streamOnce(endpoint).pipe(Effect.forever, Effect.forkIn(scope));
  });

  yield* forkParked(
    Stream.unwrap(
      Effect.gen(function* () {
        const changes = yield* settings.subscribeChanges;
        const current = yield* settings.getSettings.pipe(Effect.option);
        const initial = Option.isSome(current)
          ? Stream.succeed(current.value.discordFeed)
          : Stream.empty;
        return Stream.concat(
          initial,
          Stream.map(changes, (value) => value.discordFeed),
        );
      }),
    ).pipe(
      Stream.runForEach((feed) =>
        configure(feed).pipe(
          Effect.catchCause((cause) => Effect.logWarning("discord feed configure failed", cause)),
        ),
      ),
    ),
  );

  const post = Effect.fn("DiscordFeed.post")(
    function* (body: Record<string, unknown>) {
      if (!endpoint) {
        return yield* new DiscordFeedError({
          message: "The Discord feed is not set up. Connect it in the Discord panel.",
        });
      }
      const response = yield* http.execute(
        HttpClientRequest.post(`${endpoint.url}/action`).pipe(
          HttpClientRequest.bearerToken(Redacted.make(endpoint.token)),
          HttpClientRequest.bodyJsonUnsafe(body),
        ),
      );
      const reply = yield* HttpClientResponse.schemaBodyJson(ActionReply)(response).pipe(
        Effect.orElseSucceed(() => ({ ok: undefined, error: undefined, result: undefined })),
      );
      if (response.status !== 200 || reply.ok === false) {
        return yield* new DiscordFeedError({
          message: reply.error ?? `HTTP ${response.status}`,
        });
      }
      return reply.result;
    },
    Effect.timeout(ACTION_TIMEOUT),
    Effect.mapError((error) =>
      isDiscordFeedError(error) ? error : new DiscordFeedError({ message: errorMessage(error) }),
    ),
  );

  const action: DiscordFeed["Service"]["action"] = (input) => {
    switch (input.op) {
      case "send":
        return post({
          op: "send",
          channel: input.channelId,
          content: input.content,
          ...(input.replyTo ? { replyTo: input.replyTo } : {}),
        }).pipe(Effect.as({ ok: true }));
      case "react":
        return post({
          op: "react",
          channel: input.channelId,
          message: input.messageId,
          emoji: input.emoji,
          remove: input.remove ?? false,
        }).pipe(Effect.as({ ok: true }));
      case "bot":
        return post({
          op: "bot",
          bot: input.bot,
          mode: input.mode,
          channel: input.channelId,
          prompt: input.prompt,
          ...(input.replyTo ? { replyTo: input.replyTo } : {}),
        }).pipe(Effect.as({ ok: true }));
      case "botStop":
        return post({ op: "bot_stop", bot: input.bot }).pipe(Effect.as({ ok: true }));
      case "clearHalt":
        return post({ op: "clear_halt" }).pipe(Effect.as({ ok: true }));
    }
  };

  const history: DiscordFeed["Service"]["history"] = (input) =>
    post({
      op: "history",
      channel: input.channelId,
      before: input.before,
      limit: input.limit ?? 50,
    }).pipe(
      Effect.map((result) => {
        const value = result as Partial<DiscordFeedHistoryResult> | null | undefined;
        return { messages: value?.messages ?? [], more: Boolean(value?.more) };
      }),
    );

  const subscribe: DiscordFeed["Service"]["subscribe"] = (listener) =>
    Effect.sync(() => {
      listeners.add(listener);
      listener({ type: "snapshot", state });
      return () => {
        listeners.delete(listener);
      };
    });

  return DiscordFeed.of({ subscribe, action, history });
});

export const layer = Layer.effect(DiscordFeed, make);

import * as Schema from "effect/Schema";

/**
 * A live Discord channel feed, read from a feed service the user runs (fork-only). The server holds
 * one connection to it and relays a snapshot plus deltas to every client; sends go back through it.
 */

export const DiscordFeedAuthor = Schema.Struct({
  id: Schema.String,
  username: Schema.String,
  display: Schema.String,
  avatarUrl: Schema.NullOr(Schema.String),
  bot: Schema.Boolean,
});
export type DiscordFeedAuthor = typeof DiscordFeedAuthor.Type;

export const DiscordFeedReply = Schema.Struct({
  id: Schema.String,
  author: Schema.NullOr(Schema.String),
  content: Schema.NullOr(Schema.String),
  deleted: Schema.Boolean,
});

export const DiscordFeedAttachment = Schema.Struct({
  name: Schema.String,
  url: Schema.String,
  contentType: Schema.NullOr(Schema.String),
  width: Schema.NullOr(Schema.Number),
  height: Schema.NullOr(Schema.Number),
  size: Schema.NullOr(Schema.Number),
});

export const DiscordFeedEmbed = Schema.Struct({
  title: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  color: Schema.NullOr(Schema.Number),
  image: Schema.NullOr(Schema.String),
});

export const DiscordFeedReaction = Schema.Struct({
  emoji: Schema.String,
  emojiId: Schema.NullOr(Schema.String),
  animated: Schema.Boolean,
  count: Schema.Number,
  me: Schema.Boolean,
});
export type DiscordFeedReaction = typeof DiscordFeedReaction.Type;

export const DiscordFeedMessage = Schema.Struct({
  id: Schema.String,
  channelId: Schema.String,
  author: DiscordFeedAuthor,
  timestamp: Schema.NullOr(Schema.String),
  editedTimestamp: Schema.NullOr(Schema.String),
  content: Schema.String,
  type: Schema.Number,
  reply: Schema.NullOr(DiscordFeedReply),
  mentions: Schema.Record(Schema.String, Schema.String),
  attachments: Schema.Array(DiscordFeedAttachment),
  embeds: Schema.Array(DiscordFeedEmbed),
  reactions: Schema.Array(DiscordFeedReaction),
  stickers: Schema.Array(Schema.String),
  hasComponents: Schema.Boolean,
});
export type DiscordFeedMessage = typeof DiscordFeedMessage.Type;

export const DiscordFeedChannel = Schema.Struct({ id: Schema.String, name: Schema.String });
export type DiscordFeedChannel = typeof DiscordFeedChannel.Type;

export const DiscordFeedBot = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  trigger: Schema.String,
  online: Schema.Boolean,
  version: Schema.optional(Schema.NullOr(Schema.String)),
  model: Schema.optional(Schema.NullOr(Schema.String)),
  muted: Schema.optional(Schema.Boolean),
  queueLength: Schema.optional(Schema.Number),
  workers: Schema.optional(Schema.Number),
  turn: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        channelId: Schema.String,
        from: Schema.NullOr(Schema.String),
        startedAt: Schema.NullOr(Schema.Union([Schema.String, Schema.Number])),
        elapsedSec: Schema.Number,
        lastLine: Schema.NullOr(Schema.String),
      }),
    ),
  ),
});
export type DiscordFeedBot = typeof DiscordFeedBot.Type;

export const DiscordFeedTyping = Schema.Struct({
  channelId: Schema.String,
  userId: Schema.String,
  name: Schema.String,
  until: Schema.Number,
});
export type DiscordFeedTyping = typeof DiscordFeedTyping.Type;

export const DiscordFeedAccount = Schema.Struct({
  connected: Schema.Boolean,
  blocked: Schema.NullOr(Schema.String),
  halted: Schema.NullOr(Schema.String),
});
export type DiscordFeedAccount = typeof DiscordFeedAccount.Type;

/** The server's link to the feed service, separate from the Discord account behind it. */
export const DiscordFeedConnection = Schema.Struct({
  status: Schema.Literals(["disabled", "connecting", "connected", "error"]),
  error: Schema.NullOr(Schema.String),
});
export type DiscordFeedConnection = typeof DiscordFeedConnection.Type;

export const DiscordFeedState = Schema.Struct({
  connection: DiscordFeedConnection,
  channels: Schema.Array(DiscordFeedChannel),
  selfId: Schema.NullOr(Schema.String),
  messages: Schema.Record(Schema.String, Schema.Array(DiscordFeedMessage)),
  bots: Schema.Array(DiscordFeedBot),
  account: DiscordFeedAccount,
  typing: Schema.Array(DiscordFeedTyping),
});
export type DiscordFeedState = typeof DiscordFeedState.Type;

export const DiscordFeedStreamEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("snapshot"), state: DiscordFeedState }),
  Schema.Struct({ type: Schema.Literal("message"), message: DiscordFeedMessage }),
  Schema.Struct({ type: Schema.Literal("delete"), channelId: Schema.String, id: Schema.String }),
  Schema.Struct({ type: Schema.Literal("typing"), typing: Schema.Array(DiscordFeedTyping) }),
  Schema.Struct({ type: Schema.Literal("bots"), bots: Schema.Array(DiscordFeedBot) }),
  Schema.Struct({ type: Schema.Literal("account"), account: DiscordFeedAccount }),
  Schema.Struct({ type: Schema.Literal("connection"), connection: DiscordFeedConnection }),
]);
export type DiscordFeedStreamEvent = typeof DiscordFeedStreamEvent.Type;

export const DiscordFeedBotMode = Schema.Literals(["chat", "silent"]);
export type DiscordFeedBotMode = typeof DiscordFeedBotMode.Type;

export const DiscordFeedActionInput = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("send"),
    channelId: Schema.String,
    content: Schema.String,
    replyTo: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    op: Schema.Literal("react"),
    channelId: Schema.String,
    messageId: Schema.String,
    emoji: Schema.String,
    remove: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    op: Schema.Literal("bot"),
    bot: Schema.String,
    mode: DiscordFeedBotMode,
    channelId: Schema.String,
    prompt: Schema.String,
    replyTo: Schema.optional(Schema.String),
  }),
  Schema.Struct({ op: Schema.Literal("botStop"), bot: Schema.String }),
  Schema.Struct({ op: Schema.Literal("clearHalt") }),
]);
export type DiscordFeedActionInput = typeof DiscordFeedActionInput.Type;

export const DiscordFeedActionResult = Schema.Struct({ ok: Schema.Boolean });

export const DiscordFeedHistoryInput = Schema.Struct({
  channelId: Schema.String,
  before: Schema.String,
  limit: Schema.optional(Schema.Number),
});
export type DiscordFeedHistoryInput = typeof DiscordFeedHistoryInput.Type;

export const DiscordFeedHistoryResult = Schema.Struct({
  messages: Schema.Array(DiscordFeedMessage),
  more: Schema.Boolean,
});
export type DiscordFeedHistoryResult = typeof DiscordFeedHistoryResult.Type;

export class DiscordFeedError extends Schema.TaggedError<DiscordFeedError>()("DiscordFeedError", {
  message: Schema.String,
}) {}

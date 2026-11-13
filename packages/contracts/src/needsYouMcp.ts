import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderApprovalDecision, ProviderUserInputAnswers } from "./providerPolicy.ts";
import { ReplySummaryReply } from "./replySummary.ts";

export const NeedsYouReason = Schema.Literals([
  "approval",
  "question",
  "guest",
  "plan",
  "failed",
  "limited",
  "finished",
]);
export type NeedsYouReason = typeof NeedsYouReason.Type;

/** Names one thing a thread waits on; it changes when the thread moves on. */
export const NeedsYouItemKey = TrimmedNonEmptyString.check(Schema.isMaxLength(400));
export type NeedsYouItemKey = typeof NeedsYouItemKey.Type;

const NeedsYouQuestion = Schema.Struct({
  id: Schema.String,
  question: Schema.String,
  options: Schema.Array(Schema.String),
  multiSelect: Schema.optional(Schema.Boolean),
  allowCustomAnswer: Schema.optional(Schema.Boolean),
});

export const NeedsYouRequest = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("question"),
    requestId: RuntimeRequestId,
    questions: Schema.Array(NeedsYouQuestion),
  }),
  Schema.Struct({
    kind: Schema.Literal("approval"),
    requestId: RuntimeRequestId,
    prompt: Schema.String,
    decisions: Schema.Array(ProviderApprovalDecision),
  }),
]);
export type NeedsYouRequest = typeof NeedsYouRequest.Type;

export const NeedsYouItem = Schema.Struct({
  key: NeedsYouItemKey,
  threadId: ThreadId,
  projectId: ProjectId,
  title: Schema.String,
  link: Schema.optional(Schema.String),
  reason: NeedsYouReason,
  waitingSince: IsoDateTime,
  summary: Schema.NullOr(
    Schema.Struct({
      whatHappened: Schema.String,
      whatYouNeedToDo: Schema.NullOr(Schema.String),
      watchOut: Schema.NullOr(Schema.String),
    }),
  ),
  replies: Schema.Array(ReplySummaryReply),
  /** The latest reply, cut short, for threads without a summary. */
  lastReply: Schema.NullOr(Schema.String),
  request: Schema.NullOr(NeedsYouRequest),
});
export type NeedsYouItem = typeof NeedsYouItem.Type;

export const NeedsYouInboxInput = Schema.Struct({
  action: Schema.optional(Schema.Literals(["list", "dismiss"])),
  waitSeconds: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 300 }))),
  knownKeys: Schema.optional(Schema.Array(NeedsYouItemKey).check(Schema.isMaxLength(200))),
  keys: Schema.optional(Schema.Array(NeedsYouItemKey).check(Schema.isMaxLength(50))),
  projectId: Schema.optional(ProjectId),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
});
export type NeedsYouInboxInput = typeof NeedsYouInboxInput.Type;

export const NeedsYouInboxResult = Schema.Struct({
  items: Schema.Array(NeedsYouItem),
  /** Items whose key was not in `knownKeys`. */
  newKeys: Schema.Array(NeedsYouItemKey),
  working: Schema.Int,
  more: Schema.Int,
  timedOut: Schema.optional(Schema.Boolean),
  dismissed: Schema.optional(Schema.Array(NeedsYouItemKey)),
});
export type NeedsYouInboxResult = typeof NeedsYouInboxResult.Type;

export const NeedsYouReplyInput = Schema.Struct({
  key: NeedsYouItemKey,
  reply: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 }))),
  text: Schema.optional(TrimmedNonEmptyString),
  rewrite: Schema.optional(Schema.Boolean),
  answers: Schema.optional(ProviderUserInputAnswers),
  decision: Schema.optional(ProviderApprovalDecision),
  feedback: Schema.optional(Schema.String),
});
export type NeedsYouReplyInput = typeof NeedsYouReplyInput.Type;

export const NeedsYouReplyResult = Schema.Struct({
  threadId: ThreadId,
  link: Schema.optional(Schema.String),
  sent: Schema.Literals(["message", "answer", "decision"]),
  /** The message the thread got, after any rewrite. */
  message: Schema.optional(Schema.String),
});
export type NeedsYouReplyResult = typeof NeedsYouReplyResult.Type;

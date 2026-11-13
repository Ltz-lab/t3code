import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

export const REPLY_SUMMARY_LIMITS = {
  block: 320,
  label: 32,
  message: 600,
  replies: 3,
} as const;

const ReplySummaryBlock = TrimmedNonEmptyString.check(
  Schema.isMaxLength(REPLY_SUMMARY_LIMITS.block),
);

/** A one-tap answer. `message` is sent to the thread as the user's next message. */
export const ReplySummaryReply = Schema.Struct({
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(REPLY_SUMMARY_LIMITS.label)),
  message: TrimmedNonEmptyString.check(Schema.isMaxLength(REPLY_SUMMARY_LIMITS.message)),
});
export type ReplySummaryReply = typeof ReplySummaryReply.Type;

/** What the model writes from one agent reply, in plain words for the user. */
export const ReplySummaryDraft = Schema.Struct({
  whatHappened: ReplySummaryBlock,
  /** Null when the reply asks nothing of the user. */
  whatYouNeedToDo: Schema.NullOr(ReplySummaryBlock),
  /** Null when nothing in the reply is risky. */
  watchOut: Schema.NullOr(ReplySummaryBlock),
  /** At most `REPLY_SUMMARY_LIMITS.replies`; empty when no short answer fits. */
  replies: Schema.Array(ReplySummaryReply),
});
export type ReplySummaryDraft = typeof ReplySummaryDraft.Type;

/** The user's short answer, rewritten into the full message sent to the agent. */
export const ReplyRewrite = Schema.Struct({
  message: TrimmedNonEmptyString,
});
export type ReplyRewrite = typeof ReplyRewrite.Type;

/** The user's short answer to the thread's latest reply, before it is sent. */
export const ReplyRewriteInput = Schema.Struct({
  threadId: ThreadId,
  text: TrimmedNonEmptyString,
});
export type ReplyRewriteInput = typeof ReplyRewriteInput.Type;

/** The stored summary of a thread's latest reply. A newer run or request replaces it. */
export const ReplySummary = Schema.Struct({
  ...ReplySummaryDraft.fields,
  runId: RunId,
  /** Set when the summary describes a pending question or approval instead of a finished run. */
  requestId: Schema.NullOr(RuntimeRequestId),
  generatedAt: IsoDateTime,
});
export type ReplySummary = typeof ReplySummary.Type;

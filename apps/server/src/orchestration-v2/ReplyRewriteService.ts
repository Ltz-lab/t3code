import type { ReplyRewrite, ReplyRewriteInput, ThreadId } from "@t3tools/contracts";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

export class ReplyRewriteService extends Context.Service<
  ReplyRewriteService,
  {
    /** Returns the user's own text when yesman is off or the rewrite fails, so answering never blocks. */
    readonly rewrite: (input: ReplyRewriteInput) => Effect.Effect<ReplyRewrite>;
  }
>()("t3/orchestration-v2/ReplyRewriteService") {}

const byCreatedAt = (
  left: { readonly createdAt: DateTime.Utc },
  right: { readonly createdAt: DateTime.Utc },
) => DateTime.toEpochMillis(left.createdAt) - DateTime.toEpochMillis(right.createdAt);

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const fileSystem = yield* FileSystem.FileSystem;

  const readContext = Effect.fn("ReplyRewriteService.readContext")(function* (threadId: ThreadId) {
    const { runs, runtimeRequests } = yield* projections.getThreadRecords(threadId, [
      "runs",
      "runtimeRequests",
    ]);
    const run = latestExecutedRun(runs);
    const replies =
      run === null
        ? []
        : (yield* projections.getThreadRecords(threadId, ["messages"], {
            messageRoles: ["assistant"],
            messageRunIds: [run.id],
          })).messages;
    const reply = replies
      .filter((message) => !message.streaming && message.text.trim() !== "")
      .toSorted(byCreatedAt)
      .at(-1);

    const question = runtimeRequests
      .filter((request) => request.status === "pending" && request.kind === "user_input")
      .toSorted(byCreatedAt)
      .at(-1);
    let pendingQuestion: string | undefined;
    if (question !== undefined) {
      const { turnItems } = yield* projections.getThreadRecords(threadId, ["turnItems"], {
        turnItemTypes: ["user_input_request"],
      });
      const item = turnItems.find(
        (candidate) =>
          candidate.type === "user_input_request" && candidate.requestId === question.id,
      );
      if (item?.type === "user_input_request") {
        pendingQuestion = item.questions.map((entry) => entry.question).join("\n");
      }
    }
    return { replyText: reply?.text ?? "", pendingQuestion };
  });

  const rewrite: ReplyRewriteService["Service"]["rewrite"] = Effect.fn(
    "ReplyRewriteService.rewrite",
  )(
    function* (input) {
      yield* Effect.annotateCurrentSpan({ threadId: input.threadId });
      const { yesman } = yield* serverSettings.getSettings;
      if (!yesman.enabled) return { message: input.text };
      const context = yield* readContext(input.threadId);
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-yesman-rewrite-" });
      return yield* textGeneration.generateReplyRewrite({
        cwd,
        userText: input.text,
        replyText: context.replyText,
        ...(context.pendingQuestion === undefined
          ? {}
          : { pendingQuestion: context.pendingQuestion }),
        modelSelection: yesman.modelSelection,
      });
    },
    Effect.scoped,
    (effect, input) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Rewriting a reply failed", {
                threadId: input.threadId,
                cause,
              }).pipe(Effect.as({ message: input.text })),
        ),
      ),
  );

  return ReplyRewriteService.of({ rewrite });
});

export const layer = Layer.effect(ReplyRewriteService, make);

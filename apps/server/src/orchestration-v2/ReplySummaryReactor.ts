import {
  CommandId,
  isListedThreadLineage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  type RunId,
  type RuntimeRequestId,
  type ThreadId,
} from "@t3tools/contracts";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ReplySummaryGenerator from "./ReplySummaryGenerator.ts";

/** Each summary costs a model call, so startup catch-up never reaches further back. */
const CATCH_UP_WINDOW = Duration.hours(24);

// Stopped runs are skipped: the user pressed Stop or the provider died mid-reply, and a summary
// of a cut-off reply would describe work that did not finish.
const SUMMARISED_RUN_STATUSES: ReadonlySet<string> = new Set(["completed", "failed"]);

type PendingRequestInput = NonNullable<
  Parameters<
    ReplySummaryGenerator.ReplySummaryGenerator["Service"]["generate"]
  >[0]["pendingRequest"]
>;

export class ReplySummaryReactor extends Context.Service<
  ReplySummaryReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
    /** Summarises replies that finished in the last day while no reactor was listening. */
    readonly catchUp: Effect.Effect<void>;
  }
>()("t3/orchestration-v2/ReplySummaryReactor") {}

function pendingRequestInput(
  request: OrchestrationV2RuntimeRequest,
  item: OrchestrationV2TurnItem,
): PendingRequestInput | undefined {
  if (request.kind === "user_input" && item.type === "user_input_request") {
    const options = item.questions.flatMap((question) =>
      question.options.map((option) => option.label),
    );
    return {
      kind: "question",
      text: item.questions.map((question) => question.question).join("\n"),
      ...(options.length === 0 ? {} : { options }),
    };
  }
  if (
    request.kind !== "user_input" &&
    request.kind !== "dynamic_tool_call" &&
    request.kind !== "auth_refresh" &&
    item.type === "approval_request"
  ) {
    const options = item.options?.map((option) => option.label) ?? [];
    return {
      kind: "approval",
      text: item.prompt ?? item.reason ?? item.title ?? item.requestKind,
      ...(options.length === 0 ? {} : { options }),
    };
  }
  return undefined;
}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const generator = yield* ReplySummaryGenerator.ReplySummaryGenerator;

  const summarise = Effect.fn("ReplySummaryReactor.summarise")(function* (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly request: OrchestrationV2RuntimeRequest | null;
  }) {
    const thread = yield* projections.getThread(input.threadId);
    if (
      !isListedThreadLineage(thread.lineage) ||
      thread.archivedAt !== null ||
      thread.deletedAt !== null
    ) {
      return;
    }
    const requestId: RuntimeRequestId | null = input.request?.id ?? null;
    if (thread.replySummary?.runId === input.runId && thread.replySummary.requestId === requestId) {
      return;
    }
    const { runs } = yield* projections.getThreadRecords(input.threadId, ["runs"]);
    // Checked again on record; checking here first saves the model call.
    if (latestExecutedRun(runs)?.id !== input.runId) return;
    const run = runs.find((candidate) => candidate.id === input.runId);
    const userMessage =
      run?.userMessageId == null
        ? undefined
        : (yield* projections.getMessagesById(input.threadId, [run.userMessageId])).get(
            run.userMessageId,
          );
    if (userMessage?.idleCompaction !== undefined) return;

    let pendingRequest: PendingRequestInput | undefined;
    if (input.request !== null) {
      const request = yield* projections.getRuntimeRequest(input.threadId, input.request.id);
      if (request?.status !== "pending") return;
      const { turnItems } = yield* projections.getThreadRecords(input.threadId, ["turnItems"], {
        turnItemTypes: ["user_input_request", "approval_request"],
      });
      const item = turnItems.find(
        (candidate) =>
          (candidate.type === "user_input_request" || candidate.type === "approval_request") &&
          candidate.requestId === request.id,
      );
      pendingRequest = item === undefined ? undefined : pendingRequestInput(request, item);
      if (pendingRequest === undefined) return;
    }

    const { messages } = yield* projections.getThreadRecords(input.threadId, ["messages"], {
      messageRoles: ["assistant"],
      messageRunIds: [input.runId],
    });
    const reply = messages
      .filter((message) => !message.streaming && message.text.trim() !== "")
      .toSorted(
        (left, right) =>
          DateTime.toEpochMillis(left.createdAt) - DateTime.toEpochMillis(right.createdAt),
      )
      .at(-1);
    if (reply === undefined && pendingRequest === undefined) return;

    const draft = yield* generator.generate({
      replyText: reply?.text ?? "",
      ...(pendingRequest === undefined ? {} : { pendingRequest }),
      threadTitle: thread.title,
      ...(userMessage === undefined || userMessage.text.trim() === ""
        ? {}
        : { lastUserMessage: userMessage.text }),
    });
    if (Option.isNone(draft)) return;
    yield* engine.dispatch({
      type: "thread.reply-summary.record",
      commandId: CommandId.make(
        `server:reply-summary:${input.threadId}:${input.runId}:${requestId ?? "reply"}`,
      ),
      threadId: input.threadId,
      summary: {
        ...draft.value,
        runId: input.runId,
        requestId,
        generatedAt: DateTime.formatIso(yield* DateTime.now),
      },
    });
  });

  // Runs for every domain event; most events return before any work is needed.
  const handle: ReplySummaryReactor["Service"]["handle"] = Effect.fnUntraced(
    function* (event) {
      if (event.type === "run.updated") {
        if (!SUMMARISED_RUN_STATUSES.has(event.payload.status)) return;
        yield* summarise({ threadId: event.threadId, runId: event.payload.id, request: null });
        return;
      }
      if (event.type !== "runtime-request.updated" || event.payload.status !== "pending") return;
      const runId =
        event.runId ??
        latestExecutedRun((yield* projections.getThreadRecords(event.threadId, ["runs"])).runs)?.id;
      if (runId === undefined) return;
      yield* summarise({ threadId: event.threadId, runId, request: event.payload });
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("writing a reply summary failed", { threadId: event.threadId, cause }),
        ),
      ),
  );

  const catchUp: ReplySummaryReactor["Service"]["catchUp"] = Effect.gen(function* () {
    const since = DateTime.subtractDuration(yield* DateTime.now, CATCH_UP_WINDOW);
    const { threads } = yield* projections.getShellSnapshot({ location: "active" });
    for (const shell of threads) {
      if (
        shell.latestRunId === null ||
        !SUMMARISED_RUN_STATUSES.has(shell.status) ||
        shell.latestRunCompletedAt == null ||
        DateTime.isLessThan(shell.latestRunCompletedAt, since) ||
        !isListedThreadLineage(shell.lineage) ||
        shell.replySummary?.runId === shell.latestRunId
      ) {
        continue;
      }
      yield* summarise({ threadId: shell.id, runId: shell.latestRunId, request: null }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("catching up a reply summary failed", { threadId: shell.id, cause }),
        ),
      );
    }
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("reply summary catch-up failed", { cause })),
    Effect.withSpan("ReplySummaryReactor.catchUp"),
  );

  const start: ReplySummaryReactor["Service"]["start"] = Effect.fn("ReplySummaryReactor.start")(
    function* () {
      yield* forkParked(
        Stream.runForEach(engine.streamDomainEvents, handle).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("reply summary event stream failed", { cause }),
          ),
        ),
      );
      yield* forkParked(catchUp);
    },
  );

  return { start, handle, catchUp } satisfies ReplySummaryReactor["Service"];
});

export const layer = Layer.effect(ReplySummaryReactor, make);

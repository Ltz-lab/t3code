import {
  CommandId,
  isListedThreadLineage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  type RunId,
  type RuntimeRequestId,
  type ThreadId,
} from "@t3tools/contracts";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ReplySummaryGenerator from "./ReplySummaryGenerator.ts";

/** Each summary costs a model call, so startup catch-up never reaches further back. */
const CATCH_UP_WINDOW = Duration.hours(24);

// Stopped runs are skipped: the user pressed Stop or the provider died mid-reply, and a summary
// of a cut-off reply would describe work that did not finish.
const SUMMARISED_RUN_STATUSES: ReadonlySet<string> = new Set(["completed", "failed"]);

const MAX_CONCURRENT_SUMMARIES = 3;

const ATTEMPTS_FILE = "reply-summary-attempts.json";

/** Attempt key to the epoch millis of the attempt. */
const AttemptsJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Number));
const decodeAttempts = Schema.decodeUnknownOption(AttemptsJson);
const encodeAttempts = Schema.encodeEffect(AttemptsJson);

/** `runId` null means the thread's latest run, read when the job runs. */
interface SummaryJob {
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly requestId: RuntimeRequestId | null;
}

// Request ids are unique, so a request job is known by its request alone.
const jobKey = (job: SummaryJob) =>
  job.requestId === null ? `run:${job.runId}` : `request:${job.requestId}`;

type PendingRequestInput = NonNullable<
  Parameters<
    ReplySummaryGenerator.ReplySummaryGenerator["Service"]["generate"]
  >[0]["pendingRequest"]
>;

export class ReplySummaryReactor extends Context.Service<
  ReplySummaryReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /** Queues the summary an event calls for; the model call runs on its own fiber. */
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
    /** Queues summaries for the last day's replies and requests that no reactor saw. */
    readonly catchUp: Effect.Effect<void>;
    /** Waits until no summary job is running. */
    readonly drain: Effect.Effect<void>;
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
  const fileSystem = yield* FileSystem.FileSystem;
  const attemptsPath = (yield* Path.Path).join(
    (yield* ServerConfig.ServerConfig).stateDir,
    ATTEMPTS_FILE,
  );

  const jobs = yield* FiberMap.make<ThreadId, void, never>();
  const runningJobKeys = new Map<ThreadId, string>();
  const modelCalls = yield* Semaphore.make(MAX_CONCURRENT_SUMMARIES);
  const attemptsWrite = yield* Semaphore.make(1);

  // Kept across restarts so catch-up does not pay again for a call that failed or was rejected.
  const attempts = new Map<string, number>();
  const loadedAt = DateTime.toEpochMillis(yield* DateTime.now);
  const stored = yield* fileSystem.readFileString(attemptsPath).pipe(
    Effect.map(decodeAttempts),
    Effect.orElseSucceed(() => Option.none<Record<string, number>>()),
  );
  for (const [key, at] of Object.entries(Option.getOrElse(stored, () => ({})))) {
    if (loadedAt - at < Duration.toMillis(CATCH_UP_WINDOW)) attempts.set(key, at);
  }

  const rememberAttempt = Effect.fnUntraced(function* (key: string) {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    attempts.set(key, now);
    for (const [storedKey, at] of attempts) {
      if (now - at >= Duration.toMillis(CATCH_UP_WINDOW)) attempts.delete(storedKey);
    }
    // A lost or torn write only costs one repeated call after a restart.
    yield* attemptsWrite
      .withPermits(1)(
        encodeAttempts(Object.fromEntries(attempts)).pipe(
          Effect.flatMap((contents) => fileSystem.writeFileString(attemptsPath, contents)),
        ),
      )
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("remembering a reply summary attempt failed", { cause }),
        ),
      );
  });

  const summarise = Effect.fn("ReplySummaryReactor.summarise")(
    function* (job: SummaryJob) {
      const { threadId } = job;
      const thread = yield* projections.getThread(threadId);
      if (
        !isListedThreadLineage(thread.lineage) ||
        thread.archivedAt !== null ||
        thread.deletedAt !== null
      ) {
        return;
      }
      const { runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
      // Checked again on record; checking here first saves the model call.
      const runId = latestExecutedRun(runs)?.id;
      if (runId === undefined || (job.runId !== null && job.runId !== runId)) return;
      const requestId = job.requestId;
      if (thread.replySummary?.runId === runId && thread.replySummary.requestId === requestId) {
        return;
      }
      const attemptKey = `${threadId}:${runId}:${requestId ?? "reply"}`;
      if (attempts.has(attemptKey)) return;
      const run = runs.find((candidate) => candidate.id === runId);
      const userMessage =
        run?.userMessageId == null
          ? undefined
          : (yield* projections.getMessagesById(threadId, [run.userMessageId])).get(
              run.userMessageId,
            );
      if (userMessage?.idleCompaction !== undefined) return;

      let pendingRequest: PendingRequestInput | undefined;
      if (requestId !== null) {
        const request = yield* projections.getRuntimeRequest(threadId, requestId);
        if (request?.status !== "pending") return;
        const { turnItems } = yield* projections.getThreadRecords(threadId, ["turnItems"], {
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

      const { messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
        messageRoles: ["assistant"],
        messageRunIds: [runId],
      });
      const reply = messages
        .filter((message) => !message.streaming && message.text.trim() !== "")
        .toSorted(
          (left, right) =>
            DateTime.toEpochMillis(left.createdAt) - DateTime.toEpochMillis(right.createdAt),
        )
        .at(-1);
      if (reply === undefined && pendingRequest === undefined) return;

      const generated = yield* Effect.exit(
        generator.generate({
          replyText: reply?.text ?? "",
          ...(pendingRequest === undefined ? {} : { pendingRequest }),
          threadTitle: thread.title,
          ...(userMessage === undefined || userMessage.text.trim() === ""
            ? {}
            : { lastUserMessage: userMessage.text }),
        }),
      );
      // `none` means summaries are off, so no call was made.
      if (!(Exit.isSuccess(generated) && Option.isNone(generated.value))) {
        yield* rememberAttempt(attemptKey);
      }
      const draft = yield* generated;
      if (Option.isNone(draft)) return;
      yield* engine.dispatch({
        type: "thread.reply-summary.record",
        commandId: CommandId.make(
          `server:reply-summary:${threadId}:${runId}:${requestId ?? "reply"}`,
        ),
        threadId,
        summary: {
          ...draft.value,
          runId,
          requestId,
          generatedAt: DateTime.formatIso(yield* DateTime.now),
        },
      });
    },
    // The staleness checks above run once a slot is free, right before the model call.
    (effect) => modelCalls.withPermits(1)(effect),
  );

  /**
   * One job per thread. `replace` interrupts a running job for other work on the thread;
   * `ifIdle` leaves any running job alone. The same work never starts twice.
   */
  const enqueue = (job: SummaryJob, mode: "replace" | "ifIdle") =>
    Effect.suspend(() => {
      const key = jobKey(job);
      const running = runningJobKeys.get(job.threadId);
      if (running === key || (mode === "ifIdle" && running !== undefined)) return Effect.void;
      runningJobKeys.set(job.threadId, key);
      return FiberMap.run(
        jobs,
        job.threadId,
        summarise(job).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : Effect.logWarning("writing a reply summary failed", {
                  threadId: job.threadId,
                  cause,
                }),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              if (runningJobKeys.get(job.threadId) === key) runningJobKeys.delete(job.threadId);
            }),
          ),
        ),
      ).pipe(Effect.asVoid);
    });

  // Runs for every domain event, so it only decides and queues.
  const handle: ReplySummaryReactor["Service"]["handle"] = Effect.fnUntraced(function* (event) {
    if (event.type === "run.updated") {
      if (!SUMMARISED_RUN_STATUSES.has(event.payload.status)) return;
      yield* enqueue(
        { threadId: event.threadId, runId: event.payload.id, requestId: null },
        "replace",
      );
      return;
    }
    if (event.type !== "runtime-request.updated") return;
    const job = {
      threadId: event.threadId,
      runId: event.runId ?? null,
      requestId: event.payload.id,
    };
    if (event.payload.status === "pending") {
      yield* enqueue(job, "replace");
    } else if (runningJobKeys.get(event.threadId) === jobKey(job)) {
      yield* FiberMap.remove(jobs, event.threadId);
    }
  });

  const catchUpJob = Effect.fnUntraced(function* (
    shell: OrchestrationV2ThreadShell,
    since: DateTime.Utc,
  ) {
    if (!isListedThreadLineage(shell.lineage)) return undefined;
    const pending = shell.pendingRuntimeRequest;
    if (pending !== null) {
      // Secret and link cards appear here too but are not runtime requests.
      const request = yield* projections.getRuntimeRequest(shell.id, pending.id);
      if (request?.status === "pending") {
        return DateTime.isLessThan(request.createdAt, since) ||
          shell.replySummary?.requestId === request.id
          ? undefined
          : { threadId: shell.id, runId: null, requestId: request.id };
      }
    }
    if (
      shell.latestRunId === null ||
      !SUMMARISED_RUN_STATUSES.has(shell.status) ||
      shell.latestRunCompletedAt == null ||
      DateTime.isLessThan(shell.latestRunCompletedAt, since) ||
      (shell.replySummary?.runId === shell.latestRunId && shell.replySummary.requestId === null)
    ) {
      return undefined;
    }
    return { threadId: shell.id, runId: shell.latestRunId, requestId: null };
  });

  const catchUp: ReplySummaryReactor["Service"]["catchUp"] = Effect.gen(function* () {
    const since = DateTime.subtractDuration(yield* DateTime.now, CATCH_UP_WINDOW);
    const { threads } = yield* projections.getShellSnapshot({ location: "active" });
    for (const shell of threads) {
      const job = yield* catchUpJob(shell, since);
      if (job !== undefined) yield* enqueue(job, "ifIdle");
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

  return {
    start,
    handle,
    catchUp,
    drain: FiberMap.awaitEmpty(jobs),
  } satisfies ReplySummaryReactor["Service"];
});

export const layer = Layer.effect(ReplySummaryReactor, make);

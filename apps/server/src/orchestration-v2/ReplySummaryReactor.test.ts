import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ReplySummaryDraft,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ReplySummaryGenerator from "./ReplySummaryGenerator.ts";
import * as ReplySummaryReactor from "./ReplySummaryReactor.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for reply summaries"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerOrchestration = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "reply-summary" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

type GeneratorInput = Parameters<
  ReplySummaryGenerator.ReplySummaryGenerator["Service"]["generate"]
>[0];

const draft: ReplySummaryDraft = {
  whatHappened: "The agent fixed the login bug.",
  whatYouNeedToDo: null,
  watchOut: null,
  replies: [{ label: "Ship it", message: "Open a pull request." }],
};

/** Records every call; `answer` decides each call's result in order. */
const withGenerator = (
  calls: Array<GeneratorInput>,
  answer: (
    call: number,
  ) => Effect.Effect<
    Option.Option<ReplySummaryDraft>,
    ReplySummaryGenerator.ReplySummaryGenerationError
  >,
) =>
  Effect.provide(
    ReplySummaryReactor.layer.pipe(
      Layer.provide(
        Layer.succeed(ReplySummaryGenerator.ReplySummaryGenerator, {
          generate: (input) => {
            calls.push(input);
            return answer(calls.length);
          },
        }),
      ),
      Layer.provideMerge(layerOrchestration),
    ),
  );

const createThread = Effect.fn("test.createThread")(function* (threadId: ThreadId) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${threadId}`),
    threadId,
    projectId: ProjectId.make("project:reply-summary"),
    title: "Fix login",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
});

const startRun = Effect.fn("test.startRun")(function* (threadId: ThreadId, key: string) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const messageId = MessageId.make(`message:${threadId}:${key}`);
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`start:${threadId}:${key}`),
    threadId,
    messageId,
    text: `Please fix the login bug (${key})`,
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  const { runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
  return runs.find((run) => run.userMessageId === messageId)!;
});

/** Writes the run's assistant reply and its end, and returns the run event the reactor reads. */
const endRun = Effect.fn("test.endRun")(function* (
  run: OrchestrationV2Run,
  status: OrchestrationV2Run["status"],
  reply: string | null,
  completedAt?: DateTime.Utc,
) {
  const eventSink = yield* EventSink.EventSinkV2;
  const now = completedAt ?? (yield* DateTime.now);
  const runEvent = {
    id: EventId.make(`event:${run.id}:${status}`),
    type: "run.updated",
    threadId: run.threadId,
    runId: run.id,
    occurredAt: now,
    payload: { ...run, status, completedAt: now },
  } satisfies OrchestrationV2DomainEvent;
  yield* eventSink.write({
    events: [
      ...(reply === null
        ? []
        : [
            {
              id: EventId.make(`event:${run.id}:reply`),
              type: "message.updated",
              threadId: run.threadId,
              runId: run.id,
              occurredAt: now,
              payload: {
                createdBy: "agent",
                creationSource: "server",
                id: MessageId.make(`message:${run.id}:reply`),
                threadId: run.threadId,
                runId: run.id,
                nodeId: run.rootNodeId,
                role: "assistant",
                text: reply,
                attachments: [],
                streaming: false,
                createdAt: now,
                updatedAt: now,
              },
            } satisfies OrchestrationV2DomainEvent,
          ]),
      runEvent,
    ],
  });
  return runEvent;
});

const shellSummary = Effect.fn("test.shellSummary")(function* (threadId: ThreadId) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  return (yield* projections.getThreadShell(threadId))?.replySummary ?? null;
});

it.effect("records a summary once per finished run, and none for stopped or empty runs", () => {
  const calls: Array<GeneratorInput> = [];
  return Effect.gen(function* () {
    const reactor = yield* ReplySummaryReactor.ReplySummaryReactor;
    const threadId = ThreadId.make("thread:reply-summary");
    yield* createThread(threadId);

    const first = yield* startRun(threadId, "first");
    const completed = yield* endRun(first, "completed", "I fixed the login bug in auth.ts.");
    yield* reactor.handle(completed);
    yield* reactor.handle(completed);
    assert.deepEqual(calls, [
      {
        replyText: "I fixed the login bug in auth.ts.",
        threadTitle: "Fix login",
        lastUserMessage: "Please fix the login bug (first)",
      },
    ]);
    const summary = yield* shellSummary(threadId);
    assert.deepInclude(summary, { ...draft, runId: first.id, requestId: null });

    const stopped = yield* startRun(threadId, "stopped");
    yield* reactor.handle(yield* endRun(stopped, "interrupted", "Half a reply"));
    const silent = yield* startRun(threadId, "silent");
    yield* reactor.handle(yield* endRun(silent, "completed", null));
    assert.equal(calls.length, 1);
    assert.deepEqual(yield* shellSummary(threadId), summary);
  }).pipe(withGenerator(calls, () => Effect.succeedSome(draft)));
});

it.effect("summarises a pending question with the request it waits on", () => {
  const calls: Array<GeneratorInput> = [];
  return Effect.gen(function* () {
    const reactor = yield* ReplySummaryReactor.ReplySummaryReactor;
    const eventSink = yield* EventSink.EventSinkV2;
    const threadId = ThreadId.make("thread:reply-summary-question");
    yield* createThread(threadId);
    const run = yield* startRun(threadId, "question");
    const now = yield* DateTime.now;
    const requestId = RuntimeRequestId.make("request:reply-summary");
    const question = {
      id: EventId.make("event:reply-summary-question"),
      type: "runtime-request.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: {
        id: requestId,
        nodeId: run.rootNodeId!,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "user_input",
        status: "pending",
        responseCapability: { type: "message" },
        createdAt: now,
        resolvedAt: null,
      },
    } satisfies OrchestrationV2DomainEvent;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("event:reply-summary-question-item"),
          type: "turn-item.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: {
            id: TurnItemId.make("turn-item:reply-summary-question"),
            threadId,
            runId: run.id,
            nodeId: run.rootNodeId,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "waiting",
            title: null,
            startedAt: now,
            completedAt: null,
            updatedAt: now,
            type: "user_input_request",
            requestId,
            questions: [
              {
                id: "0",
                header: "Database",
                question: "Which database should I use?",
                options: [
                  { label: "Postgres", description: "Managed" },
                  { label: "SQLite", description: "Local file" },
                ],
              },
            ],
          },
        },
        question,
      ],
    });
    yield* reactor.handle(question);
    assert.deepEqual(calls, [
      {
        replyText: "",
        pendingRequest: {
          kind: "question",
          text: "Which database should I use?",
          options: ["Postgres", "SQLite"],
        },
        threadTitle: "Fix login",
        lastUserMessage: "Please fix the login bug (question)",
      },
    ]);
    assert.deepInclude(yield* shellSummary(threadId), { runId: run.id, requestId });
  }).pipe(withGenerator(calls, () => Effect.succeedSome(draft)));
});

it.effect("skips subagent threads", () => {
  const calls: Array<GeneratorInput> = [];
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const reactor = yield* ReplySummaryReactor.ReplySummaryReactor;
    const parentThreadId = ThreadId.make("thread:reply-summary-parent");
    yield* createThread(parentThreadId);
    const parentRun = yield* startRun(parentThreadId, "delegate");
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make("delegate:reply-summary"),
      parentThreadId,
      parentRunId: parentRun.id,
      parentNodeId: parentRun.rootNodeId!,
      task: "Research the sources",
      completionWake: "settled_only",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const task = (yield* projections.getThreadProjection(parentThreadId)).subagents[0]!;
    const childRun = (yield* projections.getThreadRecords(task.childThreadId!, ["runs"])).runs[0]!;
    yield* reactor.handle(yield* endRun(childRun, "completed", "Found three sources."));
    assert.deepEqual(calls, []);
    assert.isNull(yield* shellSummary(task.childThreadId!));
  }).pipe(withGenerator(calls, () => Effect.succeedSome(draft)));
});

it.effect("records nothing when the generator has nothing, and survives a failed call", () => {
  const calls: Array<GeneratorInput> = [];
  return Effect.gen(function* () {
    const reactor = yield* ReplySummaryReactor.ReplySummaryReactor;
    const threadId = ThreadId.make("thread:reply-summary-failures");
    yield* createThread(threadId);

    yield* reactor.handle(yield* endRun(yield* startRun(threadId, "off"), "completed", "Done."));
    assert.isNull(yield* shellSummary(threadId));
    yield* reactor.handle(yield* endRun(yield* startRun(threadId, "broken"), "failed", "Crashed."));
    assert.isNull(yield* shellSummary(threadId));

    const recovered = yield* startRun(threadId, "recovered");
    yield* reactor.handle(yield* endRun(recovered, "completed", "Fixed it."));
    assert.equal(calls.length, 3);
    assert.deepInclude(yield* shellSummary(threadId), { runId: recovered.id });
  }).pipe(
    withGenerator(calls, (call) =>
      call === 1
        ? Effect.succeedNone
        : call === 2
          ? Effect.fail(
              new ReplySummaryGenerator.ReplySummaryGenerationError({ cause: "model down" }),
            )
          : Effect.succeedSome(draft),
    ),
  );
});

it.effect("rejects a summary for a run that is no longer the latest", () => {
  const calls: Array<GeneratorInput> = [];
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:reply-summary-stale");
    yield* createThread(threadId);
    const older = yield* startRun(threadId, "older");
    yield* endRun(older, "completed", "First answer.");
    const newer = yield* startRun(threadId, "newer");
    const record = (runId: typeof older.id, key: string) =>
      orchestrator.dispatch({
        type: "thread.reply-summary.record",
        commandId: CommandId.make(`record:${key}`),
        threadId,
        summary: { ...draft, runId, requestId: null, generatedAt: "2026-11-13T00:00:00.000Z" },
      });

    const stale = yield* record(older.id, "older").pipe(Effect.flip);
    assert.equal(stale._tag, "OrchestratorDispatchError");
    assert.isNull(yield* shellSummary(threadId));
    const before = yield* Orchestrator.OrchestratorV2.use((engine) =>
      engine.getThreadProjection(threadId),
    );
    yield* record(newer.id, "newer");
    const after = yield* Orchestrator.OrchestratorV2.use((engine) =>
      engine.getThreadProjection(threadId),
    );
    assert.deepInclude(yield* shellSummary(threadId), { runId: newer.id });
    // A summary is not activity, so thread lists keep their order.
    assert.equal(
      DateTime.toEpochMillis(after.thread.updatedAt),
      DateTime.toEpochMillis(before.thread.updatedAt),
    );
  }).pipe(withGenerator(calls, () => Effect.succeedSome(draft)));
});

it.effect("catches up only replies that finished in the last day without a summary", () => {
  const calls: Array<GeneratorInput> = [];
  return Effect.gen(function* () {
    const reactor = yield* ReplySummaryReactor.ReplySummaryReactor;
    yield* TestClock.adjust("3 days");
    const now = yield* DateTime.now;
    const recentThreadId = ThreadId.make("thread:reply-summary-recent");
    const oldThreadId = ThreadId.make("thread:reply-summary-old");
    yield* createThread(recentThreadId);
    yield* createThread(oldThreadId);
    const recent = yield* startRun(recentThreadId, "recent");
    yield* endRun(recent, "completed", "Recent answer.");
    yield* endRun(
      yield* startRun(oldThreadId, "old"),
      "completed",
      "Old answer.",
      DateTime.subtract(now, { hours: 25 }),
    );

    yield* reactor.catchUp;
    yield* reactor.catchUp;
    assert.deepEqual(
      calls.map((call) => call.replyText),
      ["Recent answer."],
    );
    assert.deepInclude(yield* shellSummary(recentThreadId), { runId: recent.id });
    assert.isNull(yield* shellSummary(oldThreadId));
  }).pipe(withGenerator(calls, () => Effect.succeedSome(draft)));
});

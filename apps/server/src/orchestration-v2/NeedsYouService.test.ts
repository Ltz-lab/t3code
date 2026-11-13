import * as NodeServices from "@effect/platform-node/NodeServices";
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
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as NeedsYouService from "./NeedsYouService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for the inbox"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;

const withInbox = Effect.provide(
  NeedsYouService.layer.pipe(
    Layer.provideMerge(
      Layer.effect(
        ServerConfig.ServerConfig,
        ProviderReplayHarness.makeReplayServerConfig("needs-you").pipe(Effect.orDie),
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
    Layer.provideMerge(
      Layer.mergeAll(
        layerDatabase,
        ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
        EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
        ProviderReplayHarness.layerWithRegistry(
          { name: "needs-you" },
          ProviderAdapterRegistry.layerFromAdapters([adapter]),
          { databaseLayer: layerDatabase, runEffectWorker: false },
        ),
      ),
    ),
  ),
);

const visit = Effect.fn("test.visit")(function* (threadId: ThreadId, at: DateTime.Utc) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.visit",
    commandId: CommandId.make(`visit:${threadId}:${DateTime.toEpochMillis(at)}`),
    threadId,
    visitedAt: DateTime.formatIso(at),
  });
});

/** A thread the user has opened once, with one run that ended with `reply`. */
const finishedThread = Effect.fn("test.finishedThread")(function* (key: string, reply: string) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const threadId = ThreadId.make(`thread:${key}`);
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${threadId}`),
    threadId,
    projectId: ProjectId.make("project:needs-you"),
    title: `Thread ${key}`,
    modelSelection: { instanceId, model: "gpt-5.1-codex" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* visit(threadId, yield* DateTime.now);
  yield* TestClock.adjust(Duration.seconds(1));
  const messageId = MessageId.make(`message:${threadId}`);
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`start:${threadId}`),
    threadId,
    messageId,
    text: "Fix the login bug",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  const { runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
  const run = runs.find((candidate) => candidate.userMessageId === messageId)!;
  const now = yield* DateTime.now;
  yield* eventSink.write({
    events: [
      {
        id: EventId.make(`event:${run.id}:reply`),
        type: "message.updated",
        threadId,
        runId: run.id,
        occurredAt: now,
        payload: {
          createdBy: "agent",
          creationSource: "server",
          id: MessageId.make(`message:${run.id}:reply`),
          threadId,
          runId: run.id,
          nodeId: run.rootNodeId,
          role: "assistant",
          text: reply,
          attachments: [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
        },
      },
      {
        id: EventId.make(`event:${run.id}:completed`),
        type: "run.updated",
        threadId,
        runId: run.id,
        occurredAt: now,
        payload: { ...run, status: "completed", completedAt: now },
      },
    ],
  });
  return { threadId, run };
});

const askQuestion = Effect.fn("test.askQuestion")(function* (run: OrchestrationV2Run) {
  const eventSink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  const requestId = RuntimeRequestId.make(`request:${run.id}`);
  yield* eventSink.write({
    events: [
      {
        id: EventId.make(`event:${run.id}:question-item`),
        type: "turn-item.updated",
        threadId: run.threadId,
        runId: run.id,
        occurredAt: now,
        payload: {
          id: TurnItemId.make(`turn-item:${run.id}:question`),
          threadId: run.threadId,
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
      {
        id: EventId.make(`event:${run.id}:question`),
        type: "runtime-request.updated",
        threadId: run.threadId,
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
      } satisfies OrchestrationV2DomainEvent,
    ],
  });
  return requestId;
});

it.effect("lists a finished reply until the user has seen it", () =>
  Effect.gen(function* () {
    const inbox = yield* NeedsYouService.NeedsYouService;
    const { threadId, run } = yield* finishedThread("seen", "I fixed the login bug.");

    const before = yield* inbox.list({ limit: 20 });
    assert.deepEqual(
      before.items.map(({ key, reason, lastReply, request }) => ({
        key,
        reason,
        lastReply,
        request,
      })),
      [
        {
          key: NeedsYouService.needsYouItemKey(threadId, run.id, "finished"),
          reason: "finished",
          lastReply: "I fixed the login bug.",
          request: null,
        },
      ],
    );
    assert.strictEqual(NeedsYouService.threadIdOfNeedsYouKey(before.items[0]!.key), threadId);

    yield* TestClock.adjust(Duration.seconds(1));
    yield* visit(threadId, yield* DateTime.now);
    assert.deepEqual((yield* inbox.list({ limit: 20 })).items, []);
  }).pipe(withInbox),
);

it.effect("shows an open question with its choices under a key that names the request", () =>
  Effect.gen(function* () {
    const inbox = yield* NeedsYouService.NeedsYouService;
    const { threadId, run } = yield* finishedThread("question", "Which database?");
    const requestId = yield* askQuestion(run);

    const [item] = (yield* inbox.list({ limit: 20 })).items;
    assert.strictEqual(item?.reason, "question");
    assert.strictEqual(item?.key, NeedsYouService.needsYouItemKey(threadId, run.id, requestId));
    assert.deepEqual(item?.request, {
      kind: "question",
      requestId,
      questions: [
        { id: "0", question: "Which database should I use?", options: ["Postgres", "SQLite"] },
      ],
    });
  }).pipe(withInbox),
);

it.effect("waits until an item it does not know appears, or times out", () =>
  Effect.gen(function* () {
    const inbox = yield* NeedsYouService.NeedsYouService;
    const { run } = yield* finishedThread("known", "Done.");
    const known = new Set((yield* inbox.list({ limit: 20 })).items.map((item) => item.key));

    const quiet = yield* inbox
      .waitForNew({ limit: 20, knownKeys: known, timeout: Duration.seconds(30) })
      .pipe(Effect.forkChild);
    yield* TestClock.adjust(Duration.seconds(30));
    const timedOut = yield* Fiber.join(quiet);
    assert.isTrue(timedOut.timedOut);
    assert.deepEqual(
      timedOut.items.map((item) => item.key),
      [...known],
    );

    const waiting = yield* inbox
      .waitForNew({ limit: 20, knownKeys: known, timeout: Duration.seconds(30) })
      .pipe(Effect.forkChild);
    const requestId = yield* askQuestion(run);
    // The one-time recheck finds it even if the question landed before the subscription.
    yield* TestClock.adjust(Duration.seconds(1));
    const found = yield* Fiber.join(waiting);
    assert.isFalse(found.timedOut);
    assert.isTrue(found.items.some((item) => item.key.endsWith(`|${requestId}`)));
  }).pipe(withInbox),
);

import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ReplyRewrite,
  RuntimeRequestId,
  TextGenerationError,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { ReplyRewriteGenerationInput } from "@t3tools/provider-core/server/textGeneration";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ReplyRewriteService from "./ReplyRewriteService.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const yesmanModel = { instanceId, model: "gpt-5.1-codex-mini" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for reply rewrites"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerOrchestration = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "reply-rewrite" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const withRewriter = (
  settings: Parameters<typeof ServerSettings.layerTest>[0],
  calls: Array<ReplyRewriteGenerationInput>,
  result: Effect.Effect<ReplyRewrite, TextGenerationError>,
) =>
  Effect.provide(
    ReplyRewriteService.layer.pipe(
      Layer.provide(
        Layer.mock(TextGeneration.TextGeneration)({
          generateReplyRewrite: (input) => {
            calls.push(input);
            return result;
          },
        }),
      ),
      Layer.provide(ServerSettings.layerTest(settings)),
      Layer.provide(NodeServices.layer),
      Layer.provideMerge(layerOrchestration),
    ),
  );

/** A thread whose latest run replied twice and then asked a question it still waits on. */
const seedThread = Effect.fn("test.seedThread")(function* (threadId: ThreadId) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${threadId}`),
    threadId,
    projectId: ProjectId.make("project:reply-rewrite"),
    title: "Pick a database",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  const userMessageId = MessageId.make(`message:${threadId}:user`);
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`start:${threadId}`),
    threadId,
    messageId: userMessageId,
    text: "Set up storage",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  const run = (yield* projections.getThreadRecords(threadId, ["runs"])).runs.find(
    (candidate) => candidate.userMessageId === userMessageId,
  )!;
  const now = yield* DateTime.now;
  const reply = (key: string, text: string, at: DateTime.Utc) =>
    ({
      id: EventId.make(`event:${run.id}:${key}`),
      type: "message.updated",
      threadId,
      runId: run.id,
      occurredAt: at,
      payload: {
        createdBy: "agent",
        creationSource: "server",
        id: MessageId.make(`message:${run.id}:${key}`),
        threadId,
        runId: run.id,
        nodeId: run.rootNodeId,
        role: "assistant",
        text,
        attachments: [],
        streaming: false,
        createdAt: at,
        updatedAt: at,
      },
    }) as const;
  const requestId = RuntimeRequestId.make(`request:${threadId}`);
  yield* eventSink.write({
    events: [
      reply("early", "Looking at the storage code.", DateTime.subtract(now, { seconds: 5 })),
      reply("final", "Storage can use Postgres or SQLite.", now),
      {
        id: EventId.make(`event:${threadId}:question-item`),
        type: "turn-item.updated",
        threadId,
        runId: run.id,
        occurredAt: now,
        payload: {
          id: TurnItemId.make(`turn-item:${threadId}:question`),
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
      {
        id: EventId.make(`event:${threadId}:question`),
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
      },
    ],
  });
});

const threadId = ThreadId.make("thread:reply-rewrite");
const rewritten = { message: "Use SQLite so the data stays in a local file." };

it.effect("rewrites with the latest reply, the pending question, and the yesman model", () => {
  const calls: Array<ReplyRewriteGenerationInput> = [];
  return Effect.gen(function* () {
    yield* seedThread(threadId);
    const service = yield* ReplyRewriteService.ReplyRewriteService;
    const result = yield* service.rewrite({ threadId, text: "sqlite" });
    assert.deepEqual(result, rewritten);
    assert.equal(calls.length, 1);
    assert.deepInclude(calls[0], {
      userText: "sqlite",
      replyText: "Storage can use Postgres or SQLite.",
      pendingQuestion: "Which database should I use?",
      modelSelection: yesmanModel,
    });
    assert.include(calls[0]!.cwd, "t3-yesman-rewrite-");
  }).pipe(
    withRewriter({ yesman: { modelSelection: yesmanModel } }, calls, Effect.succeed(rewritten)),
  );
});

it.effect("returns the user's text unchanged when yesman is off", () => {
  const calls: Array<ReplyRewriteGenerationInput> = [];
  return Effect.gen(function* () {
    yield* seedThread(threadId);
    const service = yield* ReplyRewriteService.ReplyRewriteService;
    assert.deepEqual(yield* service.rewrite({ threadId, text: "sqlite" }), { message: "sqlite" });
    assert.equal(calls.length, 0);
  }).pipe(withRewriter({ yesman: { enabled: false } }, calls, Effect.succeed(rewritten)));
});

it.effect("returns the user's text unchanged when the model call fails", () => {
  const calls: Array<ReplyRewriteGenerationInput> = [];
  return Effect.gen(function* () {
    yield* seedThread(threadId);
    const service = yield* ReplyRewriteService.ReplyRewriteService;
    assert.deepEqual(yield* service.rewrite({ threadId, text: "sqlite" }), { message: "sqlite" });
    assert.equal(calls.length, 1);
  }).pipe(
    withRewriter(
      {},
      calls,
      Effect.fail(
        new TextGenerationError({ operation: "generateReplyRewrite", detail: "model down" }),
      ),
    ),
  );
});

import {
  isListedThreadLineage,
  type NeedsYouItem,
  type NeedsYouRequest,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ProviderApprovalDecision,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import {
  currentReplySummary,
  groupNeedsYouThreads,
  type NeedsYouEntry,
  type NeedsYouThread,
  presentNeedsYouThread,
} from "@t3tools/shared/needsYou";
import { pendingSubagentRequestsByThread } from "@t3tools/shared/pendingSubagentRequests";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const LAST_REPLY_MAX_CHARS = 2_000;
const RECHECK_AFTER = Duration.seconds(1);
const DEFAULT_DECISIONS: ReadonlyArray<ProviderApprovalDecision> = ["accept", "decline"];

/** Events that can move a thread in or out of Needs you; streaming deltas are left out. */
const movesInbox = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type === "plan.updated" ||
  event.type === "subagent.updated";

export interface NeedsYouSnapshot {
  readonly items: ReadonlyArray<NeedsYouItem>;
  readonly working: number;
  /** Items past `limit`. */
  readonly more: number;
}

export interface NeedsYouListInput {
  readonly projectId?: ProjectId | undefined;
  readonly limit: number;
}

/** The key names the run and request, so it changes whenever the thread moves on. */
export function needsYouItemKey(
  threadId: ThreadId,
  runId: string,
  requestIdOrReason: string,
): string {
  return `${threadId}|${runId}|${requestIdOrReason}`;
}

/** The thread a key names; keys from this service always parse. */
export function threadIdOfNeedsYouKey(key: string): string | undefined {
  const parts = key.split("|");
  return parts.length < 3 ? undefined : parts.slice(0, -2).join("|");
}

export class NeedsYouService extends Context.Service<
  NeedsYouService,
  {
    /** What waits on the user, oldest wait first. */
    readonly list: (
      input: NeedsYouListInput,
    ) => Effect.Effect<NeedsYouSnapshot, ProjectionStore.ProjectionStoreV2Error>;
    /**
     * Resolves once an item's key is not in `knownKeys`, or with the current
     * list when `timeout` passes first.
     */
    readonly waitForNew: (
      input: NeedsYouListInput & {
        readonly knownKeys: ReadonlySet<string>;
        readonly timeout: Duration.Duration;
      },
    ) => Effect.Effect<
      NeedsYouSnapshot & { readonly timedOut: boolean },
      ProjectionStore.ProjectionStoreV2Error | Orchestrator.OrchestratorV2Error
    >;
    /** The thread's item now, or none when it no longer needs the user. */
    readonly item: (
      threadId: ThreadId,
    ) => Effect.Effect<Option.Option<NeedsYouItem>, ProjectionStore.ProjectionStoreV2Error>;
  }
>()("t3/orchestration-v2/NeedsYouService") {}

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const engine = yield* Orchestrator.OrchestratorV2;

  const pendingRequest = Effect.fn("NeedsYouService.pendingRequest")(function* (
    shell: OrchestrationV2ThreadShell,
  ) {
    const pending = shell.pendingRuntimeRequest;
    if (pending === null || pending.kind === "auth_refresh") return null;
    const request = yield* projections.getRuntimeRequest(shell.id, pending.id);
    if (request?.status !== "pending") return null;
    const { turnItems } = yield* projections.getThreadRecords(shell.id, ["turnItems"], {
      turnItemTypes: ["user_input_request", "approval_request"],
    });
    for (const item of turnItems) {
      if (item.type === "user_input_request" && item.requestId === pending.id) {
        return {
          kind: "question",
          requestId: pending.id,
          questions: item.questions.map((question) => ({
            id: question.id,
            question: question.question,
            options: question.options.map((option) => option.label),
            ...(question.multiSelect === undefined ? {} : { multiSelect: question.multiSelect }),
            ...(question.allowCustomAnswer === undefined
              ? {}
              : { allowCustomAnswer: question.allowCustomAnswer }),
          })),
        } satisfies NeedsYouRequest;
      }
      if (item.type === "approval_request" && item.requestId === pending.id) {
        return {
          kind: "approval",
          requestId: pending.id,
          prompt: item.prompt ?? item.reason ?? item.title ?? item.requestKind,
          decisions: item.options?.map((option) => option.decision) ?? DEFAULT_DECISIONS,
        } satisfies NeedsYouRequest;
      }
    }
    return null;
  });

  const latestReply = Effect.fn("NeedsYouService.latestReply")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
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
    return reply === undefined
      ? null
      : Array.from(reply.text).slice(0, LAST_REPLY_MAX_CHARS).join("");
  });

  const toItem = Effect.fn("NeedsYouService.toItem")(function* (
    entry: NeedsYouEntry<NeedsYouThread & { readonly raw: OrchestrationV2ThreadShell }>,
  ) {
    const raw = entry.shell.raw;
    const reason = entry.reason ?? "finished";
    const summary = currentReplySummary(entry.shell, raw.replySummary);
    const request =
      reason === "approval" || reason === "question" ? yield* pendingRequest(raw) : null;
    const lastReply =
      summary !== null || raw.latestRunId === null
        ? null
        : yield* latestReply(raw.id, raw.latestRunId);
    return {
      key: needsYouItemKey(
        raw.id,
        raw.latestRunId ?? "none",
        raw.pendingRuntimeRequest?.id ?? reason,
      ),
      threadId: raw.id,
      projectId: raw.projectId,
      title: raw.title,
      reason,
      waitingSince: DateTime.formatIso(DateTime.makeUnsafe(entry.sortAt)),
      summary:
        summary === null
          ? null
          : {
              whatHappened: summary.whatHappened,
              whatYouNeedToDo: summary.whatYouNeedToDo,
              watchOut: summary.watchOut,
            },
      replies: summary?.replies ?? [],
      lastReply,
      request,
    } satisfies NeedsYouItem;
  });

  const groups = Effect.fn("NeedsYouService.groups")(function* (projectId: ProjectId | undefined) {
    const { threads } = yield* projections.getShellSnapshot({
      location: "active",
      ...(projectId === undefined ? {} : { projectId }),
    });
    const subagentRequests = pendingSubagentRequestsByThread(threads);
    const listed = threads
      .filter(
        (shell) =>
          isListedThreadLineage(shell.lineage) &&
          shell.archivedAt === null &&
          shell.deletedAt === null,
      )
      .map((shell) => ({
        ...presentNeedsYouThread(shell, subagentRequests.get(shell.id) ?? null),
        raw: shell,
      }));
    return groupNeedsYouThreads(listed, (thread) => thread.lastVisitedAt ?? undefined);
  });

  const list: NeedsYouService["Service"]["list"] = Effect.fn("NeedsYouService.list")(
    function* (input) {
      const { needsYou, working } = yield* groups(input.projectId);
      const items = yield* Effect.forEach(needsYou.slice(0, input.limit), toItem, {
        concurrency: 4,
      });
      return {
        items,
        working: working.length,
        more: Math.max(0, needsYou.length - input.limit),
      };
    },
  );

  const hasNew = (snapshot: NeedsYouSnapshot, knownKeys: ReadonlySet<string>) =>
    snapshot.items.some((item) => !knownKeys.has(item.key));

  const waitForNew: NeedsYouService["Service"]["waitForNew"] = Effect.fn(
    "NeedsYouService.waitForNew",
  )(function* (input) {
    const first = yield* list(input);
    if (hasNew(first, input.knownKeys)) return { ...first, timedOut: false };
    // The stream starts at the log's end when it subscribes; reading once more a moment
    // later covers a change that landed between the first list and that subscription.
    const found = yield* Stream.merge(
      engine.streamDomainEvents.pipe(Stream.filter(movesInbox)),
      Stream.fromEffect(Effect.sleep(RECHECK_AFTER)),
    ).pipe(
      Stream.mapEffect(() => list(input)),
      Stream.filter((snapshot) => hasNew(snapshot, input.knownKeys)),
      Stream.runHead,
      Effect.timeoutOption(input.timeout),
      Effect.map(Option.flatten),
    );
    if (Option.isSome(found)) return { ...found.value, timedOut: false };
    return { ...(yield* list(input)), timedOut: true };
  });

  const item: NeedsYouService["Service"]["item"] = Effect.fn("NeedsYouService.item")(
    function* (threadId) {
      const shell = yield* projections.getThreadShell(threadId);
      if (shell === null) return Option.none();
      const { needsYou } = yield* groups(shell.projectId);
      const entry = needsYou.find((candidate) => candidate.shell.raw.id === threadId);
      return entry === undefined ? Option.none() : Option.some(yield* toItem(entry));
    },
  );

  return { list, waitForNew, item } satisfies NeedsYouService["Service"];
});

export const layer = Layer.effect(NeedsYouService, make);

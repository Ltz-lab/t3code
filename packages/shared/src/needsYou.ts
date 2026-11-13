import type {
  NeedsYouReason,
  OrchestrationV2ProviderFailureClass,
  OrchestrationV2RunStatus,
  OrchestrationV2ThreadShell,
  ProviderInteractionMode,
  ReplySummary,
  RunId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { backgroundWorkHoldsCompletion } from "./orchestrationV2PendingBackgroundWork.ts";
import type { PendingSubagentRequest } from "./pendingSubagentRequests.ts";

export type NeedsYouGroup = "needs-you" | "working" | "done";

export type { NeedsYouReason };

/** What a thread waits on, or whether it works. Ready waits on the user. */
export type ThreadAttention =
  | "approval"
  | "input"
  | "request"
  | "working"
  | "waiting"
  | "failed"
  | "limited"
  | "ready";

/** The thread fields these rules read, in the shape clients present a shell. */
export interface NeedsYouThread {
  readonly hasPendingApprovals: boolean;
  readonly hasPendingUserInput: boolean;
  readonly pendingSubagentRequest?: PendingSubagentRequest | null | undefined;
  readonly pendingGuestMessageCount?: number | undefined;
  readonly blockedOnThreadWait?: boolean | undefined;
  readonly interactionMode: ProviderInteractionMode;
  readonly hasActionableProposedPlan: boolean;
  readonly runtime: {
    readonly status: OrchestrationV2RunStatus | "idle";
    readonly activeRunId: RunId | null;
    readonly lastErrorClass?: OrchestrationV2ProviderFailureClass | null | undefined;
    readonly lastError?: string | null | undefined;
  } | null;
  readonly latestRun: {
    readonly runId: RunId;
    readonly status: OrchestrationV2RunStatus;
    readonly requestedAt: string | null;
    readonly completedAt: string | null;
  } | null;
  readonly updatedAt: string;
  readonly source: Pick<OrchestrationV2ThreadShell, "pendingRuntimeRequest">;
}

export interface NeedsYouEntry<T extends NeedsYouThread = NeedsYouThread> {
  readonly shell: T;
  readonly group: NeedsYouGroup;
  readonly reason: NeedsYouReason | null;
  /** When the thread started waiting, or last moved, in epoch ms; orders each group. */
  readonly sortAt: number;
}

export interface NeedsYouGroups<T extends NeedsYouThread = NeedsYouThread> {
  readonly needsYou: ReadonlyArray<NeedsYouEntry<T>>;
  readonly working: ReadonlyArray<NeedsYouEntry<T>>;
  readonly done: ReadonlyArray<NeedsYouEntry<T>>;
}

const ACTIVE_STATUSES: ReadonlySet<string> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

const TERMINAL_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);

function timestampMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function nullableIso(value: DateTime.Utc | null | undefined): string | null {
  return value == null ? null : DateTime.formatIso(value);
}

/**
 * The fields of `NeedsYouThread` from the server's shell. Clients get the same
 * fields from `presentThreadShell`; a client-runtime test keeps the two equal.
 */
export function presentNeedsYouThread(
  thread: OrchestrationV2ThreadShell,
  pendingSubagentRequest: PendingSubagentRequest | null = null,
): NeedsYouThread & { readonly lastVisitedAt: string | null | undefined } {
  const updatedAt = DateTime.formatIso(thread.updatedAt);
  const parkAtIdle =
    backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? []) &&
    thread.status !== "failed";
  const hasRuntime =
    thread.latestRunId !== null || thread.activeProviderThreadId !== null || parkAtIdle;
  return {
    hasPendingApprovals:
      thread.pendingRuntimeRequest !== null &&
      thread.pendingRuntimeRequest.kind !== "user_input" &&
      thread.pendingRuntimeRequest.kind !== "auth_refresh",
    hasPendingUserInput: thread.pendingRuntimeRequest?.kind === "user_input",
    pendingSubagentRequest,
    pendingGuestMessageCount: thread.pendingGuestMessageCount ?? 0,
    blockedOnThreadWait: thread.blockedOnThreadWait ?? false,
    interactionMode: thread.interactionMode,
    hasActionableProposedPlan: thread.hasActionableProposedPlan,
    runtime: hasRuntime
      ? {
          status: parkAtIdle ? "idle" : (thread.activityRunStatus ?? thread.status),
          activeRunId: thread.activeRunId,
          lastErrorClass: thread.lastErrorClass ?? null,
        }
      : null,
    latestRun:
      thread.latestRunId === null
        ? null
        : {
            runId: thread.latestRunId,
            status: thread.status === "idle" ? "completed" : thread.status,
            requestedAt: nullableIso(thread.latestRunRequestedAt),
            completedAt:
              thread.latestRunCompletedAt === undefined
                ? thread.status === "idle" || TERMINAL_STATUSES.has(thread.status)
                  ? updatedAt
                  : null
                : nullableIso(thread.latestRunCompletedAt),
          },
    updatedAt,
    source: thread,
    lastVisitedAt:
      thread.lastVisitedAt === undefined ? undefined : nullableIso(thread.lastVisitedAt),
  };
}

export function resolveThreadAttention(
  thread: Pick<
    NeedsYouThread,
    | "hasPendingApprovals"
    | "hasPendingUserInput"
    | "pendingSubagentRequest"
    | "pendingGuestMessageCount"
    | "runtime"
    | "blockedOnThreadWait"
  >,
): ThreadAttention {
  if (thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval") {
    return "approval";
  }
  if (thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input") {
    return "input";
  }
  // A guest is waiting on the owner; the agent's own requests come first.
  if ((thread.pendingGuestMessageCount ?? 0) > 0) return "request";
  if (thread.runtime?.status === "running" && thread.blockedOnThreadWait === true) {
    return "waiting";
  }
  if (thread.runtime !== null && ACTIVE_STATUSES.has(thread.runtime.status)) return "working";
  if (thread.runtime?.status === "idle") return "waiting";
  if (thread.runtime?.status === "failed") {
    return thread.runtime.lastErrorClass === "usage_limit" ? "limited" : "failed";
  }
  return "ready";
}

export function hasUnseenCompletion(
  thread: Pick<NeedsYouThread, "latestRun"> & {
    readonly lastVisitedAt?: string | null | undefined;
  },
): boolean {
  if (!thread.latestRun?.completedAt) return false;
  const completedAt = Date.parse(thread.latestRun.completedAt);
  if (Number.isNaN(completedAt)) return false;
  if (!thread.lastVisitedAt) return false;
  const lastVisitedAt = Date.parse(thread.lastVisitedAt);
  if (Number.isNaN(lastVisitedAt)) return true;
  return completedAt > lastVisitedAt;
}

export function isThreadWorking(
  thread: Pick<
    NeedsYouThread,
    | "hasActionableProposedPlan"
    | "hasPendingApprovals"
    | "hasPendingUserInput"
    | "pendingSubagentRequest"
    | "interactionMode"
    | "latestRun"
    | "runtime"
  >,
): boolean {
  if (thread.hasPendingApprovals || thread.hasPendingUserInput) return false;
  if (thread.pendingSubagentRequest != null) return false;
  const runtimeActive = thread.runtime != null && ACTIVE_STATUSES.has(thread.runtime.status);
  if (!runtimeActive && thread.runtime?.status !== "idle") return false;
  const run = thread.latestRun;
  const runSettled =
    run !== null && !ACTIVE_STATUSES.has(run.status) && thread.runtime?.activeRunId !== run.runId;
  return !(thread.interactionMode === "plan" && thread.hasActionableProposedPlan && runSettled);
}

function isSeen(thread: NeedsYouThread, lastVisitedAt: string | undefined): boolean {
  const completedAt = timestampMs(thread.latestRun?.completedAt);
  const visitedAt = timestampMs(lastVisitedAt);
  return completedAt !== null && visitedAt !== null && visitedAt >= completedAt;
}

function needsYouReason(
  thread: NeedsYouThread,
  lastVisitedAt: string | undefined,
): NeedsYouReason | null {
  switch (resolveThreadAttention(thread)) {
    case "approval":
      return "approval";
    case "input":
      return "question";
    case "request":
      return "guest";
    // A failure stays loud until the user has looked at it.
    case "failed":
      return isSeen(thread, lastVisitedAt) ? null : "failed";
    case "limited":
      return isSeen(thread, lastVisitedAt) ? null : "limited";
    default:
      break;
  }
  if (isThreadWorking(thread)) return null;
  if (thread.interactionMode === "plan" && thread.hasActionableProposedPlan) return "plan";
  return hasUnseenCompletion({ ...thread, lastVisitedAt }) ? "finished" : null;
}

function waitingSinceMs(thread: NeedsYouThread): number {
  const pending = thread.source.pendingRuntimeRequest;
  if (pending) return DateTime.toEpochMillis(pending.createdAt);
  return timestampMs(thread.latestRun?.completedAt) ?? timestampMs(thread.updatedAt) ?? 0;
}

function lastMovedMs(thread: NeedsYouThread): number {
  return (
    timestampMs(thread.latestRun?.completedAt) ??
    timestampMs(thread.latestRun?.requestedAt) ??
    timestampMs(thread.updatedAt) ??
    0
  );
}

/**
 * Files threads into Needs you (oldest wait first), Working and Done (newest
 * first). Threads that never ran are left out; callers drop hidden ones first.
 */
export function groupNeedsYouThreads<T extends NeedsYouThread>(
  threads: ReadonlyArray<T>,
  lastVisitedAtOf: (thread: T) => string | undefined,
): NeedsYouGroups<T> {
  const needsYou: NeedsYouEntry<T>[] = [];
  const working: NeedsYouEntry<T>[] = [];
  const done: NeedsYouEntry<T>[] = [];
  for (const shell of threads) {
    if (shell.latestRun === null) continue;
    const reason = needsYouReason(shell, lastVisitedAtOf(shell));
    if (reason !== null) {
      needsYou.push({ shell, group: "needs-you", reason, sortAt: waitingSinceMs(shell) });
    } else if (isThreadWorking(shell)) {
      working.push({ shell, group: "working", reason: null, sortAt: lastMovedMs(shell) });
    } else {
      done.push({ shell, group: "done", reason: null, sortAt: lastMovedMs(shell) });
    }
  }
  needsYou.sort((left, right) => left.sortAt - right.sortAt);
  working.sort((left, right) => right.sortAt - left.sortAt);
  done.sort((left, right) => right.sortAt - left.sortAt);
  return { needsYou, working, done };
}

/**
 * The summary when it describes what the thread shows now: the latest run, and
 * the pending question or approval if there is one. Otherwise null.
 */
export function currentReplySummary(
  thread: Pick<NeedsYouThread, "latestRun" | "source">,
  summary: ReplySummary | null | undefined,
): ReplySummary | null {
  if (summary == null || thread.latestRun === null) return null;
  if (summary.runId !== thread.latestRun.runId) return null;
  const pendingRequestId = thread.source.pendingRuntimeRequest?.id ?? null;
  return summary.requestId === pendingRequestId ? summary : null;
}

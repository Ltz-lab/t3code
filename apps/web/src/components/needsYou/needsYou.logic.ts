import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  buildPendingUserInputAnswers,
  setPendingUserInputCustomAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import type {
  PendingThreadRequests,
  ThreadPendingApproval,
  ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import type { ReplySummary } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import {
  filterSidebarV2VisibleThreads,
  hasUnseenCompletion,
  resolveSidebarThreadStatus,
} from "../Sidebar.logic";

export type NeedsYouGroup = "needs-you" | "working" | "done";

/** Why a thread is in Needs you; drives the short line under its title. */
export type NeedsYouReason =
  | "approval"
  | "question"
  | "guest"
  | "plan"
  | "failed"
  | "limited"
  | "finished";

export interface NeedsYouEntry {
  readonly shell: EnvironmentThreadShell;
  readonly group: NeedsYouGroup;
  readonly reason: NeedsYouReason | null;
  /** When the thread started waiting, or last moved, in epoch ms; orders each group. */
  readonly sortAt: number;
}

export interface NeedsYouGroups {
  readonly needsYou: ReadonlyArray<NeedsYouEntry>;
  readonly working: ReadonlyArray<NeedsYouEntry>;
  readonly done: ReadonlyArray<NeedsYouEntry>;
}

/** Done shows this many recent threads until the user asks for more. */
export const NEEDS_YOU_DONE_PREVIEW_COUNT = 5;

function timestampMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function isSeen(shell: EnvironmentThreadShell, lastVisitedAt: string | undefined): boolean {
  const completedAt = timestampMs(shell.latestRun?.completedAt);
  const visitedAt = timestampMs(lastVisitedAt);
  return completedAt !== null && visitedAt !== null && visitedAt >= completedAt;
}

function needsYouReason(
  shell: EnvironmentThreadShell,
  lastVisitedAt: string | undefined,
): NeedsYouReason | null {
  switch (resolveSidebarThreadStatus(shell)) {
    case "approval":
      return "approval";
    case "input":
      return "question";
    case "request":
      return "guest";
    // A failure stays loud until the user has looked at it.
    case "failed":
      return isSeen(shell, lastVisitedAt) ? null : "failed";
    case "limited":
      return isSeen(shell, lastVisitedAt) ? null : "limited";
    default:
      break;
  }
  if (isThreadWorking(shell)) return null;
  if (shell.interactionMode === "plan" && shell.hasActionableProposedPlan) return "plan";
  return hasUnseenCompletion({ ...shell, lastVisitedAt }) ? "finished" : null;
}

function waitingSinceMs(shell: EnvironmentThreadShell): number {
  const pending = shell.source.pendingRuntimeRequest;
  if (pending) return DateTime.toEpochMillis(pending.createdAt);
  return timestampMs(shell.latestRun?.completedAt) ?? timestampMs(shell.updatedAt) ?? 0;
}

function lastMovedMs(shell: EnvironmentThreadShell): number {
  return (
    timestampMs(shell.latestRun?.completedAt) ??
    timestampMs(shell.latestRun?.requestedAt) ??
    timestampMs(shell.updatedAt) ??
    0
  );
}

/**
 * Files the threads the sidebar lists into Needs you (oldest wait first),
 * Working and Done (newest first). Threads that never ran are left out.
 */
export function groupNeedsYouThreads(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  options: {
    readonly delegatedUnderParent: ReadonlySet<string>;
    readonly lastVisitedAtOf: (shell: EnvironmentThreadShell) => string | undefined;
  },
): NeedsYouGroups {
  const needsYou: NeedsYouEntry[] = [];
  const working: NeedsYouEntry[] = [];
  const done: NeedsYouEntry[] = [];
  const listed = filterSidebarV2VisibleThreads(shells, null, options.delegatedUnderParent);
  for (const shell of listed) {
    if (shell.deletedAt !== null || shell.latestRun === null) continue;
    const reason = needsYouReason(shell, options.lastVisitedAtOf(shell));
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
 * The summary when it describes what the thread shows now: the latest run,
 * and the pending question or approval if there is one. Otherwise null, and
 * the page falls back to the raw latest reply.
 */
export function currentReplySummary(
  shell: EnvironmentThreadShell,
  summary: ReplySummary | null,
): ReplySummary | null {
  if (summary === null || shell.latestRun === null) return null;
  if (summary.runId !== shell.latestRun.runId) return null;
  const pendingRequestId = shell.source.pendingRuntimeRequest?.id ?? null;
  return summary.requestId === pendingRequestId ? summary : null;
}

/** What the page shows: the thread the URL names, or the first one waiting when it names none. */
export type NeedsYouSelection =
  | { readonly kind: "entry"; readonly entry: NeedsYouEntry; readonly fromUrl: boolean }
  /** The URL names a thread that is in no group anymore. */
  | { readonly kind: "gone" }
  | { readonly kind: "none" };

export function selectNeedsYouEntry(
  groups: NeedsYouGroups,
  search: { readonly environmentId?: string; readonly threadId?: string },
): NeedsYouSelection {
  if (search.environmentId === undefined || search.threadId === undefined) {
    const first = groups.needsYou[0];
    return first === undefined ? { kind: "none" } : { kind: "entry", entry: first, fromUrl: false };
  }
  const entry = [...groups.needsYou, ...groups.working, ...groups.done].find(
    (candidate) =>
      candidate.shell.environmentId === search.environmentId &&
      candidate.shell.id === search.threadId,
  );
  return entry === undefined ? { kind: "gone" } : { kind: "entry", entry, fromUrl: true };
}

/** A single question with fixed choices that one tap on a choice can answer. */
export function canTapQuestionChoice(request: ThreadPendingUserInput): boolean {
  const [question] = request.questions;
  return (
    question !== undefined &&
    request.questions.length === 1 &&
    !question.multiSelect &&
    question.options.length > 0 &&
    request.responseCapability === "live" &&
    request.responseMode !== "message"
  );
}

/** Typed text can answer one question that takes free text, while the request is still open. */
export function canTypeAnswer(request: ThreadPendingUserInput): boolean {
  const [question] = request.questions;
  return (
    question !== undefined &&
    request.questions.length === 1 &&
    question.allowCustomAnswer !== false &&
    request.responseCapability !== "not_resumable"
  );
}

/** The answers typed text gives the pending question, in the shape the chat composer sends. */
export function typedQuestionAnswers(request: ThreadPendingUserInput, text: string) {
  const [question] = request.questions;
  if (question === undefined || !canTypeAnswer(request)) return null;
  return buildPendingUserInputAnswers(request.questions, {
    [question.id]: setPendingUserInputCustomAnswer(question, undefined, text),
  });
}

/** Where the page's composer sends typed text, given what the thread waits on. */
export type NeedsYouAnswerMode =
  | { readonly kind: "reply" }
  | { readonly kind: "question"; readonly request: ThreadPendingUserInput }
  | { readonly kind: "approval"; readonly approval: ThreadPendingApproval }
  /** A question typed text cannot answer; `tapChoice` says the page offers its choices. */
  | { readonly kind: "untypeable"; readonly tapChoice: boolean }
  /** The thread waits on a request whose details have not loaded yet. */
  | { readonly kind: "loading" };

export function needsYouAnswerMode(
  hasPendingRequest: boolean,
  requests: PendingThreadRequests | null,
): NeedsYouAnswerMode {
  const approval = requests?.approvals[0];
  if (approval !== undefined) return { kind: "approval", approval };
  const request = requests?.userInputs[0];
  if (request !== undefined) {
    return canTypeAnswer(request)
      ? { kind: "question", request }
      : { kind: "untypeable", tapChoice: canTapQuestionChoice(request) };
  }
  if (!hasPendingRequest) return { kind: "reply" };
  return requests === null ? { kind: "loading" } : { kind: "untypeable", tapChoice: false };
}

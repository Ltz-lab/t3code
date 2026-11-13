import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  buildPendingUserInputAnswers,
  setPendingUserInputCustomAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import type {
  PendingThreadRequests,
  ThreadPendingApproval,
  ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  groupNeedsYouThreads as groupThreads,
  type NeedsYouEntry as SharedNeedsYouEntry,
  type NeedsYouGroups as SharedNeedsYouGroups,
} from "@t3tools/shared/needsYou";

import { filterSidebarV2VisibleThreads } from "../Sidebar.logic";

export { currentReplySummary } from "@t3tools/shared/needsYou";
export type { NeedsYouGroup, NeedsYouReason } from "@t3tools/shared/needsYou";

export type NeedsYouEntry = SharedNeedsYouEntry<EnvironmentThreadShell>;
export type NeedsYouGroups = SharedNeedsYouGroups<EnvironmentThreadShell>;

/** Done shows this many recent threads until the user asks for more. */
export const NEEDS_YOU_DONE_PREVIEW_COUNT = 5;

/** Files the threads the sidebar lists into Needs you, Working and Done. */
export function groupNeedsYouThreads(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  options: {
    readonly delegatedUnderParent: ReadonlySet<string>;
    readonly lastVisitedAtOf: (shell: EnvironmentThreadShell) => string | undefined;
  },
): NeedsYouGroups {
  const listed = filterSidebarV2VisibleThreads(shells, null, options.delegatedUnderParent).filter(
    (shell) => shell.deletedAt === null,
  );
  return groupThreads(listed, options.lastVisitedAtOf);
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

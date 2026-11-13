import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type {
  ThreadPendingApproval,
  ThreadPendingUserInput,
  ThreadUserInputQuestion,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  EnvironmentId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type ReplySummary,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture, type ThreadFixtureOverrides } from "../../test-fixtures";
import {
  currentReplySummary,
  groupNeedsYouThreads,
  needsYouAnswerMode,
  selectNeedsYouEntry,
  typedQuestionAnswers,
} from "./needsYou.logic";

const environmentId = EnvironmentId.make("environment-test");

const running = {
  status: "running" as const,
  activeRunId: RunId.make("run-active"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  providerName: null,
  lastError: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function thread(
  id: string,
  overrides: ThreadFixtureOverrides & { readonly pendingRequestId?: string } = {},
): EnvironmentThreadShell {
  const { pendingRequestId, ...rest } = overrides;
  const base = makeThreadFixture({
    id: ThreadId.make(id),
    environmentId,
    lastVisitedAt: "2026-01-01T00:10:00.000Z",
    latestRun: {
      runId: RunId.make(`run-${id}`),
      status: "completed",
      requestedAt: "2026-01-01T00:00:00.000Z",
      startedAt: "2026-01-01T00:00:00.000Z",
      completedAt: "2026-01-01T00:05:00.000Z",
      assistantMessageId: null,
    },
    runtime: { ...running, status: "completed", activeRunId: null },
    ...rest,
  });
  return pendingRequestId === undefined
    ? base
    : {
        ...base,
        source: {
          ...base.source,
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make(pendingRequestId),
            kind: "permission",
            createdAt: DateTime.makeUnsafe("2026-01-01T00:02:00.000Z"),
          },
        },
      };
}

function group(shells: ReadonlyArray<EnvironmentThreadShell>, delegated = new Set<string>()) {
  const groups = groupNeedsYouThreads(shells, {
    delegatedUnderParent: delegated,
    lastVisitedAtOf: (shell) => shell.lastVisitedAt ?? undefined,
  });
  return {
    needsYou: groups.needsYou.map((entry) => [entry.shell.id, entry.reason]),
    working: groups.working.map((entry) => entry.shell.id),
    done: groups.done.map((entry) => entry.shell.id),
  };
}

describe("groupNeedsYouThreads", () => {
  it("files each thread by what it waits on", () => {
    expect(
      group([
        thread("approval", { hasPendingApprovals: true, runtime: running }),
        thread("question", { hasPendingUserInput: true, runtime: running }),
        thread("guest", { pendingGuestMessageCount: 1 }),
        thread("unseen", { lastVisitedAt: "2026-01-01T00:01:00.000Z" }),
        thread("seen"),
        thread("working", { runtime: running }),
        thread("failed-unseen", {
          lastVisitedAt: "2026-01-01T00:01:00.000Z",
          runtime: { ...running, status: "failed", activeRunId: null },
        }),
        thread("failed-seen", { runtime: { ...running, status: "failed", activeRunId: null } }),
      ]),
    ).toEqual({
      needsYou: [
        ["approval", "approval"],
        ["question", "question"],
        ["guest", "guest"],
        ["unseen", "finished"],
        ["failed-unseen", "failed"],
      ],
      working: ["working"],
      done: ["seen", "failed-seen"],
    });
  });

  it("leaves out threads the sidebar does not list or that never ran", () => {
    const parent = thread("parent");
    const subagent = thread("subagent", {
      lineage: {
        rootThreadId: ThreadId.make("parent"),
        parentThreadId: ThreadId.make("parent"),
        relationshipToParent: "subagent",
      },
      hasPendingApprovals: true,
    });
    const delegated = thread("delegated", { hasPendingApprovals: true });
    expect(
      group(
        [
          parent,
          subagent,
          delegated,
          thread("archived", { archivedAt: "2026-01-02T00:00:00.000Z", hasPendingApprovals: true }),
          thread("never-ran", { latestRun: null }),
        ],
        new Set([threadKey({ environmentId, threadId: ThreadId.make("delegated") })]),
      ),
    ).toEqual({ needsYou: [], working: [], done: ["parent"] });
  });

  it("puts the longest wait first", () => {
    const finishedAt = (at: string) => ({
      runId: RunId.make(`run-${at}`),
      status: "completed" as const,
      requestedAt: at,
      startedAt: at,
      completedAt: at,
      assistantMessageId: null,
    });
    expect(
      group([
        thread("newer", { latestRun: finishedAt("2026-01-03T00:00:00.000Z") }),
        thread("older", { latestRun: finishedAt("2026-01-02T00:00:00.000Z") }),
      ]).needsYou,
    ).toEqual([
      ["older", "finished"],
      ["newer", "finished"],
    ]);
  });
});

describe("currentReplySummary", () => {
  const summary = (runId: string, requestId: string | null): ReplySummary => ({
    whatHappened: "It updated the prices.",
    whatYouNeedToDo: null,
    watchOut: null,
    replies: [],
    runId: RunId.make(runId),
    requestId: requestId === null ? null : RuntimeRequestId.make(requestId),
    generatedAt: "2026-01-01T00:06:00.000Z",
  });

  it.each([
    ["the latest run", thread("a"), summary("run-a", null), true],
    ["an older run", thread("a"), summary("run-old", null), false],
    [
      "the pending request",
      thread("a", { pendingRequestId: "req-1" }),
      summary("run-a", "req-1"),
      true,
    ],
    [
      "the run, not its new request",
      thread("a", { pendingRequestId: "req-1" }),
      summary("run-a", null),
      false,
    ],
    [
      "an earlier request",
      thread("a", { pendingRequestId: "req-2" }),
      summary("run-a", "req-1"),
      false,
    ],
    ["a request already answered", thread("a"), summary("run-a", "req-1"), false],
  ])("a summary of %s is current: %s", (_label, shell, candidate, current) => {
    expect(currentReplySummary(shell, candidate)).toBe(current ? candidate : null);
  });
});

describe("selectNeedsYouEntry", () => {
  const groups = groupNeedsYouThreads(
    [thread("waiting", { lastVisitedAt: "2026-01-01T00:01:00.000Z" }), thread("seen")],
    {
      delegatedUnderParent: new Set(),
      lastVisitedAtOf: (shell) => shell.lastVisitedAt ?? undefined,
    },
  );
  const shown = (search: { environmentId?: string; threadId?: string }) => {
    const selection = selectNeedsYouEntry(groups, search);
    return selection.kind === "entry"
      ? [selection.entry.shell.id, selection.fromUrl ? "from url" : "picked"]
      : selection.kind;
  };

  it.each([
    ["no thread in the URL picks the first one waiting", {}, ["waiting", "picked"]],
    ["a listed thread stays", { environmentId, threadId: "seen" }, ["seen", "from url"]],
    [
      "a thread in no group is gone, never swapped",
      { environmentId, threadId: "answered" },
      "gone",
    ],
  ])("%s", (_label, search, expected) => {
    expect(shown(search)).toEqual(expected);
  });
});

describe("needsYouAnswerMode", () => {
  const question = (overrides: Partial<ThreadUserInputQuestion> = {}): ThreadUserInputQuestion => ({
    id: "q1",
    header: "Pick",
    question: "Which one?",
    options: [{ label: "Blue", description: "The blue one" }],
    multiSelect: false,
    ...overrides,
  });
  const userInput = (
    questions: ReadonlyArray<ThreadUserInputQuestion>,
    responseCapability: ThreadPendingUserInput["responseCapability"] = "live",
  ): ThreadPendingUserInput => ({
    requestId: RuntimeRequestId.make("req-q"),
    createdAt: "2026-01-01T00:02:00.000Z",
    questions,
    responseCapability,
    dismissible: false,
  });
  const approval: ThreadPendingApproval = {
    requestId: RuntimeRequestId.make("req-a"),
    requestKind: "command",
    createdAt: "2026-01-01T00:02:00.000Z",
    responseCapability: "live",
  };
  const modeOf = (...args: Parameters<typeof needsYouAnswerMode>) => {
    const mode = needsYouAnswerMode(...args);
    return mode.kind === "untypeable" ? `untypeable, tap ${mode.tapChoice}` : mode.kind;
  };

  it.each([
    ["nothing pending", false, null, "reply"],
    ["details still loading", true, null, "loading"],
    [
      "an approval, even beside a question",
      true,
      { approvals: [approval], userInputs: [userInput([question()])] },
      "approval",
    ],
    [
      "a question that takes typed text",
      true,
      { approvals: [], userInputs: [userInput([question()])] },
      "question",
    ],
    [
      "fixed choices only",
      true,
      { approvals: [], userInputs: [userInput([question({ allowCustomAnswer: false })])] },
      "untypeable, tap true",
    ],
    [
      "several questions",
      true,
      { approvals: [], userInputs: [userInput([question(), question({ id: "q2" })])] },
      "untypeable, tap false",
    ],
    [
      "a request that can no longer be answered",
      true,
      { approvals: [], userInputs: [userInput([question()], "not_resumable")] },
      "untypeable, tap false",
    ],
  ] as const)("%s", (_label, hasRequest, requests, expected) => {
    expect(modeOf(hasRequest, requests)).toBe(expected);
  });

  it("answers a typed reply with the question's free-text answer, as typed", () => {
    expect(typedQuestionAnswers(userInput([question()]), "  the green one ")).toEqual({
      q1: "the green one",
    });
    expect(
      typedQuestionAnswers(userInput([question({ multiSelect: true })]), "both of them"),
    ).toEqual({ q1: "both of them" });
  });
});

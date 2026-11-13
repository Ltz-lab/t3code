import type {
  PendingThreadRequests,
  ThreadUserInputQuestion,
} from "@t3tools/client-runtime/state/thread-requests";
import { EnvironmentId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  commands: [] as Array<{ command: unknown; input: unknown }>,
  requests: null as unknown,
}));

vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: ((command: unknown) => async (value: { readonly input: unknown }) => {
    state.commands.push({ command, input: value.input });
    return AsyncResult.success({ message: "" });
  }) as never,
}));

vi.mock(import("../../state/threads"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    environmentThreadDetails: {
      ...actual.environmentThreadDetails,
      pendingRequestsAtom: () => state.requests as never,
    },
  };
});

vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
}));

import "~/index.css";
import { render } from "../../../test/render";
import { threadEnvironment } from "../../state/threads";
import { makeThreadFixture } from "../../test-fixtures";
import type { NeedsYouEntry } from "./needsYou.logic";
import { NeedsYouDetail } from "./NeedsYouDetail";

const environmentId = EnvironmentId.make("env-1");
const requestId = RuntimeRequestId.make("req-1");

function setup(requests: PendingThreadRequests) {
  state.commands = [];
  state.requests = Atom.make(requests);
}

function waitingEntry(kind: "approval" | "question"): NeedsYouEntry {
  const base = makeThreadFixture({
    id: ThreadId.make("thread-1"),
    environmentId,
    hasPendingApprovals: kind === "approval",
    hasPendingUserInput: kind === "question",
    latestRun: {
      runId: RunId.make("run-1"),
      status: "completed",
      requestedAt: "2026-01-01T00:00:00.000Z",
      startedAt: "2026-01-01T00:00:00.000Z",
      completedAt: "2026-01-01T00:05:00.000Z",
      assistantMessageId: null,
    },
  });
  const shell = {
    ...base,
    replySummary: {
      whatHappened: "It got stuck on the colour.",
      whatYouNeedToDo: "Pick a colour.",
      watchOut: null,
      replies: [{ label: "Blue", message: "Use blue for the header." }],
      runId: RunId.make("run-1"),
      requestId,
      generatedAt: "2026-01-01T00:06:00.000Z",
    },
    source: {
      ...base.source,
      pendingRuntimeRequest: {
        id: requestId,
        kind: kind === "approval" ? "permission" : "user_input",
        createdAt: "2026-01-01T00:02:00.000Z",
      },
    },
  } as never;
  return { shell, group: "needs-you", reason: kind, sortAt: 0 };
}

const question: ThreadUserInputQuestion = {
  id: "q1",
  header: "Colour",
  question: "Which colour for the header?",
  options: [{ label: "Blue", description: "The blue one" }],
  multiSelect: true,
};

it("answers a pending question with the typed text, never as a new message", async () => {
  setup({
    approvals: [],
    userInputs: [
      {
        requestId,
        createdAt: "2026-01-01T00:02:00.000Z",
        questions: [question],
        responseCapability: "live",
        dismissible: false,
      },
    ],
  });
  await using screen = await render(
    <NeedsYouDetail entry={waitingEntry("question")} active onAnswered={() => {}} />,
  );

  await expect.element(screen.getByText("Which colour for the header?")).toBeVisible();
  expect(screen.getByRole("button", { name: "Blue" }).query()).toBeNull();

  await screen.getByRole("textbox", { name: "Your reply" }).fill("green, please");
  await screen.getByRole("button", { name: "Send answer" }).click();

  await expect.element(screen.getByText("Sent", { exact: true })).toBeVisible();
  expect(state.commands).toEqual([
    {
      command: threadEnvironment.respondToUserInput,
      input: { threadId: "thread-1", requestId, answers: { q1: "green, please" } },
    },
  ]);
  await screen.getByRole("button", { name: "Show what was sent" }).click();
  await expect.element(screen.getByText("green, please")).toBeVisible();
});

it("keeps the composer off while an approval waits, until the user declines with a reason", async () => {
  setup({
    approvals: [
      {
        requestId,
        requestKind: "command",
        createdAt: "2026-01-01T00:02:00.000Z",
        responseCapability: "live",
        supportsFeedback: true,
      },
    ],
    userInputs: [],
  });
  await using screen = await render(
    <NeedsYouDetail entry={waitingEntry("approval")} active onAnswered={() => {}} />,
  );

  const box = screen.getByRole("textbox", { name: "Your reply" });
  await expect.element(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  await expect.element(box).toBeDisabled();
  await expect.element(screen.getByText("Approve or decline above first.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Blue" }).query()).toBeNull();

  await screen.getByRole("button", { name: "Decline and say why" }).click();
  await box.fill("not on main");
  await screen.getByRole("button", { name: "Decline and send" }).click();

  await expect.element(screen.getByText("Sent", { exact: true })).toBeVisible();
  expect(state.commands).toEqual([
    {
      command: threadEnvironment.respondToApproval,
      input: { threadId: "thread-1", requestId, decision: "decline", feedback: "not on main" },
    },
  ]);
});

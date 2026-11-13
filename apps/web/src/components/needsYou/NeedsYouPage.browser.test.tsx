import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import type { NeedsYouEntry, NeedsYouGroups } from "./needsYou.logic";

const state = vi.hoisted(() => ({
  groups: { needsYou: [], working: [], done: [] } as NeedsYouGroups,
}));

vi.mock(import("./useNeedsYouGroups"), () => ({ useNeedsYouGroups: () => state.groups }));

vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAllEnvironmentShellsBootstrapped: () => true,
}));

// The detail view has its own test; here it only shows which thread the page picked.
vi.mock(import("./NeedsYouDetail"), () => ({
  NeedsYouDetail: ({ entry }: { entry: NeedsYouEntry }) => <p>Showing {entry.shell.title}</p>,
}));

import "~/index.css";
import { render } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";
import { NeedsYouPage } from "./NeedsYouPage";

const environmentId = EnvironmentId.make("env-1");

function waiting(id: string): NeedsYouEntry {
  const shell = makeThreadFixture({
    id: ThreadId.make(id),
    environmentId,
    title: `Thread ${id}`,
    latestRun: {
      runId: RunId.make(`run-${id}`),
      status: "completed",
      requestedAt: "2026-01-01T00:00:00.000Z",
      startedAt: "2026-01-01T00:00:00.000Z",
      completedAt: "2026-01-01T00:05:00.000Z",
      assistantMessageId: null,
    },
  });
  return { shell, group: "needs-you", reason: "finished", sortAt: 0 };
}

function setup(needsYou: ReadonlyArray<NeedsYouEntry>) {
  state.groups = { needsYou, working: [], done: [] };
}

it("pins the first thread it shows, and says so when that thread is gone", async () => {
  setup([waiting("a"), waiting("b")]);
  await using screen = await render(<NeedsYouPage />, { router: "/needs-you" });

  await expect.element(screen.getByText("Showing Thread a")).toBeVisible();
  await vi.waitFor(() =>
    expect(screen.router?.state.location.search).toEqual({ environmentId, threadId: "a" }),
  );

  setup([waiting("b")]);
  await screen.rerender(<NeedsYouPage />);
  await expect.element(screen.getByText("This one is done")).toBeVisible();
  expect(screen.getByText("Showing Thread b").query()).toBeNull();

  await screen.getByRole("button", { name: "Go to the next one" }).click();
  await expect.element(screen.getByText("Showing Thread b")).toBeVisible();
});

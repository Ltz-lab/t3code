import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { NeedsYouComposer } from "./NeedsYouComposer";

const environmentId = EnvironmentId.make("env-1");

it("sends the user's own text when the rewrite fails, then shows what was sent", async () => {
  const onSend = vi.fn(async (_text: string) => {});
  const rewrite = vi.fn(async (_text: string): Promise<string> => {
    throw new Error("offline");
  });
  await using screen = await render(
    <NeedsYouComposer
      environmentId={environmentId}
      ownerKey="env-1:thread-1"
      active
      disabled={false}
      onSend={onSend}
      rewrite={rewrite}
    />,
  );
  const box = screen.getByRole("textbox", { name: "Your reply" });
  await box.fill("ship it");
  await screen.getByRole("button", { name: "Send reply" }).click();

  await expect.element(screen.getByText("Sent", { exact: true })).toBeVisible();
  expect(rewrite).toHaveBeenCalledExactlyOnceWith("ship it");
  expect(onSend).toHaveBeenCalledExactlyOnceWith("ship it");
  await expect.element(box).toHaveValue("");

  await screen.getByRole("button", { name: "Show what was sent" }).click();
  await expect.element(screen.getByText("ship it")).toBeVisible();
});

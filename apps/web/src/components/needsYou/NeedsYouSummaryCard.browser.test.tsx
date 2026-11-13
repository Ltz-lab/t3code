import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { NeedsYouReplyButtons } from "./NeedsYouSummaryCard";

const REPLIES = [
  { label: "Yes, send it live", message: "Yes, put the new prices live." },
  { label: "Not yet", message: "Not yet, wait for my go." },
];

it("shows what each reply sends, locks them all after one tap, and unlocks them when the send fails", async () => {
  const sends = Promise.withResolvers<void>();
  const onSend = vi.fn(() => sends.promise);
  await using screen = await render(
    <NeedsYouReplyButtons replies={REPLIES} disabled={false} onSend={onSend} />,
  );
  const yes = screen.getByRole("button", { name: "Yes, send it live" });
  const notYet = screen.getByRole("button", { name: "Not yet" });
  await expect.element(yes).toHaveAccessibleDescription("Yes, put the new prices live.");
  await expect.element(screen.getByText("Not yet, wait for my go.")).toBeVisible();

  await yes.click();
  await expect.element(yes).toBeDisabled();
  await expect.element(notYet).toBeDisabled();
  expect(onSend).toHaveBeenCalledExactlyOnceWith("Yes, put the new prices live.");

  sends.reject(new Error("offline"));
  await expect.element(yes).toBeEnabled();
  await expect.element(notYet).toBeEnabled();
});

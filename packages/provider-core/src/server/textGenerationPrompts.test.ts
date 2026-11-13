import { describe, expect, it } from "vite-plus/test";

import { ReplySummaryDraft } from "@t3tools/contracts";

import { buildReplyRewritePrompt, buildReplySummaryPrompt } from "./textGenerationPrompts.ts";
import { normalizeCliError, toJsonSchemaObject } from "./textGenerationUtils.ts";

describe("normalizeCliError", () => {
  it("does not expose CLI failure details in the public error message", () => {
    const result = normalizeCliError(
      "codex",
      "generateCommitMessage",
      new Error("request failed with access_token=secret-token"),
      "Failed to generate a commit message",
    );

    expect(result.detail).toBe("Failed to generate a commit message");
    expect(result.message).not.toContain("secret-token");
  });
});

describe("buildReplySummaryPrompt", () => {
  it("asks the model for exactly the fields of the stored summary", () => {
    const { outputSchema } = buildReplySummaryPrompt({ replyText: "Done." });
    const schema = toJsonSchemaObject(outputSchema) as { required: ReadonlyArray<string> };

    expect([...schema.required].sort()).toEqual(Object.keys(ReplySummaryDraft.fields).sort());
  });

  it("asks for no replies while a request is pending, and lists its options", () => {
    const { prompt } = buildReplySummaryPrompt({
      replyText: "Which theme should I use?",
      pendingRequest: { kind: "question", text: "Pick a theme", options: ["Blue", " ", "Green"] },
    });

    expect(prompt).toContain("whatYouNeedToDo must say in plain words what it asks");
    expect(prompt).toContain("replies must be an empty list");
    expect(prompt).toContain("Its options:\n- Blue\n- Green");
  });
});

describe("buildReplyRewritePrompt", () => {
  it("asks for the user's exact words as the last line", () => {
    const { prompt } = buildReplyRewritePrompt({ userText: " yes, that one ", replyText: "" });

    expect(prompt).toContain(`exact last line: The user's own words: "yes, that one"`);
  });
});

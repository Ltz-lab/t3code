import { describe, expect, it } from "vite-plus/test";

import { REPLY_SUMMARY_LIMITS, ReplySummaryDraft } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import {
  limitSection,
  sanitizeCommitSubject,
  sanitizeReplyRewrite,
  sanitizeReplySummary,
  sanitizeThreadTitle,
} from "./textGenerationUtils.ts";

const decodeReplySummaryDraft = Schema.decodeUnknownSync(ReplySummaryDraft);

describe("limitSection", () => {
  it("cuts a long section without splitting an emoji", () => {
    expect(limitSection(`${"a".repeat(9)}🚀 more`, 10)).toBe(`${"a".repeat(9)}\n\n[truncated]`);
  });
});

describe("sanitizeCommitSubject", () => {
  // regression: #19181 truncation split grapheme clusters at the subject limit
  it.each([
    { name: "an emoji", prefixLength: 71, character: "🚀" },
    { name: "an accented character", prefixLength: 71, character: "e\u0301" },
    { name: "a joined emoji", prefixLength: 65, character: "👨‍👩‍👧‍👦" },
  ])("keeps $name intact at the subject limit", ({ prefixLength, character }) => {
    const prefix = "a".repeat(prefixLength);

    expect(sanitizeCommitSubject(`${prefix}${character} more`)).toBe(prefix);
  });
});

describe("sanitizeThreadTitle", () => {
  it.each([
    { name: "a split surrogate pair", prefixLength: 116, character: "🚀", retained: "" },
    { name: "a complete surrogate pair", prefixLength: 115, character: "🚀", retained: "🚀" },
    { name: "a BMP character", prefixLength: 116, character: "界", retained: "界" },
  ])("truncates without splitting $name", ({ prefixLength, character, retained }) => {
    const prefix = "a".repeat(prefixLength);
    const title = `${prefix}${character} more`;

    expect(sanitizeThreadTitle(title)).toBe(`${prefix}${retained}...`);
  });
});

describe("sanitizeReplySummary", () => {
  const summary = {
    whatHappened: "The agent fixed the login page.",
    whatYouNeedToDo: null,
    watchOut: null,
    replies: [],
  };

  it("fits over-long model output to the contract limits instead of failing", () => {
    const long = `${"word ".repeat(200)}end`;
    const cleaned = sanitizeReplySummary(
      {
        whatHappened: long,
        whatYouNeedToDo: `  Pick   one.\n `,
        watchOut: "None",
        replies: Array.from({ length: 5 }, (_, index) => ({
          label: `Option number ${index} with a very long label text`,
          message: long.repeat(3),
        })),
      },
      { pendingRequest: false },
    );

    expect(cleaned).not.toBeNull();
    expect(decodeReplySummaryDraft(cleaned)).toEqual(cleaned);
    expect(cleaned?.whatHappened.length).toBeLessThanOrEqual(REPLY_SUMMARY_LIMITS.block);
    expect(cleaned?.whatHappened.endsWith("word…")).toBe(true);
    expect(cleaned?.whatYouNeedToDo).toBe("Pick one.");
    expect(cleaned?.watchOut).toBeNull();
    expect(cleaned?.replies).toHaveLength(REPLY_SUMMARY_LIMITS.replies);
  });

  it("drops replies without a label or message and keeps the rest in order", () => {
    expect(
      sanitizeReplySummary(
        {
          ...summary,
          replies: [
            { label: "", message: "No label." },
            { label: "Yes", message: "Yes, go ahead." },
            { label: "No", message: "   " },
            { label: "Later", message: "Wait until tomorrow." },
          ],
        },
        { pendingRequest: false },
      )?.replies,
    ).toEqual([
      { label: "Yes", message: "Yes, go ahead." },
      { label: "Later", message: "Wait until tomorrow." },
    ]);
  });

  it("returns null when there is nothing to say about the reply", () => {
    expect(
      sanitizeReplySummary({ ...summary, whatHappened: "  " }, { pendingRequest: false }),
    ).toBeNull();
  });

  it("drops every reply while a request is pending", () => {
    expect(
      sanitizeReplySummary(
        { ...summary, replies: [{ label: "Postgres", message: "Use Postgres." }] },
        { pendingRequest: true },
      )?.replies,
    ).toEqual([]);
  });
});

describe("sanitizeReplyRewrite", () => {
  const words = `The user's own words: "yeah the second one"`;

  it.each([
    { name: "keeps the model's closing line", raw: `Use the blue theme.\n\n${words}` },
    {
      name: "replaces a misquoted closing line",
      raw: `Use the blue theme.\nThe user’s own words: "yes the 2nd one"`,
    },
    { name: "adds a missing closing line", raw: "  Use the blue theme.  " },
  ])("$name", ({ raw }) => {
    expect(sanitizeReplyRewrite(raw, " yeah the second one ")).toBe(
      `Use the blue theme.\n\n${words}`,
    );
  });

  it("falls back to the user's text when the model returns nothing else", () => {
    expect(sanitizeReplyRewrite(words, "yeah the second one")).toBe(
      `yeah the second one\n\n${words}`,
    );
  });
});

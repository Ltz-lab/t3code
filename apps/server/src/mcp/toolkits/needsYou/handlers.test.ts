import { describe, expect, it } from "@effect/vitest";
import { type NeedsYouItem, ProjectId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";

import { normalizeAnswers, planReply } from "./handlers.ts";

const requestId = RuntimeRequestId.make("request:1");
const base: NeedsYouItem = {
  key: "thread:1|run:1|finished",
  threadId: ThreadId.make("thread:1"),
  projectId: ProjectId.make("project:1"),
  title: "Fix login",
  reason: "finished",
  waitingSince: "2026-01-01T00:00:00.000Z",
  summary: null,
  replies: [{ label: "Ship it", message: "Open a pull request." }],
  lastReply: "Done.",
  request: null,
};
const approval: NeedsYouItem = {
  ...base,
  key: "thread:1|run:1|request:1",
  reason: "approval",
  request: {
    kind: "approval",
    requestId,
    prompt: "Run rm -rf build",
    decisions: ["accept", "decline"],
  },
};
const question: NeedsYouItem = {
  ...base,
  key: "thread:1|run:1|request:1",
  reason: "question",
  request: {
    kind: "question",
    requestId,
    questions: [{ id: "0", question: "Which database?", options: ["Postgres", "SQLite"] }],
  },
};

describe("planReply", () => {
  it("lets only opted-in agents say yes to an approval, and anyone say no", () => {
    expect(planReply(approval, { key: approval.key, decision: "accept" }, false)).toMatchObject({
      type: "refused",
      failure: { code: "capability_denied" },
    });
    expect(planReply(approval, { key: approval.key, decision: "accept" }, true)).toEqual({
      type: "decision",
      decision: "accept",
    });
    expect(
      planReply(approval, { key: approval.key, decision: "decline", feedback: "No" }, false),
    ).toEqual({ type: "decision", decision: "decline", feedback: "No" });
    expect(
      planReply(approval, { key: approval.key, decision: "acceptForSession" }, true),
    ).toMatchObject({ type: "refused", failure: { code: "invalid_request" } });
  });

  it("refuses a key the thread has moved past, and more or fewer than one action", () => {
    expect(
      planReply(question, { key: approval.key.replace("request", "old"), text: "Hi" }, true),
    ).toMatchObject({ type: "refused", failure: { message: expect.stringContaining("changed") } });
    expect(planReply(undefined, { key: base.key, text: "Hi" }, true)).toMatchObject({
      type: "refused",
    });
    expect(planReply(base, { key: base.key, text: "Hi", reply: 0 }, true)).toMatchObject({
      type: "refused",
    });
    expect(planReply(base, { key: base.key }, true)).toMatchObject({ type: "refused" });
  });

  it("sends a suggested reply word for word and rewrites only typed text", () => {
    expect(planReply(base, { key: base.key, reply: 0, rewrite: true }, false)).toEqual({
      type: "text",
      text: "Open a pull request.",
      rewrite: false,
    });
    expect(planReply(base, { key: base.key, reply: 1 }, false)).toMatchObject({ type: "refused" });
    expect(planReply(base, { key: base.key, text: "yeah", rewrite: true }, false)).toEqual({
      type: "text",
      text: "yeah",
      rewrite: true,
    });
  });

  it("answers a single open question with text, but several only with answers", () => {
    expect(planReply(question, { key: question.key, text: "SQLite" }, false)).toEqual({
      type: "text",
      text: "SQLite",
      rewrite: false,
    });
    const two: NeedsYouItem = {
      ...question,
      request: {
        kind: "question",
        requestId,
        questions: [
          { id: "0", question: "Which database?", options: [] },
          { id: "1", question: "Which port?", options: [] },
        ],
      },
    };
    expect(planReply(two, { key: two.key, text: "SQLite" }, false)).toMatchObject({
      type: "refused",
    });
    expect(
      planReply(two, { key: two.key, answers: { "0": "SQLite", "1": "5432" } }, false),
    ).toEqual({ type: "answers", answers: { "0": "SQLite", "1": "5432" } });
    expect(planReply(base, { key: base.key, answers: { "0": "x" } }, false)).toMatchObject({
      type: "refused",
    });
  });
});

describe("normalizeAnswers", () => {
  it("sends an option's value when the agent names its label", () => {
    const questions = [
      {
        id: "0",
        header: "Database",
        question: "Which database?",
        options: [
          { label: "Postgres", description: "Managed", value: "pg" },
          { label: "SQLite", description: "Local" },
        ],
        multiSelect: true,
      },
    ];
    expect(normalizeAnswers(questions, { "0": "Postgres" })).toEqual({ "0": "pg" });
    expect(normalizeAnswers(questions, { "0": ["Postgres", "SQLite", "other"] })).toEqual({
      "0": ["pg", "SQLite", "other"],
    });
    expect(normalizeAnswers(questions, { unknown: "x" })).toEqual({ unknown: "x" });
  });
});

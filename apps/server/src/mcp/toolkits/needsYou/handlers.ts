import {
  type NeedsYouInboxInput,
  type NeedsYouInboxResult,
  type NeedsYouItem,
  type NeedsYouReplyInput,
  type NeedsYouReplyResult,
  OrchestratorMcpFailure,
  type OrchestrationV2UserInputQuestion,
  type ProviderUserInputAnswers,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as NeedsYouService from "../../../orchestration-v2/NeedsYouService.ts";
import * as ReplyRewriteService from "../../../orchestration-v2/ReplyRewriteService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import {
  dispatchFailure,
  newCommandId,
  readCaller,
  readThread,
  unavailable,
} from "../../threadAccess.ts";
import { NeedsYouToolkit } from "./tools.ts";

const DEFAULT_LIMIT = 20;

const serviceCall = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.mapError(unavailable));

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const threadOfKey = (key: string) => {
  const threadId = NeedsYouService.threadIdOfNeedsYouKey(key);
  return threadId === undefined ? undefined : ThreadId.make(threadId);
};

const withLinks = (
  scope: McpInvocationContext.McpInvocationScope,
  items: ReadonlyArray<NeedsYouItem>,
) =>
  items.map((item) => ({
    ...item,
    link: McpInvocationContext.threadLinkFor(scope, item.threadId),
  }));

/** Moves the user's read mark past the thread's latest reply, as opening it does. */
const markSeen = Effect.fn("mcp.needsYou.markSeen")(function* (threadId: ThreadId) {
  const { threads } = yield* readCaller();
  yield* threads
    .dispatch({
      type: "thread.visit",
      commandId: yield* newCommandId(),
      threadId,
      visitedAt: DateTime.formatIso(yield* DateTime.now),
    })
    .pipe(Effect.mapError(dispatchFailure));
});

/** Option labels become the option's value, as the chat composer sends them. */
export function normalizeAnswers(
  questions: ReadonlyArray<OrchestrationV2UserInputQuestion>,
  answers: ProviderUserInputAnswers,
): ProviderUserInputAnswers {
  const valueOf = (question: OrchestrationV2UserInputQuestion, answer: unknown) => {
    if (typeof answer !== "string") return answer;
    const option = question.options.find((candidate) => candidate.label === answer);
    return option === undefined ? answer : (option.value ?? option.label);
  };
  return Object.fromEntries(
    Object.entries(answers).map(([questionId, answer]) => {
      const question = questions.find((candidate) => candidate.id === questionId);
      if (question === undefined) return [questionId, answer];
      return [
        questionId,
        Array.isArray(answer)
          ? answer.map((entry) => valueOf(question, entry))
          : valueOf(question, answer),
      ];
    }),
  );
}

const choices = (input: NeedsYouReplyInput) =>
  [input.reply, input.text, input.answers, input.decision].filter((value) => value !== undefined)
    .length;

const inbox = McpToolAccess.either(
  (input: NeedsYouInboxInput) => input.action !== "dismiss",
  McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { scope } = yield* readCaller();
      const service = yield* NeedsYouService.NeedsYouService;
      const listInput = { projectId: input.projectId, limit: input.limit ?? DEFAULT_LIMIT };
      const knownKeys = new Set(input.knownKeys ?? []);
      const snapshot =
        (input.waitSeconds ?? 0) > 0
          ? yield* serviceCall(
              service.waitForNew({
                ...listInput,
                knownKeys,
                timeout: Duration.seconds(input.waitSeconds ?? 0),
              }),
            )
          : yield* serviceCall(service.list(listInput));
      return {
        ...snapshot,
        items: withLinks(scope, snapshot.items),
        newKeys: snapshot.items.map((item) => item.key).filter((key) => !knownKeys.has(key)),
      } satisfies NeedsYouInboxResult;
    }),
  ),
  McpToolAccess.writesThreads(
    (input) => (input.keys ?? []).map(threadOfKey),
    (input) =>
      Effect.gen(function* () {
        const { scope } = yield* readCaller();
        const service = yield* NeedsYouService.NeedsYouService;
        const keys = input.keys ?? [];
        if (keys.length === 0) return yield* invalid("`dismiss` needs `keys`.");
        const dismissed: string[] = [];
        for (const key of keys) {
          const threadId = threadOfKey(key);
          if (threadId === undefined) continue;
          const current = yield* serviceCall(service.item(threadId));
          if (Option.isNone(current) || current.value.key !== key) continue;
          yield* markSeen(threadId);
          dismissed.push(key);
        }
        const snapshot = yield* serviceCall(
          service.list({
            projectId: input.projectId,
            limit: input.limit ?? DEFAULT_LIMIT,
          }),
        );
        return {
          ...snapshot,
          items: withLinks(scope, snapshot.items),
          newKeys: [],
          dismissed,
        } satisfies NeedsYouInboxResult;
      }),
  ),
);

/** What a reply does to the item, decided before anything is sent. */
export type ReplyPlan =
  | {
      readonly type: "decision";
      readonly decision: NonNullable<NeedsYouReplyInput["decision"]>;
      readonly feedback?: string;
    }
  | { readonly type: "answers"; readonly answers: ProviderUserInputAnswers }
  /** Text that answers the one open question, or else goes to the thread as a message. */
  | { readonly type: "text"; readonly text: string; readonly rewrite: boolean }
  | { readonly type: "refused"; readonly failure: OrchestratorMcpFailure };

const refused = (
  message: string,
  code: "invalid_request" | "capability_denied" = "invalid_request",
) => ({ type: "refused", failure: new OrchestratorMcpFailure({ code, message }) }) as const;

/** `current` is the thread's item now; a key it no longer matches is stale. */
export function planReply(
  current: NeedsYouItem | undefined,
  input: NeedsYouReplyInput,
  canApprove: boolean,
): ReplyPlan {
  if (choices(input) !== 1) {
    return refused("Pass exactly one of `reply`, `text`, `answers` or `decision`.");
  }
  if (current === undefined || current.key !== input.key) {
    return refused("This item changed or was handled. Call `t3_inbox` again.");
  }
  const request = current.request;
  if (input.decision !== undefined) {
    if (request?.kind !== "approval") return refused("This item is not an approval.");
    // Saying no is always allowed; saying yes needs the per-agent opt-in.
    if (input.decision !== "decline" && input.decision !== "cancel" && !canApprove) {
      return refused(
        'This agent may not approve requests. The user can sign it in again with "Let it approve requests" ticked, or answer in T3 Code.',
        "capability_denied",
      );
    }
    if (!request.decisions.includes(input.decision)) {
      return refused(`Choose one of: ${request.decisions.join(", ")}.`);
    }
    return {
      type: "decision",
      decision: input.decision,
      ...(input.feedback === undefined ? {} : { feedback: input.feedback }),
    };
  }
  if (input.answers !== undefined) {
    if (request?.kind !== "question") return refused("This item has no open question.");
    return { type: "answers", answers: input.answers };
  }
  const text = input.reply === undefined ? input.text : current.replies[input.reply]?.message;
  if (text === undefined) return refused("There is no suggested reply at that index.");
  if (request?.kind === "question") {
    const [only] = request.questions;
    if (only === undefined || request.questions.length !== 1 || only.allowCustomAnswer === false) {
      return refused("Answer this question with `answers` by question id.");
    }
  }
  return { type: "text", text, rewrite: input.reply === undefined && input.rewrite === true };
}

const reply = McpToolAccess.writesThreads(
  (input: NeedsYouReplyInput) => [threadOfKey(input.key)],
  (input) =>
    Effect.gen(function* () {
      const { scope, threads } = yield* readCaller();
      const service = yield* NeedsYouService.NeedsYouService;
      const threadId = threadOfKey(input.key);
      if (threadId === undefined) return yield* invalid("That key is not from `t3_inbox`.");
      const current = Option.getOrUndefined(yield* serviceCall(service.item(threadId)));
      const plan = planReply(current, input, scope.client?.canApprove === true);
      if (plan.type === "refused") return yield* plan.failure;
      const item = current!;
      const link = McpInvocationContext.threadLinkFor(scope, threadId);
      const respond = Effect.fn("mcp.needsYou.respond")(function* (fields: {
        readonly decision?: NonNullable<NeedsYouReplyInput["decision"]>;
        readonly feedback?: string;
        readonly answers?: ProviderUserInputAnswers;
      }) {
        if (item.request === null) return yield* invalid("This item has no open request.");
        yield* threads
          .dispatch({
            type: "runtime-request.respond",
            commandId: yield* newCommandId(),
            threadId,
            requestId: item.request.requestId,
            ...fields,
          })
          .pipe(Effect.mapError(dispatchFailure));
      });
      const questions = Effect.fn("mcp.needsYou.questions")(function* () {
        const { projection } = yield* readThread(threadId, ["turnItems"]);
        const requestItem = projection.turnItems.find(
          (candidate) =>
            candidate.type === "user_input_request" &&
            candidate.requestId === item.request?.requestId,
        );
        return requestItem?.type === "user_input_request" ? requestItem.questions : [];
      });

      let result: Omit<NeedsYouReplyResult, "threadId" | "link">;
      if (plan.type === "decision") {
        yield* respond({
          decision: plan.decision,
          ...(plan.feedback === undefined ? {} : { feedback: plan.feedback }),
        });
        result = { sent: "decision" };
      } else if (plan.type === "answers") {
        yield* respond({ answers: normalizeAnswers(yield* questions(), plan.answers) });
        result = { sent: "answer" };
      } else {
        const message = plan.rewrite
          ? (yield* (yield* ReplyRewriteService.ReplyRewriteService).rewrite({
              threadId,
              text: plan.text,
            })).message
          : plan.text;
        if (item.request?.kind === "question") {
          const asked = yield* questions();
          yield* respond({ answers: normalizeAnswers(asked, { [asked[0]!.id]: message }) });
          result = { sent: "answer", message };
        } else if (item.request?.kind === "approval") {
          // Text on an approval is a reason to say no, as in the app.
          yield* respond({ decision: "decline", feedback: message });
          result = { sent: "decision", message };
        } else {
          const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
          yield* orchestrator.sendToThread(scope, { threadId, message, mode: "queue" });
          result = { sent: "message", message };
        }
      }
      yield* markSeen(threadId);
      return { threadId, link, ...result } satisfies NeedsYouReplyResult;
    }),
);

export const layer = McpToolAccess.toLayer(NeedsYouToolkit, {
  t3_inbox: inbox,
  t3_inbox_reply: reply,
});

import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { NEXT_STEP_LIMITS, NEXT_STEP_TOOL_NAME } from "@t3tools/shared/nextStep";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const Text = (max: number, description: string) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max)).annotate({ description });

const Lines = (description: string) =>
  Schema.optional(
    Schema.Array(Text(NEXT_STEP_LIMITS.line, "One short line.")).check(
      Schema.isMaxLength(NEXT_STEP_LIMITS.lines),
    ),
  ).annotate({ description });

const NextStepCardSchema = Schema.Struct({
  summary: Text(NEXT_STEP_LIMITS.summary, "One line: where things stand."),
  done: Lines("What finished."),
  waiting: Lines("What needs the user."),
  actions: Schema.optional(
    Schema.Array(
      Schema.Struct({
        label: Text(NEXT_STEP_LIMITS.label, "1-3 words."),
        message: Text(NEXT_STEP_LIMITS.message, "Sent as the user's reply when pressed."),
      }),
    ).check(Schema.isMaxLength(NEXT_STEP_LIMITS.actions)),
  ),
});

// Only draws in the caller's thread, so read-only sandboxes and plan mode may use it.
const NextStepTool = Tool.make(NEXT_STEP_TOOL_NAME, {
  description:
    "Hand back to the user with a short card: where things stand, what finished, what needs them, and up to 3 reply buttons. Call it last; the card replaces a long reply.",
  parameters: NextStepCardSchema,
  success: Schema.Struct({ nextStep: NextStepCardSchema, message: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Next step")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

export const NextStepToolkit = Toolkit.make(NextStepTool);

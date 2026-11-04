import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { NextStepToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(NextStepToolkit, {
  t3_next_step: McpToolAccess.actsAsCaller((card) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      yield* McpInvocationContext.requireThreadScope(scope, "t3_next_step");
      return {
        nextStep: card,
        message: "Shown to the user as a card. Reply with at most one short sentence, or nothing.",
      };
    }),
  ),
});

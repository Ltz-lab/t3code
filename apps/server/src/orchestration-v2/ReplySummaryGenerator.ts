import type { ReplySummaryDraft } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export class ReplySummaryGenerationError extends Schema.TaggedError<ReplySummaryGenerationError>()(
  "ReplySummaryGenerationError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Failed to write a reply summary.";
  }
}

export class ReplySummaryGenerator extends Context.Service<
  ReplySummaryGenerator,
  {
    /** `Option.none` when summaries are turned off or the reply needs none. */
    readonly generate: (input: {
      readonly replyText: string;
      readonly pendingRequest?: {
        readonly kind: "question" | "approval";
        readonly text: string;
        readonly options?: ReadonlyArray<string>;
      };
      readonly threadTitle?: string;
      readonly lastUserMessage?: string;
    }) => Effect.Effect<Option.Option<ReplySummaryDraft>, ReplySummaryGenerationError>;
  }
>()("t3/orchestration-v2/ReplySummaryGenerator") {}

/** Writes no summaries. */
export const layerDisabled = Layer.succeed(ReplySummaryGenerator, {
  generate: Effect.fn("ReplySummaryGenerator.generate")(() => Effect.succeedNone),
});

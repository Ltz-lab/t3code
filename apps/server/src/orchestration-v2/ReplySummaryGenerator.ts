import type { ReplySummaryDraft } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";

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

const make = Effect.gen(function* () {
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const fileSystem = yield* FileSystem.FileSystem;

  return ReplySummaryGenerator.of({
    generate: Effect.fn("ReplySummaryGenerator.generate")(
      function* (input) {
        const { yesman } = yield* serverSettings.getSettings;
        if (!yesman.enabled) return Option.none();
        const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-yesman-summary-" });
        const draft = yield* textGeneration.generateReplySummary({
          ...input,
          cwd,
          modelSelection: yesman.modelSelection,
        });
        return Option.some(draft);
      },
      Effect.scoped,
      Effect.mapError((cause) => new ReplySummaryGenerationError({ cause })),
    ),
  });
});

export const layer = Layer.effect(ReplySummaryGenerator, make);

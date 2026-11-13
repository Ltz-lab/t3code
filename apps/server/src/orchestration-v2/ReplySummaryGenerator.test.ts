import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ProviderInstanceId,
  type ReplySummaryDraft,
  TextGenerationError,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { ReplySummaryGenerationInput } from "@t3tools/provider-core/server/textGeneration";

import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as ReplySummaryGenerator from "./ReplySummaryGenerator.ts";

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.1-codex-mini",
};
const draft: ReplySummaryDraft = {
  whatHappened: "The agent fixed the login bug.",
  whatYouNeedToDo: null,
  watchOut: null,
  replies: [],
};

const withGenerator = (
  settings: Parameters<typeof ServerSettings.layerTest>[0],
  calls: Array<ReplySummaryGenerationInput>,
  result: Effect.Effect<ReplySummaryDraft, TextGenerationError>,
) =>
  Effect.provide(
    ReplySummaryGenerator.layer.pipe(
      Layer.provide(
        Layer.mock(TextGeneration.TextGeneration)({
          generateReplySummary: (input) => {
            calls.push(input);
            return result;
          },
        }),
      ),
      Layer.provide(ServerSettings.layerTest(settings)),
      Layer.provide(NodeServices.layer),
    ),
  );

it.effect("writes nothing and calls no model when yesman is off", () => {
  const calls: Array<ReplySummaryGenerationInput> = [];
  return Effect.gen(function* () {
    const generator = yield* ReplySummaryGenerator.ReplySummaryGenerator;
    const result = yield* generator.generate({ replyText: "Done." });
    assert.isTrue(Option.isNone(result));
    assert.equal(calls.length, 0);
  }).pipe(withGenerator({ yesman: { enabled: false } }, calls, Effect.succeed(draft)));
});

it.effect("summarises with the yesman model in a scratch folder", () => {
  const calls: Array<ReplySummaryGenerationInput> = [];
  return Effect.gen(function* () {
    const generator = yield* ReplySummaryGenerator.ReplySummaryGenerator;
    const result = yield* generator.generate({ replyText: "Done.", threadTitle: "Fix login" });
    assert.deepEqual(result, Option.some(draft));
    assert.equal(calls.length, 1);
    assert.deepInclude(calls[0], { replyText: "Done.", threadTitle: "Fix login", modelSelection });
    assert.include(calls[0]!.cwd, "t3-yesman-summary-");
  }).pipe(withGenerator({ yesman: { modelSelection } }, calls, Effect.succeed(draft)));
});

it.effect("reports a failed model call as a summary error", () => {
  const calls: Array<ReplySummaryGenerationInput> = [];
  return Effect.gen(function* () {
    const generator = yield* ReplySummaryGenerator.ReplySummaryGenerator;
    const error = yield* generator.generate({ replyText: "Done." }).pipe(Effect.flip);
    assert.equal(error._tag, "ReplySummaryGenerationError");
  }).pipe(
    withGenerator(
      {},
      calls,
      Effect.fail(
        new TextGenerationError({ operation: "generateReplySummary", detail: "model down" }),
      ),
    ),
  );
});

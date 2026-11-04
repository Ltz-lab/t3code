import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { McpSchema } from "effect/ai";

import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { REA_READ_ONLY_TOOL_NAMES, REA_TOOLS, reaToolName } from "./ReaCatalog.ts";
import * as ReaClient from "./ReaClient.ts";

const decodeReaResult = Schema.decodeUnknownEffect(McpSchema.CallToolResult);
const READ_ONLY: ReadonlySet<string> = new Set(REA_READ_ONLY_TOOL_NAMES);

const failure = (text: string) =>
  new McpSchema.CallToolResult({ isError: true, content: [{ type: "text", text }] });

export interface ReaTool {
  readonly tool: McpSchema.Tool;
  readonly handle: (
    scope: McpInvocationContext.McpInvocationScope,
    payload: unknown,
  ) => Effect.Effect<McpSchema.CallToolResult, never, ReaClient.ReaClient>;
}

/** Every rea tool, passed through to the caller thread's own rea process; rea checks arguments. */
export const REA_MCP_TOOLS: ReadonlyArray<ReaTool> = REA_TOOLS.map((tool) => {
  const name = reaToolName(tool.name);
  const readOnly = READ_ONLY.has(name);
  return {
    tool: new McpSchema.Tool({
      name,
      title: tool.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: { ...tool.annotations, readOnlyHint: readOnly },
    }),
    handle: (scope, payload) => {
      if (scope.thread === undefined)
        return Effect.succeed(failure("rea tools run inside a T3 Code thread."));
      if (!readOnly && scope.client?.access === "read-only")
        return Effect.succeed(failure("This MCP client was approved for read-only access."));
      const threadId = scope.thread.threadId;
      return ReaClient.ReaClient.pipe(
        Effect.flatMap((rea) => rea.call(threadId, tool.name, payload)),
        Effect.flatMap(decodeReaResult),
        Effect.catch((error) => Effect.succeed(failure(error.message))),
      );
    },
  };
});

import {
  NeedsYouInboxInput,
  NeedsYouInboxResult,
  NeedsYouReplyInput,
  NeedsYouReplyResult,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { Tool, Toolkit } from "effect/ai";

import * as NeedsYouService from "../../../orchestration-v2/NeedsYouService.ts";
import * as ReplyRewriteService from "../../../orchestration-v2/ReplyRewriteService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  NeedsYouService.NeedsYouService,
  SecureRandom.SecureRandom,
];

const InboxTool = Tool.make("t3_inbox", {
  description:
    "Threads waiting on the user, oldest first, with a plain summary, suggested replies and any open question or approval. `waitSeconds` with the `knownKeys` you have: returns when a new item appears. `action:'dismiss'` with `keys` marks them seen; questions and approvals stay until answered.",
  parameters: NeedsYouInboxInput,
  success: NeedsYouInboxResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "T3 inbox")
  .annotate(Tool.Destructive, false);

const InboxReplyTool = Tool.make("t3_inbox_reply", {
  description:
    "Act on one inbox item by `key`, with exactly one of: `reply` (index of a suggested reply), `text` (`rewrite:true` expands a short answer), `answers` (by question id) or `decision` for an approval. Text answers a single open question, or declines an approval as `feedback`. Fails if the item changed; list again.",
  parameters: NeedsYouReplyInput,
  success: NeedsYouReplyResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    ...dependencies,
    OrchestratorMcpService.OrchestratorMcpService,
    ReplyRewriteService.ReplyRewriteService,
  ],
})
  .annotate(Tool.Title, "Reply from the T3 inbox")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

export const NeedsYouToolkit = Toolkit.make(InboxTool, InboxReplyTool);

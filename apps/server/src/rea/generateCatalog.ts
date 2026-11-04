#!/usr/bin/env node
// Writes rea's MCP tool list to reaCatalog.json: `vp run rea:catalog` after bumping REA_PACKAGE.
// @effect-diagnostics nodeBuiltinImport:off preferSchemaOverJson:off globalConsole:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

import { REA_PACKAGE } from "./ReaClient.ts";

const output = new URL("./reaCatalog.json", import.meta.url);
const override = process.env.T3CODE_REA_COMMAND?.trim();
const child = NodeChildProcess.spawn(
  override || "npx",
  override ? ["--mcp"] : ["-y", REA_PACKAGE, "--mcp"],
  {
    stdio: ["pipe", "pipe", "inherit"],
    env: {
      ...process.env,
      REA_MCP_INPUT_SCHEMA_PROFILE: "compact",
      REA_MCP_OUTPUT_SCHEMA_PROFILE: "off",
    },
  },
);
const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);

interface ListedTool {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly inputSchema: object;
  readonly annotations?: object;
}

NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
  const message = JSON.parse(line) as { id?: number; result?: { tools?: ListedTool[] } };
  if (message.id === 1) {
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  } else if (message.id === 2) {
    const tools = (message.result?.tools ?? []).map(
      ({ name, title, description, inputSchema, annotations }) => ({
        name,
        title,
        description,
        inputSchema,
        annotations,
      }),
    );
    NodeFS.writeFileSync(output, `${JSON.stringify({ package: REA_PACKAGE, tools }, null, 1)}\n`);
    console.log(`Wrote ${tools.length} rea tools.`);
    child.kill();
  }
});
send({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "t3-code-catalog", version: "1" },
  },
});

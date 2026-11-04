# rea

Every tool of [rea](https://github.com/morluto/rea) (`rea-agents`) as a native T3 Code MCP tool,
named `rea_<name>`. Each thread gets its own `rea --mcp` process, started on first call and stopped
after 15 idle minutes, so threads never share an open target.

- `ReaClient.ts`: the per-thread rea processes.
- `ReaCatalog.ts`, `reaCatalog.json`: rea's pinned tool list, and which tools plan mode may use.
- `ReaTools.ts`: the MCP tools and their caller checks. `McpHttpServer` registers them.
- `generateCatalog.ts`: rewrites `reaCatalog.json` (`vp run rea:catalog` in `apps/server`).

## Environment

Off by default. Settings → Labs → Reverse-engineering tools turns them on, read when the server
starts; they add about 270 KB of tool list to every thread.

- `T3CODE_REA_COMMAND`: rea executable to run, such as `rea` from `npm i -g rea-agents`.
  Default: `npx -y` the pinned `REA_PACKAGE`.
- Analysis engines are rea's own settings, such as `GHIDRA_INSTALL_DIR` and
  `REA_GHIDRA_STARTUP_TIMEOUT_MS`. Check them with `rea doctor --provider ghidra`.

## Upgrading rea

Bump `REA_PACKAGE` in `ReaClient.ts`, run `vp run rea:catalog`, then update
`src/provider/agentContextBudget.json` from `AgentContextBudget.test.ts`.

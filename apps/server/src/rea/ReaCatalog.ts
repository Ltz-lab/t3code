import catalog from "./reaCatalog.json" with { type: "json" };

export interface ReaCatalogTool {
  readonly name: string;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly inputSchema: { readonly type: "object"; readonly [key: string]: unknown };
  readonly annotations?: Readonly<Record<string, unknown>> | undefined;
}

export const REA_TOOLS: ReadonlyArray<ReaCatalogTool> =
  catalog.tools as ReadonlyArray<ReaCatalogTool>;

/** rea's tools are named `rea_<name>` here so they cannot collide with T3's. */
export const reaToolName = (name: string) => `rea_${name}`;

// rea marks only a few tools read-only; these also leave targets and the workspace unchanged,
// so read-only sandboxes and plan mode may use them.
const STATIC_ANALYSIS_TOOLS = [
  "open_binary",
  "binary_session",
  "close_binary",
  "binary_overview",
  "search_strings",
  "search_procedures",
  "trace_feature",
  "xrefs",
  "procedure_pseudo_code",
  "analyze_function",
  "inspect_artifact",
  "analyze_javascript_application",
  "inspect_managed_members",
];

export const REA_READ_ONLY_TOOL_NAMES: ReadonlyArray<string> = REA_TOOLS.filter(
  (tool) => tool.annotations?.readOnlyHint === true || STATIC_ANALYSIS_TOOLS.includes(tool.name),
).map((tool) => reaToolName(tool.name));

/**
 * Configured tool plugins (`EngineConfig.tools`): validated once at start (valid name, no clash with a built-in or
 * another tool plugin), and listed according to scope. A tool is read-only unless it declares `scope: "write"`, and a
 * write tool is listed only when the caller is also admitted as a writer in the same org.
 */
import {
  type PluginRegistry,
  type Reading,
  type Started,
  TOOL_NAME,
  type Tool,
} from "@louvain/engine-core";
import { ServerRefused } from "../refused.js";
import { inputSchemaOf } from "./schema.js";

/** Two tools with one name, a clash with a built-in, or an invalid tool name: stops the start by name. */
export class ToolClash extends ServerRefused {}

const BUILTINS: ReadonlySet<string> = new Set([
  "louvain_search_sources",
  "louvain_lookup_source",
  "louvain_read_source",
  "louvain_ask",
]);

const READ_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

/** Validates every configured tool plugin's name and uniqueness, refusing the start on any clash. */
export function validatedTools(plugins: PluginRegistry): readonly Started<"tool">[] {
  const list = plugins.list("tool");
  const seen = new Map<string, string>();
  for (const { name, plugin } of list) {
    if (!TOOL_NAME.test(plugin.name))
      throw new ToolClash(`the tool "${name}" declares an invalid tool name "${plugin.name}"`);
    if (BUILTINS.has(plugin.name))
      throw new ToolClash(`the tool "${name}" clashes with the built-in tool "${plugin.name}"`);
    const prev = seen.get(plugin.name);
    if (prev)
      throw new ToolClash(`the tools "${prev}" and "${name}" both declare "${plugin.name}"`);
    seen.set(plugin.name, name);
  }
  return list;
}

/** Configured tool plugins formatted for `Reading.tools()`, omitting write tools unless `canWrite` is true. */
export function listPluginTools(
  tools: readonly Started<"tool">[],
  canWrite: boolean,
): ReturnType<Reading["tools"]> {
  return tools
    .filter(({ plugin }) => plugin.scope !== "write" || canWrite)
    .map(({ plugin }) => listedPluginTool(plugin));
}

function listedPluginTool(tool: Tool): ReturnType<Reading["tools"]>[number] {
  const hints = tool.scope === "write" ? WRITE_ANNOTATIONS : READ_ANNOTATIONS;
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: inputSchemaOf(tool.args),
    annotations: { title: tool.title, ...hints },
    ...(tool.metered !== undefined ? { metered: tool.metered } : {}),
  };
}

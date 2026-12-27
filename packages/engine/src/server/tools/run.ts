import { DEFAULT_READER, type Host, type Tool, type Writing } from "@louvain/engine-core";
import { type AskFlow, createAskFlow } from "../../ask/flow.js";
import { ASK_TOOL_ARGS, ASK_TOOL_NAME, listedAskTool, runAskTool } from "../../ask/tool.js";
import type { Engine } from "../../engine.js";
import { telemetryOf } from "../../host/given.js";
import type { ReadContext } from "../../read/fence.js";
import { retrieverPool } from "../../search/pool.js";
import type { SearchWith } from "../../search/pool-types.js";
import { orgIn } from "../../store/tenant.js";
import { meterToolCall } from "../meter.js";
import type { ToolResult, ToolRun } from "../protocol.js";
import { sameOrg } from "../writers.js";
import { str, ToolInputError } from "./arguments.js";
import { parseToolArgs, toolArgs } from "./input.js";
import { lookupSource } from "./lookup.js";
import { listPluginTools, validatedTools } from "./plugins.js";
import { readSourcePage } from "./read-page.js";
import { listedTools } from "./schema.js";
import { searchOrList } from "./search-apps.js";

/**
 * The tools a request names, run as the reader the server admitted on the engine's read context, each on its
 * arguments parsed once by the schema `tools/list` serves (`input.ts`): an undeclared or wrong argument is refused
 * with a sentence, never dropped.
 */
type ReaderId = { orgId: string; principal: string };
type Pool = SearchWith;
/** What a tool call runs on: the engine's read context, the reader, and the search pool. */
type ToolCall = { context: ReadContext; reader: ReaderId; pool: Pool };
type OpenTool = (asked: Record<string, unknown>, call: ToolCall) => Promise<ToolResult>;

/** What the tools read: the engine's context, plugins and settings, its store, and optional host meter. */
export type ToolEngine = Pick<Engine, "context" | "plugins" | "store" | "settings"> & {
  readonly host?: Pick<Host, "meter">;
};

/** Built-in tools that declare a meter kind; absent means unmetered. */
const BUILTIN_METERED: ReadonlyMap<string, "call" | "tokens"> = new Map([
  ["louvain_search_sources", "call"],
]);

/** Each tool by its name: what it runs with the arguments it declared. */
const TOOLS: ReadonlyMap<string, OpenTool> = new Map([
  [
    "louvain_search_sources",
    (asked, { context, reader, pool }) => searchOrList(context, asked, reader, undefined, pool),
  ],
  ["louvain_lookup_source", (asked, { context, reader }) => lookupSource(context, reader, asked)],
  ["louvain_read_source", readOne],
]);

/** The configuration's retrievers and its reranker (one, or none), as one search pool (`search/pool.ts`). */
export const poolOf = ({ plugins, settings }: Pick<Engine, "plugins" | "settings">): Pool => ({
  pool: retrieverPool(plugins.list("retriever"), plugins.list("reranker")[0]?.plugin ?? null),
  settings,
});

/**
 * The open tools over this engine, bound to one reader at a time, in the org it reads in (absent: the default org), so
 * every call reads under that reader's fence in that org alone. A search reads the configuration's retrievers and
 * reranker (`search/pool.ts`).
 */
type DispatchContext = {
  readonly engine: ToolEngine;
  readonly pool: Pool;
  readonly pluginTools: ReadonlyMap<string, Tool>;
  readonly askFlow: AskFlow;
  readonly org: (orgId?: string) => Promise<string>;
};

function buildAskFlow(engine: ToolEngine): AskFlow {
  const readTools = validatedTools(engine.plugins)
    .filter(({ plugin }) => plugin.scope !== "write")
    .map(({ plugin }) => plugin);
  return createAskFlow({
    answerer: engine.plugins.one("answerer"),
    check: engine.plugins.one("check"),
    deadlineMs: engine.settings.server.askDeadlineMs,
    telemetry: telemetryOf(engine.context),
    readTools,
    meter: engine.host?.meter,
  });
}

export function openTools(
  engine: ToolEngine,
  options?: { readonly askFlow?: AskFlow; readonly metered?: boolean },
): (principal: string, orgId?: string, writing?: Writing) => ToolRun {
  // Made once: with no retriever configured or clashing tool plugins the start is refused, never the first call.
  const ctx: DispatchContext = {
    engine,
    pool: poolOf(engine),
    pluginTools: new Map(validatedTools(engine.plugins).map((t) => [t.plugin.name, t.plugin])),
    askFlow: options?.askFlow ?? buildAskFlow(engine),
    org: orgIn(engine.store.sql),
  };
  const metered = options?.metered ?? true;
  return (principal, orgId, writing) => {
    const allowedWriting = writing && sameOrg(orgId, writing.orgId) ? writing : undefined;
    return (name, args, signal) =>
      dispatchTool(
        ctx,
        { principal, orgId, writing: allowedWriting, metered },
        { name, args, signal },
      );
  };
}

async function dispatchTool(
  ctx: DispatchContext,
  caller: {
    principal: string;
    orgId: string | undefined;
    writing: Writing | undefined;
    metered: boolean;
  },
  req: { name: string; args: Record<string, unknown>; signal: AbortSignal | undefined },
): Promise<ToolResult> {
  if (req.name === ASK_TOOL_NAME) return dispatchAsk(ctx, caller, req);
  const builtin = TOOLS.get(req.name);
  if (!builtin) return dispatchPlugin(ctx, caller, req);
  const { engine, pool, org } = ctx;
  const meter = caller.metered ? engine.host?.meter : undefined;
  const telemetry = telemetryOf(engine.context);
  const asked = toolArgs(req.name, req.args, engine.settings);
  const reader = { orgId: await org(caller.orgId), principal: caller.principal };
  const metered = BUILTIN_METERED.get(req.name);
  const fn = () => builtin(asked, { context: engine.context, reader, pool });
  return metered
    ? meterToolCall(
        meter,
        { act: { kind: "tool", tool: req.name, metered }, viewer: reader, telemetry },
        fn,
      )
    : fn();
}

async function dispatchPlugin(
  ctx: DispatchContext,
  caller: {
    principal: string;
    orgId: string | undefined;
    writing: Writing | undefined;
    metered: boolean;
  },
  req: { name: string; args: Record<string, unknown>; signal: AbortSignal | undefined },
): Promise<ToolResult> {
  const { engine, pluginTools, org } = ctx;
  const plugin = pluginTools.get(req.name);
  if (!plugin || (plugin.scope === "write" && !caller.writing))
    throw new Error(`unknown tool: ${req.name}`);
  const asked = parseToolArgs(req.name, plugin.args, req.args);
  const viewer = { orgId: await org(caller.orgId), principal: caller.principal };
  const meter = caller.metered ? engine.host?.meter : undefined;
  const telemetry = telemetryOf(engine.context);
  const fn = () =>
    runPluginTool(plugin, asked, { viewer, writing: caller.writing, signal: req.signal });
  return plugin.metered
    ? meterToolCall(
        meter,
        { act: { kind: "tool", tool: req.name, metered: plugin.metered }, viewer, telemetry },
        fn,
      )
    : fn();
}

async function dispatchAsk(
  ctx: DispatchContext,
  caller: { principal: string; orgId: string | undefined },
  req: { args: Record<string, unknown>; signal: AbortSignal | undefined },
): Promise<ToolResult> {
  if (ctx.engine.plugins.one("answerer")?.ready !== true)
    throw new Error(`unknown tool: ${ASK_TOOL_NAME}`);
  const asked = parseToolArgs(ASK_TOOL_NAME, ASK_TOOL_ARGS, req.args);
  const question = str(asked.question);
  const viewer = async () => ({
    orgId: await ctx.org(caller.orgId),
    principal: caller.principal,
  });
  // Sub-tool calls inside an answer are read-only and not double-metered beside the outer ask run.
  const subRun: ToolRun = (name, args, signal) =>
    dispatchTool(
      ctx,
      { principal: caller.principal, orgId: caller.orgId, writing: undefined, metered: false },
      { name, args, signal },
    );
  const ask = ctx.askFlow.askFor(
    { key: `${caller.orgId ?? ""}\0${caller.principal}`, viewer },
    subRun,
  );
  return (await runAskTool(ask, question, req.signal)).result;
}

function runPluginTool(
  plugin: Tool,
  asked: Record<string, unknown>,
  ctx: { viewer: ReaderId; writing: Writing | undefined; signal: AbortSignal | undefined },
): Promise<ToolResult> {
  const signal = ctx.signal ?? new AbortController().signal;
  // Write capability is handed only to tools that declared `scope: "write"`, never to read tools.
  const call =
    plugin.scope === "write" && ctx.writing
      ? { viewer: ctx.viewer, writing: ctx.writing, signal }
      : { viewer: ctx.viewer, signal };
  return plugin.run(asked, call);
}

/**
 * One search as the search tool runs it, for a caller in this process (the terminal's `search`): the default reader's,
 * in `orgId` (absent: the default org).
 */
export function openSearch(engine: ToolEngine, orgId?: string) {
  const pool = poolOf(engine);
  const org = orgIn(engine.store.sql);
  return async (args: Record<string, unknown>) => {
    const reader = { orgId: await org(orgId), principal: DEFAULT_READER };
    return searchOrList(
      engine.context,
      toolArgs("louvain_search_sources", args, engine.settings),
      reader,
      undefined,
      pool,
    );
  };
}

/** One document's page by its id, at a version and an offset when asked. */
function readOne(
  asked: Record<string, unknown>,
  { context, reader }: ToolCall,
): Promise<ToolResult> {
  const id = str(asked.sourceId);
  if (!id) throw new ToolInputError("A sourceId is required.");
  return readSourcePage(context, reader, {
    id,
    version: str(asked.version) || undefined,
    offset: asked.offset,
  });
}

/** The tools this engine serves, by its settings and configured tool plugins: what a surface lists (`Reading.tools`). */
export const toolList = (
  engine: Pick<Engine, "settings"> & Partial<Pick<Engine, "plugins">>,
  canWrite = false,
) => [
  ...listedTools(engine.settings),
  ...(engine.plugins?.one("answerer")?.ready ? [listedAskTool()] : []),
  ...(engine.plugins ? listPluginTools(validatedTools(engine.plugins), canWrite) : []),
];

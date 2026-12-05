/**
 * What a read route is handed (`Reading`), for one reader: the engine's tools and its counts bound to that reader, so
 * every call a route makes reads under that reader's fence, and the configuration's answerer. Made once per engine,
 * bound per request, in the org the request reads in: the default org when none is named.
 */
import type { Reading } from "@louvain/engine-core";
import { loadedCounts } from "../read/loaded-counts.js";
import { orgIn } from "../store/tenant.js";
import { openTools, type ToolEngine, toolList } from "./tools/run.js";

/** The engine's reading for one reader, in `orgId` (absent: the default org). */
export type ReadingFor = (principal: string, orgId?: string) => Omit<Reading, "reader">;

export function openReading(engine: ToolEngine): ReadingFor {
  const tools = openTools(engine);
  const org = orgIn(engine.store.sql);
  const answerer = engine.plugins.one("answerer");
  return (principal, orgId) => ({
    tools: () => toolList(engine),
    tool: tools(principal, orgId),
    counts: async () => loadedCounts(engine.context, { orgId: await org(orgId), principal }),
    answerer,
  });
}

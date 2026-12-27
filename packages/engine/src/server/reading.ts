/**
 * What a read route is handed (`Reading`), for one reader: the engine's tools and its counts bound to that reader, so
 * every call a route makes reads under that reader's fence, and the configuration's answerer. Made once per engine,
 * bound per request, in the org the request reads in: the default org when none is named.
 */
import type { Reading, Writing } from "@louvain/engine-core";
import { createAskFlow } from "../ask/flow.js";
import { telemetryOf } from "../host/given.js";
import { loadedCounts } from "../read/loaded-counts.js";
import { orgIn } from "../store/tenant.js";
import { validatedTools } from "./tools/plugins.js";
import { openTools, type ToolEngine, toolList } from "./tools/run.js";
import { sameOrg } from "./writers.js";

/** The engine's reading for one reader, in `orgId` (absent: the default org), with optional write scope. */
export type ReadingFor = (
  principal: string,
  orgId?: string,
  writing?: Writing,
) => Omit<Reading, "reader">;

export function openReading(engine: ToolEngine): ReadingFor {
  const readTools = validatedTools(engine.plugins)
    .filter(({ plugin }) => plugin.scope !== "write")
    .map(({ plugin }) => plugin);
  const askFlow = createAskFlow({
    answerer: engine.plugins.one("answerer"),
    check: engine.plugins.one("check"),
    deadlineMs: engine.settings.server.askDeadlineMs,
    telemetry: telemetryOf(engine.context),
    readTools,
    meter: engine.host?.meter,
  });
  const tools = openTools(engine, { askFlow });
  const subTools = openTools(engine, { askFlow, metered: false });
  const org = orgIn(engine.store.sql);
  const answerer = engine.plugins.one("answerer");
  return (principal, orgId, writing) => {
    const allowedWriting = writing && sameOrg(orgId, writing.orgId) ? writing : undefined;
    const viewer = async () => ({ orgId: await org(orgId), principal });
    return {
      tools: () => toolList(engine, allowedWriting !== undefined),
      tool: tools(principal, orgId, allowedWriting),
      counts: async () => loadedCounts(engine.context, { orgId: await org(orgId), principal }),
      answerer,
      ask: askFlow.askFor(
        { key: `${orgId ?? ""}\0${principal}`, viewer },
        subTools(principal, orgId),
      ),
    };
  };
}

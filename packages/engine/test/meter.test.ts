import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createPluginRegistry,
  DEFAULT_READER,
  defineEngine,
  definePlugin,
  type Meter,
  type MeteredAct,
  type MeteredCost,
  type Plugin,
  type Viewer,
} from "@louvain/engine-core";
import { z } from "zod";
import { settingsOf } from "../src/config/settings.js";
import { createEngine } from "../src/engine.js";
import { guarded } from "../src/observability/guarded.js";
import { vectorRetriever } from "../src/plugins/retriever-vector/index.js";
import { mcp } from "../src/plugins/surface-mcp/index.js";
import { browserSessions } from "../src/server/browser-session.js";
import { readerTable } from "../src/server/readers.js";
import { openReading } from "../src/server/reading.js";
import { admit, respond } from "../src/server/respond.js";
import { routeTable } from "../src/server/routes.js";
import type { ToolEngine } from "../src/server/tools/run.js";
import type { Store } from "../src/store/pool.js";

/**
 * Host.meter on tool calls: metered tools ask `admit` before running and report `spent` after (even on throw),
 * a refusal answers the model with the host's sentence and runs nothing, unmetered tools never ask the meter,
 * and a throw from `spent` goes to telemetry without failing the caller.
 */

const TOKEN = "m".repeat(40);
const ORG_ID = "33333333-3333-4333-8333-333333333333";
const MCP_HEADERS = {
  accept: "application/json, text/event-stream",
  "content-type": "application/json",
  authorization: `Bearer ${TOKEN}`,
};

const fakeSql = Object.assign(async () => [{ id: ORG_ID }], {
  reserve: async () => {
    throw new Error("unused");
  },
}) as unknown as Store["sql"];

async function makeEngine(
  tools: readonly Plugin<"tool">[],
  meter?: Meter,
  errors: { component: string; err: unknown }[] = [],
): Promise<ToolEngine> {
  const plugins = await createPluginRegistry({
    ...defineEngine({ tools }),
    retriever: [vectorRetriever()],
  });
  const telemetry = guarded(() => ({
    count: () => {},
    timing: () => {},
    error: (component: string, err: unknown) => {
      errors.push({ component, err });
    },
  }));
  return createEngine({
    plugins,
    settings: settingsOf(undefined),
    store: { sql: fakeSql, end: async () => {} } as unknown as Store,
    embedder: { dimensions: 1, embed: async () => [] } as unknown as Parameters<
      typeof createEngine
    >[0]["embedder"],
    host: {
      readableSet: { readableSet: async () => [], admitted: () => [] },
      ...(meter ? { meter } : {}),
    },
    telemetry,
  });
}

async function callMcp(engine: ToolEngine, name: string, args: Record<string, unknown>) {
  const routes = routeTable([{ name: "mcp", plugin: await mcp().create() }]);
  const readers = readerTable([{ principal: DEFAULT_READER, token: TOKEN }]);
  const sessions = browserSessions(TOKEN, { port: 0 });
  const answering = { readers, writers: null, sessions, routes, reading: openReading(engine) };
  const headers = new Headers(MCP_HEADERS);
  const request = new Request("http://127.0.0.1/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const admission = admit(answering, "POST", "/mcp", headers);
  const response = await respond(request, answering, admission);
  return (await response.json()) as {
    result: { isError?: boolean; content: { text: string }[]; structuredContent?: unknown };
  };
}

test("a meter refusing a metered tool answers with the host's sentence and runs nothing", async () => {
  let ran = 0;
  const meteredTool = definePlugin({
    kind: "tool",
    name: "metered_one",
    create: () => ({
      name: "metered_one",
      title: "Metered",
      description: "A metered tool.",
      args: z.strictObject({ q: z.string() }),
      metered: "call" as const,
      run: async () => {
        ran++;
        return { ok: true };
      },
    }),
  });
  const admitted: { act: MeteredAct; viewer: Viewer }[] = [];
  const spentCalls: { act: MeteredAct; cost: MeteredCost; viewer: Viewer }[] = [];
  const meter: Meter = {
    admit: async (act, viewer) => {
      admitted.push({ act, viewer });
      return "Monthly search limit reached. Upgrade your plan to continue.";
    },
    spent: (act, cost, viewer) => {
      spentCalls.push({ act, cost, viewer });
    },
  };

  const engine = await makeEngine([meteredTool()], meter);
  const pluginReply = await callMcp(engine, "metered_one", { q: "hello" });
  assert.equal(pluginReply.result.isError, true);
  assert.equal(
    pluginReply.result.content[0]?.text,
    "Monthly search limit reached. Upgrade your plan to continue.",
  );
  assert.equal(ran, 0, "refused tool must not run");
  assert.equal(spentCalls.length, 0, "refused tool must not record spend");
  assert.deepEqual(admitted, [
    {
      act: { kind: "tool", tool: "metered_one", metered: "call" },
      viewer: { orgId: ORG_ID, principal: DEFAULT_READER },
    },
  ]);

  // Built-in louvain_search_sources is metered: "call" and refused before touching the database.
  const searchReply = await callMcp(engine, "louvain_search_sources", { query: "budget" });
  assert.equal(searchReply.result.isError, true);
  assert.equal(
    searchReply.result.content[0]?.text,
    "Monthly search limit reached. Upgrade your plan to continue.",
  );
  assert.deepEqual(admitted[1]?.act, {
    kind: "tool",
    tool: "louvain_search_sources",
    metered: "call",
  });
});

test("an unmetered tool never asks the meter, and a metered tool records spend even when it throws", async () => {
  const freeTool = definePlugin({
    kind: "tool",
    name: "free_tool",
    create: () => ({
      name: "free_tool",
      title: "Free",
      description: "An unmetered tool.",
      args: z.strictObject({}),
      run: async () => ({ free: true }),
    }),
  });
  const failingMetered = definePlugin({
    kind: "tool",
    name: "flaky_tool",
    create: () => ({
      name: "flaky_tool",
      title: "Flaky",
      description: "Throws when told to.",
      args: z.strictObject({ fail: z.boolean() }),
      metered: "call" as const,
      run: async (args) => {
        if ((args as { fail: boolean }).fail) throw new Error("backend down");
        return { ok: true };
      },
    }),
  });

  const events: string[] = [];
  const meter: Meter = {
    admit: async (act) => {
      events.push(`admit:${act.kind === "tool" ? act.tool : act.collection}`);
      return null;
    },
    spent: (act, cost) => {
      events.push(`spent:${act.kind === "tool" ? act.tool : act.collection}:${cost.calls ?? 0}`);
    },
  };

  const engine = await makeEngine([freeTool(), failingMetered()], meter);

  const freeReply = await callMcp(engine, "free_tool", {});
  assert.deepEqual(freeReply.result.structuredContent, { free: true });
  assert.deepEqual(events, [], "unmetered tool must never call admit or spent");

  const okReply = await callMcp(engine, "flaky_tool", { fail: false });
  assert.deepEqual(okReply.result.structuredContent, { ok: true });
  assert.deepEqual(events, ["admit:flaky_tool", "spent:flaky_tool:1"]);

  const failReply = await callMcp(engine, "flaky_tool", { fail: true });
  assert.equal(failReply.result.isError, true);
  assert.deepEqual(events, [
    "admit:flaky_tool",
    "spent:flaky_tool:1",
    "admit:flaky_tool",
    "spent:flaky_tool:1",
  ]);
});

test("a throw from meter.spent goes to telemetry and never fails the caller", async () => {
  const meteredTool = definePlugin({
    kind: "tool",
    name: "paid",
    create: () => ({
      name: "paid_tool",
      title: "Paid",
      description: "Succeeds even if spent throws.",
      args: z.strictObject({}),
      metered: "call" as const,
      run: async () => ({ answer: 42 }),
    }),
  });
  const errors: { component: string; err: unknown }[] = [];
  const meter: Meter = {
    admit: async () => null,
    spent: () => {
      throw new Error("meter sink offline");
    },
  };
  const engine = await makeEngine([meteredTool()], meter, errors);
  const reply = await callMcp(engine, "paid_tool", {});
  assert.equal(reply.result.isError, undefined);
  assert.deepEqual(reply.result.structuredContent, { answer: 42 });
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.component, "engine.meter.spent");
});

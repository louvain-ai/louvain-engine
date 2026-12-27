import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createPluginRegistry,
  DEFAULT_READER,
  defineEngine,
  definePlugin,
  type Plugin,
  type ToolCallContext,
  type Viewer,
  type Writing,
} from "@louvain/engine-core";
import { z } from "zod";
import { settingsOf } from "../src/config/settings.js";
import { createEngine } from "../src/engine.js";
import { vectorRetriever } from "../src/plugins/retriever-vector/index.js";
import { mcp } from "../src/plugins/surface-mcp/index.js";
import { browserSessions } from "../src/server/browser-session.js";
import { readerTable, withHostReaders } from "../src/server/readers.js";
import { openReading } from "../src/server/reading.js";
import { admit, respond } from "../src/server/respond.js";
import { routeTable } from "../src/server/routes.js";
import { ToolInputError } from "../src/server/tools/arguments.js";
import { ToolClash } from "../src/server/tools/plugins.js";
import type { ToolEngine } from "../src/server/tools/run.js";
import { writersOf } from "../src/server/writers.js";
import type { Store } from "../src/store/pool.js";

/**
 * Tool plugins (`EngineConfig.tools`): listed after built-ins with JSON Schema args, validated at start against name
 * clashes, metered declaration stripped from the MCP wire, and write-by-declaration (`scope: "write"`) listed and
 * callable only for a caller resolved as both reader and writer in the same org.
 */

const TOKEN_DEFAULT = "d".repeat(40);
const TOKEN_READER_A = "a".repeat(40);
const TOKEN_WRITER_A = "w".repeat(40);
const TOKEN_MISMATCH = "m".repeat(40);
const TOKEN_READER_B = "b".repeat(40);

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const ORG_DEFAULT = "00000000-0000-4000-8000-000000000000";

const MCP_HEADERS = {
  accept: "application/json, text/event-stream",
  "content-type": "application/json",
};

/** Minimal SQL stub that resolves the default org UUID with no database. */
const fakeSql = Object.assign(async () => [{ id: ORG_DEFAULT }], {
  reserve: async () => {
    throw new Error("unused");
  },
}) as unknown as Store["sql"];

async function fakeEngine(tools: readonly Plugin<"tool">[]): Promise<ToolEngine> {
  const plugins = await createPluginRegistry(defineEngine({ tools }));
  // Add a retriever via a second registry so poolOf succeeds without a database.
  const withRetriever = await createPluginRegistry({
    ...defineEngine({ tools }),
    retriever: [vectorRetriever()],
  });
  await plugins.close();
  return createEngine({
    plugins: withRetriever,
    settings: settingsOf(undefined),
    store: { sql: fakeSql, end: async () => {} } as unknown as Store,
    embedder: { dimensions: 1, embed: async () => [] } as unknown as Parameters<
      typeof createEngine
    >[0]["embedder"],
    host: { readableSet: { readableSet: async () => [], admitted: () => [] } },
  });
}

async function mcpCall(
  engine: ToolEngine,
  token: string,
  body: unknown,
  opts: {
    readerOf?: Parameters<typeof withHostReaders>[1];
    writerOf?: Parameters<typeof writersOf>[1];
    signal?: AbortSignal;
  } = {},
) {
  const routes = routeTable([{ name: "mcp", plugin: await mcp().create() }]);
  const readers = withHostReaders(
    readerTable([{ principal: DEFAULT_READER, token: TOKEN_DEFAULT }]),
    opts.readerOf,
  );
  const writers = writersOf(undefined, opts.writerOf);
  const sessions = browserSessions(TOKEN_DEFAULT, { port: 0 });
  const answering = { readers, writers, sessions, routes, reading: openReading(engine) };
  const headers = new Headers({ ...MCP_HEADERS, authorization: `Bearer ${token}` });
  const request = new Request("http://127.0.0.1/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  const admission = admit(answering, "POST", "/mcp", headers);
  const response = await respond(request, answering, admission);
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

test("tool plugins are listed after built-ins with JSON Schema, metered stripped from the MCP wire", async () => {
  const seenCalls: { args: unknown; viewer: Viewer; writing?: Writing }[] = [];
  const stateTool = definePlugin({
    kind: "tool",
    name: "state",
    create: () => ({
      name: "ledger_state",
      title: "Current state",
      description: "Reads current state for a key.",
      args: z.strictObject({
        subject: z.string().describe("Subject identifier"),
        limit: z.number().optional(),
      }),
      metered: "call" as const,
      run: async (args, call) => {
        seenCalls.push({
          args,
          viewer: call.viewer,
          ...(call.writing ? { writing: call.writing } : {}),
        });
        const { subject } = args as { subject: string };
        if (subject === "bad") throw new ToolInputError("Subject is unknown.");
        if (subject === "crash") throw new Error("secret internal detail");
        return { subject, orgId: call.viewer.orgId, principal: call.viewer.principal };
      },
    }),
  });

  const engine = await fakeEngine([stateTool()]);
  // Reading.tools() carries `metered` for hosts to inspect without a hardcoded name list.
  const reading = openReading(engine)(DEFAULT_READER);
  const listedOnReading = reading.tools();
  assert.equal(listedOnReading.find((t) => t.name === "louvain_search_sources")?.metered, "call");
  assert.equal(listedOnReading.find((t) => t.name === "louvain_lookup_source")?.metered, undefined);
  assert.equal(listedOnReading.find((t) => t.name === "ledger_state")?.metered, "call");

  // Over MCP tools/list: plugin appears after built-ins, with JSON Schema and `metered` stripped.
  const listRes = await mcpCall(engine, TOKEN_DEFAULT, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
  });
  assert.equal(listRes.status, 200);
  const tools = (
    listRes.body as {
      result: {
        tools: {
          name: string;
          inputSchema: { type: string; properties: Record<string, unknown>; required?: string[] };
          annotations: { readOnlyHint: boolean };
          metered?: unknown;
        }[];
      };
    }
  ).result.tools;
  assert.deepEqual(
    tools.map((t) => t.name),
    ["louvain_search_sources", "louvain_lookup_source", "louvain_read_source", "ledger_state"],
  );
  for (const t of tools) assert.equal("metered" in t, false, `${t.name} must not leak metered`);
  const ledger = tools[3];
  assert.ok(ledger);
  assert.equal(ledger.annotations.readOnlyHint, true);
  assert.equal(ledger.inputSchema.type, "object");
  assert.ok("subject" in ledger.inputSchema.properties);
  assert.deepEqual(ledger.inputSchema.required, ["subject"]);

  // Wrong arguments refused in toolArgs words, without calling run.
  const wrongArg = await mcpCall(engine, TOKEN_DEFAULT, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "ledger_state", arguments: { subject: 42 } },
  });
  const wrongResult = (
    wrongArg.body as { result: { isError?: boolean; content: { text: string }[] } }
  ).result;
  assert.equal(wrongResult.isError, true);
  assert.match(wrongResult.content[0]?.text ?? "", /ledger_state.*"subject" must be text/);
  assert.equal(seenCalls.length, 0);

  // Stray argument refused by name.
  const strayArg = await mcpCall(engine, TOKEN_DEFAULT, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "ledger_state", arguments: { subject: "ok", bogus: true } },
  });
  const strayResult = (
    strayArg.body as { result: { isError?: boolean; content: { text: string }[] } }
  ).result;
  assert.equal(strayResult.isError, true);
  assert.match(strayResult.content[0]?.text ?? "", /ledger_state has no "bogus" argument/);

  // ToolInputError reaches the model; unexpected throw is hidden.
  const inputErr = await mcpCall(engine, TOKEN_DEFAULT, {
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: { name: "ledger_state", arguments: { subject: "bad" } },
  });
  const inputResult = (
    inputErr.body as { result: { isError?: boolean; content: { text: string }[] } }
  ).result;
  assert.equal(inputResult.isError, true);
  assert.equal(inputResult.content[0]?.text, "Subject is unknown.");

  const crashErr = await mcpCall(engine, TOKEN_DEFAULT, {
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: { name: "ledger_state", arguments: { subject: "crash" } },
  });
  const crashResult = (
    crashErr.body as { result: { isError?: boolean; content: { text: string }[] } }
  ).result;
  assert.equal(crashResult.isError, true);
  assert.doesNotMatch(crashResult.content[0]?.text ?? "", /secret internal detail/);

  // Valid call receives authenticated viewer.
  const ok = await mcpCall(engine, TOKEN_DEFAULT, {
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: { name: "ledger_state", arguments: { subject: "project-x" } },
  });
  const okResult = (ok.body as { result: { structuredContent: Record<string, unknown> } }).result;
  assert.deepEqual(okResult.structuredContent, {
    subject: "project-x",
    orgId: ORG_DEFAULT,
    principal: DEFAULT_READER,
  });
});

test("clashing or invalid tool plugin names refuse the start, naming both", async () => {
  const mk = (pluginName: string, toolName: string) =>
    definePlugin({
      kind: "tool",
      name: pluginName,
      create: () => ({
        name: toolName,
        title: toolName,
        description: "desc",
        args: z.strictObject({}),
        run: async () => ({}),
      }),
    })();

  // Clash with a built-in tool.
  const builtinClash = await fakeEngine([mk("my_search", "louvain_search_sources")]);
  assert.throws(
    () => openReading(builtinClash),
    (err: unknown) =>
      err instanceof ToolClash &&
      /my_search/.test(err.message) &&
      /louvain_search_sources/.test(err.message),
  );

  // Clash between two tool plugins.
  const pluginClash = await fakeEngine([mk("alpha", "shared_tool"), mk("beta", "shared_tool")]);
  assert.throws(
    () => openReading(pluginClash),
    (err: unknown) =>
      err instanceof ToolClash &&
      /alpha/.test(err.message) &&
      /beta/.test(err.message) &&
      /shared_tool/.test(err.message),
  );

  // Invalid tool name.
  const badName = await fakeEngine([mk("bad", "Bad-Name!")]);
  assert.throws(
    () => openReading(badName),
    (err: unknown) => err instanceof ToolClash && /Bad-Name!/.test(err.message),
  );
});

test("write-by-declaration: write tools are listed and runnable only for a writer in the same org, receiving Writing", async () => {
  const captured: { tool: string; ctx: ToolCallContext }[] = [];
  const readTool = definePlugin({
    kind: "tool",
    name: "note_read",
    create: () => ({
      name: "note_read",
      title: "Read note",
      description: "Reads a note.",
      args: z.strictObject({ key: z.string() }),
      run: async (args, ctx) => {
        captured.push({ tool: "note_read", ctx });
        return { key: (args as { key: string }).key, hadWriting: "writing" in ctx };
      },
    }),
  });
  const writeTool = definePlugin({
    kind: "tool",
    name: "note_write",
    create: () => ({
      name: "note_write",
      title: "Write note",
      description: "Writes a note.",
      scope: "write" as const,
      args: z.strictObject({ key: z.string(), body: z.string() }),
      run: async (args, ctx) => {
        captured.push({ tool: "note_write", ctx });
        return {
          key: (args as { key: string }).key,
          viewer: ctx.viewer,
          writing: ctx.writing,
        };
      },
    }),
  });

  const engine = await fakeEngine([readTool(), writeTool()]);
  const readerOf = (token: string) => {
    if (token === TOKEN_READER_A) return { principal: "viewer-a", orgId: ORG_A };
    if (token === TOKEN_WRITER_A) return { principal: "editor-a", orgId: ORG_A };
    if (token === TOKEN_MISMATCH) return { principal: "cross-org", orgId: ORG_A };
    if (token === TOKEN_READER_B) return { principal: "viewer-b", orgId: ORG_B };
    return null;
  };
  const writerOf = (token: string) => {
    if (token === TOKEN_WRITER_A)
      return { principal: "editor-a", orgId: ORG_A, collections: ["notes"] as const };
    // Resolves as writer in ORG_B while readerOf resolved ORG_A: must NOT grant write tools.
    if (token === TOKEN_MISMATCH)
      return { principal: "cross-org", orgId: ORG_B, collections: "any" as const };
    return null;
  };

  type Listed = { name: string; annotations: { readOnlyHint: boolean } };
  const listFor = async (token: string) => {
    const res = await mcpCall(
      engine,
      token,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { readerOf, writerOf },
    );
    return (res.body as { result: { tools: Listed[] } }).result.tools;
  };

  // 1. Reader-only caller never sees write tool, and calling it by name gets unknown tool (-32602).
  const readerList = await listFor(TOKEN_READER_A);
  assert.equal(
    readerList.some((t) => t.name === "note_read"),
    true,
  );
  assert.equal(
    readerList.some((t) => t.name === "note_write"),
    false,
  );
  const readerWriteCall = await mcpCall(
    engine,
    TOKEN_READER_A,
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "note_write", arguments: { key: "k", body: "b" } },
    },
    { readerOf, writerOf },
  );
  assert.equal((readerWriteCall.body as { error: { code: number } }).error.code, -32602);
  assert.equal(captured.length, 0);

  // 2. Reader in org A + writer in org B (org mismatch) never sees write tool and cannot call it.
  const mismatchList = await listFor(TOKEN_MISMATCH);
  assert.equal(
    mismatchList.some((t) => t.name === "note_write"),
    false,
  );
  const mismatchCall = await mcpCall(
    engine,
    TOKEN_MISMATCH,
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "note_write", arguments: { key: "k", body: "b" } },
    },
    { readerOf, writerOf },
  );
  assert.equal((mismatchCall.body as { error: { code: number } }).error.code, -32602);
  assert.equal(captured.length, 0);

  // 3. Same-org reader + writer sees write tool with readOnlyHint: false and receives Writing.
  const writerList = await listFor(TOKEN_WRITER_A);
  const listedWrite = writerList.find((t) => t.name === "note_write");
  const listedRead = writerList.find((t) => t.name === "note_read");
  assert.ok(listedWrite);
  assert.equal(listedWrite.annotations.readOnlyHint, false);
  assert.equal(listedRead?.annotations.readOnlyHint, true);

  const writeRes = await mcpCall(
    engine,
    TOKEN_WRITER_A,
    {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "note_write", arguments: { key: "k1", body: "hello" } },
    },
    { readerOf, writerOf },
  );
  assert.deepEqual(
    (writeRes.body as { result: { structuredContent: unknown } }).result.structuredContent,
    {
      key: "k1",
      viewer: { orgId: ORG_A, principal: "editor-a" },
      writing: { writer: "editor-a", orgId: ORG_A, collections: ["notes"] },
    },
  );

  // 4. Even for a writer caller, a read tool NEVER receives `writing`.
  const readAsWriter = await mcpCall(
    engine,
    TOKEN_WRITER_A,
    {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "note_read", arguments: { key: "k1" } },
    },
    { readerOf, writerOf },
  );
  assert.deepEqual(
    (readAsWriter.body as { result: { structuredContent: unknown } }).result.structuredContent,
    { key: "k1", hadWriting: false },
  );

  // 5. Two readers in two orgs each receive their own `orgId` and `principal`.
  await mcpCall(
    engine,
    TOKEN_READER_A,
    {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "note_read", arguments: { key: "a" } },
    },
    { readerOf, writerOf },
  );
  await mcpCall(
    engine,
    TOKEN_READER_B,
    {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "note_read", arguments: { key: "b" } },
    },
    { readerOf, writerOf },
  );
  const lastTwo = captured.slice(-2).map((c) => c.ctx.viewer);
  assert.deepEqual(lastTwo, [
    { orgId: ORG_A, principal: "viewer-a" },
    { orgId: ORG_B, principal: "viewer-b" },
  ]);

  // 6. Direct Reading.tool call without writer refuses write tool as unknown tool.
  const directReadOnly = openReading(engine)("viewer-a", ORG_A);
  await assert.rejects(
    () => directReadOnly.tool("note_write", { key: "k", body: "b" }),
    /unknown tool: note_write/,
  );
});

test("tool plugin receives the request AbortSignal", async () => {
  let receivedSignal: AbortSignal | undefined;
  const controller = new AbortController();
  const abortable = definePlugin({
    kind: "tool",
    name: "abortable",
    create: () => ({
      name: "abortable_tool",
      title: "Abortable",
      description: "Checks signal.",
      args: z.strictObject({}),
      run: async (_args, { signal }) => {
        receivedSignal = signal;
        controller.abort();
        return { aborted: signal.aborted };
      },
    }),
  });
  const engine = await fakeEngine([abortable()]);
  const res = await mcpCall(
    engine,
    TOKEN_DEFAULT,
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "abortable_tool", arguments: {} },
    },
    { signal: controller.signal },
  );
  assert.ok(receivedSignal instanceof AbortSignal);
  assert.equal(receivedSignal.aborted, true);
  assert.deepEqual(
    (res.body as { result: { structuredContent: unknown } }).result.structuredContent,
    { aborted: true },
  );
});

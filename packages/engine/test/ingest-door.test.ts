import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createPluginRegistry,
  DEFAULT_READER,
  defineEngine,
  type Meter,
  type MeteredAct,
  type MeteredCost,
  type Viewer,
} from "@louvain/engine-core";
import type { ingestFrom } from "../src/ingest/ingest.js";
import { emptySummary, type IngestSummary } from "../src/ingest/summary.js";
import type { Writes } from "../src/ingest/writes.js";
import { guarded } from "../src/observability/guarded.js";
import { http } from "../src/plugins/source-http/index.js";
import type { HostWriter } from "../src/server/admitted.js";
import { browserSessions } from "../src/server/browser-session.js";
import {
  doorRoutes,
  type IngestDoor,
  IngestDoorRefused,
  ingestDoor,
} from "../src/server/ingest-route.js";
import { readerTable } from "../src/server/readers.js";
import { admit, respond } from "../src/server/respond.js";
import { routeTable } from "../src/server/routes.js";
import { writersOf } from "../src/server/writers.js";

/**
 * The keyed HTTP ingest door (`POST /ingest`) with no database: startup validation, admission matrix, collection
 * scope enforcement (403 before any write), per-org serialisation + server concurrency cap (429), metering via
 * `Host.meter` (402, withdrawals exempt, `spent.items = added + updated`), `containers` in the reply, and `ingested`
 * filing hook (500 `filing_failed` on throw).
 */

const READ_TOKEN = "r".repeat(40);
const DOOR_TOKEN = "d".repeat(40);
const WRITER_A_TOKEN = "a".repeat(40);
const WRITER_B_TOKEN = "b".repeat(40);
const WRITER_C_TOKEN = "c".repeat(40);
const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const ORG_C = "33333333-3333-4333-8333-333333333333";
const ORG_DEFAULT = "00000000-0000-4000-8000-000000000000";

const readers = readerTable([{ principal: DEFAULT_READER, token: READ_TOKEN }]);

function fakeWrites(errors: { component: string; err: unknown }[] = []): Writes {
  const telemetry = guarded(() => ({
    count: () => {},
    timing: () => {},
    error: (component: string, err: unknown) => {
      errors.push({ component, err });
    },
  }));
  return { sql: {} as Writes["sql"], hooks: { telemetry } };
}

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function makeServer(door: IngestDoor, writerOf?: (token: string) => HostWriter | null) {
  const routes = routeTable([{ name: "server", plugin: { routes: doorRoutes(door) } }]);
  const sessions = browserSessions(READ_TOKEN, { port: 0 });
  const writers = writersOf(door.token, writerOf);
  const answering = {
    readers,
    writers,
    sessions,
    routes,
    reading: () => {
      throw new Error("read route unused");
    },
  };
  return async (token: string | undefined, body: unknown) => {
    const headers = new Headers({
      "content-type": "application/json",
      ...(token !== undefined ? { authorization: `Bearer ${token}` } : {}),
    });
    const request = new Request("http://127.0.0.1/ingest", {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const admission = admit(answering, "POST", "/ingest", headers);
    const response = await respond(request, answering, admission);
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
}

test("start is refused when http() has neither a token nor writerOf, and operator token beats writerOf", async () => {
  const noToken = await createPluginRegistry(defineEngine({ sources: [http()] }));
  assert.throws(
    () => ingestDoor({ plugins: noToken, writes: fakeWrites() }, readers),
    (err: unknown) =>
      err instanceof IngestDoorRefused && /no token and no writerOf/.test(err.message),
  );
  const hostOnly = ingestDoor({ plugins: noToken, writes: fakeWrites() }, readers, {
    writerOf: () => null,
  });
  assert.ok(hostOnly);
  assert.equal(hostOnly.token, undefined);

  // Operator token configured beside writerOf: configured token takes precedence.
  const writers = writersOf(DOOR_TOKEN, (t) =>
    t === DOOR_TOKEN
      ? { principal: "hijack", orgId: ORG_A, collections: ["tiny"] }
      : t === WRITER_A_TOKEN
        ? { principal: "alice", orgId: ORG_A, collections: ["handbook"] }
        : null,
  );
  assert.deepEqual(writers?.of(DOOR_TOKEN), { writer: "token", collections: "any" });
  assert.deepEqual(writers?.of(WRITER_A_TOKEN), {
    writer: "alice",
    orgId: ORG_A,
    collections: ["handbook"],
  });
});

test("admission table and 403 collection_refused before any write", async () => {
  const ingestCalls: { orgId?: string | undefined; collection: string }[] = [];
  const runIngest: typeof ingestFrom = async (_writes, source, options) => {
    ingestCalls.push({ orgId: options.orgId, collection: source.collection });
    const summary = emptySummary(source.collection);
    summary.changed.added = 1;
    summary.containers = [`ingest:${source.collection}`];
    return summary;
  };
  const plugins = await createPluginRegistry(
    defineEngine({ sources: [http({ token: DOOR_TOKEN })] }),
  );
  const writerOf = (token: string): HostWriter | null =>
    token === WRITER_A_TOKEN
      ? { principal: "sync-a", orgId: ORG_A, collections: ["handbook"] }
      : null;
  const baseDoor = ingestDoor({ plugins, writes: fakeWrites() }, readers, { writerOf });
  assert.ok(baseDoor);
  const post = makeServer({ ...baseDoor, runIngest }, writerOf);
  const payload = (collection: string) => ({
    collection,
    items: [{ key: "k1", text: "hello" }],
  });

  // Unauthenticated and reader-only token are 401.
  assert.equal((await post(undefined, payload("handbook"))).status, 401);
  assert.equal((await post("unknown", payload("handbook"))).status, 401);
  assert.equal((await post(READ_TOKEN, payload("handbook"))).status, 401);

  // Host writer writing to a foreign collection gets 403 collection_refused before any write.
  const forbidden = await post(WRITER_A_TOKEN, payload("finance"));
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.error, "collection_refused");
  assert.equal(ingestCalls.length, 0, "foreign collection must never call ingestFrom");

  // Host writer writing to its allowed collection succeeds with its orgId and returns containers.
  const allowed = await post(WRITER_A_TOKEN, payload("handbook"));
  assert.equal(allowed.status, 200);
  assert.deepEqual(allowed.body.containers, ["ingest:handbook"]);
  assert.deepEqual(ingestCalls[0], { orgId: ORG_A, collection: "handbook" });

  // Door token writes to any collection in the default org (orgId undefined).
  const operator = await post(DOOR_TOKEN, payload("finance"));
  assert.equal(operator.status, 200);
  assert.deepEqual(ingestCalls[1], { orgId: undefined, collection: "finance" });
});

test("ingests serialise per org (429) while another org ingests freely, up to maxConcurrency", async () => {
  const gateA = deferred();
  const gateB = deferred();
  const enteredA = deferred();
  const enteredB = deferred();
  const runIngest: typeof ingestFrom = async (_writes, source, options) => {
    if (options.orgId === ORG_A) {
      enteredA.resolve();
      await gateA.promise;
    } else if (options.orgId === ORG_B) {
      enteredB.resolve();
      await gateB.promise;
    }
    return emptySummary(source.collection);
  };
  const plugins = await createPluginRegistry(defineEngine({ sources: [http()] }));
  const writerOf = (token: string): HostWriter | null => {
    if (token === WRITER_A_TOKEN) return { principal: "a", orgId: ORG_A, collections: "any" };
    if (token === WRITER_B_TOKEN) return { principal: "b", orgId: ORG_B, collections: "any" };
    if (token === WRITER_C_TOKEN) return { principal: "c", orgId: ORG_C, collections: "any" };
    return null;
  };
  const baseDoor = ingestDoor({ plugins, writes: fakeWrites() }, readers, {
    writerOf,
    maxConcurrency: 2,
  });
  assert.ok(baseDoor);
  const post = makeServer({ ...baseDoor, runIngest }, writerOf);
  const body = { collection: "docs", items: [{ key: "k", text: "v" }] };

  const inFlightA = post(WRITER_A_TOKEN, body);
  await enteredA.promise;

  // Same org A is refused 429 naming its own org's ingest.
  const dupA = await post(WRITER_A_TOKEN, body);
  assert.equal(dupA.status, 429);
  assert.equal(dupA.body.error, "busy");
  assert.match(String(dupA.body.message), /this organisation/);

  // Another org B starts freely while A is still running.
  const inFlightB = post(WRITER_B_TOKEN, body);
  await enteredB.promise;

  // A third org C hits the server-wide cap (maxConcurrency = 2) -> 429.
  const cappedC = await post(WRITER_C_TOKEN, body);
  assert.equal(cappedC.status, 429);
  assert.equal(cappedC.body.error, "busy");

  // Releasing B frees a slot for C while A is still running.
  gateB.resolve();
  assert.equal((await inFlightB).status, 200);
  assert.equal((await post(WRITER_C_TOKEN, body)).status, 200);

  gateA.resolve();
  assert.equal((await inFlightA).status, 200);
});

test("Host.meter gates content ingests (402), never asks for removals-only, and counts added + updated only", async () => {
  const admitted: { act: MeteredAct; viewer: Viewer }[] = [];
  const spent: { act: MeteredAct; cost: MeteredCost; viewer: Viewer }[] = [];
  let denyWith: string | null = null;
  let throwOnSpent = false;
  const meter: Meter = {
    admit: async (act, viewer) => {
      admitted.push({ act, viewer });
      return denyWith;
    },
    spent: (act, cost, viewer) => {
      spent.push({ act, cost, viewer });
      if (throwOnSpent) throw new Error("meter write failed");
    },
  };
  let ingestRan = 0;
  const runIngest: typeof ingestFrom = async (_writes, source) => {
    ingestRan++;
    const summary = emptySummary(source.collection);
    summary.changed.added = 1;
    summary.changed.updated = 1;
    summary.changed.removed = 1;
    summary.changed.unchanged = 3;
    return summary;
  };

  const errors: { component: string; err: unknown }[] = [];
  const plugins = await createPluginRegistry(defineEngine({ sources: [http()] }));
  const writerOf = (token: string): HostWriter | null =>
    token === WRITER_A_TOKEN ? { principal: "loader", orgId: ORG_A, collections: "any" } : null;
  const baseDoor = ingestDoor({ plugins, writes: fakeWrites(errors), host: { meter } }, readers, {
    writerOf,
  });
  assert.ok(baseDoor);
  const post = makeServer(
    { ...baseDoor, runIngest, defaultOrg: async () => ORG_DEFAULT },
    writerOf,
  );

  // 1. Removals-only request NEVER asks meter even when meter would deny.
  denyWith = "Plan document cap reached.";
  const removalOnly = await post(WRITER_A_TOKEN, {
    collection: "docs",
    items: [{ key: "old", removed: true }],
  });
  assert.equal(removalOnly.status, 200);
  assert.equal(admitted.length, 0, "withdrawals must never be metered or refused");
  assert.equal(spent.length, 0);
  assert.equal(ingestRan, 1);

  // 2. Content-carrying request refused by meter gets 402 with host's sentence and runs nothing.
  const refused = await post(WRITER_A_TOKEN, {
    collection: "docs",
    items: [
      { key: "k1", text: "hello" },
      { key: "k2", removed: true },
    ],
  });
  assert.equal(refused.status, 402);
  assert.equal(refused.body.message, "Plan document cap reached.");
  assert.equal(ingestRan, 1, "refused ingest must not write");
  assert.deepEqual(admitted[0], {
    act: { kind: "ingest", collection: "docs", items: 1 },
    viewer: { orgId: ORG_A, principal: "loader" },
  });

  // 3. Admitted mixed batch: `admit.items` counts content items only; `spent.items` equals added + updated.
  denyWith = null;
  throwOnSpent = true;
  const ok = await post(WRITER_A_TOKEN, {
    collection: "docs",
    items: [
      { key: "k1", text: "one" },
      { key: "k2", text: "two" },
      { key: "k3", removed: true },
      { key: "bad", txet: "typo" },
    ],
  });
  assert.equal(ok.status, 200, "a throw from spent never fails the caller");
  assert.deepEqual(admitted[1]?.act, { kind: "ingest", collection: "docs", items: 2 });
  assert.deepEqual(spent[0]?.cost, { items: 2 });
  assert.equal(errors[0]?.component, "engine.meter.spent");
});

test("ingested hook is awaited before answering, and a throw returns 500 filing_failed", async () => {
  const filed: { summary: IngestSummary; writer: HostWriter }[] = [];
  const runIngest: typeof ingestFrom = async (_writes, source) => {
    const summary = emptySummary(source.collection);
    summary.changed.added = 1;
    summary.containers = ["ingest:handbook"];
    return summary;
  };
  const plugins = await createPluginRegistry(defineEngine({ sources: [http()] }));
  const writerOf = (token: string): HostWriter | null =>
    token === WRITER_A_TOKEN
      ? { principal: "filer", orgId: ORG_A, collections: ["handbook"] }
      : null;

  let failFiling = false;
  const baseDoor = ingestDoor({ plugins, writes: fakeWrites() }, readers, {
    writerOf,
    ingested: async (summary, writer) => {
      if (failFiling) throw new Error("rebac down");
      filed.push({ summary, writer });
    },
  });
  assert.ok(baseDoor);
  const post = makeServer({ ...baseDoor, runIngest }, writerOf);
  const body = { collection: "handbook", items: [{ key: "h1", text: "policy" }] };

  const ok = await post(WRITER_A_TOKEN, body);
  assert.equal(ok.status, 200);
  assert.equal(filed.length, 1);
  assert.deepEqual(filed[0]?.summary.containers, ["ingest:handbook"]);
  assert.deepEqual(filed[0]?.writer, {
    principal: "filer",
    orgId: ORG_A,
    collections: ["handbook"],
  });

  failFiling = true;
  const failed = await post(WRITER_A_TOKEN, body);
  assert.equal(failed.status, 500);
  assert.equal(failed.body.error, "filing_failed");
});

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  createEngine,
  embedderFor,
  keywordRetriever,
  openReading,
  openStore,
  readableOf,
  settingsOf,
  storeSettings,
} from "@louvain/engine";
import { createPluginRegistry, defineEngine, type Host } from "@louvain/engine-core";
import postgres, { type Sql } from "postgres";
import { PermissionsUnavailable, pgRebac, ReaderNotProjected } from "../../src/index.js";
import { createDatabase, skipWithoutDatabase, type TestDatabase } from "./database.js";

/**
 * The resolver on pg_rebac's own SQL, its states made by pg_rebac's own writers (`rebac.project`,
 * `rebac.mark_unavailable`, `rebac.heartbeat`): a set with the engine's slashed containers, a reader of nothing, a
 * reader never asked, unavailable, a stale daemon, another `tenant`'s rows, and the same answers through the engine's
 * fence, where unavailable is a failed read and never an empty one.
 */
const HANDBOOK = "ingest/handbook/policies";
const PAYROLL = "ingest/payroll/2026";

describe("pgRebac on pg_rebac's SQL", { skip: skipWithoutDatabase }, () => {
  let db: TestDatabase;
  let sql: Sql;
  let org: string;
  const tenantOf = (orgId: string) => orgId;

  /** What a reader reads, as the engine's fence reads it: the relation's rows on the shared pool, or the list. */
  const setOf = async (resolver: ReturnType<typeof pgRebac>, principal: string, orgId = org) =>
    [...(await readableOf(sql, resolver, { principal, orgId })).containers].sort();

  /** Writes a reader's projection as rebacd does: under the reader's lock, at no token. */
  const project = (t: string, principal: string, containers: string[]) =>
    sql.begin(async (tx) => {
      await tx`select rebac.lock_principal(${t}, ${principal})`;
      await tx`select rebac.project(${t}, ${principal}, ${containers}::text[], null)`;
    });

  before(async () => {
    db = await createDatabase();
    sql = postgres(db.url, { max: 2, onnotice: () => {} });
    const [row] = await sql<
      { id: string }[]
    >`select id::text as id from org where slug = 'default'`;
    org = row?.id ?? assert.fail("the engine's schema made no default org");
    await sql`select rebac.heartbeat()`;
    await project(org, "alice", [HANDBOOK, PAYROLL]);
    await project(org, "bob", []);
    await project("another-tenant", "carol", ["ingest/board/minutes"]);
    await sql`select rebac.mark_unavailable(${org}, 'carol', 'lookup_failed')`;
  });
  after(async () => {
    await sql?.end({ timeout: 5 });
    await db?.drop();
  });

  test("a reader's set is pg_rebac's, the engine's slashed containers whole", async () => {
    assert.deepEqual(await setOf(pgRebac(sql, { tenantOf }), "alice"), [PAYROLL, HANDBOOK].sort());
  });

  test("a reader asked and granted nothing reads nothing", async () => {
    assert.deepEqual(await setOf(pgRebac(sql, { tenantOf }), "bob"), []);
  });

  test("a reader pg_rebac cannot answer for is unavailable, whatever another pg_rebac namespace holds for that name", async () => {
    await assert.rejects(
      pgRebac(sql, { tenantOf }).readableSet("carol", org),
      PermissionsUnavailable,
    );
  });

  test("a reader never asked fails closed with no rebacd, and is read once rebacd has projected them", async () => {
    await assert.rejects(pgRebac(sql, { tenantOf }).readableSet("dave", org), ReaderNotProjected);
    const daemon = await standIn(async (body) => project(body.tenant, body.principal, [HANDBOOK]));
    try {
      const lookup = `http://127.0.0.1:${(daemon.address() as AddressInfo).port}`;
      assert.deepEqual(await setOf(pgRebac(sql, { tenantOf, lookup }), "dave"), [HANDBOOK]);
    } finally {
      daemon.close();
    }
  });

  test("a daemon that stopped beating makes every read unavailable, until it beats again", async () => {
    await sql`update rebac.watch_state set heartbeat_at = now() - interval '1 hour'`;
    try {
      await assert.rejects(
        pgRebac(sql, { tenantOf }).readableSet("alice", org),
        PermissionsUnavailable,
      );
    } finally {
      await sql`select rebac.heartbeat()`;
    }
  });

  test("a set older than the freshness bound is renewed through rebacd, and is unavailable without it", async () => {
    await project(org, "frank", [HANDBOOK]);
    await sql`update rebac.principal_state set looked_up_at = now() - interval '2 hours' where principal = 'frank'`;
    await assert.rejects(
      pgRebac(sql, { tenantOf }).readableSet("frank", org),
      PermissionsUnavailable,
    );
    const daemon = await standIn(async (body) => project(body.tenant, body.principal, [HANDBOOK]));
    try {
      const lookup = `http://127.0.0.1:${(daemon.address() as AddressInfo).port}`;
      assert.deepEqual(await setOf(pgRebac(sql, { tenantOf, lookup }), "frank"), [HANDBOOK]);
    } finally {
      daemon.close();
    }
  });

  test("a set looked up before Watch lost its position (0.2.0's gap) is renewed through rebacd, and is unavailable without it", async () => {
    await project(org, "gina", [PAYROLL]);
    // What a live daemon records when it cannot resume Watch (on its first 0.2 start, for one).
    await sql`select rebac.watch_restarted('restarted-at-head')`;
    try {
      await assert.rejects(
        pgRebac(sql, { tenantOf }).readableSet("gina", org),
        PermissionsUnavailable,
      );
      const daemon = await standIn(async (body) => project(body.tenant, body.principal, [PAYROLL]));
      try {
        const lookup = `http://127.0.0.1:${(daemon.address() as AddressInfo).port}`;
        assert.deepEqual(await setOf(pgRebac(sql, { tenantOf, lookup }), "gina"), [PAYROLL]);
      } finally {
        daemon.close();
      }
    } finally {
      // The gap covers every reader projected before it; the tests after this one read those.
      await sql`update rebac.watch_state set gap_at = null where scope = 'watch_applied'`;
    }
  });

  test("a grant to a group is read through its grant node (pg_rebac 0.3.0), once, beside the reader's own rows", async () => {
    const node = "#group:all-staff#member";
    // The node is projected like a reader; a member records it from their own lookup and keeps only their own rows,
    // here one the node also holds (as a set projected per reader before the upgrade would).
    await project(org, node, [HANDBOOK]);
    await sql.begin(async (tx) => {
      await tx`select rebac.lock_principal(${org}, 'hana')`;
      await tx`select rebac.project(${org}, 'hana', ${[HANDBOOK, PAYROLL]}::text[], null, 'live', now(), ${[node]}::text[])`;
    });
    assert.deepEqual(await setOf(pgRebac(sql, { tenantOf }), "hana"), [PAYROLL, HANDBOOK].sort());
    // A member with no rows of their own reads the node's, and is not told "nothing" by the breadth check.
    await sql.begin(async (tx) => {
      await tx`select rebac.lock_principal(${org}, 'ivan')`;
      await tx`select rebac.project(${org}, 'ivan', ${[]}::text[], null, 'live', now(), ${[node]}::text[])`;
    });
    assert.deepEqual(await setOf(pgRebac(sql, { tenantOf }), "ivan"), [HANDBOOK]);
    // Nobody reads as a node.
    await assert.rejects(
      pgRebac(sql, { tenantOf }).readableSet(node, org),
      (err: Error & { code?: string }) => err.code === "RB400",
    );
  });

  test("one pool serves every tenant: each relation is read under its own, whatever a session holds", async () => {
    await project("tenant-b", "alice", ["ingest/board/minutes"]);
    const another = postgres(db.url, {
      max: 1,
      onnotice: () => {},
      connection: { "rebac.tenant": "another-tenant" },
    });
    try {
      const two = pgRebac(sql, { tenantOf: (orgId) => (orgId === "b" ? "tenant-b" : orgId) });
      assert.deepEqual(await two.readableSet("alice", org), {
        fn: "rebac.readable_set",
        args: ["alice"],
        settings: { "rebac.tenant": org },
      });
      assert.deepEqual(await setOf(two, "alice"), [PAYROLL, HANDBOOK].sort());
      assert.deepEqual(await setOf(two, "alice", "b"), ["ingest/board/minutes"]);
      // A session holding another `rebac.tenant` changes nothing: the statement sets the reader's own.
      const held = await readableOf(another, two, { principal: "alice", orgId: org });
      assert.deepEqual([...held.containers].sort(), [PAYROLL, HANDBOOK].sort());
      // The same relation replayed for a reader `another-tenant` holds rows for reads that answer alone.
      const stated = {
        fn: "rebac.readable_set",
        args: ["carol"],
        settings: { "rebac.tenant": "another-tenant" },
      };
      const replayed = { ...two, readableSet: async () => stated };
      const elsewhere = await readableOf(sql, replayed, { principal: "carol", orgId: org });
      assert.deepEqual(
        elsewhere.containers,
        ["ingest/board/minutes"],
        "read in another-tenant, as stated",
      );
      await assert.rejects(
        readableOf(
          sql,
          { ...two, readableSet: async () => ({ ...stated, settings: { "rebac.tenant": org } }) },
          {
            principal: "carol",
            orgId: org,
          },
        ),
        (err: Error & { code?: string }) => err.code === "RB503",
        "carol is unavailable in the org's tenant, and nothing of another-tenant's answers for her",
      );
    } finally {
      await another.end({ timeout: 5 });
    }
  });

  test("through the engine's fence: a set reads, nothing reads nothing, and unavailable fails the read", async () => {
    const store = openStore(db.url, storeSettings);
    const host: Host = { readableSet: pgRebac(store.sql, { tenantOf }) };
    const engine = createEngine({
      store,
      embedder: embedderFor(host),
      plugins: await createPluginRegistry({ ...defineEngine({}), retriever: [keywordRetriever()] }),
      host,
      settings: settingsOf(undefined),
    });
    try {
      const reading = openReading(engine);
      await reading("alice").counts();
      await reading("bob").counts();
      await assert.rejects(reading("carol").counts(), PermissionsUnavailable);
      await assert.rejects(reading("erin").counts(), ReaderNotProjected);
    } finally {
      await engine.close();
    }
  });
});

/** A stand-in rebacd: `POST /lookup` runs `onLookup` with its body, then answers 200. */
async function standIn(
  onLookup: (body: { tenant: string; principal: string }) => Promise<void>,
): Promise<Server> {
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    await onLookup(JSON.parse(raw));
    res.writeHead(200, { "content-type": "application/json" }).end('{"containers":1}');
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return server;
}

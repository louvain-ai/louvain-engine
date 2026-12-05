import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { Sql } from "postgres";
import { PermissionsUnavailable, pgRebac, ReaderNotProjected } from "../src/index.js";

/**
 * The resolver's three answers against a stand-in pool: a set, a reader never asked (looked up once, then read
 * again), and unavailable, which throws. No answer but a set the database gave is ever `[]`. A pool whose sessions
 * hold the reader's `rebac.tenant` (`session`) is answered with the relation, from one statement outside a transaction.
 */
type Answer = { breadth: number; set: string[] } | { code: string; hint?: string };
const ORG = "6f1c2a8e-0d4b-4c39-9a52-3e7d1f0b8c61";

/** A pool whose reads answer from `answers`, one per read, recording each statement and its values. */
function pool(answers: Answer[], session?: string) {
  const said: { text: string; values: unknown[] }[] = [];
  const probed: { text: string; values: unknown[] }[] = [];
  const next = () => {
    const answer = answers.shift();
    if (!answer) throw new Error("no more answers");
    return answer;
  };
  const begin = async (run: (tx: unknown) => Promise<unknown>) => {
    const answer = next();
    const tx = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join("$");
      said.push({ text, values });
      if ("code" in answer) throw Object.assign(new Error("raised"), answer);
      if (text.includes("rebac.breadth")) return [{ n: answer.breadth }];
      if (text.includes("rebac.readable_set")) return answer.set.map((c) => ({ c }));
      return [];
    };
    return run(tx);
  };
  // The probe: `rebac.breadth` only when the session's `rebac.tenant` is the reader's, as its `case` says.
  const bare = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    probed.push({ text: strings.join("$"), values });
    if (session === undefined || values[0] !== session) return [{ n: null }];
    const answer = next();
    if ("code" in answer) throw Object.assign(new Error("raised"), answer);
    return [{ n: answer.breadth }];
  };
  return { sql: Object.assign(bare, { begin }) as unknown as Sql, said, probed };
}

const tenantOf = (orgId: string) => `t-${orgId}`;

let lookups: { tenant: string; principal: string }[] = [];
let authorizations: (string | undefined)[] = [];
let status = 200;
let url = "";
const daemon = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  lookups.push(JSON.parse(raw));
  authorizations.push(req.headers.authorization);
  res.writeHead(status, { "content-type": "application/json" }).end("{}");
});
before(async () => {
  await new Promise<void>((done) => daemon.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(daemon.address() as AddressInfo).port}`;
});
after(() => new Promise<void>((done) => daemon.close(() => done())));

test("a reader's set comes back sorted, read where its org maps to, set for the transaction alone", async () => {
  const { sql, said } = pool([{ breadth: 2, set: ["ingest/handbook/a", "ingest/deals/b"] }]);
  const set = await pgRebac(sql, { tenantOf }).readableSet("alice", ORG);
  assert.deepEqual(set, ["ingest/handbook/a", "ingest/deals/b"]);
  assert.deepEqual(said[0]?.values, [`t-${ORG}`]);
  assert.match(said[0]?.text ?? "", /set_config\('rebac.tenant', \$, true\)/);
  assert.deepEqual(said[1]?.values, ["alice"]);
});

test("a reader who may read nothing reads nothing, told by the check and never by an empty scan", async () => {
  const { sql, said } = pool([{ breadth: 0, set: ["never read"] }]);
  assert.deepEqual(await pgRebac(sql, { tenantOf }).readableSet("bob", ORG), []);
  assert.equal(said.filter((s) => s.text.includes("readable_set")).length, 0);
});

test("unavailable (RB503) throws its own error, never an empty set", async () => {
  const { sql } = pool([{ code: "RB503" }]);
  await assert.rejects(
    pgRebac(sql, { tenantOf }).readableSet("carol", ORG),
    PermissionsUnavailable,
  );
});

test("a reader never asked (RB404), with no rebacd named, fails closed as not projected", async () => {
  const { sql } = pool([{ code: "RB404" }]);
  await assert.rejects(pgRebac(sql, { tenantOf }).readableSet("dave", ORG), ReaderNotProjected);
});

test("a reader never asked is looked up at rebacd once, then read again", async () => {
  lookups = [];
  status = 200;
  const { sql } = pool([{ code: "RB404" }, { breadth: 1, set: ["ingest/handbook/a"] }]);
  const set = await pgRebac(sql, { tenantOf, lookup: url }).readableSet("erin", ORG);
  assert.deepEqual(set, ["ingest/handbook/a"]);
  assert.deepEqual(lookups, [{ tenant: `t-${ORG}`, principal: "erin" }]);
});

test("a lookup that still leaves the reader unknown fails closed, and is not asked again", async () => {
  lookups = [];
  status = 200;
  const { sql } = pool([{ code: "RB404" }, { code: "RB404" }]);
  await assert.rejects(
    pgRebac(sql, { tenantOf, lookup: url }).readableSet("finn", ORG),
    ReaderNotProjected,
  );
  assert.equal(lookups.length, 1);
});

test("a lookup rebacd cannot answer, or a rebacd that is down, is unavailable", async () => {
  status = 503;
  const { sql } = pool([{ code: "RB404" }]);
  await assert.rejects(
    pgRebac(sql, { tenantOf, lookup: url }).readableSet("gus", ORG),
    PermissionsUnavailable,
  );
  const down = pool([{ code: "RB404" }]);
  const closed = "http://127.0.0.1:9";
  await assert.rejects(
    pgRebac(down.sql, { tenantOf, lookup: closed, lookupTimeoutMs: 500 }).readableSet("gus", ORG),
    PermissionsUnavailable,
  );
});

test("any other failure is thrown as it came: a missing rebac.tenant (RB400) is a bug, not a reader of nothing", async () => {
  const { sql } = pool([{ code: "RB400" }]);
  await assert.rejects(
    pgRebac(sql, { tenantOf }).readableSet("hal", ORG),
    (err: Error & { code?: string }) => {
      return err.code === "RB400";
    },
  );
});

test("a set past pg_rebac's freshness bound is renewed by one lookup; without rebacd, or still old, it is unavailable", async () => {
  lookups = [];
  status = 200;
  const old = { code: "RB503", hint: "rebac_not_fresh: re-project" };
  const renewed = pool([old, { breadth: 1, set: ["ingest/handbook/a"] }]);
  const set = await pgRebac(renewed.sql, { tenantOf, lookup: url }).readableSet("ivy", ORG);
  assert.deepEqual(set, ["ingest/handbook/a"]);
  assert.equal(lookups.length, 1);
  const alone = pool([old]);
  await assert.rejects(
    pgRebac(alone.sql, { tenantOf }).readableSet("ivy", ORG),
    PermissionsUnavailable,
  );
  const still = pool([old, old]);
  await assert.rejects(
    pgRebac(still.sql, { tenantOf, lookup: url }).readableSet("ivy", ORG),
    PermissionsUnavailable,
  );
});

test("a set looked up before Watch lost its position (pg_rebac 0.2.0's gap) is renewed by one lookup too", async () => {
  lookups = [];
  status = 200;
  const gap = {
    code: "RB503",
    hint: "rebac_watch_gap: the sweep the daemon forced, or POST /lookup, re-projects it",
  };
  const renewed = pool([gap, { breadth: 1, set: ["ingest/handbook/a"] }]);
  const set = await pgRebac(renewed.sql, { tenantOf, lookup: url }).readableSet("jun", ORG);
  assert.deepEqual(set, ["ingest/handbook/a"]);
  assert.equal(lookups.length, 1);
  const still = pool([gap, gap]);
  await assert.rejects(
    pgRebac(still.sql, { tenantOf, lookup: url }).readableSet("jun", ORG),
    PermissionsUnavailable,
  );
  // A daemon not beating is not renewed by asking it: unavailable at once, with no lookup.
  lookups = [];
  const down = pool([
    { code: "RB503", hint: "rebac_stale: check that rebacd is running and can reach SpiceDB" },
  ]);
  await assert.rejects(
    pgRebac(down.sql, { tenantOf, lookup: url }).readableSet("jun", ORG),
    PermissionsUnavailable,
  );
  assert.equal(lookups.length, 0);
});

test("a set looked up before a dropped Watch stream's grace ran out (pg_rebac 0.3.0) is renewed by one lookup", async () => {
  lookups = [];
  status = 200;
  const grace = {
    code: "RB503",
    hint: "rebac_watch: rebacd reconnects Watch; POST /lookup re-projects this principal now",
  };
  const renewed = pool([grace, { breadth: 1, set: ["ingest/handbook/a"] }]);
  const set = await pgRebac(renewed.sql, { tenantOf, lookup: url }).readableSet("kai", ORG);
  assert.deepEqual(set, ["ingest/handbook/a"]);
  assert.equal(lookups.length, 1);
  // A closure being rebuilt, or a grant node unavailable or over its cap, is not the reader's to renew.
  lookups = [];
  for (const hint of [
    "rebac_closure: rebacd re-derives the closure and rebuilds; see rebac.closure_state",
    "rebac_node: the node is re-projected by the daemon, or its cap raised",
  ]) {
    const { sql } = pool([{ code: "RB503", hint }]);
    await assert.rejects(
      pgRebac(sql, { tenantOf, lookup: url }).readableSet("kai", ORG),
      PermissionsUnavailable,
    );
  }
  assert.equal(lookups.length, 0);
});

test("a lookup carries rebacd's bearer token when one is given, and none otherwise", async () => {
  status = 200;
  authorizations = [];
  const asked = pool([{ code: "RB404" }, { breadth: 0, set: [] }]);
  await pgRebac(asked.sql, { tenantOf, lookup: url, lookupToken: "s3cret" }).readableSet(
    "lee",
    ORG,
  );
  const bare = pool([{ code: "RB404" }, { breadth: 0, set: [] }]);
  await pgRebac(bare.sql, { tenantOf, lookup: url }).readableSet("lee", ORG);
  assert.deepEqual(authorizations, ["Bearer s3cret", undefined]);
});

test("a pool whose sessions hold the reader's tenant is answered with the relation, from one statement", async () => {
  const { sql, said, probed } = pool([{ breadth: 2, set: [] }], `t-${ORG}`);
  const resolver = pgRebac(sql, { tenantOf });
  assert.deepEqual(await resolver.readableSet("alice", ORG), {
    fn: "rebac.readable_set",
    args: ["alice"],
    settings: { "rebac.tenant": `t-${ORG}` },
  });
  assert.deepEqual(resolver.relations, ["rebac.readable_set"]);
  assert.equal(probed.length, 1);
  assert.match(probed[0]?.text ?? "", /current_setting\('rebac.tenant', true\) = \$/);
  assert.deepEqual(probed[0]?.values, [`t-${ORG}`, "alice"]);
  assert.equal(said.length, 0, "no transaction is opened");
});

test("on a pool holding the tenant, a reader of nothing is a list of nothing, never a relation", async () => {
  const { sql } = pool([{ breadth: 0, set: [] }], `t-${ORG}`);
  assert.deepEqual(await pgRebac(sql, { tenantOf }).readableSet("bob", ORG), []);
});

test("on a pool holding the tenant, a reader never asked is looked up once, then answered with the relation", async () => {
  lookups = [];
  status = 200;
  const { sql } = pool([{ code: "RB404" }, { breadth: 1, set: [] }], `t-${ORG}`);
  const set = await pgRebac(sql, { tenantOf, lookup: url }).readableSet("erin", ORG);
  assert.equal("fn" in set && set.fn, "rebac.readable_set");
  assert.deepEqual(lookups, [{ tenant: `t-${ORG}`, principal: "erin" }]);
});

test("a pool whose sessions hold another tenant is answered with the list, read under the reader's own", async () => {
  const { sql, said } = pool([{ breadth: 1, set: ["ingest/handbook/a"] }], "t-elsewhere");
  assert.deepEqual(await pgRebac(sql, { tenantOf }).readableSet("alice", ORG), [
    "ingest/handbook/a",
  ]);
  assert.deepEqual(said[0]?.values, [`t-${ORG}`]);
});

test("a reader reads as the principal principalOf names, in its relation, its list and its lookup", async () => {
  lookups = [];
  status = 200;
  const principalOf = (reader: string) => reader.replace(/^key-/, "key:");
  const session = pool([{ code: "RB404" }, { breadth: 1, set: [] }], `t-${ORG}`);
  const relation = await pgRebac(session.sql, { tenantOf, lookup: url, principalOf }).readableSet(
    "key-01K",
    ORG,
  );
  assert.deepEqual("args" in relation && relation.args, ["key:01K"]);
  assert.deepEqual(lookups, [{ tenant: `t-${ORG}`, principal: "key:01K" }]);
  const listed = pool([{ breadth: 1, set: ["ingest/handbook/a"] }]);
  await pgRebac(listed.sql, { tenantOf, principalOf }).readableSet("key-01K", ORG);
  assert.ok(
    listed.said.some((s) => s.values.includes("key:01K")),
    "the list is read as the key",
  );
  assert.deepEqual(
    await pgRebac(pool([{ breadth: 0, set: [] }], `t-${ORG}`).sql, { tenantOf }).readableSet(
      "key-01K",
      ORG,
    ),
    [],
    "without principalOf, a reader is its own name",
  );
});

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { ReadableSet } from "@louvain/engine-core";
import type { Sql } from "postgres";
import { PermissionsUnavailable, pgRebac, ReaderNotProjected } from "../src/index.js";

/**
 * The resolver's three answers against a stand-in pool: a set (the relation, whose statement the engine sets the
 * reader's `rebac.tenant` in), a reader never asked (looked up once, then read again), and unavailable, which throws.
 * Every answer comes from one statement that sets `rebac.tenant` for itself, whatever a session holds: no answer
 * but pg_rebac's check is ever `[]`.
 */
type Answer = { breadth: number } | { code: string; hint?: string };
const ORG = "6f1c2a8e-0d4b-4c39-9a52-3e7d1f0b8c61";

/** A pool whose reads answer from `answers`, one per read, recording each statement and its values. */
function pool(answers: Answer[]) {
  const said: { text: string; values: unknown[] }[] = [];
  const bare = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    said.push({ text: strings.join("$"), values });
    const answer = answers.shift();
    if (!answer) throw new Error("no more answers");
    if ("code" in answer) throw Object.assign(new Error("raised"), answer);
    return [{ n: answer.breadth }];
  };
  return { sql: bare as unknown as Sql, said };
}

/** The relation the resolver answers a reader with, in the `rebac.tenant` its org maps to. */
const relationOf = (principal: string): ReadableSet => ({
  fn: "rebac.readable_set",
  args: [principal],
  settings: { "rebac.tenant": `t-${ORG}` },
});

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

test("a reader's set is the relation, its tenant set by the one statement that checks the reader", async () => {
  const { sql, said } = pool([{ breadth: 2 }]);
  const resolver = pgRebac(sql, { tenantOf });
  assert.deepEqual(await resolver.readableSet("alice", ORG), relationOf("alice"));
  assert.deepEqual(resolver.relations, ["rebac.readable_set"]);
  assert.equal(said.length, 1);
  assert.match(said[0]?.text ?? "", /set_config\('rebac.tenant', \$, true\)/);
  assert.deepEqual(said[0]?.values, [`t-${ORG}`, "alice", `t-${ORG}`]);
});

test("a reader who may read nothing reads nothing, told by the check and never by an empty scan", async () => {
  const { sql, said } = pool([{ breadth: 0 }]);
  assert.deepEqual(await pgRebac(sql, { tenantOf }).readableSet("bob", ORG), []);
  assert.equal(said.filter((s) => s.text.includes("readable_set")).length, 0);
});

test("two orgs on one pool are each answered in their own tenant", async () => {
  const other = "0b7e3c51-9d2a-4f60-8e14-5a6c2d9f3b70";
  const { sql, said } = pool([{ breadth: 1 }, { breadth: 1 }]);
  const resolver = pgRebac(sql, { tenantOf });
  await resolver.readableSet("alice", ORG);
  const elsewhere = await resolver.readableSet("alice", other);
  assert.deepEqual("settings" in elsewhere && elsewhere.settings, { "rebac.tenant": `t-${other}` });
  assert.deepEqual(
    said.map((s) => s.values[0]),
    [`t-${ORG}`, `t-${other}`],
  );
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
  const { sql } = pool([{ code: "RB404" }, { breadth: 1 }]);
  const set = await pgRebac(sql, { tenantOf, lookup: url }).readableSet("erin", ORG);
  assert.deepEqual(set, relationOf("erin"));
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
  const renewed = pool([old, { breadth: 1 }]);
  const set = await pgRebac(renewed.sql, { tenantOf, lookup: url }).readableSet("ivy", ORG);
  assert.deepEqual(set, relationOf("ivy"));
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
  const renewed = pool([gap, { breadth: 1 }]);
  const set = await pgRebac(renewed.sql, { tenantOf, lookup: url }).readableSet("jun", ORG);
  assert.deepEqual(set, relationOf("jun"));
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
  const renewed = pool([grace, { breadth: 1 }]);
  const set = await pgRebac(renewed.sql, { tenantOf, lookup: url }).readableSet("kai", ORG);
  assert.deepEqual(set, relationOf("kai"));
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
  const asked = pool([{ code: "RB404" }, { breadth: 0 }]);
  await pgRebac(asked.sql, { tenantOf, lookup: url, lookupToken: "s3cret" }).readableSet(
    "lee",
    ORG,
  );
  const bare = pool([{ code: "RB404" }, { breadth: 0 }]);
  await pgRebac(bare.sql, { tenantOf, lookup: url }).readableSet("lee", ORG);
  assert.deepEqual(authorizations, ["Bearer s3cret", undefined]);
});

test("a session's own rebac.tenant is never what answers: the statement sets the reader's", async () => {
  const { sql, said } = pool([{ breadth: 1 }]);
  await pgRebac(sql, { tenantOf }).readableSet("alice", ORG);
  assert.doesNotMatch(said[0]?.text ?? "", /current_setting/);
});

test("a reader reads as the principal principalOf names, in its relation and its lookup", async () => {
  lookups = [];
  status = 200;
  const principalOf = (reader: string) => reader.replace(/^key-/, "key:");
  const asked = pool([{ code: "RB404" }, { breadth: 1 }]);
  const relation = await pgRebac(asked.sql, { tenantOf, lookup: url, principalOf }).readableSet(
    "key-01K",
    ORG,
  );
  assert.deepEqual("args" in relation && relation.args, ["key:01K"]);
  assert.deepEqual(lookups, [{ tenant: `t-${ORG}`, principal: "key:01K" }]);
  assert.ok(
    asked.said.every((s) => s.values.includes("key:01K")),
    "pg_rebac's check reads the key",
  );
  const bare = pool([{ breadth: 1 }]);
  assert.deepEqual(
    await pgRebac(bare.sql, { tenantOf }).readableSet("key-01K", ORG),
    relationOf("key-01K"),
    "without principalOf, a reader is its own name",
  );
});

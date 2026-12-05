import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_READER } from "@louvain/engine-core";
import { readerTable, withHostReaders } from "../src/server/readers.js";

/**
 * A host's own readers beside the server's (`startToolServer`'s `readerOf`): asked for a token the server's table does
 * not hold, on every request, so a reader the host adds or removes is in force on the next one; the engine's own token
 * and its named readers always come first.
 */
const OWN = "o".repeat(40);
const table = readerTable([
  { principal: DEFAULT_READER, token: OWN },
  { principal: "alice", token: "a".repeat(40) },
]);

test("a token the server holds reads as its reader; the host is asked only for the rest", () => {
  const asked: string[] = [];
  const readers = withHostReaders(table, (token) => {
    asked.push(token);
    return token === "key-token" ? "key-01" : null;
  });
  assert.deepEqual(readers.fromHeader(`Bearer ${OWN}`), { principal: DEFAULT_READER });
  assert.deepEqual(readers.fromHeader(`Bearer ${"a".repeat(40)}`), { principal: "alice" });
  assert.deepEqual(readers.fromHeader("Bearer key-token"), { principal: "key-01" });
  assert.equal(readers.fromHeader("Bearer nobody"), null);
  assert.equal(readers.fromHeader(undefined), null);
  assert.deepEqual(asked, ["key-token", "nobody"]);
  assert.deepEqual(readers.named, ["alice"]);
});

test("the host's answer is asked on every request, so a reader it revokes is refused on the next", () => {
  const live = new Set(["key-token"]);
  const readers = withHostReaders(table, (token) => (live.has(token) ? "key-01" : null));
  assert.deepEqual(readers.of("key-token"), { principal: "key-01" });
  live.delete("key-token");
  assert.equal(readers.of("key-token"), null);
});

test("a host cannot take over the engine's own token", () => {
  const readers = withHostReaders(table, () => "someone-else");
  assert.deepEqual(readers.of(OWN), { principal: DEFAULT_READER });
});

test("with no host readers the server's table is the answer, unchanged", () => {
  assert.equal(withHostReaders(table), table);
});

test("a host names the org its reader reads in; a reader named alone reads in the default org", () => {
  const org = "0b7e3c51-9d2a-4f60-8e14-5a6c2d9f3b70";
  const readers = withHostReaders(table, (token) =>
    token === "tenant-key"
      ? { principal: "key-02", orgId: org }
      : token === "key-token"
        ? "key-01"
        : null,
  );
  assert.deepEqual(readers.of("tenant-key"), { principal: "key-02", orgId: org });
  assert.deepEqual(readers.of("key-token"), { principal: "key-01" });
  assert.deepEqual(
    readers.of(OWN),
    { principal: DEFAULT_READER },
    "the engine's own token stays in the default org",
  );
});

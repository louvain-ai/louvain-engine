import assert from "node:assert/strict";
import { test } from "node:test";
import { itemOf } from "../src/ingest/item.js";

test("IngestItem accepts a file path or a carried file { name, base64 } and refuses separators", () => {
  const pathItem = itemOf({ key: "k1", file: "docs/report.pdf" }, "item 1");
  assert.deepEqual(pathItem, { key: "k1", file: "docs/report.pdf" });

  const carried = itemOf(
    { key: "k2", title: "Q3 report", file: { name: "q3.pdf", base64: "JVBERi0xLjcK" } },
    "item 2",
  );
  assert.deepEqual(carried, {
    key: "k2",
    title: "Q3 report",
    file: { name: "q3.pdf", base64: "JVBERi0xLjcK" },
  });

  for (const badName of ["a/b.pdf", "a\\b.pdf", "..", ".", "", "x".repeat(256)]) {
    const res = itemOf({ key: "k3", file: { name: badName, base64: "AAAA" } }, "item 3");
    assert.ok("problem" in res, `expected refusal for name ${JSON.stringify(badName)}`);
  }

  const both = itemOf({ key: "k4", text: "hi", file: { name: "a.txt", base64: "aGk=" } }, "item 4");
  assert.ok("problem" in both);

  const removedWithFile = itemOf(
    { key: "k5", removed: true, file: { name: "a.txt", base64: "aGk=" } },
    "item 5",
  );
  assert.ok("problem" in removedWithFile);
});

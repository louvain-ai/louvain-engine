import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

/**
 * The ids an org's keyword index holds (`store/keyword-index.ts` `entries`, the sidecar's `/entries`), for a reconcile:
 * the page asked as given, the answer checked before it is trusted, and a withdrawal that names the org sends it, so it
 * reaches an entry the sidecar's directory of entries lost. A withdrawal by ids alone sends no org, as before.
 */
test("entries pages an org's ids; a withdrawal naming the org sends it; a malformed page throws", async () => {
  const asked: { path: string; body: Record<string, unknown> }[] = [];
  let answer: unknown = { ids: ["01JB1", "doc:d1"], next: "doc:d1" };
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
    });
    req.on("end", () => {
      asked.push({ path: req.url ?? "", body: JSON.parse(raw || "{}") as Record<string, unknown> });
      res.end(JSON.stringify(req.url === "/entries" ? answer : { deleted: 1 }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.LOUVAIN_BM25_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { bm25Endpoint } = await import("../src/store/keyword-index.js");
  const endpoint = bm25Endpoint();
  try {
    const page = await endpoint.entries("org-1", { prefix: "doc:", after: "doc:d0", limit: 2 });
    assert.deepEqual(page, { ids: ["01JB1", "doc:d1"], next: "doc:d1" });
    assert.deepEqual(asked.at(-1), {
      path: "/entries",
      body: { org: "org-1", prefix: "doc:", after: "doc:d0", limit: 2 },
    });

    await endpoint.entries("org-1");
    assert.deepEqual(asked.at(-1)?.body, { org: "org-1" }, "no page asked: the sidecar's defaults");

    await endpoint.withdraw(["01JB1"], "org-1");
    assert.deepEqual(asked.at(-1), { path: "/delete", body: { ids: ["01JB1"], org: "org-1" } });
    await endpoint.withdraw(["01JB2"]);
    assert.deepEqual(
      asked.at(-1),
      { path: "/delete", body: { ids: ["01JB2"] } },
      "by ids alone, no org",
    );

    for (const bad of [
      { ids: "01JB1", next: null },
      { ids: [1], next: null },
      { ids: [], next: 7 },
      {},
    ]) {
      answer = bad;
      await assert.rejects(endpoint.entries("org-1"), /malformed/, JSON.stringify(bad));
    }
  } finally {
    server.close();
    delete process.env.LOUVAIN_BM25_URL;
  }
});

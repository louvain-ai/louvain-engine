import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { DEFAULT_READER } from "@louvain/engine-core";
import { environment } from "../src/config/environment.js";
import { readerTable } from "../src/server/readers.js";
import { type ServeSettings, serve } from "../src/server/serve.js";

/**
 * Where the tool server listens: loopback unless its settings name another address, and the address read from
 * `LOUVAIN_ENGINE_HOST` as an IP address or not at all.
 */

const TOKEN = "t".repeat(40);
const settings: ServeSettings = {
  port: 0,
  toolDeadlineMs: 5_000,
  token: TOKEN,
  readers: readerTable([{ principal: DEFAULT_READER, token: TOKEN }]),
  door: null,
};
const reading = () => ({
  tools: () => [],
  tool: async () => ({}),
  counts: async () => ({ documents: 0, collections: [], bounded: false }),
  answerer: null,
  ask: () => {
    throw new Error("no answerer configured");
  },
});

async function listensOn(host?: string): Promise<string> {
  const server = await serve({ ...settings, host }, [], reading);
  const { address } = server.address() as AddressInfo;
  server.close();
  return address;
}

test("the server listens on loopback when no address is named", async () => {
  assert.equal(await listensOn(), "127.0.0.1");
});

test("the server listens on the address its settings name", async () => {
  assert.equal(await listensOn("0.0.0.0"), "0.0.0.0");
});

test("LOUVAIN_ENGINE_HOST is loopback when unset or blank, and an IP address otherwise", () => {
  assert.equal(environment("LOUVAIN_ENGINE_HOST", {}), "127.0.0.1");
  assert.equal(environment("LOUVAIN_ENGINE_HOST", { LOUVAIN_ENGINE_HOST: " " }), "127.0.0.1");
  assert.equal(environment("LOUVAIN_ENGINE_HOST", { LOUVAIN_ENGINE_HOST: "0.0.0.0" }), "0.0.0.0");
  assert.equal(environment("LOUVAIN_ENGINE_HOST", { LOUVAIN_ENGINE_HOST: "::" }), "::");
});

test("a LOUVAIN_ENGINE_HOST that is not an IP address refuses the start, naming the setting", () => {
  assert.throws(
    () => environment("LOUVAIN_ENGINE_HOST", { LOUVAIN_ENGINE_HOST: "example.com" }),
    /LOUVAIN_ENGINE_HOST must be an IP address to listen on.*example\.com/,
  );
});

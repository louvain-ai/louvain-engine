import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { DEFAULT_READER, type Started } from "@louvain/engine-core";
import { readerTable, withHostReaders } from "../src/server/readers.js";
import type { ReadingFor } from "../src/server/reading.js";
import { serve } from "../src/server/serve.js";

/**
 * A host that serves many orgs names the org each of its tokens reads in (`readerOf` answers `principal` and `orgId`), and
 * the server hands a read route the reading bound to that reader in that org; the engine's own token, and a host
 * reader named alone, read in the default org. The server never chooses an org: it carries the one it was handed.
 */
const OWN = "o".repeat(40);
const ACME = "6f1c2a8e-0d4b-4c39-9a52-3e7d1f0b8c61";
const BLUEBIRD = "0b7e3c51-9d2a-4f60-8e14-5a6c2d9f3b70";

test("a read route reads in the org the host named for the token, and the default org otherwise", async () => {
  const keys: Record<string, { principal: string; orgId: string } | string> = {
    "acme-key": { principal: "key-1", orgId: ACME },
    "bluebird-key": { principal: "key-1", orgId: BLUEBIRD },
    "plain-key": "key-2",
  };
  const readers = withHostReaders(
    readerTable([{ principal: DEFAULT_READER, token: OWN }]),
    (token) => keys[token] ?? null,
  );
  const reading: ReadingFor = (principal, orgId) => ({
    tools: () => [],
    tool: async () => ({}),
    counts: async () => ({
      documents: 0,
      collections: [{ name: `${principal}@${orgId ?? "default"}`, documents: 0 }],
      bounded: false,
    }),
    answerer: null,
    ask: () => {
      throw new Error("no answerer configured");
    },
  });
  const probe: Started<"surface"> = {
    name: "probe",
    plugin: {
      routes: [
        {
          method: "GET",
          path: "/probe",
          needs: "read",
          handle: async (_request, read) => Response.json(await read.counts()),
        },
      ],
    },
  };
  const server = await serve(
    { port: 0, toolDeadlineMs: 5_000, token: OWN, readers, door: null },
    [probe],
    reading,
  );
  try {
    const { port } = server.address() as AddressInfo;
    const asks = async (token: string) => {
      const res = await fetch(`http://127.0.0.1:${port}/probe`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (res.status !== 200) return res.status;
      return ((await res.json()) as { collections: { name: string }[] }).collections[0]?.name;
    };
    assert.equal(await asks("acme-key"), `key-1@${ACME}`);
    assert.equal(await asks("bluebird-key"), `key-1@${BLUEBIRD}`);
    assert.equal(await asks("plain-key"), "key-2@default");
    assert.equal(await asks(OWN), `${DEFAULT_READER}@default`);
    assert.equal(await asks("nobody"), 401);
  } finally {
    server.close();
  }
});

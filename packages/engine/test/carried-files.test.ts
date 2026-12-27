import assert from "node:assert/strict";
import { test } from "node:test";
import type { FileReader } from "@louvain/engine-core";
import { environment } from "../src/config/environment.js";
import { contentOf } from "../src/ingest/content.js";
import { readBytesBounded } from "../src/readers/bounded.js";
import type { FileReaderLane } from "../src/readers/index.js";

/**
 * Carried files (`{ name, base64 }`): size checked before decode against `LOUVAIN_FILE_MAX_BYTES`, malformed base64
 * refused without calling any reader, reader throw/refusal/timeout costs one item only, and path strings stay refused
 * when `files` is null.
 */

test("carried file past LOUVAIN_FILE_MAX_BYTES is refused too-large without decoding or calling the reader", async () => {
  let called = 0;
  const reader: FileReader = {
    name: "spy",
    claims: { extensions: ["txt"] },
    read: () => {
      called++;
      return { text: "should never run" };
    },
  };
  const lane: FileReaderLane = { readerFor: () => reader };
  const saved = process.env.LOUVAIN_FILE_MAX_BYTES;
  process.env.LOUVAIN_FILE_MAX_BYTES = "10";
  try {
    // 16 bytes decoded -> 24 base64 characters -> exceeds 10-byte limit.
    const bigB64 = Buffer.alloc(16, 65).toString("base64");
    const outcome = await contentOf(
      { key: "big", file: { name: "big.txt", base64: bigB64 } },
      null,
      lane,
    );
    assert.deepEqual(outcome, { skipped: "too-large" });
    assert.equal(called, 0, "reader must never be called for an oversized carried file");
  } finally {
    if (saved === undefined) delete process.env.LOUVAIN_FILE_MAX_BYTES;
    else process.env.LOUVAIN_FILE_MAX_BYTES = saved;
  }
});

test("malformed base64, missing reader, reader refusal, reader throw, and path strings when files=null", async () => {
  let called = 0;
  const flaky: FileReader = {
    name: "flaky",
    claims: { extensions: ["txt", "bad"] },
    read: (bytes, name) => {
      called++;
      if (name === "throw.bad") throw new Error("parser crash");
      if (name === "refuse.bad") return { refused: "encrypted archive" };
      if (name === "empty.txt") return { text: "   \u0000  " };
      return { text: new TextDecoder().decode(bytes) };
    },
  };
  const lane: FileReaderLane = {
    readerFor: (name) => (name.endsWith(".txt") || name.endsWith(".bad") ? flaky : undefined),
  };

  assert.deepEqual(
    await contentOf({ key: "m1", file: { name: "a.txt", base64: "not!base64!!" } }, null, lane),
    { skipped: "not base64" },
  );
  assert.deepEqual(
    await contentOf({ key: "m2", file: { name: "a.txt", base64: "abc" } }, null, lane),
    { skipped: "not base64" },
  );
  assert.equal(called, 0, "malformed base64 must not invoke any reader");

  assert.deepEqual(
    await contentOf(
      { key: "u1", file: { name: "photo.png", base64: Buffer.from("png").toString("base64") } },
      null,
      lane,
    ),
    { skipped: "no reader for this type" },
  );

  assert.deepEqual(
    await contentOf(
      { key: "t1", file: { name: "throw.bad", base64: Buffer.from("x").toString("base64") } },
      null,
      lane,
    ),
    { skipped: "reader failed", reader: "flaky" },
  );

  assert.deepEqual(
    await contentOf(
      { key: "r1", file: { name: "refuse.bad", base64: Buffer.from("x").toString("base64") } },
      null,
      lane,
    ),
    { skipped: "encrypted archive", reader: "flaky" },
  );

  assert.deepEqual(
    await contentOf(
      { key: "e1", file: { name: "empty.txt", base64: Buffer.from("x").toString("base64") } },
      null,
      lane,
    ),
    { skipped: "empty", reader: "flaky" },
  );

  assert.deepEqual(
    await contentOf(
      {
        key: "ok",
        file: { name: "note.txt", base64: Buffer.from("hello world").toString("base64") },
      },
      null,
      lane,
    ),
    { text: "hello world", reader: "flaky" },
  );

  // Path strings remain refused when `files` is null even when a reader lane is present.
  assert.deepEqual(await contentOf({ key: "p1", file: "secret.txt" }, null, lane), {
    skipped: "files are not read from this source",
  });
});

test("readBytesBounded enforces maxChars, NUL stripping, and LOUVAIN_INGEST_MAX_BYTES bounds", async () => {
  const reader: FileReader = {
    name: "echo",
    claims: { extensions: ["txt"] },
    read: (bytes) => ({ text: new TextDecoder().decode(bytes) }),
  };
  const nulled = await readBytesBounded(
    { bytes: new TextEncoder().encode("ab\u0000cd"), name: "a.txt" },
    reader,
  );
  assert.equal(nulled.read, true);
  if (nulled.read) assert.equal(nulled.text, "abcd");

  const tooLong = await readBytesBounded(
    { bytes: new TextEncoder().encode("123456"), name: "a.txt" },
    reader,
    { maxChars: 4 },
  );
  assert.deepEqual(tooLong, { read: false, reader: "echo", reason: "too much text" });

  assert.equal(environment("LOUVAIN_INGEST_MAX_BYTES", {}), 8 * 1024 * 1024);
  assert.equal(
    environment("LOUVAIN_INGEST_MAX_BYTES", { LOUVAIN_INGEST_MAX_BYTES: "16777216" }),
    16 * 1024 * 1024,
  );
  assert.throws(
    () => environment("LOUVAIN_INGEST_MAX_BYTES", { LOUVAIN_INGEST_MAX_BYTES: "999999999" }),
    /LOUVAIN_INGEST_MAX_BYTES/,
  );
});

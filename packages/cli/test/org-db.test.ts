import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { engineSchema, openStore, storeSettings } from "@louvain/engine";

/**
 * `./engine org`, and `--org` on `ingest` and `search`, as a person runs them: each command its own process, on a
 * database made from the engine's schema. An org is made once and listed; a load into it is read there and nowhere
 * else; a slug that is no org's is refused before anything is written; and removing an org leaves no row of it in any
 * table, while `default` is never removed.
 */
const URL_OF_TEST_DB = process.env.TEST_AUTH_DATABASE_URL;
const repo = join(import.meta.dirname, "..", "..", "..");

test("./engine org, and --org on ingest and search", {
  skip: !URL_OF_TEST_DB,
  timeout: 240_000,
}, async (t) => {
  const base = new URL(URL_OF_TEST_DB as string);
  if (base.port === "5435")
    throw new Error("TEST_AUTH_DATABASE_URL names the dev server; use the test one");
  const name = `c_cli_orgs_${randomUUID().replaceAll("-", "")}_test`;
  const root = openStore(base.href, storeSettings);
  const target = new URL(base.href);
  target.pathname = `/${name}`;
  const embedder = await standInEmbedder();
  const cwd = mkdtempSync(join(tmpdir(), "engine-orgs-"));
  symlinkSync(join(repo, "packages"), join(cwd, "packages"));
  symlinkSync(join(repo, "node_modules"), join(cwd, "node_modules"));
  await root.sql.unsafe(`create database "${name}" template template0`);
  const store = openStore(target.href, storeSettings);
  const { sql } = store;
  try {
    await sql.unsafe(engineSchema());
    const env = {
      PATH: process.env.PATH ?? "",
      DATABASE_URL: target.href,
      LOUVAIN_EMBEDDINGS_URL: `http://127.0.0.1:${(embedder.address() as AddressInfo).port}`,
    };
    // Asynchronous, so the stand-in embedder in this process answers while a command runs.
    const engine = (command: string, ...args: string[]) =>
      new Promise<{ status: number | null; out: string; err: string }>((done) => {
        const entry = join(repo, "packages/cli/src", `${command}.ts`);
        const options = { cwd, env, encoding: "utf8" as const, timeout: 120_000 };
        execFile(
          process.execPath,
          ["--import", "tsx", entry, ...args],
          options,
          (error, out, err) =>
            done({
              status: error ? (error.code as number | null) : 0,
              out: out.trim(),
              err: err.trim(),
            }),
        );
      });
    const tickets = join(cwd, "tickets.jsonl");
    writeFileSync(
      tickets,
      `${JSON.stringify({ key: "T-1", text: "The VPN drops at five every evening." })}\n`,
    );

    await t.test("org add makes an org once, and org list names it beside default", async () => {
      assert.equal((await engine("org", "add", "acme")).status, 0);
      const again = await engine("org", "add", "acme");
      assert.equal(again.status, 2);
      assert.match(again.err, /already exists/);
      assert.equal((await engine("org", "add", "Not A Slug")).status, 2);
      assert.equal((await engine("org", "list")).out, "acme\ndefault");
      assert.equal((await engine("org", "remove")).status, 2, "remove names an org");
    });

    await t.test(
      "ingest --org loads into that org, and search --org reads it there alone",
      async () => {
        const loaded = await engine("ingest", "records", "--records", tickets, "--org", "acme");
        assert.equal(loaded.status, 0, loaded.err);
        assert.match(loaded.out, /in org "acme"/);
        assert.match(
          (await engine("search", "--org", "acme", "The VPN drops at five every evening.")).out,
          /^1\. /m,
        );
        assert.match(
          (await engine("search", "The VPN drops at five every evening.")).out,
          /^Nothing found/m,
          "the default org holds none of it",
        );
        const nobody = await engine("ingest", "records", "--records", tickets, "--org", "nobody");
        assert.equal(nobody.status, 2);
        assert.match(nobody.err, /no org named "nobody"/);
        assert.equal((await engine("search", "--org", "nobody", "VPN")).status, 2);
      },
    );

    await t.test(
      "org remove deletes the org and leaves no row of it; default is never removed",
      async () => {
        const [acme] = await sql<
          { id: string }[]
        >`select id::text as id from org where slug = 'acme'`;
        assert.ok(acme);
        const removed = await engine("org", "remove", "acme");
        assert.equal(removed.status, 0, removed.err);
        const tables = await sql<{ table: string }[]>`
        select c.table_name as table from information_schema.columns c
        join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
        where c.table_schema = current_schema() and c.column_name = 'org_id' and t.table_type = 'BASE TABLE'`;
        assert.ok(tables.length > 10);
        for (const { table } of tables) {
          const [left]: { n: number }[] = await sql<{ n: number }[]>`
          select count(*)::int as n from ${sql(table)} where org_id = ${acme.id}`;
          assert.equal(left?.n, 0, `${table} holds nothing of acme`);
        }
        assert.equal((await engine("org", "list")).out, "default");
        assert.equal(
          (await engine("org", "remove", "acme")).status,
          2,
          "a second remove finds no org",
        );
        assert.match((await engine("org", "remove", "default")).err, /never deleted/);
      },
    );
  } finally {
    await store.end();
    await root.sql.unsafe(`drop database if exists "${name}" with (force)`);
    await root.end();
    embedder.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

/** An embedding sidecar stand-in: each word hashed to a direction, so a query shares directions with its documents. */
function standInEmbedder(): Promise<Server> {
  const vectorOf = (text: string) => {
    const v = new Array<number>(768).fill(0);
    for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
      const at = createHash("sha256").update(word).digest().readUInt32BE(0) % 768;
      v[at] = (v[at] ?? 0) + 1;
    }
    const norm = Math.hypot(...v) || 1;
    return v.map((x) => x / norm);
  };
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      if (req.method === "GET") return void res.writeHead(404).end();
      const { texts = [] } = JSON.parse(raw || "{}") as { texts?: string[] };
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ vectors: texts.map(vectorOf) }));
    });
  });
  return new Promise((ready) => server.listen(0, "127.0.0.1", () => ready(server)));
}

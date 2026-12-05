import type { Sql } from "postgres";
import { UUID } from "./sql.js";

/**
 * The organisations the engine serves. The schema creates one, `default`, and a single-org install never names
 * another: every door reads and writes in it when no org is named. A host that serves many workspaces from one
 * database makes an org per workspace (`createOrg`, `ingest/orgs.ts`), names it per request (`readerOf`) and per ingest
 * (`IngestOptions.orgId`), and removes it whole (`deleteOrg`): every table the engine writes is keyed by `org_id` and
 * cascades from `org`. Who reads in an org is the host's (`host/standalone.ts`).
 */

/** The engine's organisation id in this pool's database: the default organisation's. Throws when the schema has none. */
export async function workspaceIdOf(sql: Sql): Promise<string> {
  const [row] = await sql<{ id: string }[]>`select id::text as id from org where slug = 'default'`;
  if (!row)
    throw new Error(
      "no default organisation in this database: load the schema first (`./engine up` loads db/baseline.sql)",
    );
  return row.id;
}

/**
 * The organisation id for one served value (the tools, a search): read on its first call and kept by it, since the
 * schema creates it and nothing changes it. A refusal is not kept, so loading the schema mends the next call.
 */
function workspaceIdOnce(sql: Sql): () => Promise<string> {
  let known: string | undefined;
  return async () => {
    known ??= await workspaceIdOf(sql);
    return known;
  };
}

/**
 * The org a door reads or writes in: the one named, else the default org. A named id is taken as given: one that is
 * no org's reads nothing, and a write to it is refused by the database, exactly as for an org that was deleted.
 */
export function orgIn(sql: Sql): (named?: string | null) => Promise<string> {
  const fallback = workspaceIdOnce(sql);
  return async (named) => named ?? (await fallback());
}

/** The ids in `orgIds` that are no org in this database, in the order given: empty when every one is. */
export async function missingOrgs(sql: Sql, orgIds: readonly string[]): Promise<string[]> {
  const ids = orgIds.filter((id) => UUID.test(id));
  const rows = await sql<{ id: string }[]>`
    select id::text as id from org where id = any(${ids}::uuid[])`;
  const found = new Set(rows.map((r) => r.id));
  return orgIds.filter((id) => !found.has(id));
}

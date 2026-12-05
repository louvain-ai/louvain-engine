/**
 * An org made and removed, for a host that serves many workspaces from one database (`store/tenant.ts`). Making one
 * writes its row alone: nothing is read in it until something is loaded into it. Removing one takes its keyword entries
 * from the index first, so a failure there leaves every row and the removal can be tried again, then its row, which
 * every org-keyed table cascades from (the engine's database tests walk the catalog to hold that).
 */
import type { Sql } from "postgres";
import { UUID } from "../store/sql.js";
import { type Writes, writeHooksOf } from "./writes.js";

/** An org the engine was asked to make or remove, refused in the sentence that says why: nothing was written. */
export class OrgRefused extends Error {}

/** A slug: lower-case letters, digits, dashes and underscores, at most 63. */
const SLUG = /^[a-z0-9][a-z0-9_-]{0,62}$/;

/** A new org named `slug`, its id. A slug that is taken or malformed is refused. */
export async function createOrg(sql: Sql, slug: string, name: string = slug): Promise<string> {
  if (!SLUG.test(slug))
    throw new OrgRefused(
      `"${slug}" is not an org slug: lower-case letters, digits, dashes and underscores, at most 63`,
    );
  const [row] = await sql<{ id: string }[]>`
    insert into org (slug, name) values (${slug}, ${name})
    on conflict (slug) do nothing
    returning id::text as id`;
  if (!row) throw new OrgRefused(`an org named "${slug}" already exists`);
  return row.id;
}

/** The id of the org named `slug`, or null when there is none. */
export async function orgIdOf(sql: Sql, slug: string): Promise<string | null> {
  const [row] = await sql<{ id: string }[]>`select id::text as id from org where slug = ${slug}`;
  return row?.id ?? null;
}

/** Every org's slug, in order: names only, so listing reads nothing an org holds. */
export async function listOrgs(sql: Sql): Promise<string[]> {
  const rows = await sql<{ slug: string }[]>`select slug from org order by slug`;
  return rows.map((r) => r.slug);
}

/**
 * The org removed whole, its keyword entries first. The default org is never removed: a single-org install reads in
 * it. False when there was no such org.
 */
export async function deleteOrg(writes: Writes, orgId: string): Promise<boolean> {
  const { sql } = writes;
  if (!UUID.test(orgId)) return false;
  const [row] = await sql<{ slug: string }[]>`select slug from org where id = ${orgId}`;
  if (!row) return false;
  if (row.slug === "default") throw new OrgRefused("the default org is never deleted");
  const { endpoint } = writeHooksOf(writes).keyword;
  if (endpoint.configured()) await endpoint.withdrawOrg(orgId);
  const gone = await sql`delete from org where id = ${orgId}`;
  return gone.count === 1;
}

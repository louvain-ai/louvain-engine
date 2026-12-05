/**
 * The loader's org (the one an ingest names, else the default org) and the default reader's projection: the first time a container is seen, it is added to the
 * projection, since the read path fences by it. Nothing here decides who may read: a
 * revision carries no grant. Every ingest source accepts through `acceptInto`, so there is one way in.
 */
import { DEFAULT_READER } from "@louvain/engine-core";
import { sanitizeId } from "../store/ids.js";
import { addReadable } from "../store/readable-rows.js";
import { missingOrgs, workspaceIdOf } from "../store/tenant.js";
import { acceptOpen, type OpenAcceptResult } from "./accept.js";
import { IngestRefused } from "./ownership.js";
import type { Revision } from "./revision.js";
import type { Writes } from "./writes.js";

/**
 * What a load knows across its events: what it writes on (the pool and the build's hooks, so it is itself what a
 * write is handed), the org, the default reader, and the containers already in its projection (read once, so a
 * rerun over a loaded database writes none of them again).
 */
export type LoadState = Writes & { orgId: string; principal: string; known: Set<string> };

/** The load's state in `named` (absent: the default org); an org the database does not hold is refused first. */
export async function openLoadState(writes: Writes, named?: string): Promise<LoadState> {
  const { sql } = writes;
  if (named !== undefined && (await missingOrgs(sql, [named])).length > 0)
    throw new IngestRefused(`there is no org ${JSON.stringify(named)} to load into`);
  const orgId = named ?? (await workspaceIdOf(sql));
  const principal = sanitizeId(DEFAULT_READER);
  const known = new Set(
    (
      await sql<{ container: string }[]>`
        -- fence-ok: the loader's own projection rows, read back so none is written twice; it reads no record
        select container from readable_container where org_id = ${orgId} and principal_id = ${principal}`
    ).map((r) => r.container),
  );
  return { sql, hooks: writes.hooks, orgId, principal, known };
}

/**
 * One revision through the engine's one accept path, its container projected to the default reader the first time it
 * is seen. Throws the accept path's refusal before anything is written.
 */
export async function acceptInto(state: LoadState, revision: Revision): Promise<OpenAcceptResult> {
  const accepted = await acceptOpen(state.sql, state.orgId, revision);
  await project(state, accepted.container);
  return accepted;
}

/** `container` added to the default reader's projection the first time it is seen: one row, never the whole set. */
export async function project(state: LoadState, container: string): Promise<void> {
  if (state.known.has(container)) return;
  const { orgId, principal: reader } = state;
  await state.sql.begin((trx) => addReadable(trx, { orgId, reader, container }));
  state.known.add(container);
}

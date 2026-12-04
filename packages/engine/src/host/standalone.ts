import {
  DEFAULT_READER,
  type Grants,
  type Host,
  type ReadableSetResolver,
} from "@louvain/engine-core";
import type { Sql } from "postgres";
import { collectionOf } from "../ingest/item-feed.js";
import { sanitizeId } from "../store/ids.js";

/** The engine's own relation: the containers `readable_container` holds for one reader in one org. */
const READABLE_SET = "readable_set";

/**
 * The projection's resolver: the containers `readable_container` holds for this reader in this org, and nothing
 * else, as the relation each fenced statement joins. The loader writes the default reader's rows, every container it
 * loads (`ingest/load.ts`); a reader with no rows reads nothing.
 */
export const openReadableSet: ReadableSetResolver = {
  readableSet: async (principal, orgId) => ({
    fn: READABLE_SET,
    args: [orgId, sanitizeId(principal)],
  }),
  relations: [READABLE_SET],
  admitted: () => [],
};

/**
 * The engine's own host over a pool, which an entry hands `createEngine`: whose set a fence reads, and no work queue
 * (a plain transaction). The default reader reads every collection loaded; a reader `grants` names reads the loaded
 * collections granted to it; anyone else reads nothing.
 */
export const openHost = (sql: Sql, grants: Grants): Host => ({
  readableSet: granted((orgId) => loadedContainers(sql, orgId), grants),
});

/**
 * The default reader's relation, and each named reader's set as a list: what is `loaded`, kept to the collections its
 * grant names. A grant names a collection, so a folder loaded into it later is read by its grantees with nothing
 * written for them.
 */
export function granted(
  loaded: (orgId: string) => Promise<readonly string[]>,
  grants: Grants,
): ReadableSetResolver {
  const collections = new Map(Object.entries(grants).map(([reader, c]) => [reader, new Set(c)]));
  return {
    ...openReadableSet,
    async readableSet(principal, orgId) {
      if (principal === DEFAULT_READER) return openReadableSet.readableSet(principal, orgId);
      const grant = collections.get(principal);
      if (!grant?.size) return [];
      return (await loaded(orgId)).filter((container) => {
        const collection = collectionOf(container);
        return collection !== null && grant.has(collection);
      });
    },
  };
}

/** Every container the default reader holds, through its relation: what a grant is cut from. */
async function loadedContainers(sql: Sql, orgId: string): Promise<string[]> {
  const rows = await sql<{ container: string }[]>`
    select container from readable_set(${orgId}::uuid, ${sanitizeId(DEFAULT_READER)}) as container
    order by container`;
  return rows.map((row) => row.container);
}

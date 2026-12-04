/**
 * The fence: who is reading, resolved once per read into a `Reader` that only `fence()` makes, and the one predicate
 * that puts it inside a query (`fenced`). The one rule it keeps: every read applies the reader's set before any order,
 * limit, rank or fold, and an empty set, an unknown reader or a malformed org reads nothing. Whose set it is comes
 * from the resolver the read's context carries (`ReadContext`); `bounded` runs a read under its store's bounds.
 */
import type { ReadableSetResolver, Viewer } from "@louvain/engine-core";
import { type Logged, type Told, telemetryOf } from "../host/given.js";
import type { Embedded } from "../store/embedder.js";
import { sanitizeId } from "../store/ids.js";
import type { Store } from "../store/pool.js";
import { type Queryable, UUID } from "../store/sql.js";
import { memoized } from "./fence-memo.js";
import { storeSet, tellFenceSets } from "./fence-set.js";
import type { ReadHooks } from "./hooks.js";
import { type CheckedRelation, checkRegistered, readableOf } from "./relation.js";

/** The brand only this module writes, so a `ReadContext` is never assembled by hand. */
declare const madeAsContext: unique symbol;

/**
 * What a read runs on, passed first wherever a read takes the pool: the engine's store (its pool, and the bounds every
 * bounded read keeps), the handle the read runs on now (the store's pool, or a transaction the caller holds), the
 * resolver `fence()` asks who may read what, and what the build adds to the open reads (`hooks.ts`, asked through
 * `hooksOf` alone; `fence()` never reads it). Made by `readContextOf` alone.
 */
export type ReadContext = {
  readonly store: Store;
  readonly sql: Queryable;
  readonly readable: ReadableSetResolver;
  readonly hooks?: ReadHooks & Embedded & Told & Logged;
  readonly [madeAsContext]: true;
};

/**
 * The one cast that brands a context, from a store and the handle on it (its pool, or a transaction on it), a resolver
 * and the build's hooks: the engine's (`createEngine`), and the application's handle swap of one it holds (`through`).
 * A context assembled from fields chosen elsewhere does not type-check, so no read is handed a resolver it was not made
 * with. A resolver registering a relation that is not a function name is refused here, before any read.
 */
export const readContextOf = (
  on: { readonly store: Store; readonly sql: Queryable },
  readable: ReadableSetResolver,
  hooks?: ReadHooks & Embedded & Told & Logged,
): ReadContext => {
  checkRegistered(readable);
  return { store: on.store, sql: on.sql, readable, ...(hooks ? { hooks } : {}) } as ReadContext;
};

/** The brand only this module writes, so a `Reader` is never assembled anywhere else. */
declare const madeByFence: unique symbol;

/** Who is reading: the org and the containers they may read, resolved by `fence()` and by nothing else. */
export type Reader = {
  readonly orgId: string;
  /**
   * Sorted and distinct. As `fence()` resolved a list, the array is frozen and, when large, stored and named by its
   * digest in every read (`fence-set.ts`); any other array, a narrowing's included, is sent as itself.
   */
  readonly containers: string[];
  /** Records the host admits whatever their container (its `admitted()`); empty admits none. */
  readonly admitted: string[];
  /**
   * The reader's whole set when `containers` was narrowed for one read; absent, it is `containers`. Read only to
   * decide which version of a record is current, never to admit a row.
   */
  readonly readable?: string[];
  /**
   * The whole set as the host's relation, when it gave one: what a fenced statement joins in place of the
   * list, which is then its rows as listed once for what filters outside Postgres.
   */
  readonly relation?: CheckedRelation;
  readonly [madeByFence]: true;
};

/**
 * The reader, narrowed to `within` when the read names containers, or null: an org id that is not a uuid, a blank
 * principal, an empty set or an empty narrowing reads nothing, and a caller handed null issues no query. A resolver
 * that cannot answer throws: unavailable is never empty. Inside `withFenceMemo` a reader is resolved once.
 */
export async function fence(
  context: ReadContext,
  viewer: Viewer,
  within?: readonly string[],
): Promise<Reader | null> {
  if (!UUID.test(viewer.orgId) || viewer.principal.trim() === "") return null;
  const asked = { orgId: viewer.orgId, principal: sanitizeId(viewer.principal) };
  const reader = await memoized(context.readable, asked, () => resolved(context, viewer, asked));
  if (reader === null || within === undefined) return reader;
  return narrow(reader, within);
}

/**
 * The reader's whole set from the host: its relation, which every statement joins, with its rows listed once; or its
 * list, stored and named by its digest when large.
 */
async function resolved(
  context: ReadContext,
  viewer: Viewer,
  asked: Asked,
): Promise<Reader | null> {
  const { containers: set, relation } = await readableOf(
    context.store.sql,
    context.readable,
    asked,
  );
  const containers = [...new Set(set)].sort();
  if (containers.length === 0) return null;
  const { orgId } = asked;
  const admitted = context.readable.admitted(viewer.principal, orgId);
  if (relation)
    return made({ orgId, containers: Object.freeze(containers) as string[], admitted, relation });
  // Resolved for this request and written before it is read with: the key is its own content.
  tellFenceSets(context.store.sql, telemetryOf(context));
  const stored = await storeSet(context.store.sql, orgId, containers);
  return made({ orgId, containers: stored, admitted });
}

type Asked = { readonly orgId: string; readonly principal: string };

/**
 * `reader` narrowed to the containers of `within` it holds, or null when none. The narrowing names containers, so it
 * also drops every admitted record: a read scoped to named containers never reaches a record admitted by id. Its
 * statements send the narrowed list; its whole set, and relation, stay for the version rule.
 */
export function narrow(reader: Reader, within: readonly string[]): Reader | null {
  const named = new Set(within);
  const containers = reader.containers.filter((c) => named.has(c));
  if (containers.length === 0) return null;
  const readable = reader.readable ?? reader.containers;
  const { orgId, relation } = reader;
  return made({ orgId, containers, admitted: [], readable, ...(relation ? { relation } : {}) });
}

/** The reader that reads nothing, for a read that must hold a reader where `fence()` found none. */
export const readsNothing = (orgId: string): Reader =>
  made({ orgId, containers: [], admitted: [] });

/** The one cast that brands a `Reader`, so every reader is made in this module. */
const made = (r: Omit<Reader, typeof madeByFence>): Reader => r as Reader;

/**
 * A reader's set is sent once, then named by its digest. A fenced read used to carry the whole resolved set as a
 * `text[]` parameter (about 200 KB at 2,000 containers, 0.5 MB at 5,000), often several times a statement. `fence()`
 * now writes a large set to `fence_set_member` once, keyed by (org, sha256 of its members), and a read names it by that
 * key (`containerSet`): two short parameters, whatever the set's size. The write side is `store/fence-sets.ts`.
 *
 * Why it is the same fence, never a wider one:
 *  - The key is the content. The writer admits a header only when the database's own digest of the very array its
 *    members are inserted from equals the key, so a key cannot name a set wider than the one hashed, and a narrowed
 *    set (a revocation, an intersection, a `narrow()`) is a different key.
 *  - A key belongs to one array object. `storeSet` returns the set frozen and remembers its key against that object
 *    alone (a WeakMap), and only after the write committed. `containerSet` uses the key only for that exact object: a
 *    copy, a spread, a filtered or narrowed list is another object and is sent as the array, as before.
 *  - A missing set is an error, never empty and never "no fence": every stored-set read carries `fence_set_held` as a
 *    one-time filter, which raises SQLSTATE `LVF01`. `retryingStoredSets` writes the set again and runs the read once
 *    more; inside a caller's transaction it writes it again and rethrows.
 *  - It never outlives its row. A key is used for `KEY_TTL_MS` after its write; the sweep deletes sets unused for a
 *    day. A key past its time is sent as the array.
 *  - The write commits on the store's pool before `fence()` returns, so any statement started after that, on the pool
 *    or in a READ COMMITTED transaction, sees it. A REPEATABLE READ transaction whose snapshot predates the write does
 *    not, and fails closed with `LVF01`; such a read passes a copy (`[...set]`), sent as the array.
 *  - Small sets are sent as before (`STORED_SET_MIN`): their bytes are not worth a write.
 */
import type { PendingQuery, Row, Sql } from "postgres";
import { telemetryOf } from "../host/given.js";
import type { Telemetry } from "../observability/telemetry.js";
import { fenceSetDigest, recentWrite, writeAgain, writeFenceSet } from "../store/fence-sets.js";
import type { Queryable } from "../store/sql.js";

/** A set smaller than this is sent as the array: a lookup and a write cost more than its bytes. */
const STORED_SET_MIN = 64;
/** How long a key is named after its set was written (or its `used_at` refreshed) on this process. */
const KEY_TTL_MS = 30 * 60_000;
/** A written set is reused, unwritten, only while this much of its key's time is left. */
const REUSE_MS = KEY_TTL_MS / 2;
/** The SQLSTATE a stored-set read raises when its set is not held (`fence_set_held`). */
const FENCE_SET_MISSING = "LVF01";

type Key = { readonly orgId: string; readonly digest: Buffer; readonly at: number };

/** The key of each set `storeSet` wrote, against the one frozen array it returned. */
const keys = new WeakMap<readonly string[], Key>();

const now = () => performance.now();

/** Where each pool's counts go: its engine's sink, as `fence()` says (`tellFenceSets`); nowhere until told. */
const sinks = new WeakMap<Sql, Required<Telemetry>>();
const sinkOf = (sql: Sql): Required<Telemetry> => sinks.get(sql) ?? telemetryOf({});

/** Send this pool's stored-set counts to `telemetry` (its engine's): `fence()` says so on every read it fences. */
export function tellFenceSets(sql: Sql, telemetry: Required<Telemetry>): void {
  if (sinks.get(sql) !== telemetry) sinks.set(sql, telemetry);
}

/**
 * The set to read with: `set` frozen, and, when it is large, written to the store first and keyed, so `containerSet`
 * names it by digest. `set` must be sorted and distinct (`fence()`'s), so one set is one key. Below the minimum the
 * array is returned as given and is sent as before.
 */
export async function storeSet(sql: Sql, orgId: string, set: string[]): Promise<string[]> {
  if (set.length < STORED_SET_MIN) return set;
  const frozen = Object.freeze(set) as string[];
  const digest = fenceSetDigest(frozen);
  let at: number;
  try {
    at =
      recentWrite(sql, { orgId, digest }, REUSE_MS) ??
      (await writeFenceSet(sql, { orgId, digest, set: frozen }));
  } catch (err) {
    // swallowed: an unkeyed set is sent as the array, the exact fence every read used before; only the bytes are lost.
    // Counted by why: a refused digest is a bug in this module, any other a database that did not take the write.
    if (err instanceof Error && err.message.startsWith("fence set refused"))
      sinkOf(sql).count("fence_set.write_failed", 1, { reason: "digest" });
    else sinkOf(sql).count("fence_set.write_failed", 1, { reason: "error" });
    return frozen;
  }
  keys.set(frozen, { orgId, digest, at });
  return frozen;
}

/**
 * The set as a subquery yielding `container`, for `column in (…)`: by its key when this exact array was stored and its
 * key is in time, gated by `fence_set_held`; otherwise the array itself, as every read sent it before.
 */
export function containerSet(sql: Queryable, set: readonly string[]): PendingQuery<Row[]> {
  const key = keys.get(set);
  if (key === undefined || now() - key.at >= KEY_TTL_MS)
    return sql`select unnest(${set as string[]}::text[])`;
  // The digest goes as hex text, so a statement replayed with its parameters untyped names the same set.
  const hex = key.digest.toString("hex");
  return sql`select m.container from fence_set_member m
    where m.org_id = ${key.orgId}::uuid and m.digest = decode(${hex}, 'hex')
      and fence_set_held(${key.orgId}::uuid, decode(${hex}, 'hex'))`;
}

/** Whether `err` is a stored-set read whose set was not held. */
export const isFenceSetMissing = (err: unknown): boolean =>
  (err as { code?: unknown } | null)?.code === FENCE_SET_MISSING;

/** Write again the set a `LVF01` names (its detail is the digest), when this process still holds it. */
async function rewrite(sql: Sql, err: unknown): Promise<boolean> {
  const hex = (err as { detail?: unknown }).detail;
  if (typeof hex !== "string") return false;
  const again = await writeAgain(sql, hex);
  for (const w of again) keys.set(w.set, { orgId: w.orgId, digest: w.digest, at: w.at });
  return again.length > 0;
}

/**
 * Run `read`; when a set it named was not held (collected, or a database restored to before its write), write the set
 * again and run `read` once more. `retry` false (a caller's transaction, aborted by the error) re-writes and rethrows,
 * so the caller's own retry finds it. Any other error, or a second miss, is thrown as it came.
 */
export async function retryingStoredSets<T>(
  sql: Sql,
  read: () => Promise<T>,
  retry = true,
): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (!isFenceSetMissing(err)) throw err;
    const written = await rewrite(sql, err);
    // Counted by what became of it: not this process's to write, the caller's to retry, or run again.
    const told = sinkOf(sql);
    if (!written) told.count("fence_set.missing", 1, { outcome: "not_held_here" });
    else if (!retry) told.count("fence_set.missing", 1, { outcome: "rethrown" });
    else told.count("fence_set.missing", 1, { outcome: "retried" });
    if (!written || !retry) throw err;
    return read();
  }
}

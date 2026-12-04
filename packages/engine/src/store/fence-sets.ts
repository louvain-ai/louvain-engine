/**
 * The write side of a stored reader's set (`read/fence-set.ts` says why sets are stored): the digest, the one
 * statement that writes a set, what each pool wrote and when, and the sweep of sets nobody named for a day.
 *
 * The writer admits a header only when the database's own `fence_set_digest` of the very array its members are
 * inserted from equals the key, so a key cannot name a set wider than the one hashed. A pool that writes sweeps at
 * most once an hour, so no host runs a loop of its own.
 */
import { createHash } from "node:crypto";
import type { Sql } from "postgres";

/** How long an unused set is kept (the sweep's age), far past any key's time. */
const FENCE_SET_RETENTION = "1 day";
const SWEEP_EVERY_MS = 60 * 60_000;
/** A pass deletes sets until about this many members go with them (always at least one set): a bounded delete. */
const SWEEP_MEMBERS = 50_000;
const SWEEP_CANDIDATES = 500;
const WRITTEN_MAX = 10_000;

/** What a pool wrote: by org and digest, when, and the array (held weakly) a retry writes again from. */
type Written = Map<string, { at: number; set: WeakRef<readonly string[]> }>;
/** Each pool's writes, beside the pool they were made through (a side table: a closed pool takes its own). */
const ledgers = new WeakMap<Sql, Written>();
/** When each pool last swept. */
const swept = new WeakMap<Sql, number>();

const now = () => performance.now();
const slot = (orgId: string, digest: Buffer) => `${orgId}:${digest.toString("hex")}`;
const ledgerOf = (sql: Sql): Written => {
  let ledger = ledgers.get(sql);
  if (ledger === undefined) {
    ledger = new Map();
    ledgers.set(sql, ledger);
  }
  return ledger;
};

/** sha256 over each member's UTF-8 length (4 bytes, big-endian) then its bytes, in order: `fence_set_digest`'s twin. */
export function fenceSetDigest(set: readonly string[]): Buffer {
  const h = createHash("sha256");
  const len = Buffer.alloc(4);
  for (const c of set) {
    const bytes = Buffer.from(c, "utf8");
    len.writeUInt32BE(bytes.length);
    h.update(len);
    h.update(bytes);
  }
  return h.digest();
}

type Written1 = {
  readonly orgId: string;
  readonly digest: Buffer;
  readonly set: readonly string[];
};

/**
 * Write one set, or refresh its `used_at`, in one statement, and when it was (this process's clock). A digest that is
 * not its members' own is refused: a bug in the caller, never a reader's to recover from.
 */
export async function writeFenceSet(sql: Sql, { orgId, digest, set }: Written1): Promise<number> {
  const [row] = await sql<{ held: boolean }[]>`
    with given as (select ${set as string[]}::text[] as members),
    head as (
      insert into fence_set (org_id, digest, size)
      select ${orgId}::uuid, ${digest}, cardinality(g.members) from given g
      where fence_set_digest(g.members) = ${digest}
      on conflict (org_id, digest) do update set used_at = now()
      returning (xmax = 0) as fresh),
    members as (
      insert into fence_set_member (org_id, digest, container)
      select ${orgId}::uuid, ${digest}, c from given g, unnest(g.members) c
      where coalesce((select fresh from head), false)
      on conflict do nothing)
    select exists (select 1 from head) as held`;
  if (row?.held !== true) throw new Error("fence set refused: its digest is not its members'");
  const at = now();
  const written = ledgerOf(sql);
  const s = slot(orgId, digest);
  written.delete(s);
  written.set(s, { at, set: new WeakRef(set) });
  if (written.size > WRITTEN_MAX) {
    const oldest = written.keys().next().value;
    if (oldest !== undefined) written.delete(oldest);
  }
  // Off the request: the write that triggered it does not wait for it.
  void sweepWhenDue(sql);
  return at;
}

/** When this pool last wrote the set, if it did within `withinMs`. */
export function recentWrite(
  sql: Sql,
  key: { readonly orgId: string; readonly digest: Buffer },
  withinMs: number,
): number | undefined {
  const seen = ledgerOf(sql).get(slot(key.orgId, key.digest));
  return seen && now() - seen.at < withinMs ? seen.at : undefined;
}

/**
 * Write again every set this pool wrote under the digest an error names (hex), whose array it still holds: each as
 * written now. The org is the one it was written under; the error carries the digest alone.
 */
export async function writeAgain(sql: Sql, hex: string): Promise<(Written1 & { at: number })[]> {
  const written = ledgerOf(sql);
  const out: (Written1 & { at: number })[] = [];
  for (const [s, entry] of [...written]) {
    const [orgId, digestHex] = s.split(":");
    if (digestHex !== hex || orgId === undefined) continue;
    written.delete(s);
    const set = entry.set.deref();
    if (!set) continue;
    const again = { orgId, digest: Buffer.from(hex, "hex"), set };
    out.push({ ...again, at: await writeFenceSet(sql, again) });
  }
  return out;
}

/**
 * Delete sets unused for `FENCE_SET_RETENTION`, oldest first, until about `SWEEP_MEMBERS` members go with them (one set
 * at least, so a pass always moves); the number of sets deleted. No key names a set that old, and a set still in use
 * was refreshed by its writer.
 */
export async function sweepFenceSets(sql: Sql): Promise<number> {
  const gone = await sql`
    with candidate as (
      select org_id, digest, size, used_at from fence_set
      where used_at < now() - ${FENCE_SET_RETENTION}::interval
      order by used_at limit ${SWEEP_CANDIDATES}
      for update skip locked),
    chosen as (
      select org_id, digest from (
        select org_id, digest, sum(size) over (order by used_at, org_id, digest) - size as before from candidate) c
      where c.before < ${SWEEP_MEMBERS})
    delete from fence_set f using chosen
    where f.org_id = chosen.org_id and f.digest = chosen.digest`;
  return gone.count;
}

/** Sweep through this pool when it has not this hour. */
async function sweepWhenDue(sql: Sql): Promise<void> {
  const last = swept.get(sql);
  if (last !== undefined && now() - last < SWEEP_EVERY_MS) return;
  swept.set(sql, now());
  try {
    await sweepFenceSets(sql);
  } catch {
    // swallowed: a sweep deletes only sets nobody names; one that failed leaves them to the next hour's.
  }
}

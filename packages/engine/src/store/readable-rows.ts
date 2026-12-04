import type { TransactionSql } from "postgres";

/**
 * The projection writer: replace a principal's readable collections in one org with `containers`, and remember an
 * empty answer. The fence joins `readable_container` by principal on every read, so a build writes rows for the
 * principals it reads as. `principal` is the id as the projection stores it (`sanitizeId`'s output): every reader keys
 * by that id, so a row written under a raw id is never read. A principal id is not unique across orgs, so every
 * statement is scoped to this org.
 *
 * A rewrite writes only what changed. Deleting every row and inserting the set again made each refresh rewrite the
 * whole set, and almost every refresh finds the set it already holds, so the projection was the database's largest
 * writer for no change. The rows the new set no longer names are deleted and only the ones it adds are inserted, in
 * the same transaction and under the caller's lock: what the table holds when it commits is exactly `containers`, as
 * before, and an unchanged set writes no row.
 */
export async function writeProjection(
  trx: TransactionSql,
  orgId: string,
  principal: string,
  containers: string[],
): Promise<void> {
  if (containers.length === 0) {
    await trx`
      delete from readable_container
      where principal_id = ${principal} and org_id = ${orgId}`;
    await trx`
      insert into readable_container_empty (org_id, principal_id, checked_at)
      values (${orgId}, ${principal}, now())
      on conflict (org_id, principal_id) do update set checked_at = now()`;
    return;
  }
  const wanted = [...new Set(containers)];
  await trx`
    delete from readable_container
    where principal_id = ${principal} and org_id = ${orgId}
      and container <> all(${wanted}::text[])`;
  await trx`
    insert into readable_container (principal_id, container, org_id)
    select ${principal}, c, ${orgId} from unnest(${wanted}::text[]) as c
    where not exists (
      select 1 from readable_container r
      where r.org_id = ${orgId} and r.principal_id = ${principal} and r.container = c)
    on conflict (org_id, principal_id, container) do nothing`;
  await trx`
    delete from readable_container_empty where org_id = ${orgId} and principal_id = ${principal}`;
}

/**
 * One container added to a reader's rows in one org, and its empty answer forgotten: what a load writes the first
 * time it sees a container, so a load of n containers writes n rows, never n sets.
 */
export async function addReadable(
  trx: TransactionSql,
  { orgId, reader, container }: { orgId: string; reader: string; container: string },
): Promise<void> {
  await trx`
    insert into readable_container (principal_id, container, org_id)
    values (${reader}, ${container}, ${orgId})
    on conflict (org_id, principal_id, container) do nothing`;
  await trx`
    delete from readable_container_empty where org_id = ${orgId} and principal_id = ${reader}`;
}

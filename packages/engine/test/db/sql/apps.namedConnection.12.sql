-- apps.namedConnection, found by its text
-- parameters: 3
-- read by: one collection; one collection, the list view; a reader naming one they read and one they cannot
-- plan on Postgres 17: Unique > Sort > Hash Join (Seq Scan on event_log, Hash > ProjectSet > Result, Seq Scan on container_parent)


    select distinct on (e.container) e.container, case when exists (
      select 1 from container_parent cp
      where cp.org_id = "e".org_id and cp.child = "e".container and not (cp.parent = any($1::text[]))
    ) then null else "e".connection_id::text end as "connectionId"
    from event_log e where e.org_id = $2 and e.container in (select unnest($3::text[]))
    order by e.container, e.id

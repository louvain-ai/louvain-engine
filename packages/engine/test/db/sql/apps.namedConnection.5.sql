-- apps.namedConnection, found by its text
-- parameters: 18
-- under: set local statement_timeout = 15000; set local jit = off; set local plan_cache_mode = force_custom_plan
-- read by: the list view over a range nothing matches; a reader's list view, every page
-- plan on Postgres 17: Sort > Aggregate > Sort > Subquery Scan > Limit (Seq Scan on readable_container, Seq Scan on readable_container, Result (Sort > Hash Join (Seq Scan on event_log, Hash > Hash Join (Seq Scan on event_log, Hash > Hash Join (Seq Scan on source_revision, Hash > Seq Scan on source_document))), Seq Scan on container_parent > Seq Scan on readable_container))

select app, "connectionId", count(*)::int as count from (
    select coalesce(r.presentation->>'service',
  coalesce($1::jsonb ->> d.connector, d.connector)) as app, case when exists (
      select 1 from container_parent cp
      where cp.org_id = "ce".org_id and cp.child = "ce".container and not (cp.parent = any(array(select r from "readable_set"($2, $3) r )))
    ) then null else "ce".connection_id::text end as "connectionId"
    from source_document d join source_revision r on r.event_id = d.current_event_id
  join event_log e on e.id = r.event_id
  join event_log ce on ce.id = d.current_event_id
  cross join lateral (select d.id, d.series_key, d.current_modified_at as modified_at) lead_row where d.org_id = $4 and e.org_id = $5 and ce.org_id = $6
    and e.container = any(array(select r from "readable_set"($7, $8) r )) and ce.container = any(array(select r from "readable_set"($9, $10) r ))
    and true and true 
    and d.id = any($11::text[])
    
    
    
    
    
    
     
    and ($12::date is null or d.current_modified_at >= ($13::date::timestamp at time zone $14)) and ($15::date is null or d.current_modified_at < (($16::date + 1)::timestamp at time zone $17)) 
    order by d.current_modified_at desc, d.id asc limit $18) t
    group by app, "connectionId" order by count(*) desc, app, "connectionId"

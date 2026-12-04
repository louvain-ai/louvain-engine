-- filter.dateWindow, found by its text
-- parameters: 22
-- under: set local statement_timeout = 15000; set local jit = off; set local plan_cache_mode = force_custom_plan
-- read by: the list view over a range nothing matches; a reader's list view, every page
-- plan on Postgres 17: Aggregate > Limit (Seq Scan on readable_container, Seq Scan on readable_container, Sort > Hash Join (Seq Scan on event_log, Hash > Hash Join (Seq Scan on event_log, Hash > Hash Join (Seq Scan on source_revision, Hash > Seq Scan on source_document))))

select count(*)::int as count from (
    select 1 from source_document d join source_revision r on r.event_id = d.current_event_id
  join event_log e on e.id = r.event_id
  join event_log ce on ce.id = d.current_event_id
  cross join lateral (select d.id, d.series_key, d.current_modified_at as modified_at) lead_row where d.org_id = $1 and e.org_id = $2 and ce.org_id = $3
    and e.container = any(array(select r from "readable_set"($4, $5) r )) and ce.container = any(array(select r from "readable_set"($6, $7) r ))
    and true and true 
    and d.id = any($8::text[])
    
    
    
    
    
    
     
    and ($9::date is null or d.current_modified_at >= ($10::date::timestamp at time zone $11)) and ($12::date is null or d.current_modified_at < (($13::date + 1)::timestamp at time zone $14)) and (cardinality($15::text[]) = 0
      or coalesce(r.presentation->>'service',
  coalesce($16::jsonb ->> d.connector, d.connector)) = any($17::text[]))
    and ($18 = '' or case when exists (
      select 1 from container_parent cp
      where cp.org_id = "ce".org_id and cp.child = "ce".container and not (cp.parent = any(array(select r from "readable_set"($19, $20) r )))
    ) then null else "ce".connection_id::text end = $21)
      
    order by d.current_modified_at desc, d.id asc limit $22) t

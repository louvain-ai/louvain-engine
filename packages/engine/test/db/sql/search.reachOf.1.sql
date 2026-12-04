-- search.reachOf, found by its text
-- parameters: 3
-- under: set local statement_timeout = 15000; set local jit = off; set local plan_cache_mode = force_custom_plan
-- read by: one collection; one collection, the list view; a reader naming one they read and one they cannot; listing: a collection, every page; listing by staff: a collection, every page; listing by staff: inside a hidden collection
-- plan on Postgres 17: Aggregate > Sort > Nested Loop (Seq Scan on event_log, Limit > Seq Scan on source_document)


      select coalesce(array_agg(distinct d.id) filter (where d.id is not null), '{}') as ids
      from event_log ev left join lateral (
        select d.id from source_document d where d.current_event_id = ev.id and d.org_id = $1 limit 1
      ) d on true
      where ev.org_id = $2 and ev.container = any($3::text[])

-- search.reachOf, found by its text
-- parameters: 3
-- under: set local statement_timeout = 15000; set local jit = off; set local plan_cache_mode = force_custom_plan
-- read by: one collection; one collection, the list view; a reader naming one they read and one they cannot; listing: a collection, every page; listing by staff: a collection, every page; listing by staff: inside a hidden collection
-- plan on Postgres 17: Aggregate > Limit > Seq Scan on event_log


      select count(*)::int as events from (
        select 1 from event_log
        where org_id = $1 and container = any($2::text[])
        limit $3) t

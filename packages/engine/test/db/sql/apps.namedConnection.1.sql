-- apps.namedConnection, found by its text
-- parameters: 11
-- under: set local statement_timeout = 15000; set local jit = off; set local plan_cache_mode = force_custom_plan
-- read by: one collection; one collection, the list view; a reader naming one they read and one they cannot
-- plan on Postgres 17: Nested Loop (Nested Loop (Hash Join (Seq Scan on source_revision, Hash > Seq Scan on source_document), Index Scan on event_log using event_log_pkey), Index Scan on event_log using event_log_pkey, Seq Scan on event_log > Seq Scan on container_parent, Seq Scan on event_log, Seq Scan on injection_flag)


      select d.id, r.event_id as "versionId", coalesce(r.presentation->>'service',
  coalesce($1::jsonb ->> d.connector, d.connector)) as app,
  (select case when exists (
      select 1 from container_parent cp
      where cp.org_id = "x".org_id and cp.child = "x".container and not (cp.parent = any($2::text[]))
    ) then null else "x".connection_id::text end from event_log x where x.id = d.current_event_id) as "connectionId",
  r.title, r.kind, r.author, r.location, r.url, r.modified_at as "sourceUpdatedAt",
  (select case when x.occurred_at = r.modified_at then x.occurred_precision end
    from event_log x where x.id = r.event_id) as "datePrecision",
  r.indexed_at as "indexedAt", r.metadata_status as "metadataStatus",
  d.origin_key as "originKey", d.org_id::text as "orgId",
  null as "occursAt", false as held,
  d.series_key as "seriesKey",
  coalesce(r.presentation #>> '{document,via}' = any($3::text[]), false) as generated,
  r.presentation #>> '{document,via}' as via, r.presentation #>> '{document,agent}' as "generatedAgent",
  r.presentation #>> '{document,onBehalfOf}' as "generatedOnBehalfOf",
  (select x.marker from injection_flag x
    where x.event_id = r.event_id and x.org_id = d.org_id) as "instructionMarker",
        left(r.content, $4) as opening, length(r.content) > $5 as long from source_revision r join source_document d on d.id = r.source_id
  join event_log e on e.id = r.event_id
  join event_log ce on ce.id = d.current_event_id
      where d.org_id = $6 and e.org_id = $7 and ce.org_id = $8
    and e.container = any($9::text[]) and ce.container = any($10::text[])
    and true and true and r.event_id = d.current_event_id and d.id = any($11::text[])

-- resolve.documentOf, found by its text
-- parameters: 16
-- read by: reading a short document; reading a long document; reading a revised document; reading an earlier version; a reader opening a hidden document; a reader opening a document that does not exist
-- plan on Postgres 17: Limit > Append (Nested Loop (Nested Loop (Nested Loop (Nested Loop (Hash Join (Seq Scan on event_log, Hash > Seq Scan on source_document), Index Scan on event_log using event_log_pkey), Index Scan on source_revision using source_revision_pkey), Index Only Scan on readable_container using readable_container_pkey), Index Only Scan on readable_container using readable_container_pkey), Nested Loop (Nested Loop (Nested Loop (Nested Loop (Hash Join (Seq Scan on source_document, Hash > Seq Scan on source_revision), Seq Scan on event_log), Index Scan on event_log using event_log_pkey), Seq Scan on readable_container), Index Only Scan on readable_container using readable_container_pkey))


    (select d.id as "documentId", r.event_id as "recordId"
      from source_revision r join source_document d on d.id = r.source_id
  join event_log e on e.id = r.event_id
  join event_log ce on ce.id = d.current_event_id where d.org_id = $1 and e.org_id = $2 and ce.org_id = $3
    and e.container in (select r from "readable_set"($4, $5) r ) and ce.container in (select r from "readable_set"($6, $7) r )
    and true and true and d.id = $8 and r.event_id = d.current_event_id)
    union all
    (select d.id as "documentId", r.event_id as "recordId"
      from source_revision r join source_document d on d.id = r.source_id
  join event_log e on e.id = r.event_id
  join event_log ce on ce.id = d.current_event_id where d.org_id = $9 and e.org_id = $10 and ce.org_id = $11
    and e.container in (select r from "readable_set"($12, $13) r ) and ce.container in (select r from "readable_set"($14, $15) r )
    and true and true and r.event_id = $16)
    limit 1

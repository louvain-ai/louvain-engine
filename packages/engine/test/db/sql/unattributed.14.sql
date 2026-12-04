-- unattributed, found by its text
-- parameters: 3
-- read by: one collection; one collection, the documents; a reader naming one they read and one they cannot
-- plan on Postgres 17: Hash Join (Seq Scan on event_log, Hash > ProjectSet > Result)


    select id from event_log
     where org_id = $1 and id = any($2::text[])
       and container in (select unnest($3::text[]))

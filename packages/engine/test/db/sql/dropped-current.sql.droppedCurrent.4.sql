-- dropped-current.sql.droppedCurrent, found by its text
-- parameters: 13
-- under: set local statement_timeout = 15000; set local jit = off; set local plan_cache_mode = force_custom_plan
-- read by: a plain question; a question sharing no word with its answer; words two near-duplicates share; words from inside a long document; a revised document's current words; a fact deep in a long document, in other words; a query and the person's question; a search leaving out what was shown; after a date; before a date; between two dates; the ranked view, every page; a matched search paged to its end; the vector leg; the two legs fused; the vector leg, by meaning; the documents, fused; the documents, reranked; long and short documents, reranked; as known on a day; a word in no document; the scored stages: a question; the scored stages: a title; the scored stages: a dated search; a reader's search for what only others read; a reader's search for a word only a hidden document holds; a reader's documents, reranked; a reader's ranked view, every page; a reader's vector leg; search by staff: inside a hidden collection
-- plan on Postgres 17: Limit > Nested Loop (Index Scan on passage using passage_vector_dropped_idx > Hash Join (Seq Scan on event_log, Hash > Hash Join (Index Scan on event_log using event_log_record_key_idx > Seq Scan on readable_container, Hash > Seq Scan on passage), Index Scan on event_log using event_log_record_key_idx > Seq Scan on readable_container), Seq Scan on readable_container)


        select 1 as one from passage p
         where p.org_id = $1 and p.vector_dropped_at is not null
           and (p.superseded_valid_from > $2
                -- sql-shape: only dropped passages, through the partial index that lists them, limit 1
                
                -- sql-shape: only dropped passages, through the partial index that lists them, limit 1
                )
           and p.org_id = $3 and p.container in (select r from "readable_set"($4, $5) r )
    and p.occurred_at <= $6
    and (not p.record_has_newer or not exists (
      select 1 from event_log e
       where e.id = p.event_id and e.org_id = $7 and e.record_key is not null
         and (e.has_newer and exists (
      select 1 from event_log r2
       where r2.org_id = e.org_id and r2.connector = e.connector and r2.workspace = e.workspace
         and r2.record_key = e.record_key and (coalesce(r2.version_rank, r2.occurred_at), r2.id)
    > (coalesce(e.version_rank, e.occurred_at), e.id)
         and (
           (e.kind in ('message', 'file') and r2.kind in ('message', 'file'))
           or (e.kind = 'record.change' and r2.kind = 'record.change'
             and r2.connection_id = e.connection_id
             and exists (
               select 1 from event_log m
                where m.connection_id = e.connection_id and m.record_key = e.record_key
                  and m.kind = 'record.change' and m.org_id = e.org_id
                  and exists (select 1 from (select r from "readable_set"($8, $9) r ) v(c) where v.c = m.container offset 0)
                  
                  and jsonb_exists_any(m.body -> 'presentation', $10::text[]))))
         and exists (select 1 from (select r from "readable_set"($11, $12) r ) v(c) where v.c = r2.container offset 0)
         and r2.occurred_at <= $13
         
         and exists (select 1 from passage p2 where p2.event_id = r2.id)))
       -- Per row, never hashed: without offset 0 the planner hashes this subquery over every flagged record and keyed
       -- version in the org, a cost that grows with the store instead of the page.
       offset 0))
    
    
    
    
    
    
    
         limit 1

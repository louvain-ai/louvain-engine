-- first-passages.sql.firstPassages, found by its text
-- parameters: 8
-- read by: the keyword mode
-- plan on Postgres 17: Unique (Result, Seq Scan on readable_container, Sort > Seq Scan on passage (Seq Scan on event_log, Seq Scan on event_log, Function Scan))


    select distinct on (event_id) id::text, event_id, seq, text, container, author, relayed, occurred_at,
      (select g.occurred_precision from event_log g
        where g.org_id = passage.org_id and g.id = passage.event_id) as occurred_precision,
      -- A document an agent wrote, read whole, keeps the mark its passages carry.
      exists (select 1 from event_log g where g.org_id = passage.org_id and g.id = passage.event_id
            and g.body #>> '{presentation,document,via}' = any($1::text[])) as generated,
      -- Read as reference by the build's one reading, which referenceRead asks too.
      exists (select 1 from event_log g
              where g.org_id = passage.org_id and g.id = passage.event_id
                and coalesce('knowledge'::text, 'reference') <> 'knowledge') as reference
      from passage
     where org_id = $2
       and container = any(array(select r from "readable_set"($3, $4) r ))
       and event_id = any($5::text[])
      and occurred_at <= $6
      and text ~ '[0-9]'
     order by event_id,
      coalesce(strpos(regexp_replace(text, '\s+', ' ', 'g'), (select regexp_replace(f.fragment, '\s+', ' ', 'g')
      from unnest($7::text[], $8::text[]) as f(event_id, fragment) where f.event_id = passage.event_id)) > 0,
      false) desc,
      seq

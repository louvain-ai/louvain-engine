-- readable-rows.addReadable, found by its text
-- parameters: 3
-- read by: loading the corpus
-- plan on Postgres 17: ModifyTable on readable_container > Result


    insert into readable_container (principal_id, container, org_id)
    values ($1, $2, $3)
    on conflict (org_id, principal_id, container) do nothing

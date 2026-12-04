-- 0.2.0 to 0.3.0: the engine's host answers who may read what as a relation, `readable_set(org,
-- reader)`, which every fenced statement joins. It reads the projection the release before wrote.
create or replace function readable_set(p_org uuid, p_principal text) returns setof text
language sql stable parallel safe as $$
  select r.container from readable_container r
  where r.org_id = p_org and r.principal_id = p_principal
$$;

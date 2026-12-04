-- 0.2.0 to 0.3.0: a reader's readable set is sent once and then named by its digest. Two tables hold each set and
-- its members, and two functions make and check a digest. Added empty: the first read after the upgrade stores its set.
create table if not exists fence_set (
  org_id uuid not null references org (id) on delete cascade,
  digest bytea not null check (octet_length(digest) = 32),
  size integer not null check (size > 0),
  used_at timestamptz not null default now(),
  primary key (org_id, digest)
);
create index if not exists fence_set_used_at_idx on fence_set (used_at);

create table if not exists fence_set_member (
  org_id uuid not null,
  digest bytea not null,
  container text not null,
  primary key (org_id, digest, container),
  foreign key (org_id, digest) references fence_set (org_id, digest) on delete cascade
);

-- The digest of a set as its writer orders it: sha256 over each member's UTF-8 length (4 bytes, big-endian) then its
-- bytes, so no two different sets encode alike. `read/fence-set.ts` computes the same in Node.
create or replace function fence_set_digest(members text[]) returns bytea
language sql immutable strict parallel safe as $$
  select sha256(coalesce(string_agg(int4send(octet_length(c)) || textsend(c), ''::bytea order by o), ''::bytea))
  from unnest(members) with ordinality as u (c, o)
$$;

-- The gate every stored-set read carries, a one-time filter: true when the set is held, else an error naming its
-- digest (a hash, never a container), so a collected set fails the statement instead of reading nothing.
create or replace function fence_set_held(org uuid, set_digest bytea) returns boolean
language plpgsql stable parallel safe as $$
begin
  if not exists (select 1 from fence_set where org_id = org and digest = set_digest) then
    raise exception 'fence set not held' using errcode = 'LVF01', detail = encode(set_digest, 'hex');
  end if;
  return true;
end
$$;

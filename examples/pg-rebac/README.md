# Permissions from SpiceDB, with pg_rebac

The same search as two people, each fenced by SpiceDB: the engine's readable set comes from
[pg_rebac](https://github.com/louvain-ai/pg_rebac) (`@louvain/engine-pg-rebac`) instead of `engine.config.ts`'s grants.

- **handbook** is read by everyone in the group `all-staff` (alice and bob);
- **payroll** is read by alice alone;
- **mallory** was never granted anything.

```sh
examples/pg-rebac/run.sh
```

It runs `./engine up`, lays SpiceDB, pg_rebac's SQL and rebacd over the engine's own Compose stack (`compose.yml`),
loads the two collections and runs `demo.ts`, which writes the relationships with `rebac.write`, waits for rebacd to
relay them, and searches "salary review" as each person:

```text
"salary review" as alice (org 527b7c27):
  1. salary-bands-2027
  2. payroll-cut-off
  3. annual-pay-review

"salary review" as bob (org 527b7c27):
  1. annual-pay-review

"salary review" as mallory (org 527b7c27):
  (nothing this person may read)
```

The first person to search is looked up through rebacd (pg_rebac's `RB404`, never asked), and read again. If rebacd
stops, pg_rebac refuses every read within five seconds (`RB503`), and the search fails with `PermissionsUnavailable`
instead of returning less (the package's database tests show it through the engine's fence).

Both halves are pg_rebac 0.3.0: rebacd is its release image, pinned by digest in `compose.yml`, and the SQL is the
v0.3.0 tag's SQL file (`PG_REBAC_REF` pins the commit). rebacd follows SpiceDB's Watch (pg_rebac's default),
so a relationship removed straight in SpiceDB is narrowed as it is delivered. If the stream drops, a reader looked up
since keeps reading, and everyone else is refused (`RB503`, hint `rebac_watch`) once the five-second grace has passed;
the resolver then looks that reader up once and reads again. A grant to a group (`handbook` here) is held once by its
grant node and read by every member through it.

rebacd's `/lookup` takes a bearer token (`lookup_token_env` in `rebac.toml`; the example's throwaway is in
`compose.yml`), which `demo.ts` passes to the resolver as `lookupToken`.

**Upgrading an earlier run** (pg_rebac 0.1 or 0.2): run `run.sh` again. It rebuilds the SQL image at the new commit,
pulls the new rebacd, stops the old one, re-runs pg_rebac's SQL file (idempotent: it adds what 0.3.0 needs and keeps
every row) and then starts the new rebacd. The first 0.3 install forces a full sweep and has rebacd re-read the relationships of every `tenant`
once, which moves group grants under their nodes; reads stay correct meanwhile on the rows already projected. From 0.1, the
first start also records a Watch gap, so every set looked up before it is refused (`RB503`, hint `rebac_watch_gap`)
until it is re-projected; meanwhile the resolver looks each reader up once, as for a set past the freshness bound, so
a search still answers. The engine's own schema is unchanged: no `./engine reindex` is needed.

To stop the example's services, then the engine's:

```sh
export LOUVAIN_PG_PASSWORD="$(cat .engine/db-password)" LOUVAIN_SIDECAR_TOKEN="$(cat .engine/sidecar-token)"
docker compose --env-file /dev/null -f docker-compose.yml -f examples/pg-rebac/compose.yml stop spicedb rebacd
./engine down
```

What it shows, and what it does not: the fence is the engine's own, every read, with SpiceDB deciding who reads which
container. The demo binds the resolver in its own process (`demo.ts`); a server of yours binds it the same way in the
entry that builds its engine.

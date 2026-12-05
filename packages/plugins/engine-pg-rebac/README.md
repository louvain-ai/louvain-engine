# engine-pg-rebac

The engine's readable set from [pg_rebac](https://github.com/louvain-ai/pg_rebac): who may read what is SpiceDB's
answer, projected into Postgres by pg_rebac's daemon, `rebacd`, and read with `rebac.readable_set`. Use it when your
access rules already live in SpiceDB, or should, instead of the flat grants in `engine.config.ts`.

It is a host binding, not a plugin a configuration names: the readable set decides sight, so an entry binds it in
code, once, for the engine it builds.

```ts
import { createEngine, embedderFor, openStore, settingsOf, storeSettings } from "@louvain/engine";
import { pgRebac } from "@louvain/engine-pg-rebac";

const store = openStore(process.env.DATABASE_URL, storeSettings);
const host = { readableSet: pgRebac(store.sql, { tenantOf: (orgId) => orgId, lookup: "http://rebacd:7341" }) };
const engine = createEngine({ store, embedder: embedderFor(host), plugins, host, settings: settingsOf(undefined) });
```

- `tenantOf` (required) maps the engine's org to the pg_rebac `tenant` its relationships are written in. There is no
  default: a guess at whose relationships these are would be a wider read.
- `lookup` is rebacd's address. A reader pg_rebac was never asked about is looked up there once, then read again.
  Without it, such a reader fails closed.
- `lookupTimeoutMs` bounds that lookup (default 5000).
- `principalOf` names what a reader reads as in pg_rebac (the reader's own name unless given). Where pg_rebac
  projects more than one subject type (`subject_type = 'user,key'`), a host names a reader's type here: a reader
  `key-01K` mapped to `key:01K` reads as SpiceDB's `key:<t>/01K`.
- `lookupToken` is the bearer token rebacd requires when its `lookup_token_env` names one (pg_rebac 0.3.0). Without
  it such a daemon answers 401, and the read is unavailable.

A reader reads as their reader name, SpiceDB's `user:<t>/<name>`, and a container is the engine's own id
(`ingest/<collection>/<folder>`), written as `container:<t>/<id>`, where `<t>` is what `tenantOf` gives.

## Joined, not listed, on one pool for every org

The resolver answers a reader who may read something with the relation `rebac.readable_set(<reader>)`, naming the
reader's `rebac.tenant` as its setting, and every fenced statement the engine sends joins it: the set never leaves
Postgres. The engine sets `rebac.tenant` in each such statement, local to its transaction and before pg_rebac's function
runs, and checks it in every row the function yields. One pool therefore serves every org, and nothing is set on the
connection: a database URL needs no `?rebac.tenant=`, and a session that holds one is never what a read is answered by.
A host serving many orgs from one database maps each org to its own with `tenantOf`.

The answer comes from one statement, which sets `rebac.tenant` for itself and runs `rebac.breadth`, pg_rebac's own check,
so the three answers below hold unchanged.

## Three answers, never confused

| pg_rebac says | The resolver | The read |
| --- | --- | --- |
| A set | the set | fenced to it |
| Asked, and nothing (an empty set, a retired reader) | `[]` | reads nothing |
| Never asked (`RB404`) | asks rebacd once, then reads again; still unknown, `ReaderNotProjected` | fails |
| Too old (`RB503`, hint `rebac_not_fresh`: past pg_rebac's freshness bound; `rebac_watch_gap`: looked up before Watch last lost its position, pg_rebac 0.2.0; or `rebac_watch`: looked up before a dropped Watch stream's grace ran out, pg_rebac 0.3.0) | asks rebacd once, then reads again; still old, `PermissionsUnavailable` | fails |
| Unavailable (any other `RB503`: a daemon not beating, a schema change being rebuilt, a grant node unavailable or over its cap, a cap, a lookup SpiceDB could not answer) | `PermissionsUnavailable` | fails |

A failed read is a failed tool call, never an empty page. Any other error (a missing `rebac.tenant` is `RB400`) is thrown as
it came. `rebac.tenant` is set with `set_config(..., true)`, local to the statement's own transaction, so a pooled
connection never carries it to the next read.

`rebac.breadth` runs first: it always runs pg_rebac's check, so a reader who may read nothing is told by that check and
never by an empty scan. The engine's own vector leg decides its scan from the fenced set it holds; the breadth is not
passed on.

## Tests

`pnpm test` runs the three answers against a stand-in pool. `pnpm test:db`, with `TEST_AUTH_DATABASE_URL` naming a
Postgres server with pgvector, runs them on pg_rebac's own SQL, the release asset `test/db/database.ts` pins (0.3.0;
fetched, or the file `PG_REBAC_SQL` names, checked against its digest either way), and through the
engine's fence. [`examples/pg-rebac`](../../../examples/pg-rebac) runs the whole stack: SpiceDB, rebacd and two people
seeing different results.

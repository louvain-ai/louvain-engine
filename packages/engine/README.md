# @louvain/engine

The engine package: hybrid search over documents held in Postgres, served to AI agents over MCP. It depends on no
plugin and reads no configuration file: the commands `./engine` runs live in `packages/cli`, which loads
`engine.config.ts`, starts its plugins and hands them to the engine:

| Command | Entry | What it does |
| --- | --- | --- |
| `./engine ingest <source> --<field> …` | `packages/cli/src/ingest.ts` | Runs a source the configuration names, its request's fields as flags: `folder` keeps a collection in step with a folder, `records` loads items from a JSON Lines file. |
| `./engine search "<words>"` | `packages/cli/src/search.ts` | Prints the matching documents, best first. |
| `./engine up` | `packages/cli/src/serve.ts` | Serves the search and read tools over MCP with one token (`src/server/serve.ts`), and takes items at `/ingest` with another. |

All three ways in (`folder`, `records`, and the HTTP door `http`) are shipped ingest sources (`src/plugins/`), and their items go through the one ingest
(`src/ingest/ingest.ts`). It adds a new key, leaves an unchanged one alone, replaces an updated one and withdraws a
removed one (`src/ingest/withdraw.ts`). `listRecords(engine, { orgId, collection?, after?, limit?, text? })` pages
loaded records in key order for operators (beside `ingestFrom` and `deleteOrg`), and search, lookup and read results
carry `collection` for every document loaded into one. `startToolServer` accepts `readerOf`, `writerOf`, `ingested`,
`orgs`, `host`, and `port` for multi-org hosts, serves configured `tools` plugins and `louvain_ask` (when an answerer is
ready) over MCP (gating `scope: "write"` tools to same-org writers), and meters metered tools and content-carrying door
ingests through `Host.meter`.

The package carries the engine's schema in its build: `engineSchema()` returns the SQL an empty database is loaded
with, at this package's version, for a host that makes its own databases rather than running `./engine up`.

A layer built on the engine imports by named entry point: `@louvain/engine/fence` (permission fence, `ReadContext`,
`Instant`, store handle and versions), `@louvain/engine/search` (passage search, leg contracts, embeddings, keyword
index), `@louvain/engine/records` (whole-revision reads, windows, conversations and precision), and
`@louvain/engine/ask` (ask deadline, abort and phase context). `@louvain/engine/open-host` exports `openHost` and
`openReadableSet` for standalone installs.

`./engine help` lists every command, [Architecture](../../docs/architecture.md) maps the code, and the repository's
`README.md` describes the tools.

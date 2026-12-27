# Changelog

Every notable change to this project is recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Until 1.0.0, a minor version may change a command, a
tool's output or the configuration; its entry says how.

## [Unreleased]

### Added

- **Four named layer doors on `@louvain/engine`: `fence`, `search`, `records`, and `ask`** (plus nine pure text helpers
  in `@louvain/engine-core`). What a layer built on the engine needs to write its own fenced reads over the engine's
  store, grouped by role: `@louvain/engine/fence` (`fence`, `narrow`, `readsNothing`, `readContextOf`, `fenced`,
  `readableRows`, `bounded`, `Instant`, stored-set helpers, `Queryable`, `UUID`, versions), `@louvain/engine/search`
  (`Evidence`, `Speaker`, embedder, passage search and leg contracts, query vectors, keyword index),
  `@louvain/engine/records` (`readRevision`, `revisionSummaries`, `revisionWindow`, `relatedRevisions`,
  `conversationOf`, `precisionsOf`), and `@louvain/engine/ask` (deadline, abort, settings and phase context). Like the
  main door, none opens anything while it loads. `openReadableSet` joins `openHost` on `@louvain/engine/open-host`.

- **A Python version of the example agent**, `examples/agent/agent.py`: the same steps as `agent.ts` with only the
  standard library. From a contribution by @khoap1220-hue.

### Changed

- The sidecars run onnxruntime 1.32.0, tantivy 0.27.0, transformers 5.27.1 and torch 2.16.0. Search results keep their
  order, and an existing keyword index opens as it is. The local reranker never fetches model code as it loads.

### Fixed

- `examples/agent/agent.ts` asked its default question when given one without `--expect`.

## [0.6.0] - 2026-12-05

### Added

- **Many orgs in one database.** A host that serves many workspaces from one database makes an org per workspace and
  names it per request and per ingest; the engine never decides which org a request belongs to, and a single-org
  install names none and reads in `default` as before.
  - `./engine org add <slug>`, `org remove <slug>` and `org list`: one database holds many orgs, each read alone.
    `remove` deletes the org and everything loaded into it (documents, passages, vectors and keyword entries), which is
    how a person's data is erased on request; `default` is never removed. `--org <slug>` on `ingest` and `search`
    names the org a command works in, and a slug that is no org's is refused before anything is read or written.
  - `createOrg(sql, slug)` returns the new org's id (`OrgRefused` for a taken or malformed slug), `orgIdOf(sql, slug)`
    finds one, `listOrgs(sql)` names each, and `deleteOrg(engine.writes, orgId)` removes an org whole: its keyword
    entries, then its row, which every org-keyed table cascades from. The default org is never deleted.
    `missingOrgs(sql, ids)` names the ids that are no org.
  - `startToolServer(engine, state, { readerOf })`: `readerOf` may answer an object of `principal` and `orgId`, and
    that request reads in that org alone. A string still reads in the default org. The `Admitted` and `HostReader`
    types say so.
  - `startToolServer(engine, state, { orgs })` refuses to start when an org it is asked to serve is not in the
    database.
  - `openReading(engine)(reader, orgId?)`, `openTools(engine)(reader, orgId?)` and `openSearch(engine, orgId?)`
    read in the org named; `ingestFrom(…, { orgId })` loads into it (refused when the database does not hold it); and
    `reindexKeywords(writes, orgId?)` rebuilds that org's keyword entries alone.

### Changed

- **A relation's settings are set by the statement that joins it.** `ReadableRelation.settings` used to be required
  of the session; the engine now sets each with `set_config(name, value, true)` in the statement that joins the
  relation, before the function runs, and checks it in every row. `@louvain/engine-pg-rebac` therefore answers with
  `rebac.readable_set` on any pool, its `rebac.tenant` set per statement, and no longer falls back to a list on a pool
  that does not hold it: one pool serves every org, and a database URL needs no `?rebac.tenant=`.
- **`Readers.of` and `Readers.fromHeader` answer an object of `principal` and an optional `orgId`**, not a string, so
  a request carries its org.
  A host that builds its own `Readers` returns the object (an absent `orgId` is the default org).

## [0.5.0] - 2026-12-05

### Added

- **The keyword index as an image.** Each release publishes `services/keyword-index` as `ghcr.io/louvain-ai/bm25`, at
  the release's version, for linux/amd64 and linux/arm64, with an SBOM and provenance, signed keyless with cosign. A
  host that runs the engine from npm no longer builds the sidecar itself to get the keyword leg.
- **The file readers on npm.** `@louvain/reader-text` (plain text and Markdown) and `@louvain/reader-documents` (PDF,
  office and OpenDocument formats, EPUB, RTF, HTML, CSV, mail and more, through `@louvain/doctext`) are published with
  the other libraries, so a host that runs the engine as a library can read files, not only records. Their first
  publish failed at 0.5.0 and again at 0.6.0, so neither is on npm yet; until they are, they run from this
  repository's `packages/plugins/`.

## [0.4.0] - 2026-12-05

### Added

- **`telemetryOf`, `logOf` and `embedderOf`.** `@louvain/engine` exports `telemetryOf(context)`, `logOf(context)` and
  `embedderOf(context)`: the telemetry, the logger and the embedder the engine was built with
  (`createEngine({ telemetry, logger, embedder })`), asked of a read's context. Code that runs above the engine reports
  and embeds through them, so a deployment hands each in once and nothing reaches for a process-wide one. The
  `Telemetry` and `Tags` types are exported with them.
- **Steps, and a redactor.** A `step` plugin kind (`steps` in `engine.config.ts`): every item's words go through each
  configured step, in order, before they are kept. `redact()` (`@louvain/step-redact`) is the first: it replaces email
  addresses, phone numbers, card numbers (Luhn-checked) and any patterns you name with a replacement
  (`[redacted:{name}]` by default), and the ingest's summary counts each by name (`IngestSummary.steps`). A step's key
  is folded into every item's revision, so a changed redactor reads a collection again. The contract is engine-core's
  `Step` (id, version, fingerprint, config, run); a step plugin starts as a step and its settings (`StepPlugin`), and the
  engine binds them (`itemStep`, keyed by `stepKey`).
- **The tool server's address is a setting.** `LOUVAIN_ENGINE_HOST` names the IP address the server listens on, and
  is still `127.0.0.1` when unset. A container sets `0.0.0.0` so the proxy in front of it can reach the server, with no
  port forward of its own; a value that is not an IP address refuses the start.
- **The schema in the package.** `@louvain/engine` carries `db/baseline.sql` in its build, and `engineSchema()` returns
  it: a host that makes its own databases loads the schema of the engine it runs, with no file fetched from the
  repository.
- **`notQuarantined`.** `@louvain/engine` exports `notQuarantined(sql, event)`: the condition a read of a record's
  event adds so that a held record is read, or left out, as the engine's own reads do.
- **Vector spaces.** `@louvain/engine` exports `vectorSpaceFor(context, orgId)` and `queryIn(space, text, orgId)`, the
  space a workspace is searched in and a query embedded in it, with the `VectorSpaces`, `OtherSpace`, `VectorSpace` and
  `ReadEmbedder` types a build that keeps a second space states it with; and `recordEmbeddingSpace(embedder, sql, orgId)`,
  which notes the space a workspace's stored vectors are in.
- **`sanitizeId` and `containerId`.** `@louvain/engine` exports the two functions that spell an id as the engine stores
  it: `sanitizeId(raw)` for a reader or any id, and `containerId(connector, workspace, name)` for a collection. A host
  that names a reader, or code that writes rows beside the engine's, uses them so that both agree on every id.
- **A host's own readers in the tool server.** `startToolServer(engine, state, { readerOf })` takes a function naming
  the reader a token reads as, asked on every request for a token that is neither the engine's own nor a named
  reader's. A deployment that issues and revokes keys while it runs serves them through the engine's own server, with
  its cursors keyed from its token as before, and a revoked key is refused on the next request.
- **A reader's name in pg_rebac.** `pgRebac(sql, { principalOf })` names what each reader reads as in pg_rebac, the
  reader's own name unless given. With pg_rebac projecting more than one subject type, a host reads a reader
  `key-01K` as `key:01K`, SpiceDB's `key:<org>/01K`: the engine's reader names hold no `:`.
- **Which containers a collection is filed under.** An ingest's summary names them (`containers`): every container
  the collection holds once the run is done, in order. A host that states who reads a collection files those
  containers under it without depending on how the engine names a container or which workspace it loaded into.

### Changed

- **`openHost` has its own door.** It is imported from `@louvain/engine/open-host`, and `@louvain/engine` no longer
  exports it: `import { openHost } from "@louvain/engine/open-host"`. The main door now loads nothing of the engine's
  own host, so a deployment that binds a host of its own (its own access rules) can import everything else without a
  resolver that knows none of them ever being loaded. The package exports `.` and `./open-host` and nothing else. This
  changes an import, so it ships in the next minor version.

- **No keyword index is a choice, not an outage.** With `LOUVAIN_BM25_URL` unset, a search finds by meaning and figures
  and a listing by words is empty, as before; the engine now says so once, at the server's start or the first search,
  and no longer logs an error on every listing.

## [0.3.0] - 2026-12-04

### Added

- **On npm.** `@louvain/engine-core`, `@louvain/engine`, `@louvain/engine-pg-rebac` and the packages they depend on,
  `@louvain/doctext`, `@louvain/embeddings` and `@louvain/netguard`, are published at this version. Each is imported by
  its root (`@louvain/doctext` also by `./reading` and `./text`), and each carries this licence and notice.
- **Keyword settings.** `keyword.tiers`, `keyword.variants` and `keyword.exactBoost` in `engine.config.ts` set how the
  keyword index searches, and are sent with every keyword read. The defaults search as 0.2.0 did.
- **`readableOf`.** `@louvain/engine` exports `readableOf(sql, resolver, reader)`: a reader's readable set as its
  host answers it, listed. A relation is checked as a read checks it and its rows are read once; a list is returned
  as given. Code that needs the collections themselves, not a fenced read, asks it.

### Changed

- **The readable set is a relation.** A host's `readableSet` answers with a relation, `{ fn, args, settings? }`: a
  set-returning SQL function the resolver registers in `relations`, and its arguments for one reader. Every fenced
  statement joins it in place, and a list is still accepted from a host that cannot express one. The engine's own host
  answers with `readable_set(org, reader)`; `@louvain/engine-pg-rebac` answers with `rebac.readable_set(reader)` on a
  pool that holds the org's `rebac.tenant`, and with the list on any other pool. A host written for 0.2.0 that returns
  a list keeps working; one that names a function must register it, or the read is refused. A read request resolves
  its reader once.
- **A reader's set is sent once.** The readable set a read is fenced by is stored under its digest the first time it
  is used, and later reads name the digest instead of sending every collection again.
- **An unchanged text is not embedded again.** A record restated as a new version takes its earlier version's vectors
  for every passage whose words did not change.
- **Schema.** `fence_set`, `fence_set_member` and the function `readable_set` are new. An install made by 0.2.0 or 0.1.0 is refused by
  `./engine up` until it is upgraded: run `./engine reindex` once (it applies `db/upgrades/` in one transaction,
  keeping your documents), then `./engine up`.

## [0.2.0] - 2026-11-29

### Added

- **Permissions from SpiceDB.** `@louvain/engine-pg-rebac` (`packages/plugins/engine-pg-rebac`) reads the readable
  set from [pg_rebac](https://github.com/louvain-ai/pg_rebac) 0.3.0, bound in code by the entry that builds the
  engine. It keeps three answers apart: a set; a reader never asked, or whose set is past the freshness bound or was
  looked up before Watch lost its position (`RB503`), looked up once through rebacd and read again; and unavailable,
  which fails the read and is never an empty set. `lookupToken` sends rebacd's bearer token with each lookup.
  The engine's own vector search fences with the set the resolver returns.
- **`examples/pg-rebac`.** SpiceDB, pg_rebac's SQL and rebacd over the engine's own stack, pinned by digest, and the
  same search as alice, bob and mallory (`run.sh`; running it again upgrades an example made with pg_rebac 0.1 or
  0.2).
- **Chat titles.** A chat message with no title of its own is titled by its opening sentence beside its place, with
  mention, link and emoji markup stripped (no model reads it).
- **Instruction markers.** A passage can carry the marker of an instruction its page states about itself, and a search
  reports it as `instructionLike`.
- **Search filters take several values each** (apps, kinds, types, authors), and a build can bind a sent/received
  direction for messages.

### Changed

- **Schema.** `passage` gains `instruction_marker`. An install made by 0.1.0 is refused by `./engine up` until it is
  upgraded: run `./engine reindex` once (it applies `db/upgrades/001-passage-instruction-marker.sql` in one
  transaction, keeping your documents), then `./engine up`.

### Security

- **One name for the sidecars' bearer.** The embedding, keyword and rerank sidecars read their token from
  `LOUVAIN_SIDECAR_TOKEN` alone. A token set under any other `*_SIDECAR_TOKEN` name while that one is empty stops the
  sidecar at start, rather than leaving it running open.

## [0.1.0] - 2026-11-16

The first release: a search engine you run over your own documents, with a permission check on every read and
tools an AI agent calls over MCP.

### Added

- **Install and run.** `./engine up` builds the workspace, makes this install's secrets (never printed), starts
  Postgres with pgvector and the embedding and keyword sidecars with Docker Compose, loads the schema and starts the
  tool server. `ingest`, `search`, `reader`, `reindex`, `status`, `app`, `logs` and `down` cover the rest of an
  install's life.
- **Ingest.** Folders, structured records and an HTTP ingest endpoint (off unless configured). Files are read by
  `reader-documents` (PDF, Word, Excel, PowerPoint, OpenDocument, EPUB, RTF, HTML, CSV, mail) and `reader-text`
  (plain text, Markdown), cut into passages, embedded and indexed for keywords. Running it again on a folder adds
  new files, updates changed ones, moves moved ones and removes deleted ones.
- **Search.** Meaning (vector) and words (BM25) searched together and fused, with an optional reranker: a local
  sidecar (`BAAI/bge-reranker-v2-m3`) or Cohere's Rerank API. A search with no matching document says so
  (`matched: false`) rather than returning the nearest noise.
- **A permission fence on every read.** Each read resolves the reader's readable collections first and applies them
  inside every statement it sends, so no document outside them is ranked, counted or returned.
- **Readers and grants.** `./engine reader add <name>` gives a person or an agent a token of its own, and
  `engine.config.ts` grants each reader collections (`grants: { alice: ["handbook"] }`). A reader reads its granted
  collections and nothing else, over MCP and in the app; the engine's own token reads everything loaded.
- **Agent tools over MCP**, at `/mcp` behind a bearer token: `louvain_search_sources` (rank documents),
  `louvain_lookup_source` (open the document an identifier names) and `louvain_read_source` (read one document whole,
  in pages).
- **A browser app** at `/app/` for searching and asking over the loaded documents.
- **Configuration as code.** `engine.config.ts` names the plugins and their settings; profiles keep separate
  configurations, each with its own corpus and index. Plugins are plain functions: readers, sources, retrievers,
  rerankers, answerers and surfaces. `./engine plugin new <kind> <name>` writes a new reader, source or reranker
  package with a passing test.
- **Safety limits.** Every file is treated as hostile input (regular files only, 32 MB and 1,000,000 characters per
  file, a 60-second deadline per reader); services listen on `127.0.0.1`; no service starts with a default credential.
- **Documentation** in `docs/`: configuration, ingest, search, permissions, the security model, limits, operations
  and how the benchmark figure was measured.

[Unreleased]: https://github.com/louvain-ai/louvain-engine/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/louvain-ai/louvain-engine/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/louvain-ai/louvain-engine/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/louvain-ai/louvain-engine/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/louvain-ai/louvain-engine/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/louvain-ai/louvain-engine/releases/tag/v0.1.0

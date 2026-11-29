# Changelog

Every notable change to this project is recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Until 1.0.0, a minor version may change a command, a
tool's output or the configuration; its entry says how.

## [Unreleased]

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

[Unreleased]: https://github.com/louvain-ai/louvain-engine/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/louvain-ai/louvain-engine/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/louvain-ai/louvain-engine/releases/tag/v0.1.0

/**
 * The engine's one door, `@louvain/engine`: everything a configuration, an entry and a surface take from the engine, and
 * nothing else. Importing it opens nothing and reads nothing from disk: an entry opens its store (`openStore`) and
 * builds its engine (`createEngine`), and nothing this door reaches does I/O while it loads. The engine's own host is
 * behind the second door, `@louvain/engine/open-host`: nothing here loads it.
 */

export { itemLine, summaryLines } from "./cli/ingest-report.js";
export { NoKeywordIndex, PASSES, reindexKeywords } from "./cli/reindex.js";
// Search from a terminal: its arguments, its lines.
export { SEARCH_USAGE, type SearchArgs, searchArgs } from "./cli/search-args.js";
export { type SearchLineHit, searchLine } from "./cli/search-line.js";
export { counted, printable } from "./cli/terminal-text.js";
export { databaseUrl, storeSettings } from "./config/engine.js";
export { departures, type Settings, settingsOf } from "./config/settings.js";
// The bearer a call to one of the engine's own sidecars carries (`LOUVAIN_SIDECAR_TOKEN`), for a caller that runs one beside it.
export { sidecarAuthHeaders } from "./config/sidecar-auth.js";
// The engine, the store it runs on, its settings and its host.
export { createEngine, type Engine, type EngineParts } from "./engine.js";
export { embedderFor } from "./host/embedder.js";
// The telemetry and the logger an engine was given, asked of a read's context: how code above the engine reports.
export { logOf, telemetryOf } from "./host/given.js";
// A text cut into the passages it is written as, under a build's own passage rules.
export { chunk } from "./ingest/cut.js";
export { ingestFrom } from "./ingest/ingest.js";
export { listRecords } from "./ingest/list-records.js";
export { createOrg, deleteOrg, listOrgs, OrgRefused, orgIdOf } from "./ingest/orgs.js";
export { IngestRefused, OriginRefused } from "./ingest/ownership.js";
export type { PassageRules } from "./ingest/passage-rules.js";
// One accepted version of a document, as the engine's writers read it.
export type { Revision } from "./ingest/revision.js";
export { IngestSourceRefused, openSource, sourceNamed } from "./ingest/sources/index.js";
// The id an ingest event carries: a ULID, so a caller that writes events mints them as the engine does.
export { ulid } from "./ingest/ulid.js";
export type { Tags, Telemetry } from "./observability/telemetry.js";
export { figuresRetriever } from "./plugins/retriever-figures/index.js";
export { keywordRetriever } from "./plugins/retriever-keyword/index.js";
export { vectorRetriever } from "./plugins/retriever-vector/index.js";
// The shipped plugins a configuration names: sources, retrievers and the MCP surface.
export { folder } from "./plugins/source-folder/index.js";
export { http } from "./plugins/source-http/index.js";
export { records } from "./plugins/source-records/index.js";
export { mcp } from "./plugins/surface-mcp/index.js";
// The vector space a workspace is searched in: the current one, or another a build keeps for it (`hooks.spaces`).
export type { Embedder as ReadEmbedder } from "./read/embedding.js";
// A reader's readable set as its host answers it, listed: a relation checked and its rows read once, or the list.
// A held record is not a source: the condition every read of a record's event adds, with the handle it reads on.
export { notQuarantined } from "./read/listing/quarantine.js";
export { readableOf } from "./read/relation.js";
export { queryIn, vectorSpaceFor } from "./read/vector-space.js";
export type { OtherSpace, VectorSpace, VectorSpaces } from "./read/vector-space-types.js";
// Ingest: the sources, their file readers, the run and what it prints.
export { fileReaderLane } from "./readers/index.js";
export type { Admitted, HostReader, HostWriter } from "./server/admitted.js";
export { IngestDoorRefused, ingestDoor } from "./server/ingest-route.js";
// Serving: the tool server, its HTTP door, its routes, and the tools it serves.
export { type ServerOptions, ServerRefused, startToolServer } from "./server/main.js";
export type { ToolResult } from "./server/protocol.js";
// Readers: each one's token, made, listed and removed from the terminal.
export { addReader, readerFiles, removeReader } from "./server/reader-files.js";
export { readerTable } from "./server/readers.js";
export { openReading } from "./server/reading.js";
export { RouteClash } from "./server/routes.js";
export { serve } from "./server/serve.js";
export { EngineTokenRefused } from "./server/token.js";
export { openSearch, poolOf } from "./server/tools/run.js";
// The embedder an engine was built with, asked of a read's context or a write's writes.
export { embedderOf } from "./store/embedder.js";
// Which embedding space a workspace's stored vectors are in, noted by whoever stores one.
export { recordEmbeddingSpace } from "./store/embedding-space.js";
// The ids every row and every reader agree on: a host that names a reader or a collection spells it as the engine does.
export { containerId, sanitizeId } from "./store/ids.js";
export { openStore } from "./store/pool.js";
export { engineSchema } from "./store/schema.js";
// A pool or an open transaction: what a read runs on, inside a commit's transaction or outside one.
export type { Queryable } from "./store/sql.js";
export { missingOrgs } from "./store/tenant.js";

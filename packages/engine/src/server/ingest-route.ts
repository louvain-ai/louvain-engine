import {
  firstMalformedTextPath,
  type Host,
  type IngestItem,
  type IngestSource,
  type ItemProblem,
  type Meter,
  type PluginRegistry,
  type WriteRoute,
  type Writing,
} from "@louvain/engine-core";
import { environment } from "../config/environment.js";
import { logOf, telemetryOf } from "../host/given.js";
import { ingestFrom } from "../ingest/ingest.js";
import { IngestRefused } from "../ingest/ownership.js";
import { doorSources, IngestSourceRefused, openSource } from "../ingest/sources/index.js";
import type { IngestSummary, ItemOutcome } from "../ingest/summary.js";
import type { Writes } from "../ingest/writes.js";
import { type FileReaderLane, fileReaderLane } from "../readers/index.js";
import { workspaceIdOf } from "../store/tenant.js";
import type { HostWriter } from "./admitted.js";
import { admitIngest, type MeteredIngest, recordIngestSpent } from "./meter.js";
import type { Readers } from "./readers.js";

/**
 * POST /ingest: a batch of items into a collection, answered item by item, a write route of the server's own table. It
 * is off unless `engine.config.ts` names a source with a door (`http({ token })` or `http()` with `writerOf`). It
 * never reads a file path on disk, checks the writer's collection scope, serialises ingests per org under a server-wide
 * concurrency cap, meters content-carrying items via `Host.meter`, and awaits `ingested` before answering.
 */

export class IngestDoorRefused extends Error {}

/** The configured door: its source, optional token, meter, filing hook, readers lane, and bounds. */
export type IngestDoor = {
  readonly plugins: PluginRegistry;
  readonly writes: Writes;
  readonly name: string;
  readonly token?: string;
  readonly meter?: Meter;
  readonly ingested?: (summary: IngestSummary, writer: HostWriter) => Promise<void>;
  readonly lane: FileReaderLane;
  readonly maxBodyBytes: number;
  readonly maxConcurrency: number;
  readonly runIngest?: typeof ingestFrom;
  readonly defaultOrg?: () => Promise<string>;
};

type DoorEngine = {
  readonly plugins: PluginRegistry;
  readonly writes: Writes;
  readonly host?: Pick<Host, "meter">;
};

type DoorOptions = {
  readonly writerOf?: (token: string) => HostWriter | null;
  readonly ingested?: (summary: IngestSummary, writer: HostWriter) => Promise<void>;
  readonly maxConcurrency?: number;
};

/**
 * The engine's door, or null when no configured source has one; two doors, neither token nor `writerOf`, or a door
 * token that collides with a reader's token refuse the start.
 */
export function ingestDoor(
  engine: DoorEngine,
  readers: Pick<Readers, "of">,
  options: DoorOptions = {},
): IngestDoor | null {
  const { plugins, writes } = engine;
  const [door, ...more] = doorSources(plugins);
  if (!door) return null;
  if (more.length > 0)
    throw new IngestDoorRefused(
      `engine.config.ts opens ${more.length + 1} ingest doors (${[door, ...more].map((d) => d.name).join(", ")}); the server has one.`,
    );
  if (door.token === undefined && !options.writerOf)
    throw new IngestDoorRefused(
      `the "${door.name}" source has no token and no writerOf was given: pass http({ token }) or ServerOptions.writerOf.`,
    );
  if (door.token !== undefined && readers.of(door.token) !== null)
    throw new IngestDoorRefused(
      `the "${door.name}" source's token is a reader's token, which agents hold: give the door its own secret.`,
    );
  const meter = engine.host?.meter;
  return {
    plugins,
    writes,
    name: door.name,
    ...(door.token !== undefined ? { token: door.token } : {}),
    ...(meter ? { meter } : {}),
    ...(options.ingested ? { ingested: options.ingested } : {}),
    lane: fileReaderLane(plugins),
    maxBodyBytes: environment("LOUVAIN_INGEST_MAX_BYTES"),
    maxConcurrency: options.maxConcurrency ?? environment("LOUVAIN_INGEST_CONCURRENCY"),
  };
}

/** The door as the server's write route, serialised per org under a server-wide cap; none when no source opens one. */
export function doorRoutes(door: IngestDoor | null): WriteRoute[] {
  if (door === null) return [];
  const activeOrgs = new Set<string>();
  return [
    {
      method: "POST",
      path: "/ingest",
      needs: "write",
      maxBodyBytes: door.maxBodyBytes,
      handle: (request, write) => handleIngest(door, activeOrgs, { request, write }),
    },
  ];
}

async function handleIngest(
  door: IngestDoor,
  activeOrgs: Set<string>,
  call: { request: Request; write: Writing },
): Promise<Response> {
  const orgKey = call.write.orgId ?? "";
  if (activeOrgs.has(orgKey))
    return refusal(
      429,
      "busy",
      "Another ingest for this organisation is running. Send this again when it has finished.",
    );
  if (activeOrgs.size >= door.maxConcurrency)
    return refusal(429, "busy", "Too many ingests are running at once. Send this again shortly.");
  activeOrgs.add(orgKey);
  try {
    return await answerIngest(door, await call.request.text(), call.write);
  } catch (err) {
    // An ingest that fails is said in the server's log, scrubbed as every line is, and answered 500.
    telemetryOf(door.writes).error("engine.ingest", err);
    logOf(door.writes).error(`ingest failed: ${err instanceof Error ? err.message : String(err)}`);
    return Response.json({ error: "internal" }, { status: 500 });
  } finally {
    activeOrgs.delete(orgKey);
  }
}

/** One batch through the door: validated, collection-checked, metered, ingested, filed, and answered item by item. */
async function answerIngest(door: IngestDoor, body: string, write: Writing): Promise<Response> {
  const parsed = parseBody(body, write);
  if (parsed instanceof Response) return parsed;
  let source: IngestSource;
  try {
    source = openSource(door.plugins, door.name, parsed);
  } catch (err) {
    if (err instanceof IngestSourceRefused) return refusal(400, "invalid_request", err.message);
    throw err;
  }
  if (!allowsCollection(write, source.collection)) return collectionRefused(source.collection);
  const entries = await collectEntries(source);
  const meterCheck = await admitIngest(
    door.meter,
    {
      collection: source.collection,
      entries,
      defaultOrg: () => door.defaultOrg?.() ?? workspaceIdOf(door.writes.sql),
    },
    write,
  );
  if ("refused" in meterCheck) return refusal(402, "usage_capped", meterCheck.refused);
  return executeIngest(door, {
    source: replaySource(source, entries),
    write,
    metered: meterCheck.metered,
  });
}

function parseBody(body: string, write: Writing): unknown {
  let request: unknown;
  try {
    request = JSON.parse(body);
  } catch {
    // swallowed: the caller is told the body is not JSON; nothing of it is echoed.
    return refusal(400, "invalid_json", "The body is not JSON.");
  }
  const unstorable = firstMalformedTextPath(request);
  if (unstorable)
    return refusal(
      400,
      "invalid_text",
      `${unstorable.join(".")} holds a broken character or a NUL, which cannot be stored.`,
    );
  const collection =
    typeof request === "object" && request !== null && "collection" in request
      ? (request as { collection?: unknown }).collection
      : undefined;
  if (typeof collection === "string" && !allowsCollection(write, collection))
    return collectionRefused(collection);
  return request;
}

const DOOR_HOST = {
  files: null,
  removals: "keep" as const,
  takeOver: false,
  removeMany: false,
};

async function executeIngest(
  door: IngestDoor,
  run: {
    readonly source: IngestSource;
    readonly write: Writing;
    readonly metered: MeteredIngest | null;
  },
): Promise<Response> {
  const items: ItemOutcome[] = [];
  const ingest = door.runIngest ?? ingestFrom;
  let summary: IngestSummary | undefined;
  try {
    summary = await ingest(door.writes, run.source, {
      ...DOOR_HOST,
      source: door.name,
      lane: door.lane,
      ...(run.write.orgId !== undefined ? { orgId: run.write.orgId } : {}),
      onItem: (o) => items.push(o),
    });
  } catch (err) {
    if (err instanceof IngestSourceRefused || err instanceof IngestRefused)
      return refusal(400, "invalid_request", err.message);
    throw err;
  } finally {
    const itemsChanged = summary ? summary.changed.added + summary.changed.updated : 0;
    recordIngestSpent(door.meter, run.metered, {
      items: itemsChanged,
      telemetry: telemetryOf(door.writes),
    });
  }
  const filing = await fileContainers(door, summary, run.write);
  if (filing) return filing;
  const { collection, changed, containers } = summary;
  return Response.json({ collection, changed, containers, items });
}

async function fileContainers(
  door: IngestDoor,
  summary: IngestSummary,
  write: Writing,
): Promise<Response | null> {
  if (!door.ingested) return null;
  try {
    await door.ingested(summary, hostWriterOf(write));
    return null;
  } catch (err) {
    telemetryOf(door.writes).error("engine.ingest.filing", err);
    logOf(door.writes).error(
      `ingest filing failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return refusal(
      500,
      "filing_failed",
      "The items were saved, but filing their containers failed.",
    );
  }
}

async function collectEntries(source: IngestSource): Promise<(IngestItem | ItemProblem)[]> {
  const entries: (IngestItem | ItemProblem)[] = [];
  for await (const entry of source.items()) entries.push(entry);
  return entries;
}

const replaySource = (
  source: IngestSource,
  entries: readonly (IngestItem | ItemProblem)[],
): IngestSource => ({
  ...source,
  items: async function* () {
    yield* entries;
  },
});

const allowsCollection = (write: Writing, collection: string): boolean =>
  write.collections === "any" || write.collections.includes(collection);

const collectionRefused = (collection: string): Response =>
  refusal(403, "collection_refused", `This writer may not write to "${collection}".`);

const hostWriterOf = (write: Writing): HostWriter => ({
  principal: write.writer,
  ...(write.orgId !== undefined ? { orgId: write.orgId } : {}),
  collections: write.collections,
});

const refusal = (status: number, error: string, message: string): Response =>
  Response.json({ error, message }, { status });

/**
 * The tool server's start: from the state directory it is handed, the engine's own token and every named reader's;
 * the ingest door its configuration opens; the cursor key from the engine's token; the default org and every org it is
 * asked to serve checked; then
 * `serve()` with the configured surfaces and the engine's reading (its tools, its counts, its answerer), bound per
 * request to the reader a token names, and where everything is said, an absent keyword index among it, once. A token
 * it may not read, or a door set wrong, is a `ServerRefused` in one sentence, never a stack trace.
 */
import type { Server } from "node:http";
import { join, relative } from "node:path";
import type { Started } from "@louvain/engine-core";
import { environment } from "../config/environment.js";
import { serverSettings } from "../config/standalone.js";
import type { Engine } from "../engine.js";
import type { IngestSummary } from "../ingest/summary.js";
import { hooksOf } from "../read/hooks.js";
import { keywordIndexAbsent } from "../read/keyword/absent.js";
import { FileReaderConflict } from "../readers/index.js";
import { missingOrgs, workspaceIdOf } from "../store/tenant.js";
import type { HostReader, HostWriter } from "./admitted.js";
import { type IngestDoor, IngestDoorRefused, ingestDoor } from "./ingest-route.js";
import { type Readers, readersOf, withHostReaders } from "./readers.js";
import { openReading } from "./reading.js";
import { ServerRefused } from "./refused.js";
import { serve } from "./serve.js";
import { EngineTokenRefused, engineToken } from "./token.js";
import type { ToolEngine } from "./tools/run.js";
import { writersOf } from "./writers.js";

export { ServerRefused } from "./refused.js";

/** The server's doors: the engine's own token and every reader's, and the source POST /ingest opens, if any. */
type Doors = { token: string; from: string; readers: Readers; door: IngestDoor | null };

/** What the server runs on: the engine's reads, its plugins, its store and its writes (the ingest door's). */
export type ServedEngine = ToolEngine & Pick<Engine, "writes">;

/**
 * What a host adds to the server. `readerOf` names the reader a token reads as, or null, for a token neither the
 * engine's own nor a named reader's: the host's own readers (keys it issues and revokes at runtime), asked on every
 * request, so a change is in force on the next one with no restart. A reader named alone reads in the default org; a
 * host that serves many orgs from one database names the org with it (an object of `principal` and `orgId`), so the request reads in
 * that org and no other. `orgs` are the orgs it serves from the start: each must exist, or the server does not start.
 */
export type ServerOptions = {
  readonly readerOf?: (token: string) => HostReader | null;
  readonly writerOf?: (token: string) => HostWriter | null;
  /** Awaited after a door ingest commits, before the caller hears: a host that files containers files them here. */
  readonly ingested?: (summary: IngestSummary, writer: HostWriter) => Promise<void>;
  readonly orgs?: readonly string[];
  readonly host?: string;
  readonly port?: number;
};

/** The tool server for this engine, its token kept in `state` (the install's `.engine/`, or a profile's). */
export async function startToolServer(
  engine: ServedEngine,
  state: string,
  options: ServerOptions = {},
): Promise<Server> {
  const { plugins } = engine;
  const configured = serverSettings(engine.settings);
  const host = options.host ?? configured.host;
  const port = options.port ?? configured.port;
  const { toolDeadlineMs } = configured;
  const doors = openDoors(engine, state, options);
  // The engine's cursors are sealed under a key its token makes, so a cursor this server issued outlives a restart.
  hooksOf(engine.context).presentation.keyCursorsFrom?.(doors.token);
  // Fail at start, not at the first call, when the database has no default org or lacks one it is asked to serve.
  await orgsServed(engine, options.orgs ?? []);
  const publicOrigin = environment("LOUVAIN_ENGINE_PUBLIC_ORIGIN")?.trim() || undefined;
  const { token, readers, door } = doors;
  const writers = writersOf(door?.token, options.writerOf);
  const surfaces = plugins.list("surface");
  const settings = { host, port, toolDeadlineMs, token, readers, writers, door, publicOrigin };
  const server = await serve(settings, surfaces, openReading(engine));
  sayWhere(port, doors, surfaces);
  keywordIndexAbsent(engine.context);
  return server;
}

/** The default org and every org in `orgs`, each in the database; else a `ServerRefused` naming those that are not. */
async function orgsServed(engine: ServedEngine, orgs: readonly string[]): Promise<void> {
  await workspaceIdOf(engine.store.sql);
  const missing = await missingOrgs(engine.store.sql, orgs);
  if (missing.length > 0)
    throw new ServerRefused(
      `Louvain Engine did not start. It was asked to serve ${missing.length === 1 ? "an org" : "orgs"} this database does not hold: ${missing.join(", ")}.`,
    );
}

function openDoors(engine: ServedEngine, state: string, options: ServerOptions): Doors {
  try {
    const { token, from } = engineToken({
      env: environment("LOUVAIN_ENGINE_TOKEN"),
      file: join(state, "token"),
    });
    const readers = withHostReaders(readersOf(state, token), options.readerOf);
    const door = ingestDoor(engine, readers, {
      ...(options.writerOf ? { writerOf: options.writerOf } : {}),
      ...(options.ingested ? { ingested: options.ingested } : {}),
    });
    return { token, from, readers, door };
  } catch (err) {
    const unreadable = err instanceof Error && "code" in err;
    if (
      !(
        err instanceof EngineTokenRefused ||
        err instanceof IngestDoorRefused ||
        err instanceof FileReaderConflict ||
        unreadable
      )
    )
      throw err;
    throw new ServerRefused(`Louvain Engine did not start. ${err.message}`);
  }
}

/**
 * Where the server is, its token, and each surface a person opens in a browser: one whose first route anyone may
 * fetch, at that route's path.
 */
function sayWhere(port: number, doors: Doors, surfaces: readonly Started<"surface">[]): void {
  const base = `http://127.0.0.1:${port}`;
  const tokenAt =
    doors.from === "LOUVAIN_ENGINE_TOKEN"
      ? "the LOUVAIN_ENGINE_TOKEN setting"
      : relative(process.cwd(), doors.from);
  const mcp = surfaces.some((s) => s.plugin.routes.some((route) => route.path === "/mcp"));
  console.log(
    `Louvain Engine is listening at ${base}${mcp ? "/mcp" : ""}; its bearer token is in ${tokenAt}.`,
  );
  const named = doors.readers.named;
  if (named.length > 0)
    console.log(
      `It also reads as ${named.join(", ")}, each with a token of its own (./engine reader list).`,
    );
  if (doors.door)
    console.log(
      doors.door.token !== undefined
        ? `It takes items at ${base}/ingest, with the "${doors.door.name}" source's token.`
        : `It takes items at ${base}/ingest, through the host's writerOf.`,
    );
  for (const { name, plugin } of surfaces) {
    const [first] = plugin.routes;
    if (first?.needs === "none" && first.method === "GET")
      console.log(`Its ${name} is at ${base}${first.path.replace(/\*$/, "")}`);
  }
}

/**
 * The engine's own host, `@louvain/engine/open-host`: the second door, beside `@louvain/engine`. An entry that runs the
 * engine alone hands `openHost(sql, grants)` to `createEngine`; it reads the engine's own `readable_set`. It is apart
 * from the main door so that a deployment with access rules of its own, which binds its own host, imports the engine
 * without ever loading a resolver that knows none of them.
 */
export { openHost, openReadableSet } from "./host/standalone.js";

/**
 * The host: who may read what, how sidecars are reached and how acts are metered, a deployment's answers in one type,
 * handed to the engine it builds (`createEngine`). The readable set is REQUIRED, because a default would be a wider read.
 */
import type { Meter } from "./meter.js";

/**
 * A reader's set as a relation: a set-returning SQL function the host registered, and its arguments for one reader.
 * Every fenced query joins it (`container in (select … from fn(…))`): Zanzibar's materialized index, read in place.
 */
export type ReadableRelation = {
  /** The function, schema-qualified or not. Refused unless the resolver's `relations` registers it. */
  readonly fn: string;
  /** Bound as parameters of the function's declared types, never spliced; an object is a `jsonb` one. */
  readonly args: readonly (string | readonly string[] | Readonly<Record<string, string>>)[];
  /** Settings the function reads: the engine sets each where it joins the relation, and checks it there. */
  readonly settings?: Readonly<Record<string, string>>;
};

/** A reader's containers: the relation that yields them, or a list, for a host that cannot express one. */
export type ReadableSet = ReadableRelation | readonly string[];

/** Who may read what. A read's context is made with one resolver and never swaps it. */
export type ReadableSetResolver = {
  /** The containers this viewer may read. A store it cannot reach is a throw, never `[]` and never a default. */
  readableSet(principal: string, orgId: string): Promise<ReadableSet>;
  /** The functions a relation may name, fixed in code by the host; absent, it answers with lists only. */
  readonly relations?: readonly string[];
  /** Records admitted to this viewer whatever their container; `[]` where the host admits none. */
  admitted(principal: string, orgId: string): string[];
};

/**
 * How a deployment reaches a sidecar it does not keep as a plain, always-up HTTP service. Optional: unbound, every
 * sidecar is one, which is what the engine's own Compose file runs: probed for readiness, sent ordinary HTTP, used at
 * the address it was given.
 */
export type SidecarEndpoints = {
  /** Whether a sidecar at this address stops when idle and starts on the next request: readiness does not probe it. */
  wakesOnRequest(url: string): boolean;
  /**
   * A bulk embedding endpoint that takes jobs rather than HTTP requests: the call that runs one job and returns its
   * output, or null for an ordinary sidecar. Such a lane is never probed; a cold start is "later", not an outage.
   */
  bulkTransport(
    endpoint: string,
  ): ((input: Record<string, unknown>) => Promise<Record<string, unknown>>) | null;
  /** The address one query is sent to, for a name that stands for several machines; the name itself otherwise. */
  queryEndpoint(endpoint: string): Promise<string>;
};

/** What a deployment decides for the engine it builds. */
export type Host = {
  /** Who may read what (above). */
  readableSet: ReadableSetResolver;
  /** How sidecars that are not plain always-up HTTP services are reached (above). OPTIONAL; bound once. */
  endpoints?: SidecarEndpoints;
  /** How acts that cost are admitted and recorded (`meter.ts`). OPTIONAL; absent, nothing is metered or refused. */
  meter?: Meter;
};

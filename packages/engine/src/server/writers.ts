/**
 * Who writes through the server: the door's configured token first (default org, any collection), then the host's
 * `writerOf` for any other token — ordered like readers, so a host can never take the operator's token over.
 */
import type { Writing } from "@louvain/engine-core";
import type { HostWriter } from "./admitted.js";
import { authorized } from "./readers.js";

/** Which writer a token, or a request's bearer header, writes as (null for none). */
export type Writers = {
  readonly of: (token: string) => Writing | null;
  readonly fromHeader: (authorization: string | undefined) => Writing | null;
};

/** The one name every holder of the door's configured token writes as. */
const TOKEN_HOLDER = "token";

/** A bearer header: the scheme, then one token. No token, or an empty one, is no writer's. */
const BEARER = /^Bearer\s+(\S+)\s*$/i;

/**
 * Resolves a bearer token to a `Writing`, checking the door's configured token before the host's `writerOf`.
 * Returns null when neither a door token nor `writerOf` is given.
 */
export function writersOf(
  doorToken?: string,
  writerOf?: (token: string) => HostWriter | null,
): Writers | null {
  if (doorToken === undefined && !writerOf) return null;
  const of = (token: string): Writing | null => {
    if (token === "") return null;
    if (doorToken !== undefined && authorized(`Bearer ${token}`, doorToken))
      return { writer: TOKEN_HOLDER, collections: "any" };
    const found = writerOf?.(token) ?? null;
    return found ? writingOf(found) : null;
  };
  return {
    of,
    fromHeader: (authorization) => of(BEARER.exec(authorization ?? "")?.[1] ?? ""),
  };
}

/** Whether a reader's org and a writer's org are the same (both absent means both default org). */
export const sameOrg = (a: string | undefined, b: string | undefined): boolean =>
  (a ?? null) === (b ?? null);

const writingOf = (found: HostWriter): Writing => ({
  writer: found.principal,
  ...(found.orgId !== undefined ? { orgId: found.orgId } : {}),
  collections: found.collections,
});

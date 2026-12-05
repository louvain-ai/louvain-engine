/**
 * Who reads through the server: a token per reader. The engine's own token reads as the default reader, and each
 * named reader's token is a file of its own beside it (`reader-files.ts`). A token is matched against every reader's in
 * constant time, with no early exit, so how long a match takes says nothing about which reader holds it, or whether
 * any does. Two readers holding one token would make the token say nothing, so the table refuses them.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { DEFAULT_READER } from "@louvain/engine-core";
import type { Admitted, HostReader } from "./admitted.js";
import { namedTokens } from "./reader-files.js";
import { EngineTokenRefused } from "./token.js";

/** Which reader a token, or a request's bearer header, reads as (null for none); and the readers beside the default. */
export type Readers = {
  readonly of: (token: string) => Admitted | null;
  readonly fromHeader: (authorization: string | undefined) => Admitted | null;
  readonly named: readonly string[];
};

/** A reader and the token it reads with. */
type Held = { readonly principal: string; readonly token: string };

/** The readers this state directory holds: the default reader with the engine's own token, and every named one. */
export const readersOf = (state: string, ownToken: string): Readers =>
  readerTable([{ principal: DEFAULT_READER, token: ownToken }, ...namedTokens(state)]);

/** The table of `held`, each token kept as its digest and compared as one. */
export function readerTable(held: readonly Held[]): Readers {
  const rows = held.map(({ principal, token }) => ({ principal, digest: digest(token) }));
  const shared = rows.find((row, i) => rows.findIndex((r) => r.digest.equals(row.digest)) !== i);
  if (shared)
    throw new EngineTokenRefused(
      `two readers hold one token (one is "${shared.principal}"): give each reader a token of its own`,
    );
  const of = (token: string): Admitted | null => {
    if (token === "") return null;
    const given = digest(token);
    let found: string | null = null;
    for (const row of rows) if (timingSafeEqual(given, row.digest)) found = row.principal;
    return found === null ? null : { principal: found };
  };
  return {
    of,
    fromHeader: (authorization) => of(BEARER.exec(authorization ?? "")?.[1] ?? ""),
    named: rows.map((r) => r.principal).filter((p) => p !== DEFAULT_READER),
  };
}

/**
 * `table`, then a host's own readers for a token the table does not hold: asked on every request, so a reader the host
 * adds or removes while the server runs is admitted or refused at once. The engine's own token and its named readers
 * come first, so a host can never take one of their tokens over. A host's reader named alone reads in the default org.
 */
export function withHostReaders(
  table: Readers,
  readerOf?: (token: string) => HostReader | null,
): Readers {
  if (!readerOf) return table;
  const host = (token: string): Admitted | null => {
    const named = token === "" ? null : readerOf(token);
    return typeof named === "string" ? { principal: named } : named;
  };
  const of = (token: string) => table.of(token) ?? host(token);
  return {
    of,
    fromHeader: (authorization) => of(BEARER.exec(authorization ?? "")?.[1] ?? ""),
    named: table.named,
  };
}

/** Whether a request's Authorization header carries `token` as a bearer, compared as a reader's token is. */
export const authorized = (authorization: string | undefined, token: string): boolean =>
  readerTable([{ principal: "holder", token }]).fromHeader(authorization) !== null;

/** A bearer header: the scheme, then one token. No token, or an empty one, is no reader's. */
const BEARER = /^Bearer\s+(\S+)\s*$/i;

const digest = (token: string): Buffer => createHash("sha256").update(token).digest();

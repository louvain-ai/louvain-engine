/**
 * The BM25 sidecar's transport (`services/keyword-index/bm25.py`): a settings record, the one POST every call makes, and the
 * listing of an org's entries. `keyword-index.ts` holds the calls themselves.
 */

import { sidecarAuthHeaders } from "../config/sidecar-auth.js";

export type Bm25Settings = {
  endpoint: string | undefined;
  timeoutMs: number;
};

/** POSTs `body` to the sidecar's `path` and reads its JSON; throws when unconfigured and on any non-2xx. */
export async function post<T>(s: Bm25Settings, path: string, body: unknown): Promise<T> {
  if (!s.endpoint) throw new Error(`bm25 ${path}: LOUVAIN_BM25_URL is not configured`);
  const res = await fetch(`${s.endpoint.replace(/\/$/, "")}/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...sidecarAuthHeaders() },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(s.timeoutMs),
  });
  if (!res.ok) throw new Error(`bm25 ${path} ${res.status}`);
  return (await res.json()) as T;
}

/** A page of `/entries`: the ids beginning with `prefix` (`doc:` for document entries), after `after`, at most `limit`. */
export type Bm25EntriesPage = { prefix?: string; after?: string; limit?: number };
/** The ids on the page, in the order of their bytes; `next` asks for the page after it, null on the last. */
export type Bm25Entries = { ids: string[]; next: string | null };

/**
 * The ids an org's index holds, a page at a time (`services/keyword-index/bm25_listing.py`): for a reconcile, never a reader's read.
 * A record or document deleted row by row reaches the index as a withdrawal; a schema or a database dropped whole
 * sends none, so a host lists the ids here, asks its own tables which it no longer holds, and withdraws those naming the
 * org (`withdraw(ids, orgId)`), which reaches an entry the sidecar's directory of entries lost. Ids only, unfenced like
 * `/delete`. Throws on any non-2xx or a malformed body.
 */
export async function entries(
  s: Bm25Settings,
  orgId: string,
  page: Bm25EntriesPage = {},
): Promise<Bm25Entries> {
  const data = await post<{ ids?: unknown; next?: unknown }>(s, "entries", { org: orgId, ...page });
  const next = data.next;
  if (!Array.isArray(data.ids) || !data.ids.every((i) => typeof i === "string")) {
    throw new Error("bm25 entries: malformed response");
  }
  if (next !== null && typeof next !== "string")
    throw new Error("bm25 entries: malformed response");
  return { ids: data.ids as string[], next };
}

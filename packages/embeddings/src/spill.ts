/**
 * A small indexing call may take the query sidecar's background lane. A bulk sidecar that stops when idle
 * was woken mostly by small calls, so a call of at most `LOUVAIN_EMBEDDINGS_SMALL_BATCH` texts goes to the always-on
 * query sidecar as `lane: "background"`: its own low-priority worker, never the queue a question waits in
 *. One call at a time per process, at most
 * `LOUVAIN_EMBEDDINGS_SMALL_BATCH_PER_MINUTE` texts a minute, and only once the bulk lane has stated its space and
 * while the query sidecar states the same one: vectors from another space are thrown away, the call goes to the bulk
 * lane, and this process stops offering any. Anything else that goes wrong (busy, unreachable, slow, refused) sends the
 * call to the bulk lane as before, so the bulk lane's limits, retries and backpressure are unchanged.
 */
import type { SidecarEndpoints } from "@louvain/engine-core";
import type { EmbedLane, RemoteClient } from "./remote.js";
import type { EmbeddingsSettingsValue } from "./settings.js";
import { spaceDifferences, statedSpace } from "./space-statement.js";

/**
 * What became of a small call offered to the background lane, with its text count: embedded there (`ok`), or sent to
 * the bulk lane because the lane was busy or absent (`busy`), failed (`failed`) or stated another space (`space`).
 * A call NEVER OFFERED goes to the bulk lane as well, said by why: larger than the small-call size (`skipped_large`),
 * another call in flight from this process (`skipped_in_flight`), the minute's budget spent (`skipped_budget`), or the
 * bulk lane not yet heard from since this process started (`skipped_unstated`). Each of those is a call that may have
 * started the bulk app.
 */
type Skipped = `skipped_${"large" | "in_flight" | "budget" | "unstated"}`;
export type SpillOutcome = { outcome: "ok" | "busy" | "failed" | "space" | Skipped; texts: number };

/** How the background lane reaches the query sidecar, who hears each outcome, and the clock its budget refills by. */
export type SpillOptions = {
  endpoints?: SidecarEndpoints | undefined;
  observe?: { spill?: ((spill: SpillOutcome) => void) | undefined } | undefined;
  now?: (() => number) | undefined;
};

/** One process's background lane: a call in flight, the texts left in its budget and when they were counted. */
type Lane = {
  remote: RemoteClient;
  value: () => EmbeddingsSettingsValue;
  options: SpillOptions;
  now: () => number;
  state: { inFlight: boolean; budget: number; at: number; off: boolean };
};

/** Whether two statements name the same space: every field either states, stated alike by the other. */
function sameSpace(a: unknown, b: unknown): boolean {
  const [x, y] = [statedSpace(a), statedSpace(b)];
  return (
    spaceDifferences(x, y, { strict: true }).length === 0 &&
    spaceDifferences(y, x, { strict: true }).length === 0
  );
}

/**
 * The query sidecar's address when this call may be offered, its texts taken from the budget; why not when the lane
 * is there but this call may not take it; null when there is no lane to offer to.
 */
function admits(l: Lane, texts: string[]): { query: string } | Skipped | null {
  const s = l.value();
  const query = s.LOUVAIN_EMBEDDINGS_URL;
  const bulk = s.LOUVAIN_EMBEDDINGS_BULK_URL || query;
  const most = s.LOUVAIN_EMBEDDINGS_SMALL_BATCH;
  if (l.state.off || !query || !bulk || query === bulk) return null;
  if (texts.length > most) return "skipped_large";
  if (l.state.inFlight) return "skipped_in_flight";
  // The bulk lane's own statement is the space recorded; until it has made one there is nothing to compare.
  if (!l.remote.lastStatedBulkSpace()) return "skipped_unstated";
  // Refilled at the minute's rate and held to a minute's worth or one whole call, whichever is more: a cap below the
  // call size would admit no call of that size at all.
  const per = s.LOUVAIN_EMBEDDINGS_SMALL_BATCH_PER_MINUTE;
  const now = l.now();
  l.state.budget = Math.min(
    Math.max(per, most),
    l.state.budget + ((now - l.state.at) / 60_000) * per,
  );
  l.state.at = now;
  if (l.state.budget < texts.length) return "skipped_budget";
  l.state.budget -= texts.length;
  return { query };
}

function said(l: Lane, outcome: SpillOutcome["outcome"], texts: number): null {
  try {
    l.options.observe?.spill?.({ outcome, texts });
  } catch {
    // swallowed: counting a spill must never change where the call goes.
  }
  return null;
}

/** One request to the background lane: its vectors, or why the call must go to the bulk lane. */
async function request(
  l: Lane,
  endpoint: string,
  batch: string[],
): Promise<number[][] | Exclude<SpillOutcome["outcome"], "ok">> {
  const s = l.value();
  const res = await fetch(`${endpoint}/embed`, {
    method: "POST",
    headers: { "content-type": "application/json", ...l.remote.authHeaders() },
    body: JSON.stringify({ texts: batch, lane: "background" }),
    signal: AbortSignal.timeout(s.LOUVAIN_EMBEDDINGS_TIMEOUT_MS),
  });
  if (res.status === 503) return "busy";
  if (!res.ok) return "failed";
  const data = (await res.json()) as { vectors?: number[][]; space?: unknown };
  if (!sameSpace(data.space, l.remote.lastStatedBulkSpace())) return "space";
  if (!Array.isArray(data.vectors) || data.vectors.length !== batch.length) return "failed";
  return data.vectors;
}

/** The call's vectors from the background lane, or null when it must go to the bulk lane instead. */
async function spill(l: Lane, named: string, texts: string[]): Promise<number[][] | null> {
  l.state.inFlight = true;
  try {
    const query = l.options.endpoints ? await l.options.endpoints.queryEndpoint(named) : named;
    const endpoint = query.replace(/\/$/, "");
    const size = l.value().LOUVAIN_EMBEDDINGS_REQUEST_BATCH;
    const vectors: number[][] = [];
    for (let offset = 0; offset < texts.length; offset += size) {
      const got = await request(l, endpoint, texts.slice(offset, offset + size));
      if (got === "space") {
        l.state.off = true;
        console.error(
          "embedding: the query sidecar states another space than the bulk lane; small indexing calls stay on the bulk lane",
        );
      }
      if (typeof got === "string") return said(l, got, texts.length);
      vectors.push(...got);
    }
    said(l, "ok", texts.length);
    return vectors;
  } catch {
    // swallowed: counted as `failed`; the call goes to the bulk lane, whose own failures are the ones reported.
    return said(l, "failed", texts.length);
  } finally {
    l.state.inFlight = false;
  }
}

/** The remote client with the background lane in front of its bulk lane, when the settings name a small-call size. */
export function withBackgroundLane(
  remote: RemoteClient,
  value: () => EmbeddingsSettingsValue,
  options: SpillOptions = {},
): RemoteClient {
  const now = options.now ?? Date.now;
  const state = { inFlight: false, budget: 0, at: now(), off: false };
  const l: Lane = { remote, value, options, now, state };
  const remoteEmbed = async (texts: string[], lane: EmbedLane = "bulk") => {
    const offer =
      lane === "bulk" && value().LOUVAIN_EMBEDDINGS_SMALL_BATCH > 0 ? admits(l, texts) : null;
    if (typeof offer === "string") said(l, offer, texts.length);
    const spilled = offer && typeof offer === "object" ? await spill(l, offer.query, texts) : null;
    return spilled ?? remote.remoteEmbed(texts, lane);
  };
  return { ...remote, remoteEmbed };
}

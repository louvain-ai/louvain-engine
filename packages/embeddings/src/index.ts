/**
 * The embedding client: one object, made once from its settings (`createEmbedder`), that embeds documents and queries
 * through a sidecar when one is configured and in process otherwise, says whether its sidecars are healthy, and names
 * the space its vectors are in. It holds what it loads and remembers (the model, the last stated space, whether an
 * outage was said); nothing in this package is module state.
 */
import type { SidecarEndpoints } from "@louvain/engine-core";
import { createLocal, fitDimensions as fit } from "./local.js";
import {
  createRemote,
  type EmbedLane,
  type RemoteClient,
  type RemoteFailure,
  type RemoteSettings,
} from "./remote.js";
import {
  type EmbeddingSettings,
  EmbeddingsSettings,
  type EmbeddingsSettingsValue,
  modelSettingsOf,
} from "./settings.js";
import { createSpace } from "./space.js";
import { localSpaceStatement, sidecarDisagreement } from "./space-statement.js";
import { type SpillOutcome, withBackgroundLane } from "./spill.js";

export {
  EmbeddingFailed,
  type EmbeddingFailure,
  EmbeddingUnavailable,
} from "./errors.js";
export type { EmbedLane, RemoteFailure } from "./remote.js";
export {
  EMBEDDING_DIM,
  type EmbeddingSettings,
  EmbeddingsSettings,
  type EmbeddingsSettingsValue,
} from "./settings.js";
export type { EmbeddingSpace } from "./space.js";
export { spaceDifferences, statedSpace } from "./space-statement.js";
export { cosineSim, toPgVector } from "./vector.js";

/** A query embedding as it happened: how long it took, whether it produced a vector, and in which model's space. */
export type QueryEmbedTiming = { ms: number; outcome: "ok" | "empty" | "error"; model: string };

/**
 * How an embedder reaches its sidecars and tells its host what happened. `endpoints`: the deployment's (unset, every
 * sidecar is plain HTTP that is always up). `observe.query`: every query embedding's time, read where it runs, since
 * it is on the path of every question someone is waiting on. `observe.failure`: every failed remote embed (the outage
 * is logged once, so a count is needed). `observe.spill`: what became of each small indexing call offered to the query
 * sidecar's background lane (`spill.ts`). `pause`: the wait between a bulk lane's reconnects.
 */
export type EmbedderOptions = {
  endpoints?: SidecarEndpoints | undefined;
  observe?: {
    query?: ((t: QueryEmbedTiming) => void) | undefined;
    failure?: ((failure: RemoteFailure) => void) | undefined;
    spill?: ((spill: SpillOutcome) => void) | undefined;
  };
  pause?: ((ms: number) => Promise<void>) | undefined;
  /** The in-process model, replaced (a test's stub); unset, the real one, loaded on first use. */
  local?: ((texts: string[]) => Promise<number[][]>) | undefined;
};

/**
 * The in-process model an embedder holds. With `LOUVAIN_EMBEDDINGS_BULK_IN_PROCESS` (set on a process that answers no
 * question, such as a queue worker) the bulk lane never reaches a sidecar, so no backfill queues at the query sidecar,
 * and the space recorded is this process's (`createSpace`); queries still take the interactive lane. At most
 * `LOUVAIN_EMBEDDINGS_LOCAL_CONCURRENCY` forward passes run at once.
 */
function localOf(value: () => EmbeddingsSettingsValue, model: () => EmbeddingSettings) {
  return createLocal(() => ({
    model: model(),
    threads: value().LOUVAIN_EMBEDDINGS_THREADS,
    cacheDir: value().HF_HOME ?? value().TRANSFORMERS_CACHE,
    concurrency: value().LOUVAIN_EMBEDDINGS_LOCAL_CONCURRENCY,
  }));
}

/**
 * The remote as the space reads it: indexing in process (`bulkInProcess`) makes this process the producer whatever the
 * query lane names, so the space is the in-process one; a query sidecar in another space is a disagreement `/readyz`
 * already reports (`sidecarDisagreement`).
 */
function producerOf(remote: RemoteClient, bulkInProcess: () => boolean): RemoteClient {
  return {
    ...remote,
    remoteConfigured: () => !bulkInProcess() && remote.remoteConfigured(),
    bulkOnDemand: () => !bulkInProcess() && remote.bulkOnDemand(),
    laneWakesOnRequest: (lane) => !bulkInProcess() && remote.laneWakesOnRequest(lane),
  };
}

/** The remote client's settings, from the embedder's. */
function remoteSettingsOf(s: EmbeddingsSettingsValue, model: EmbeddingSettings): RemoteSettings {
  return {
    endpoint: s.LOUVAIN_EMBEDDINGS_URL,
    bulkEndpoint: s.LOUVAIN_EMBEDDINGS_BULK_URL || s.LOUVAIN_EMBEDDINGS_URL,
    timeoutMs: s.LOUVAIN_EMBEDDINGS_TIMEOUT_MS,
    bulkTimeoutMs: s.LOUVAIN_EMBEDDINGS_BULK_TIMEOUT_MS,
    localFallback: s.LOUVAIN_EMBEDDINGS_LOCAL_FALLBACK,
    requestBatch: s.LOUVAIN_EMBEDDINGS_REQUEST_BATCH,
    token: s.LOUVAIN_SIDECAR_TOKEN,
    model,
  };
}

/** The settings as the environment holds them now: what an embedder made without explicit settings is read from. */
/** The settings from the environment; `defaults` stand where the environment names nothing (a build's own default). */
export const settingsFromEnv = (defaults: Record<string, string> = {}): EmbeddingsSettingsValue =>
  EmbeddingsSettings.parse({ ...defaults, ...process.env });

/**
 * An embedder from its settings: a parsed value, or a function read once on first use (so a process that sets its
 * environment after importing a module still embeds by what it set).
 */
export function createEmbedder(
  settings: EmbeddingsSettingsValue | (() => EmbeddingsSettingsValue) = settingsFromEnv,
  options: EmbedderOptions = {},
) {
  let read: EmbeddingsSettingsValue | undefined;
  const value = (): EmbeddingsSettingsValue => {
    read ??= typeof settings === "function" ? settings() : settings;
    return read;
  };
  const model = () => modelSettingsOf(value());
  const remote = withBackgroundLane(
    createRemote(() => remoteSettingsOf(value(), model()), {
      endpoints: options.endpoints,
      onFailure: options.observe?.failure,
      pause: options.pause,
    }),
    value,
    options,
  );
  const embedLocal = options.local ?? localOf(value, model);
  const bulkInProcess = (): boolean => value().LOUVAIN_EMBEDDINGS_BULK_IN_PROCESS;
  const spaces = createSpace(producerOf(remote, bulkInProcess), model);

  /** Embed documents: stored text, no instruction prefix. */
  async function embed(texts: string[], lane: EmbedLane = "bulk"): Promise<number[][]> {
    if (texts.length === 0) return [];
    if (lane === "bulk" && bulkInProcess()) return embedLocal(texts); // indexing in process (`localOf`)
    // A configured sidecar embeds; with local fallback off its failure is an error, never a slower local embed.
    const vectors = await remote.remoteEmbed(texts, lane);
    // The sidecar cuts a Matryoshka model itself; this refuses one that returned a width no column holds.
    if (vectors) return fit(vectors, model().matryoshka);
    return embedLocal(texts);
  }

  /** Time a query embedding for the host, whichever way it ends. */
  async function timed(name: string, run: () => Promise<number[]>): Promise<number[]> {
    const started = performance.now();
    let outcome: QueryEmbedTiming["outcome"] = "error";
    try {
      const v = await run();
      outcome = v.length > 0 ? "ok" : "empty";
      return v;
    } finally {
      options.observe?.query?.({ ms: performance.now() - started, outcome, model: name });
    }
  }

  return {
    /** The model's conventions. */
    settings: model,
    embed,
    /** Embed a query: the search side of the asymmetric pair, on the interactive lane (someone is waiting on it). */
    embedQuery: (text: string): Promise<number[]> =>
      timed(
        model().model,
        async () => (await embed([model().queryInstruction + text], "interactive"))[0] ?? [],
      ),
    embedLocal,
    fitDimensions: (vectors: number[][]): number[][] => fit(vectors, model().matryoshka),
    remoteConfigured: remote.remoteConfigured,
    bulkOnDemand: remote.bulkOnDemand,
    wakesOnRequest: remote.wakesOnRequest,
    laneWakesOnRequest: remote.laneWakesOnRequest,
    sidecarHealthz: remote.sidecarHealthz,
    remoteHealth: remote.remoteHealth,
    remoteTokenCounts: remote.remoteTokenCounts,
    /** Whether a sidecar's `/healthz` agrees with this embedder's model (null), or how it does not. */
    sidecarDisagreement: (health: { model?: unknown; pooling?: unknown; dimensions?: unknown }) =>
      sidecarDisagreement(health, model()),
    /** The space this embedder's own model embeds in. */
    localSpaceStatement: () => localSpaceStatement(model()),
    space: spaces.space,
    spaceUnstated: spaces.spaceUnstated,
  };
}

export type Embedder = ReturnType<typeof createEmbedder>;

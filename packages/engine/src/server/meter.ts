/**
 * Host metering (`Host.meter`) as the server runs it: admit before a metered act, record spend after once it ran,
 * and route any throw from `spent` to telemetry rather than the caller.
 */
import type {
  IngestItem,
  ItemProblem,
  Meter,
  MeteredAct,
  MeteredCost,
  Viewer,
  Writing,
} from "@louvain/engine-core";
import type { Telemetry } from "../observability/telemetry.js";
import { ToolInputError } from "./tools/arguments.js";

/** Runs a metered tool call through `meter`, refusing with `ToolInputError` when `admit` returns a sentence. */
export async function meterToolCall<T>(
  meter: Meter | undefined,
  meta: {
    readonly act: Extract<MeteredAct, { kind: "tool" }>;
    readonly viewer: Viewer;
    readonly telemetry: Required<Telemetry>;
  },
  run: () => Promise<T>,
): Promise<T> {
  if (!meter) return run();
  const refused = await meter.admit(meta.act, meta.viewer);
  if (refused !== null) throw new ToolInputError(refused);
  try {
    return await run();
  } finally {
    recordSpent(meter, { act: meta.act, cost: { calls: 1 }, viewer: meta.viewer }, meta.telemetry);
  }
}

/** An admitted door ingest awaiting its post-run spend report. */
export type MeteredIngest = { readonly act: MeteredAct; readonly viewer: Viewer };

/** Admits a door ingest batch against `meter`; withdrawals are never asked or counted. */
export async function admitIngest(
  meter: Meter | undefined,
  batch: {
    readonly collection: string;
    readonly entries: readonly (IngestItem | ItemProblem)[];
    readonly defaultOrg: () => Promise<string>;
  },
  write: Writing,
): Promise<{ readonly metered: MeteredIngest | null } | { readonly refused: string }> {
  if (!meter) return { metered: null };
  const contentItems = batch.entries.filter((e) => !("problem" in e) && !e.removed).length;
  if (contentItems === 0) return { metered: null };
  const orgId = write.orgId ?? (await batch.defaultOrg());
  const viewer: Viewer = { orgId, principal: write.writer };
  const act: MeteredAct = { kind: "ingest", collection: batch.collection, items: contentItems };
  const refused = await meter.admit(act, viewer);
  return refused !== null ? { refused } : { metered: { act, viewer } };
}

/** Records an ingest's committed item count (`added + updated`) to `meter.spent`. */
export function recordIngestSpent(
  meter: Meter | undefined,
  metered: MeteredIngest | null,
  result: { readonly items: number; readonly telemetry: Required<Telemetry> },
): void {
  if (!meter || !metered) return;
  recordSpent(
    meter,
    { act: metered.act, cost: { items: result.items }, viewer: metered.viewer },
    result.telemetry,
  );
}

const ASK_ACT: Extract<MeteredAct, { kind: "tool" }> = {
  kind: "tool",
  tool: "louvain_ask",
  metered: "tokens",
};

/** Admits and records one `louvain_ask` run against `meter`: `admit()` before running, `spent(usage)` after. */
export function openAskMeter(
  meter: Meter | undefined,
  viewer: Viewer,
  telemetry: Required<Telemetry>,
) {
  return {
    async admit(): Promise<void> {
      if (!meter) return;
      const refused = await meter.admit(ASK_ACT, viewer);
      if (refused !== null) throw new ToolInputError(refused);
    },
    spent(usage?: { readonly inputTokens: number; readonly outputTokens: number }): void {
      if (!meter) return;
      const cost: MeteredCost = {
        calls: 1,
        ...(usage ? { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } : {}),
      };
      recordSpent(meter, { act: ASK_ACT, cost, viewer }, telemetry);
    },
  };
}

/** Reports `cost` to `meter.spent`; a throw or rejected promise goes to telemetry and never fails the caller. */
function recordSpent(
  meter: Meter,
  entry: { readonly act: MeteredAct; readonly cost: MeteredCost; readonly viewer: Viewer },
  telemetry: Required<Telemetry>,
): void {
  const tags = { kind: entry.act.kind };
  try {
    const maybe: unknown = meter.spent(entry.act, entry.cost, entry.viewer);
    if (maybe instanceof Promise)
      maybe.catch((err: unknown) => telemetry.error("engine.meter.spent", err, tags));
  } catch (err) {
    telemetry.error("engine.meter.spent", err, tags);
  }
}

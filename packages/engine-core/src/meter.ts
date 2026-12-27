import type { Viewer } from "./caller.js";

/** What a metered act cost once it ran: items ingested, tool calls, or model tokens. */
export type MeteredCost = {
  readonly items?: number;
  readonly calls?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
};

/** An act that costs a host that meters: a metered tool call, or a content-carrying ingest through the door. */
export type MeteredAct =
  | { readonly kind: "tool"; readonly tool: string; readonly metered: "call" | "tokens" }
  | { readonly kind: "ingest"; readonly collection: string; readonly items: number };

/** A host that meters: asked before an act that costs, told what it cost after. Absent: nothing is metered or refused. */
export type Meter = {
  /** Null lets the act run; a sentence refuses it, and the caller is answered with that sentence. */
  admit(act: MeteredAct, viewer: Viewer): Promise<string | null>;
  /** What the act cost once it ran, finished or not. Never refuses; a throw is telemetry, never the caller's. */
  spent(act: MeteredAct, cost: MeteredCost, viewer: Viewer): void;
};

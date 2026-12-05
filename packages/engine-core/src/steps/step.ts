import type { z } from "zod";

/**
 * A step: one named, versioned piece of work over an input, whose output is decided by what its key names and nothing
 * else. The engine runs item steps at ingest (`ItemStep`); a layer above it runs steps of its own over the same
 * contract. Whatever reuses a step's output keys it by `stepKey`, so a new version, fingerprint or config is new work.
 */
export type StepRun<Config> = {
  readonly config: Config;
  readonly now: () => Date;
  readonly log: (message: string) => void;
};

export type Step<Input, Output, Config = unknown, Run extends StepRun<Config> = StepRun<Config>> = {
  readonly id: string;
  readonly version: string;
  /** What its output depends on that neither `version` nor `config` carries: the text of its rules or its prompt. */
  readonly fingerprint?: string;
  readonly config: z.ZodType<Config>;
  run(ctx: Run, input: Input): Promise<Output>;
};

/** What a step's output is reused by: its id, version and fingerprint, and its config written with sorted keys. */
export const stepKey = (
  step: Pick<Step<unknown, unknown>, "id" | "version" | "fingerprint">,
  config: unknown,
): string => `${step.id}@${step.version}#${step.fingerprint ?? ""}:${sortedJson(config)}`;

function sortedJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${sortedJson(v)}`).join(",")}}`;
}

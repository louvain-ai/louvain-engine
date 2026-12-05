import { type Step, type StepRun, stepKey } from "./step.js";

/** An item's words as an item step reads them, and the key the item is known by. */
export type ItemText = { readonly key: string; readonly text: string };

/** What an item step gives back: the words to keep, and what it counted (`{ email: 2 }`), summed into the summary. */
export type ItemStepped = {
  readonly text: string;
  readonly counts: Readonly<Record<string, number>>;
};

/** A step plugin as it starts: a step over an item's words and its parsed config, which the engine binds (`itemStep`). */
export type StepPlugin = {
  readonly step: Step<ItemText, ItemStepped, unknown>;
  readonly config: unknown;
};

/**
 * An item step as the engine runs it: a step over an item's words, its config bound. The ingest runs every
 * configured one, in order, on each item's words before they are kept, and folds each `key` into the item's revision,
 * so a changed step reads every item again.
 */
export type ItemStep = {
  readonly id: string;
  readonly key: string;
  run(input: ItemText): Promise<ItemStepped>;
};

/** A step over an item's words, bound to its parsed config: what the engine's ingest runs (`createEngine`). */
export function itemStep<Config>(
  step: Step<ItemText, ItemStepped, Config>,
  config: Config,
  log: (message: string) => void = () => {},
): ItemStep {
  const ctx: StepRun<Config> = { config, now: () => new Date(), log };
  return { id: step.id, key: stepKey(step, config), run: (input) => step.run(ctx, input) };
}

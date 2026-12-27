import { agent as chatAgent, type Model } from "@louvain/answerer-chat";
import { definePlugin } from "@louvain/engine-core";
import { z } from "zod";
import { anthropic as anthropicModel } from "./anthropic.js";
import { limitsFrom } from "./limits.js";

export { scripted } from "./scripted.js";

/**
 * The answerers a configuration names for the app: `agent({ model: anthropic({ model: "claude-sonnet-5-5" }) })`,
 * `scripted()`, or `@louvain/answerer-chat`'s `agent({ model: chatCompletions(...) })`. The environment carries the
 * Anthropic key alone: a model without one starts `notReady`, and Ask says which setting it needs.
 */

/** Anthropic's model by name, with the key in `ANTHROPIC_API_KEY`; without a key, starts `notReady`. */
export function anthropic(o: { model: string }): Model {
  let active: Model | null = null;
  return {
    name: `anthropic ${o.model}`,
    start() {
      const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
      if (!apiKey) return { notReady: "ANTHROPIC_API_KEY" };
      active = anthropicModel({ apiKey, model: o.model });
      return null;
    },
    turn(t) {
      if (!active) {
        const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
        if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set");
        active = anthropicModel({ apiKey, model: o.model });
      }
      return active.turn(t);
    },
  };
}

const isModel = (value: unknown): value is Model =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Model).name === "string" &&
  typeof (value as Model).turn === "function";

/** The tool loop over any `Model`, reading `LOUVAIN_APP_ASK_ROUNDS` and `LOUVAIN_APP_ASK_TOKENS` when not stated. */
export const agent = definePlugin({
  kind: "answerer",
  name: "agent",
  settings: z.object({
    model: z.custom<Model>(isModel, "a model, such as anthropic({ model })"),
    rounds: z.number().int().min(1).max(10).optional(),
    tokens: z.number().int().min(20_000).max(400_000).optional(),
  }),
  create: ({ model, rounds, tokens }) => {
    const envLimits = limitsFrom(process.env);
    return chatAgent({
      model,
      rounds: rounds ?? envLimits.rounds,
      tokens: tokens ?? envLimits.tokens,
    }).create();
  },
});

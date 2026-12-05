import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { type ItemStepped, itemStep, type Step, stepKey } from "../src/index.js";

/** A step's key names its id, version, fingerprint and config, the config with its keys in order, so it is stable. */
const upper: Step<{ key: string; text: string }, ItemStepped, { suffix: string }> = {
  id: "upper",
  version: "1.0.0",
  fingerprint: "f1",
  config: z.object({ suffix: z.string() }),
  run: async (ctx, input) => ({
    text: input.text.toUpperCase() + ctx.config.suffix,
    counts: { upper: 1 },
  }),
};

test("a step's key is its id, version, fingerprint and config, whatever order the config was written in", () => {
  assert.equal(
    stepKey(upper, { b: 1, a: [2, { d: 3, c: 4 }] }),
    'upper@1.0.0#f1:{"a":[2,{"c":4,"d":3}],"b":1}',
  );
  assert.equal(stepKey(upper, { a: 1, b: 2 }), stepKey(upper, { b: 2, a: 1 }));
  assert.notEqual(stepKey(upper, { a: 1 }), stepKey({ ...upper, version: "1.0.1" }, { a: 1 }));
  assert.notEqual(stepKey(upper, { a: 1 }), stepKey({ ...upper, fingerprint: "f2" }, { a: 1 }));
});

test("an item step runs its step on an item's words with its config bound, and carries its key", async () => {
  const bound = itemStep(upper, { suffix: "!" });
  assert.equal(bound.id, "upper");
  assert.equal(bound.key, stepKey(upper, { suffix: "!" }));
  assert.deepEqual(await bound.run({ key: "k", text: "hi" }), {
    text: "HI!",
    counts: { upper: 1 },
  });
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { type ItemStep, itemStep, PluginRefused, type StepPlugin } from "@louvain/engine-core";
import { redact, redactStep } from "../src/index.js";

/**
 * The redactor (`@louvain/step-redact`): every built-in and configured pattern replaced before an item's words are kept,
 * each counted by name; a card number only where it passes the Luhn check; a configuration that is wrong refused at start.
 */
/** The redactor as the engine binds it (`createEngine`): its step and its parsed settings. */
const started = async (settings?: Parameters<typeof redact>[0]): Promise<ItemStep> => {
  const { step, config } = (await redact(settings).create()) as StepPlugin;
  return itemStep(step, config);
};
const run = async (text: string, settings?: Parameters<typeof redact>[0]) =>
  (await started(settings)).run({ key: "k", text });

test("the built-ins redact an email, a phone number and a card number, each counted", async () => {
  const out = await run(
    "Write to ana.ruiz@example.co.uk or call +44 20 7946 0958; card 4111 1111 1111 1111.",
  );
  assert.equal(
    out.text,
    "Write to [redacted:email] or call [redacted:phone]; card [redacted:card].",
  );
  assert.deepEqual(out.counts, { email: 1, phone: 1, card: 1 });
});

test("a run of digits that fails the Luhn check is not a card, and a short number is not a phone", async () => {
  const out = await run("Order 1234 5678 9012 3456 shipped; room 4021.", {
    builtIns: ["card", "phone"],
  });
  assert.equal(out.text, "Order 1234 5678 9012 3456 shipped; room 4021.");
  assert.deepEqual(out.counts, {});
});

test("a configured pattern is redacted by its name, with the replacement given", async () => {
  const settings = {
    builtIns: [] as ("email" | "phone" | "card")[],
    patterns: [{ name: "staff-id", pattern: "\\bSTF-\\d{6}\\b" }],
    replacement: "<{name}>",
  };
  const out = await run("STF-004211 and STF-123456 signed; STF-12 did not.", settings);
  assert.equal(out.text, "<staff-id> and <staff-id> signed; STF-12 did not.");
  assert.deepEqual(out.counts, { "staff-id": 2 });
});

test("a pattern that is not a regular expression, or a name used twice, is refused at start", () => {
  assert.throws(() => redact({ patterns: [{ name: "bad", pattern: "(" }] }), PluginRefused);
  assert.throws(() => redact({ patterns: [{ name: "email", pattern: "x" }] }), PluginRefused);
});

test("its key changes with its configuration, so a changed redactor reads every item again", async () => {
  const [a, b] = [await started(), await started({ replacement: "***" })];
  assert.notEqual(a.key, b.key);
  assert.ok(a.key.startsWith(`redact@1.0.0#${redactStep.fingerprint}:`));
});

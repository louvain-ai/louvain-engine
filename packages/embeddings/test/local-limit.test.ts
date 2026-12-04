import assert from "node:assert/strict";
import { test } from "node:test";
import { limiter } from "../src/local.js";

/**
 * The in-process model's concurrency cap (`LOUVAIN_EMBEDDINGS_LOCAL_CONCURRENCY`): a process that indexes in process must
 * not stack forward passes past what its machine holds. At most `max` run at once, the rest in the order they came;
 * unset, no limit.
 */
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test("at most max run at once, in the order they came", async () => {
  const limit = limiter(1);
  const order: string[] = [];
  let active = 0;
  let most = 0;
  const job = (name: string) =>
    limit(async () => {
      active += 1;
      most = Math.max(most, active);
      order.push(name);
      await tick();
      active -= 1;
    });
  await Promise.all([job("a"), job("b"), job("c")]);
  assert.equal(most, 1);
  assert.deepEqual(order, ["a", "b", "c"]);
});

test("a failed run frees its place", async () => {
  const limit = limiter(1);
  await assert.rejects(limit(async () => Promise.reject(new Error("boom"))));
  assert.equal(await limit(async () => "next"), "next");
});

test("unset, nothing waits", async () => {
  const limit = limiter(undefined);
  let active = 0;
  let most = 0;
  await Promise.all(
    [1, 2, 3].map(() =>
      limit(async () => {
        active += 1;
        most = Math.max(most, active);
        await tick();
        active -= 1;
      }),
    ),
  );
  assert.equal(most, 3);
});

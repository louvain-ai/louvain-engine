import assert from "node:assert/strict";
import { test } from "node:test";
import { type SpillOutcome, withBackgroundLane } from "../src/spill.js";
import { remoteOf, settingsOf, withFetch } from "./helpers.js";

/**
 * A small indexing call takes the query sidecar's background lane (`spill.ts`): only at or under the size,
 * only once the bulk lane has stated its space and while the query sidecar states the same, one call at a time and
 * within the minute's budget. Every other case is the bulk lane as before. Stub `fetch`, a clock of the test's own.
 */
const SPACE = {
  model: "Xenova/bge-base-en-v1.5",
  pooling: "mean",
  dimensions: 768,
  matryoshka: false,
  truncation: "after-special-tokens",
};
const LANES = {
  LOUVAIN_EMBEDDINGS_URL: "http://query.invalid",
  LOUVAIN_EMBEDDINGS_BULK_URL: "http://bulk.invalid",
  LOUVAIN_EMBEDDINGS_LOCAL_FALLBACK: "false",
  LOUVAIN_EMBEDDINGS_REQUEST_BATCH: "1",
  LOUVAIN_EMBEDDINGS_SMALL_BATCH: "4",
  LOUVAIN_EMBEDDINGS_SMALL_BATCH_PER_MINUTE: "10",
};

type Body = { texts: string[]; lane: string };
const bodyOf = (init: RequestInit | undefined): Body => JSON.parse(String(init?.body)) as Body;
/** Both sidecars answer with the space they state; `query` can be made to answer otherwise. */
const answer =
  (query: (body: Body) => Response | null = () => null) =>
  (url: string, init: RequestInit | undefined): Response => {
    const body = bodyOf(init);
    const own = new URL(url).hostname === "query.invalid" ? query(body) : null;
    return own ?? Response.json({ vectors: body.texts.map((t) => [Number(t)]), space: SPACE });
  };
const where = (calls: { url: string; init: RequestInit | undefined }[]) =>
  calls.map((c) => `${new URL(c.url).hostname.split(".")[0]}:${bodyOf(c.init).lane}`);

function clocked(env: Record<string, string> = {}) {
  let now = 0;
  const spills: SpillOutcome[] = [];
  const vars = { ...LANES, ...env };
  const remote = withBackgroundLane(remoteOf(vars), () => settingsOf(vars), {
    now: () => now,
    observe: { spill: (s) => spills.push(s) },
  });
  return { remote, spills, advance: (ms: number) => (now += ms) };
}

test("a small call waits for the bulk lane's stated space, then takes the background lane", async () => {
  await withFetch(answer(), async (calls) => {
    const { remote, spills, advance } = clocked();
    advance(60_000);
    assert.deepEqual(await remote.remoteEmbed(["1"], "bulk"), [[1]]);
    assert.deepEqual(where(calls), ["bulk:bulk"], "nothing to compare a space with yet");
    calls.length = 0;
    assert.deepEqual(await remote.remoteEmbed(["2", "3"], "bulk"), [[2], [3]]);
    assert.deepEqual(where(calls), ["query:background", "query:background"]);
    assert.deepEqual(spills, [
      { outcome: "skipped_unstated", texts: 1 },
      { outcome: "ok", texts: 2 },
    ]);
  });
});

test("the budget holds a whole call when the call size is above a minute's worth", async () => {
  await withFetch(answer(), async (calls) => {
    const { remote, advance } = clocked({
      LOUVAIN_EMBEDDINGS_SMALL_BATCH: "8",
      LOUVAIN_EMBEDDINGS_SMALL_BATCH_PER_MINUTE: "2",
    });
    await remote.remoteEmbed(["0"], "bulk");
    advance(10 * 60_000);
    calls.length = 0;
    await remote.remoteEmbed(["1", "2", "3", "4", "5", "6", "7", "8"], "bulk");
    assert.deepEqual(where(calls), Array(8).fill("query:background"));
    calls.length = 0;
    await remote.remoteEmbed(["1"], "bulk");
    assert.deepEqual(
      where(calls),
      ["bulk:bulk"],
      "spent, and never more than one call's worth banked",
    );
  });
});

test("a call over the size, a query, and an unset size never take the background lane", async () => {
  await withFetch(answer(), async (calls) => {
    const { remote, spills, advance } = clocked();
    advance(60_000);
    await remote.remoteEmbed(["0"], "bulk");
    calls.length = 0;
    await remote.remoteEmbed(["1", "2", "3", "4", "5"], "bulk");
    assert.ok(where(calls).every((w) => w === "bulk:bulk"));
    assert.deepEqual(spills.at(-1), { outcome: "skipped_large", texts: 5 });
    calls.length = 0;
    await remote.remoteEmbed(["1"], "interactive");
    assert.deepEqual(where(calls), ["query:interactive"]);
    calls.length = 0;
    const off = clocked({ LOUVAIN_EMBEDDINGS_SMALL_BATCH: "" });
    off.advance(60_000);
    await off.remote.remoteEmbed(["0"], "bulk");
    await off.remote.remoteEmbed(["1"], "bulk");
    assert.deepEqual(where(calls), ["bulk:bulk", "bulk:bulk"]);
  });
});

test("the minute's budget holds: past it a small call takes the bulk lane until it refills", async () => {
  await withFetch(answer(), async (calls) => {
    const { remote, spills, advance } = clocked();
    await remote.remoteEmbed(["0"], "bulk");
    advance(60_000);
    calls.length = 0;
    for (let i = 0; i < 3; i++) await remote.remoteEmbed(["1", "2", "3", "4"], "bulk");
    assert.equal(where(calls).filter((w) => w === "query:background").length, 8);
    assert.equal(where(calls).filter((w) => w === "bulk:bulk").length, 4);
    assert.deepEqual(spills.at(-1), { outcome: "skipped_budget", texts: 4 });
    calls.length = 0;
    advance(30_000);
    await remote.remoteEmbed(["1", "2", "3", "4"], "bulk");
    assert.deepEqual(
      where(calls),
      Array(4).fill("query:background"),
      "half a minute refilled five",
    );
  });
});

test("busy, a refusal or an unreachable query sidecar sends the call to the bulk lane, said by outcome", async () => {
  const replies: (() => Response)[] = [
    () => Response.json({ error: "busy" }, { status: 503 }),
    () => Response.json({ error: "x" }, { status: 500 }),
    () => {
      throw new TypeError("fetch failed");
    },
  ];
  let n = 0;
  await withFetch(
    answer(() => (replies[n++] as () => Response)()),
    async (calls) => {
      const { remote, spills, advance } = clocked({
        LOUVAIN_EMBEDDINGS_SMALL_BATCH_PER_MINUTE: "100",
      });
      await remote.remoteEmbed(["0"], "bulk");
      advance(60_000);
      calls.length = 0;
      for (let i = 1; i <= 3; i++)
        assert.deepEqual(await remote.remoteEmbed([String(i)], "bulk"), [[i]]);
      assert.deepEqual(where(calls), [
        "query:background",
        "bulk:bulk",
        "query:background",
        "bulk:bulk",
        "query:background",
        "bulk:bulk",
      ]);
      assert.deepEqual(
        spills.map((s) => s.outcome),
        ["skipped_unstated", "busy", "failed", "failed"],
      );
    },
  );
});

test("a query sidecar in another space is never used: its vectors are dropped and the process stops offering", async () => {
  await withFetch(
    answer((body) =>
      Response.json({
        vectors: body.texts.map(() => [99]),
        space: { ...SPACE, model: "other/model" },
      }),
    ),
    async (calls) => {
      const { remote, spills, advance } = clocked();
      await remote.remoteEmbed(["0"], "bulk");
      advance(60_000);
      calls.length = 0;
      assert.deepEqual(await remote.remoteEmbed(["1"], "bulk"), [[1]]);
      assert.deepEqual(await remote.remoteEmbed(["2"], "bulk"), [[2]]);
      assert.deepEqual(where(calls), ["query:background", "bulk:bulk", "bulk:bulk"]);
      assert.deepEqual(spills, [
        { outcome: "skipped_unstated", texts: 1 },
        { outcome: "space", texts: 1 },
      ]);
    },
  );
});

test("one call at a time: a second small call while one is on the background lane takes the bulk lane", async () => {
  let release: (() => void) | undefined;
  await withFetch(
    async (url, init) => {
      if (new URL(url).hostname === "query.invalid")
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return answer()(url, init);
    },
    async (calls) => {
      const { remote, spills, advance } = clocked();
      await remote.remoteEmbed(["0"], "bulk");
      advance(60_000);
      calls.length = 0;
      const first = remote.remoteEmbed(["1"], "bulk");
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepEqual(await remote.remoteEmbed(["2"], "bulk"), [[2]]);
      release?.();
      assert.deepEqual(await first, [[1]]);
      assert.deepEqual(where(calls), ["query:background", "bulk:bulk"]);
      assert.deepEqual(
        spills.map((x) => x.outcome),
        ["skipped_unstated", "skipped_in_flight", "ok"],
      );
    },
  );
});

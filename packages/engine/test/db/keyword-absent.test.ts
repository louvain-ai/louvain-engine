import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { NO_KEYWORD_INDEX } from "../../src/read/keyword/absent.js";
import { skipWithoutDatabase } from "./database.js";
import { type Engine, openEngine } from "./engine.js";
import { eventOf, inFolder } from "./events.js";

/**
 * A deployment with no keyword index (`LOUVAIN_BM25_URL` unset) has chosen to run without one: its searches answer on
 * their other legs, the absence is said once, and nothing is logged as an error, however many searches run. Its own
 * database and corpus, every document invented.
 */
const EVENTS = [
  eventOf(
    inFolder("studio/kiln"),
    { title: "Kiln schedule", date: "2026-02-02", text: "The kiln fires on Mondays." },
    9801,
  ),
];

let engine: Engine;
before(async () => {
  if (skipWithoutDatabase) return;
  engine = await openEngine("keyword-absent", {
    prepare: () => {
      delete process.env.LOUVAIN_BM25_URL;
    },
    events: EVENTS,
  });
});
after(async () => {
  await engine?.close();
});

/** What the engine's logger writes while `run` runs, a line a call. */
async function linesDuring(run: () => Promise<unknown>): Promise<string[]> {
  const lines: string[] = [];
  const { log, error } = console;
  console.log = (...args: unknown[]) => lines.push(args.join(" "));
  console.error = (...args: unknown[]) => lines.push(args.join(" "));
  try {
    await run();
  } finally {
    Object.assign(console, { log, error });
  }
  return lines;
}

test("with no keyword index, searches answer, the absence is said once and no error is logged", {
  skip: skipWithoutDatabase,
}, async () => {
  const pages: unknown[] = [];
  const lines = await linesDuring(async () => {
    for (let i = 0; i < 3; i++)
      pages.push(await engine.tool("louvain_search_sources", { query: "kiln schedule", limit: 5 }));
  });
  assert.match(JSON.stringify(pages.at(-1)), /Kiln schedule/);
  assert.equal(lines.filter((line) => line.includes(NO_KEYWORD_INDEX)).length, 1);
  assert.deepEqual(
    lines.filter((line) => /\berror\b/i.test(line)),
    [],
  );
});

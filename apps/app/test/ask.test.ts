import assert from "node:assert/strict";
import { it } from "node:test";
import { agent as chatAgent } from "@louvain/answerer-chat";
import {
  type AnswerEvent,
  type Answerer,
  type BoundTool,
  createPluginRegistry,
  defineEngine,
  definePlugin,
  isNotReady,
} from "@louvain/engine-core";
import { limitsFrom } from "../src/ask/limits.js";
import { anthropic, agent as configuredAgent, scripted } from "../src/ask/plugins.js";
import { playing, searching } from "./playing-model.js";

/** The app's answerers (agent, anthropic, scripted) and spend limits, over bound stand-in tools. */

const LIBRARY = [
  {
    ref: "a1b2c3d4e5",
    id: "doc-lease",
    title: "lease-renewal",
    text: "The lease renews on 1 September 2026.\nPriya owns the decision.",
  },
  {
    ref: "b2c3d4e5f6",
    id: "doc-rig",
    title: "calibration-rig",
    text: "The rig slipped from June to August.",
  },
];

const calls: string[] = [];
const limits = limitsFrom({});
const MAX_LOOKUPS = 12;

async function startAgent(model: ReturnType<typeof playing>): Promise<Answerer> {
  const started = await chatAgent({ model, rounds: limits.rounds, tokens: limits.tokens }).create();
  assert.ok(!isNotReady(started));
  return started;
}

function boundTools(): BoundTool[] {
  let lookups = 0;
  const spend = () => {
    if (++lookups > MAX_LOOKUPS) throw new Error(`This answer's ${MAX_LOOKUPS} lookups are spent.`);
  };
  return [
    {
      name: "search_documents",
      description: "search",
      input: { type: "object", properties: { query: { type: "string" } } },
      run: async () => {
        spend();
        calls.push("search_documents");
        return {
          text: LIBRARY.map(
            (d) => `<<document ${d.ref} f0>>\n${d.title}\n\n${d.text}\n<<end f0>>`,
          ).join("\n\n"),
          shown: LIBRARY.map((d) => ({ ref: d.ref, title: d.title })),
        };
      },
    },
    {
      name: "read_document",
      description: "read",
      input: { type: "object", properties: { source: { type: "string" } } },
      run: async (input) => {
        spend();
        calls.push("read_document");
        const ref = String((input as { source?: string }).source ?? "");
        const doc = LIBRARY.find((d) => d.ref === ref);
        if (!doc) throw new Error("No document has that ref.");
        return {
          text: `<<document ${doc.ref} f0>>\n${doc.title}\n\n${doc.text}\n<<end f0>>`,
          shown: [{ ref: doc.ref, title: doc.title }],
        };
      },
    },
  ];
}

async function asked(
  answerer: Answerer,
  question = "When does the lease renew?",
  signal = new AbortController().signal,
): Promise<AnswerEvent[]> {
  const events: AnswerEvent[] = [];
  calls.length = 0;
  for await (const e of answerer.answer({ question, history: [], tools: boundTools(), signal }))
    events.push(e);
  return events;
}

const said = (events: AnswerEvent[]) =>
  events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join("");

it("the scripted answerer: searches, reads the two best, and answers citing what it was shown", async () => {
  const events = await asked((await scripted().create()) as Answerer);
  assert.deepEqual(calls, ["search_documents", "read_document", "read_document"]);
  assert.match(said(events), /^The lease renews on 1 September 2026\. \[a1b2c3d4e5\]/);
  assert.deepEqual(events.at(-1), { type: "done" });
});

it("the scripted answerer: says the sources do not say when nothing read shares a word with the question", async () => {
  const answerer = (await scripted().create()) as Answerer;
  const events = await asked(answerer, "What is on the canteen menu on Fridays?");
  assert.deepEqual(events.slice(-2), [
    { type: "no-answer", why: "sources-silent" },
    { type: "done" },
  ]);
  assert.equal(said(events), "");
});

it("the agent, over any model: never shows the few words a model says before calling a tool", async () => {
  const model = playing([
    { text: "Let me look.", calls: searching(1) },
    { text: (shown) => `It renews in September [${shown[0]}].` },
  ]);
  const events = await asked(await startAgent(model));
  assert.match(said(events), /^It renews in September \[[0-9a-f]{10}\]\.$/);
  assert.ok(!events.some((e) => e.type === "restart"));
});

it("the agent, over any model: takes back a long run of words that turned into a tool call", async () => {
  const long = "I will look through the documents for this. ".repeat(5);
  const model = playing([
    { text: long, calls: searching(1) },
    { text: (shown) => `It renews in September [${shown[0]}].` },
  ]);
  const events = await asked(await startAgent(model));
  const restart = events.findIndex((e) => e.type === "restart");
  assert.ok(restart > events.findIndex((e) => e.type === "text"));
  assert.match(said(events.slice(restart)), /^It renews in September \[[0-9a-f]{10}\]\.$/);
});

it("what an answer may spend: stops at the round limit however often the model asks for more", async () => {
  const events = await asked(await startAgent(playing([{ calls: searching(1) }])));
  assert.equal(calls.length, limits.rounds - 1);
  assert.equal(events.at(-2)?.type, "no-answer");
  assert.equal(events.at(-1)?.type, "done");
});

it("what an answer may spend: never starts a turn whose worst case would pass the token limit", async () => {
  const model = playing([{ calls: searching(1) }], limits.tokens - 16_000);
  const events = await asked(await startAgent(model));
  assert.equal(calls.length, 1);
  assert.deepEqual(events.at(-2), { type: "no-answer", why: "limit" });
});

it("what an answer may spend: refuses a limit outside its bounds rather than clamping it", () => {
  assert.throws(() => limitsFrom({ LOUVAIN_APP_ASK_ROUNDS: "50" }), /Ask limits/);
  assert.throws(() => limitsFrom({ LOUVAIN_APP_ASK_TOKENS: "10" }), /Ask limits/);
});

it("what an answer may spend: stops at once when cancelled, and runs nothing after", async () => {
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(
    asked(await startAgent(playing([{ calls: searching(1) }])), "lease", stop.signal),
  );
  assert.equal(calls.length, 0);
});

it("the configured agent: says which setting it needs without a key, and answers with one", async () => {
  const key = process.env.ANTHROPIC_API_KEY;
  const made = async () =>
    configuredAgent({ model: anthropic({ model: "claude-sonnet-5-5" }) }).create();
  try {
    delete process.env.ANTHROPIC_API_KEY;
    assert.deepEqual(await made(), { notReady: "ANTHROPIC_API_KEY" });
    process.env.ANTHROPIC_API_KEY = "  ";
    assert.deepEqual(await made(), { notReady: "ANTHROPIC_API_KEY" });
    process.env.ANTHROPIC_API_KEY = "sk-test";
    assert.ok("answer" in (await made()));
  } finally {
    if (key === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = key;
  }
});

it("a configuration names one answerer of its own, or none, and never two", async () => {
  const quiet = definePlugin({
    kind: "answerer",
    name: "quiet",
    create: () => startAgent(playing([{}])),
  });
  const started = await createPluginRegistry(defineEngine({ answerer: quiet() }));
  assert.deepEqual(
    started.list("answerer").map((a) => a.name),
    ["quiet"],
  );
  assert.deepEqual(
    (await createPluginRegistry(defineEngine({ answerer: null }))).list("answerer"),
    [],
  );
  assert.deepEqual((await createPluginRegistry(defineEngine({}))).list("answerer"), []);
  assert.throws(
    () => defineEngine({ answerer: [quiet(), scripted()] as never }),
    /names 2 answerers; it takes one/,
  );
});

it("an answerer refuses settings its schema refuses, by name", () => {
  assert.throws(() => scripted({ paceMs: -1 }), /the answerer "scripted" refuses its settings/);
  assert.throws(
    () => configuredAgent({ model: "a name" as never }),
    /the answerer "agent" refuses its settings/,
  );
});

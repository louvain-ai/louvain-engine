import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { type AnswerEvent, type Answerer, type BoundTool, isNotReady } from "@louvain/engine-core";
import { agent, chatCompletions } from "../src/index.js";

type RecordedRequest = {
  readonly url: string;
  readonly auth: string | undefined;
  readonly body: Record<string, unknown>;
};

const STOP_TOOLS = "tool_calls";

async function withServer(
  handler: (req: RecordedRequest, res: ServerResponse) => void,
  run: (baseUrl: string, requests: RecordedRequest[]) => Promise<void>,
): Promise<void> {
  const requests: RecordedRequest[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      const record: RecordedRequest = {
        url: req.url ?? "",
        auth: req.headers.authorization,
        body: parsed,
      };
      requests.push(record);
      handler(record, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}/v1`, requests);
  } finally {
    server.close();
  }
}

const searchTool = (): BoundTool => ({
  name: "search_documents",
  description: "Search loaded documents.",
  input: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  run: async (input) => {
    const q = String((input as { query?: string }).query ?? "");
    return {
      text: `<<document a1b2c3d4e5 f0>>\nWorkshop Schedule\n\nQuery ${q}: closes on 14 October 2026.\n<<end f0>>`,
      shown: [{ ref: "a1b2c3d4e5", title: "Workshop Schedule" }],
    };
  },
});

async function collect(answerer: Answerer, question: string): Promise<AnswerEvent[]> {
  const events: AnswerEvent[] = [];
  for await (const e of answerer.answer({
    question,
    history: [],
    tools: [searchTool()],
    signal: new AbortController().signal,
  }))
    events.push(e);
  return events;
}

describe("@louvain/answerer-chat", () => {
  it("runs a two-round tool loop over streamed SSE, maps tool calls both ways, and sums usage", async () => {
    let round = 0;
    await withServer(
      (_req, res) => {
        round++;
        res.writeHead(200, { "content-type": "text/event-stream" });
        if (round === 1) {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_1",
                        function: { name: "search_documents", arguments: '{"qu' },
                      },
                    ],
                  },
                },
              ],
            })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [{ index: 0, function: { arguments: 'ery":"workshop"}' } }],
                  },
                  finish_reason: STOP_TOOLS,
                },
              ],
            })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 25 } })}\n\n`,
          );
          res.end("data: [DONE]\n\n");
          return;
        }
        res.write(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "The workshop closes in October " } }] })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: "[a1b2c3d4e5]." }, finish_reason: "stop" }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 220, completion_tokens: 40 } })}\n\n`,
        );
        res.end("data: [DONE]\n\n");
      },
      async (baseUrl, requests) => {
        const started = await agent({
          // Slashes at the address's end are dropped, so the request below is still /v1/chat/completions.
          model: chatCompletions({ baseUrl: `${baseUrl}//`, model: "local-test-model" }),
        }).create();
        assert.ok(!isNotReady(started));
        const events = await collect(started, "When does the workshop close?");
        assert.equal(requests.length, 2);
        assert.equal(requests[0]?.url, "/v1/chat/completions");
        assert.equal(requests[0]?.auth, undefined, "no Authorization header without keyFile");
        const secondMsgs = requests[1]?.body.messages as {
          role: string;
          tool_call_id?: string;
          content?: string;
        }[];
        const toolReply = secondMsgs.find((m) => m.role === "tool");
        assert.equal(toolReply?.tool_call_id, "call_1");
        assert.match(toolReply?.content ?? "", /Query workshop: closes on 14 October 2026/);
        const text = events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join("");
        assert.equal(text, "The workshop closes in October [a1b2c3d4e5].");
        assert.deepEqual(
          events.flatMap((e) => (e.type === "cite" ? [e.ref] : [])),
          ["a1b2c3d4e5"],
        );
        assert.deepEqual(events.at(-1), {
          type: "done",
          usage: { inputTokens: 320, outputTokens: 65 },
        });
      },
    );
  });

  it("supports non-streamed JSON replies and reads bearer key from keyFile once at start", async () => {
    const dir = mkdtempSync(join(tmpdir(), "answerer-chat-key-"));
    const keyFile = join(dir, "api.key");
    writeFileSync(keyFile, "  secret-test-key \n", "utf8");
    let round = 0;
    try {
      await withServer(
        (_req, res) => {
          round++;
          res.writeHead(200, { "content-type": "application/json" });
          if (round === 1) {
            res.end(
              JSON.stringify({
                choices: [
                  {
                    finish_reason: STOP_TOOLS,
                    message: {
                      content: null,
                      tool_calls: [
                        {
                          id: "call_json",
                          type: "function",
                          function: { name: "search_documents", arguments: '{"query":"workshop"}' },
                        },
                      ],
                    },
                  },
                ],
                usage: { prompt_tokens: 50, completion_tokens: 15 },
              }),
            );
            return;
          }
          res.end(
            JSON.stringify({
              choices: [
                {
                  finish_reason: "stop",
                  message: { content: "Closes on 14 October 2026 [a1b2c3d4e5]." },
                },
              ],
              usage: { prompt_tokens: 90, completion_tokens: 20 },
            }),
          );
        },
        async (baseUrl, requests) => {
          const started = await agent({
            model: chatCompletions({ baseUrl, model: "json-model", keyFile }),
          }).create();
          assert.ok(!isNotReady(started));
          // Deleting keyFile after start proves key was read once at start, not per turn.
          rmSync(keyFile);
          const events = await collect(started, "When does the workshop close?");
          assert.equal(requests[0]?.auth, "Bearer secret-test-key");
          assert.equal(requests[1]?.auth, "Bearer secret-test-key");
          assert.deepEqual(events.at(-1), {
            type: "done",
            usage: { inputTokens: 140, outputTokens: 35 },
          });
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("starts notReady when keyFile is missing or empty, and propagates HTTP error status", async () => {
    const missing = join(tmpdir(), `missing-key-${Date.now()}`);
    const res = await agent({
      model: chatCompletions({ baseUrl: "http://127.0.0.1:1/v1", model: "m", keyFile: missing }),
    }).create();
    assert.ok(isNotReady(res));
    assert.match(res.notReady, /keyFile/);

    await withServer(
      (_req, reply) => {
        reply.writeHead(401, { "content-type": "application/json" });
        reply.end('{"error":"unauthorized"}');
      },
      async (baseUrl) => {
        const started = await agent({
          model: chatCompletions({ baseUrl, model: "m" }),
        }).create();
        assert.ok(!isNotReady(started));
        await assert.rejects(
          collect(started, "hello"),
          (err: unknown) => err instanceof Error && (err as { status?: number }).status === 401,
        );
      },
    );
  });

  it("flushes a trailing SSE data line with no final newline", async () => {
    await withServer(
      (_req, res) => {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: "Tail chunk." }, finish_reason: "stop" }],
            usage: { prompt_tokens: 12, completion_tokens: 4 },
          })}`,
        );
      },
      async (baseUrl) => {
        const started = await agent({ model: chatCompletions({ baseUrl, model: "m" }) }).create();
        assert.ok(!isNotReady(started));
        const events = await collect(started, "hi");
        const text = events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join("");
        assert.equal(text, "Tail chunk.");
        assert.deepEqual(events.at(-1), {
          type: "done",
          usage: { inputTokens: 12, outputTokens: 4 },
        });
      },
    );
  });

  it("never reads process.env anywhere in src/", () => {
    const srcDir = fileURLToPath(new URL("../src", import.meta.url));
    for (const file of readdirSync(srcDir).filter((f) => f.endsWith(".ts"))) {
      const content = readFileSync(join(srcDir, file), "utf8");
      assert.doesNotMatch(content, /\bprocess\.env\b/, `${file} must not read process.env`);
    }
  });
});

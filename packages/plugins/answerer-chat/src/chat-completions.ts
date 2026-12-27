/**
 * OpenAI-compatible chat completions model (`POST {baseUrl}/chat/completions`). Reads its bearer key from `keyFile`
 * once at start (never from the environment, never logged); with no `keyFile`, sends no `Authorization` header so
 * local endpoints on loopback work out of the box. Zero provider-specific headers or payload extensions.
 */
import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { Message, Model, ModelEvent, Turn } from "./model.js";
import { parseJsonReply, streamSseReply, type WireCompletion } from "./sse.js";

const OPTIONS = z.strictObject({
  baseUrl: z.url(),
  model: z.string().min(1),
  keyFile: z.string().min(1).optional(),
  maxTokens: z.number().int().min(1).max(128_000).optional(),
});

type ChatOptions = z.input<typeof OPTIONS>;

type ApiMessage =
  | { role: "system" | "user"; content: string }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: {
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }[];
    }
  | { role: "tool"; tool_call_id: string; content: string };

function toApiMessages(system: string, messages: readonly Message[]): ApiMessage[] {
  const out: ApiMessage[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (m.role === "user") {
      out.push({ role: "user", content: m.text });
    } else if (m.role === "assistant") {
      out.push({
        role: "assistant",
        content: m.text || null,
        ...(m.calls.length > 0
          ? {
              tool_calls: m.calls.map((c) => ({
                id: c.id,
                type: "function" as const,
                function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) },
              })),
            }
          : {}),
      });
    } else {
      for (const r of m.results)
        out.push({ role: "tool", tool_call_id: r.callId, content: r.text });
    }
  }
  return out;
}

function buildBody(model: string, cap: number | undefined, turn: Turn): Record<string, unknown> {
  const maxTokens = cap !== undefined ? Math.min(cap, turn.maxTokens) : turn.maxTokens;
  return {
    model,
    messages: toApiMessages(turn.system, turn.messages),
    ...(turn.tools.length > 0
      ? {
          tools: turn.tools.map((t) => ({
            type: "function",
            function: { name: t.name, description: t.description, parameters: t.input },
          })),
          tool_choice: "auto",
        }
      : {}),
    max_tokens: maxTokens,
    stream: true,
    stream_options: { include_usage: true },
  };
}

function httpError(status: number, model: string): Error & { status: number } {
  const err = new Error(`chatCompletions (${model}) returned HTTP ${status}`) as Error & {
    status: number;
  };
  err.status = status;
  return err;
}

async function readKeyFile(path: string): Promise<string | null> {
  try {
    const key = (await readFile(path, "utf8")).trim();
    return key.length > 0 ? key : null;
  } catch {
    // swallowed: an unreadable keyFile is reported as `notReady` naming the setting, never a crash.
    return null;
  }
}

async function* postTurn(
  cfg: {
    readonly endpoint: string;
    readonly model: string;
    readonly maxTokens: number | undefined;
  },
  key: string | null,
  turn: Turn,
): AsyncGenerator<ModelEvent> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key) headers.authorization = `Bearer ${key}`;
  const res = await fetch(cfg.endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(buildBody(cfg.model, cfg.maxTokens, turn)),
    signal: turn.signal,
  });
  if (!res.ok) throw httpError(res.status, cfg.model);
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream") && res.body) {
    yield* streamSseReply(res.body);
    return;
  }
  yield* parseJsonReply((await res.json()) as WireCompletion);
}

/** One pass from the end, however many slashes the address holds. */
function withoutTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end--;
  return url.slice(0, end);
}

/** Creates a `Model` speaking `POST {baseUrl}/chat/completions` for use with `agent({ model })`. */
export function chatCompletions(options: ChatOptions): Model {
  const parsed = OPTIONS.parse(options);
  const cfg = {
    // one-def-ok: model-callers standalone OpenAI-compatible answerer plugin
    endpoint: `${withoutTrailingSlashes(parsed.baseUrl)}/chat/completions`,
    model: parsed.model,
    maxTokens: parsed.maxTokens,
  };
  let apiKey: string | null = null;
  let loaded = false;
  const ensureKey = async (): Promise<string | null> => {
    if (!parsed.keyFile) return null;
    if (loaded) return apiKey;
    apiKey = await readKeyFile(parsed.keyFile);
    loaded = true;
    return apiKey;
  };
  return {
    name: `chat ${parsed.model}`,
    async start() {
      if (!parsed.keyFile) return null;
      return (await ensureKey()) ? null : { notReady: `keyFile (${parsed.keyFile})` };
    },
    async *turn(turn: Turn): AsyncGenerator<ModelEvent> {
      yield* postTurn(cfg, await ensureKey(), turn);
    },
  };
}

/**
 * OpenAI-compatible chat completions response parsing: handles both streamed SSE (`text/event-stream`) and plain JSON
 * (`application/json`) replies, mapping `content`, incremental `tool_calls`, `finish_reason`, and `usage` into
 * `ModelEvent`s without vendor extensions.
 */
import type { AssistantMessage, ModelEvent } from "./model.js";

type WireToolCall = {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
};

type WireUsage = { prompt_tokens?: number; completion_tokens?: number };

export type WireCompletion = {
  choices?: {
    finish_reason?: string | null;
    message?: { content?: string | null; tool_calls?: WireToolCall[] };
    delta?: { content?: string | null; tool_calls?: WireToolCall[] };
  }[];
  usage?: WireUsage | null;
};

type CallBuilder = { id: string; name: string; args: string };

type StreamState = {
  text: string;
  finish: string | null | undefined;
  usage: { inputTokens: number; outputTokens: number };
  readonly calls: Map<number, CallBuilder>;
};

const parseArgs = (raw: string): unknown => {
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    // swallowed: malformed model tool JSON falls back to an empty object so the tool returns a clear refusal.
    return {};
  }
};

function stopReason(
  finish: string | null | undefined,
  hasCalls: boolean,
): Extract<ModelEvent, { type: "done" }>["stop"] {
  if (hasCalls || finish === "tool_calls") return "calls";
  if (finish === "length") return "length";
  if (finish === "content_filter") return "refused";
  return "end";
}

function finalizeCalls(builders: readonly CallBuilder[]): AssistantMessage["calls"] {
  return builders
    .filter((c) => c.name.length > 0)
    .map((c, idx) => ({
      id: c.id || `call_${idx}`,
      name: c.name,
      input: parseArgs(c.args),
    }));
}

/** Parses one non-streamed chat completions JSON reply into `ModelEvent`s. */
export function* parseJsonReply(body: WireCompletion): Generator<ModelEvent> {
  const choice = body.choices?.[0];
  const text = choice?.message?.content ?? "";
  if (text) yield { type: "text", text };
  const builders: CallBuilder[] = (choice?.message?.tool_calls ?? []).map((tc, i) => ({
    id: tc.id ?? `call_${i}`,
    name: tc.function?.name ?? "",
    args: tc.function?.arguments ?? "",
  }));
  const calls = finalizeCalls(builders);
  const usage = {
    inputTokens: body.usage?.prompt_tokens ?? 0,
    outputTokens: body.usage?.completion_tokens ?? 0,
  };
  yield {
    type: "done",
    stop: stopReason(choice?.finish_reason, calls.length > 0),
    message: { role: "assistant", text, calls },
    usage,
  };
}

function mergeDeltaCalls(calls: Map<number, CallBuilder>, deltas: readonly WireToolCall[]): void {
  for (const tc of deltas) {
    const idx = tc.index ?? calls.size;
    const cur = calls.get(idx) ?? { id: "", name: "", args: "" };
    if (tc.id) cur.id = tc.id;
    if (tc.function?.name) cur.name += tc.function.name;
    if (tc.function?.arguments) cur.args += tc.function.arguments;
    calls.set(idx, cur);
  }
}

function applySseLine(state: StreamState, raw: string): string | null {
  const line = raw.trim();
  if (!line.startsWith("data:")) return null;
  const payload = line.slice(5).trim();
  if (!payload || payload === "[DONE]") return null;
  const chunk = JSON.parse(payload) as WireCompletion;
  if (chunk.usage) {
    state.usage = {
      inputTokens: chunk.usage.prompt_tokens ?? state.usage.inputTokens,
      outputTokens: chunk.usage.completion_tokens ?? state.usage.outputTokens,
    };
  }
  const choice = chunk.choices?.[0];
  if (!choice) return null;
  if (choice.finish_reason) state.finish = choice.finish_reason;
  if (choice.delta?.tool_calls) mergeDeltaCalls(state.calls, choice.delta.tool_calls);
  const piece = choice.delta?.content ?? null;
  if (piece) state.text += piece;
  return piece;
}

/** Streams an SSE `Response.body` from `POST /chat/completions` into `ModelEvent`s. */
export async function* streamSseReply(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<ModelEvent> {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  const state: StreamState = {
    text: "",
    finish: undefined,
    usage: { inputTokens: 0, outputTokens: 0 },
    calls: new Map(),
  };
  let pending = "";
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      const lines = (pending + part.value).split(/\r?\n/);
      pending = lines.pop() ?? "";
      for (const raw of lines) {
        const piece = applySseLine(state, raw);
        if (piece) yield { type: "text", text: piece };
      }
    }
    const tail = pending ? applySseLine(state, pending) : null;
    if (tail) yield { type: "text", text: tail };
  } finally {
    await reader.cancel().catch(() => {
      // swallowed: stream may already be closed or aborted when releasing the reader.
    });
  }
  const ordered = [...state.calls.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c);
  const doneCalls = finalizeCalls(ordered);
  yield {
    type: "done",
    stop: stopReason(state.finish, doneCalls.length > 0),
    message: { role: "assistant", text: state.text, calls: doneCalls },
    usage: state.usage,
  };
}

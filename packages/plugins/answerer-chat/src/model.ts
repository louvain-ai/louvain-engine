/**
 * A model: one turn of a conversation in, its words and then one `done` out. `agent({ model })` drives any `Model`
 * through the engine's bound tools, and `chatCompletions` is the shipped implementation for OpenAI-compatible APIs.
 */

export type Model = {
  /** For activity and usage reports: the provider and model it runs, never a secret. */
  readonly name: string;
  /** Optional start check run once when the answerer starts; returns `{ notReady }` naming the missing setting. */
  start?(): Promise<{ readonly notReady: string } | null> | { readonly notReady: string } | null;
  turn(turn: Turn): AsyncIterable<ModelEvent>;
};

export type Turn = {
  readonly system: string;
  readonly messages: readonly Message[];
  readonly tools: readonly ToolSpec[];
  readonly maxTokens: number;
  readonly signal: AbortSignal;
};

export type Message =
  | { readonly role: "user"; readonly text: string }
  | AssistantMessage
  | { readonly role: "tool"; readonly results: readonly ToolResult[] };

/** `carry` is a provider's own record of a turn, passed back unchanged and read by no one else. */
export type AssistantMessage = {
  readonly role: "assistant";
  readonly text: string;
  readonly calls: readonly ToolCall[];
  readonly carry?: unknown;
};

type JsonSchema = Readonly<Record<string, unknown>>;
type ToolSpec = {
  readonly name: string;
  readonly description: string;
  readonly input: JsonSchema;
};
type ToolCall = { readonly id: string; readonly name: string; readonly input: unknown };
type ToolResult = { readonly callId: string; readonly text: string; readonly failed?: true };
type Usage = { readonly inputTokens: number; readonly outputTokens: number };

export type ModelEvent =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "done";
      readonly stop: "end" | "calls" | "length" | "refused";
      readonly message: AssistantMessage;
      readonly usage: Usage;
    };

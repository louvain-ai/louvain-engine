/**
 * `louvain_ask`: the engine's cited-answer tool over MCP. Listed only when an answerer is configured and ready;
 * metered by tokens (`Host.meter`), enforces the ask flow's own deadline (not the 30-second tool deadline), and
 * answers strictly from documents shown to the reader under their permission fence.
 */
import { AskBusy, type AskEvent, type Reading } from "@louvain/engine-core";
import { z } from "zod";
import type { ToolResult } from "../server/protocol.js";
import { ToolInputError } from "../server/tools/arguments.js";
import { inputSchemaOf } from "../server/tools/schema.js";

export const ASK_TOOL_NAME = "louvain_ask";

export const ASK_TOOL_ARGS = z.strictObject({
  question: z
    .string()
    .min(1)
    .max(2_000)
    .describe("The question to answer from the documents you are allowed to read."),
});

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

/** Tool listing entry for `louvain_ask`, included in `Reading.tools()` only when an answerer is ready. */
export function listedAskTool(): ReturnType<Reading["tools"]>[number] {
  return {
    name: ASK_TOOL_NAME,
    title: "Ask a cited question",
    description:
      "Answer a question strictly from the documents you are allowed to read, returning prose with `[ref]` citations " +
      "and the list of cited documents (`citations`). When the documents do not answer the question, returns `noAnswer`.",
    inputSchema: inputSchemaOf(ASK_TOOL_ARGS),
    annotations: { title: "Ask a cited question", ...READ_ONLY },
    metered: "tokens",
  };
}

type AskToolRun = {
  readonly result: ToolResult;
  readonly usage?: { readonly inputTokens: number; readonly outputTokens: number };
};

type FoldState = {
  answer: string;
  readonly sources: Map<string, { ref: string; id: string; title: string }>;
  readonly cited: string[];
  readonly citedSet: Set<string>;
  noAnswer?: "sources-silent" | "refused" | "limit";
  checked: boolean;
  checkReason?: "timeout" | "error" | undefined;
  unconfirmed?: readonly { readonly text: string; readonly reason: string }[];
  usage?: { readonly inputTokens: number; readonly outputTokens: number } | undefined;
};

function applyEvent(state: FoldState, event: AskEvent): void {
  if (event.type === "text") state.answer += event.text;
  else if (event.type === "restart") {
    state.answer = "";
    state.cited.length = 0;
    state.citedSet.clear();
  } else if (event.type === "source") {
    state.sources.set(event.ref, { ref: event.ref, id: event.id, title: event.title });
  } else if (event.type === "cite" && !state.citedSet.has(event.ref)) {
    state.citedSet.add(event.ref);
    state.cited.push(event.ref);
  } else if (event.type === "no-answer") state.noAnswer = event.why;
  else if (event.type === "unconfirmed") state.unconfirmed = event.sentences;
  else if (event.type === "done") {
    state.checked = event.checked === true;
    state.checkReason = event.checkReason;
    state.usage = event.usage;
  }
}

/** Runs `louvain_ask` through `ask` and folds the streamed `AskEvent`s into one structured MCP tool result. */
export async function runAskTool(
  ask: Reading["ask"],
  question: string,
  signal?: AbortSignal,
): Promise<AskToolRun> {
  const state: FoldState = {
    answer: "",
    sources: new Map(),
    cited: [],
    citedSet: new Set(),
    checked: false,
  };
  try {
    for await (const event of ask(question, { signal: signal ?? new AbortController().signal }))
      applyEvent(state, event);
  } catch (err) {
    if (err instanceof AskBusy)
      throw new ToolInputError(
        "Another answer is already running for this reader; wait for it to finish and try again.",
      );
    throw err;
  }
  const citations = state.cited.flatMap((ref) => {
    const s = state.sources.get(ref);
    return s ? [s] : [];
  });
  return {
    result: {
      answer: state.answer,
      citations,
      ...(state.noAnswer ? { noAnswer: state.noAnswer } : {}),
      checked: state.checked,
      ...(state.checkReason ? { checkReason: state.checkReason } : {}),
      ...(state.unconfirmed && state.unconfirmed.length > 0
        ? { unconfirmed: state.unconfirmed }
        : {}),
    },
    ...(state.usage ? { usage: state.usage } : {}),
  };
}

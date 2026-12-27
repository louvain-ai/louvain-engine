/**
 * The engine's ask flow: one question answered by the configured answerer under rules no answerer can change. Holds
 * one in-flight answer per reader (in engine-scoped state, never module-level), binds the reader's tools with minted
 * refs and unique fence marks, drops citations of unshown documents, enforces the ask deadline, meters through
 * `Host.meter`, and runs an optional `AnswerCheck` inside that same deadline.
 */
import {
  type AnswerCheck,
  type AnswerEvent,
  type Answerer,
  AskBusy,
  type AskEvent,
  type Meter,
  type One,
  type Reading,
  type Tool,
  type Viewer,
} from "@louvain/engine-core";
import type { Telemetry } from "../observability/telemetry.js";
import { openAskMeter } from "../server/meter.js";
import { runWithCheck } from "./check-run.js";
import { type Shown, shownSoFar } from "./evidence.js";
import { bindAskTools } from "./tools.js";

type AskFlowDeps = {
  readonly answerer: One<"answerer"> | null;
  readonly check: One<"check"> | null;
  readonly deadlineMs: number;
  readonly telemetry: Required<Telemetry>;
  readonly readTools: readonly Tool[];
  readonly meter?: Meter | undefined;
};

type AskAsker = {
  readonly key: string;
  readonly viewer: () => Promise<Viewer>;
};

export type AskFlow = {
  askFor(asker: AskAsker, run: Reading["tool"]): Reading["ask"];
};

type AskInput = {
  readonly question: string;
  readonly history: readonly { readonly question: string; readonly answer: string }[];
  readonly signal: AbortSignal;
};

type ReadyDeps = {
  readonly answerer: Answerer;
  readonly check: AnswerCheck | null;
  readonly deadlineMs: number;
  readonly telemetry: Required<Telemetry>;
  readonly readTools: readonly Tool[];
  readonly meter?: Meter | undefined;
};

type Usage = { readonly inputTokens: number; readonly outputTokens: number };

type Queue<T> = {
  push(item: T): void;
  close(): void;
  fail(err: unknown): void;
  iterate(): AsyncGenerator<T>;
};

/** Small unbounded async queue so bound-tool events stream alongside answerer events in order. */
function eventQueue<T>(): Queue<T> {
  const buf: T[] = [];
  let done = false;
  let error: unknown;
  let hasError = false;
  let wake: (() => void) | null = null;
  const notify = () => {
    const w = wake;
    wake = null;
    w?.();
  };
  return {
    push: (item) => {
      if (!done) {
        buf.push(item);
        notify();
      }
    },
    close: () => {
      done = true;
      notify();
    },
    fail: (err) => {
      error = err;
      hasError = true;
      done = true;
      notify();
    },
    async *iterate() {
      while (buf.length > 0 || !done) {
        if (buf.length > 0) yield buf.shift() as T;
        else
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
      }
      if (hasError) throw error;
    },
  };
}

/** Streams answerer events directly (no check configured), filtering citations and stamping `checked: false`. */
async function streamUnchecked(
  events: AsyncIterable<AnswerEvent>,
  shown: Shown,
  ctx: { readonly signal: AbortSignal; readonly emit: (event: AskEvent) => void },
): Promise<void> {
  let doneSent = false;
  for await (const event of events) {
    ctx.signal.throwIfAborted();
    if (event.type === "cite") {
      const source = shown.get(event.ref);
      if (!source) continue;
      shown.announce(source);
      ctx.emit(event);
    } else if (event.type === "done") {
      doneSent = true;
      ctx.emit({ ...event, checked: false });
    } else {
      ctx.emit(event);
    }
  }
  if (!doneSent) ctx.emit({ type: "done", checked: false });
}

async function runAnswer(
  deps: ReadyDeps & { readonly asker: AskAsker; readonly run: Reading["tool"] },
  input: AskInput,
  emit: (event: AskEvent) => void,
): Promise<void> {
  const askMeter = deps.meter
    ? openAskMeter(deps.meter, await deps.asker.viewer(), deps.telemetry)
    : null;
  if (askMeter) await askMeter.admit();
  let usage: Usage | undefined;
  const record = (e: AskEvent) => {
    if (e.type === "done" && e.usage) usage = e.usage;
    emit(e);
  };
  const late = AbortSignal.timeout(deps.deadlineMs);
  const signal = AbortSignal.any([input.signal, late]);
  const shown = shownSoFar(record);
  const tools = bindAskTools({ ...deps, signal }, shown, record);
  try {
    const events = deps.answerer.answer({ ...input, tools, signal });
    await deliver(deps, { input, shown, signal, late, emit: record }, events);
  } catch (err) {
    if (!late.aborted) throw err;
    record({ type: "no-answer", why: "limit" });
    record({ type: "done", checked: false });
  } finally {
    askMeter?.spent(usage);
  }
}

function deliver(
  deps: ReadyDeps,
  ctx: {
    readonly input: AskInput;
    readonly shown: Shown;
    readonly signal: AbortSignal;
    readonly late: AbortSignal;
    readonly emit: (event: AskEvent) => void;
  },
  events: AsyncIterable<AnswerEvent>,
): Promise<void> {
  if (!deps.check)
    return streamUnchecked(events, ctx.shown, { signal: ctx.signal, emit: ctx.emit });
  return runWithCheck(
    deps.check,
    {
      question: ctx.input.question,
      shown: ctx.shown,
      signal: ctx.signal,
      callerSignal: ctx.input.signal,
      late: ctx.late,
      telemetry: deps.telemetry,
      emit: ctx.emit,
    },
    events,
  );
}

function startStream(
  asking: Map<string, symbol>,
  ready: ReadyDeps & { readonly asker: AskAsker; readonly run: Reading["tool"] },
  input: AskInput,
): AsyncIterable<AskEvent> {
  if (asking.has(ready.asker.key))
    throw new AskBusy("Another answer is already running for this reader.");
  const mine = Symbol(ready.asker.key);
  asking.set(ready.asker.key, mine);
  const release = () => {
    if (asking.get(ready.asker.key) === mine) asking.delete(ready.asker.key);
  };
  input.signal.addEventListener("abort", release, { once: true });
  const queue = eventQueue<AskEvent>();
  void runAnswer(ready, input, (e) => queue.push(e))
    .then(() => queue.close())
    .catch((err: unknown) => {
      // swallowed: forwarded to the consumer of queue.iterate() via queue.fail(err), which rethrows it.
      queue.fail(err);
    })
    .finally(() => {
      input.signal.removeEventListener("abort", release);
      release();
    });
  return queue.iterate();
}

/** Creates an engine-scoped ask flow holding per-reader concurrency state inside the engine instance. */
export function createAskFlow(deps: AskFlowDeps): AskFlow {
  const asking = new Map<string, symbol>();
  const readyAnswerer = deps.answerer?.ready ? deps.answerer.plugin : null;
  const readyCheck = deps.check?.ready ? deps.check.plugin : null;
  const missingReason =
    deps.answerer === null
      ? "Ask has no answerer: name one in engine.config.ts, then start the engine again."
      : deps.answerer.ready
        ? ""
        : `Ask is waiting for ${deps.answerer.needs}.`;
  return {
    askFor(asker, run) {
      return (question, o) => {
        if (!readyAnswerer) throw new Error(missingReason);
        return startStream(
          asking,
          {
            answerer: readyAnswerer,
            check: readyCheck,
            deadlineMs: deps.deadlineMs,
            telemetry: deps.telemetry,
            readTools: deps.readTools,
            meter: deps.meter,
            asker,
            run,
          },
          { question, history: o.history ?? [], signal: o.signal },
        );
      };
    },
  };
}

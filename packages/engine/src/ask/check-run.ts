/**
 * Answer checking (`AnswerCheck`): when a check plugin is configured, holds the answerer's text and citations until
 * the answer finishes, runs the check inside the same deadline against every document shown, and emits either the
 * checked answer (`checked: true`) or the original unchecked answer (`checked: false`, `checkReason`) if the check
 * throws or times out.
 */
import type { AnswerCheck, AnswerEvent, AskEvent } from "@louvain/engine-core";
import type { Telemetry } from "../observability/telemetry.js";
import type { Shown } from "./evidence.js";

const CITED = /\[([a-z0-9]{4,32}(?:\s*,\s*[a-z0-9]{4,32})*)\]/gi;

type CheckContext = {
  readonly question: string;
  readonly shown: Shown;
  readonly signal: AbortSignal;
  readonly callerSignal: AbortSignal;
  readonly late: AbortSignal;
  readonly telemetry: Required<Telemetry>;
  readonly emit: (event: AskEvent) => void;
};

type DoneUsage = Extract<AnswerEvent, { type: "done" }>["usage"];

/** Extracts cited refs in order of appearance, deduplicated. */
function refsIn(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of text.matchAll(CITED)) {
    for (const part of (match[1] ?? "").split(",")) {
      const ref = part.trim();
      if (ref && !seen.has(ref)) {
        seen.add(ref);
        out.push(ref);
      }
    }
  }
  return out;
}

/** Emits only citations naming a document this answer was shown, announcing each source first. */
function emitCitations(
  refs: readonly string[],
  shown: Shown,
  emit: (event: AskEvent) => void,
): void {
  const sent = new Set<string>();
  for (const ref of refs) {
    if (sent.has(ref)) continue;
    const source = shown.get(ref);
    if (!source) continue;
    sent.add(ref);
    shown.announce(source);
    emit({ type: "cite", ref });
  }
}

const isTimeoutError = (err: unknown): boolean =>
  err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");

/** Holds answerer text/cites and runs `check` at completion inside the same deadline. */
export async function runWithCheck(
  check: AnswerCheck,
  ctx: CheckContext,
  events: AsyncIterable<AnswerEvent>,
): Promise<void> {
  let answer = "";
  let cites: string[] = [];
  let noAnswered = false;
  let usage: DoneUsage;
  for await (const event of events) {
    ctx.signal.throwIfAborted();
    if (event.type === "text") answer += event.text;
    else if (event.type === "cite") cites.push(event.ref);
    else if (event.type === "restart") {
      answer = "";
      cites = [];
    } else if (event.type === "done") usage = event.usage;
    else {
      if (event.type === "no-answer") noAnswered = true;
      ctx.emit(event);
    }
  }
  if (noAnswered || answer.trim().length === 0) {
    ctx.emit({ type: "done", ...(usage ? { usage } : {}), checked: false });
    return;
  }
  await verifyAndEmit(check, ctx, { answer, cites, usage });
}

async function verifyAndEmit(
  check: AnswerCheck,
  ctx: CheckContext,
  draft: { readonly answer: string; readonly cites: readonly string[]; readonly usage: DoneUsage },
): Promise<void> {
  const baseDone = draft.usage ? { usage: draft.usage } : {};
  try {
    const checked = await check.check({
      question: ctx.question,
      answer: draft.answer,
      evidence: ctx.shown.evidence(),
      signal: ctx.signal,
    });
    if (checked.answer) ctx.emit({ type: "text", text: checked.answer });
    emitCitations(refsIn(checked.answer), ctx.shown, ctx.emit);
    if (checked.unconfirmed.length > 0)
      ctx.emit({ type: "unconfirmed", sentences: checked.unconfirmed });
    ctx.emit({ type: "done", ...baseDone, checked: true });
  } catch (err) {
    if (ctx.callerSignal.aborted) throw err;
    ctx.telemetry.error("engine.ask.check", err);
    if (draft.answer) ctx.emit({ type: "text", text: draft.answer });
    emitCitations(draft.cites, ctx.shown, ctx.emit);
    const checkReason = ctx.late.aborted || isTimeoutError(err) ? "timeout" : "error";
    ctx.emit({ type: "done", ...baseDone, checked: false, checkReason });
  }
}

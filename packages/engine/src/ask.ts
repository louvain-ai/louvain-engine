/**
 * The engine's ask door, `@louvain/engine/ask`: a question's lifecycle — its context, phases, deadline, abort,
 * settings, and spend. Importing it does no I/O (`check-engine-door`).
 */
export type { AskContext } from "./read/ask-context.js";
export { callSignal, callTimeoutMs, spendable, stage, withAskAbort } from "./read/ask-deadline.js";
export {
  type AskSettings,
  DeadlineError,
  MIN_CALL_MS,
  type NamedEntity,
  type SentenceHooks,
} from "./read/ask-settings.js";
export {
  type AskPhase,
  askContext,
  reportPhase,
  withAskContext,
  withAskProgress,
} from "./read/question.js";

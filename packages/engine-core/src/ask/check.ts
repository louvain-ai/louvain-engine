import type { AnswerEvent } from "./answerer.js";

/** A sentence in an answer that the check could not confirm from the documents shown. */
type UnconfirmedSentence = { readonly text: string; readonly reason: string };

/** What an answer check returns: the answer as checked, and the sentences it could not confirm. */
export type CheckedAnswer = {
  readonly answer: string;
  readonly unconfirmed: readonly UnconfirmedSentence[];
};

/**
 * A check of an answer against what it was shown: the answer as checked, and the sentences it could not confirm.
 * A configuration names one check, or none (`EngineConfig.check`); with none, answers stream unchecked (`checked: false`).
 */
export type AnswerCheck = {
  check(request: {
    readonly question: string;
    readonly answer: string;
    readonly evidence: readonly {
      readonly ref: string;
      readonly title: string;
      readonly text: string;
    }[];
    readonly asOf?: string;
    readonly signal: AbortSignal;
  }): Promise<CheckedAnswer>;
};

/** Events the engine's ask flow emits: the answerer's own, each document shown, and any unconfirmed sentences. */
export type AskEvent =
  | AnswerEvent
  | {
      readonly type: "source";
      readonly ref: string;
      readonly id: string;
      readonly title: string;
      readonly passage?: string;
    }
  | { readonly type: "unconfirmed"; readonly sentences: readonly UnconfirmedSentence[] };

/** One reader already has an answer running: wait for it to finish or cancel it before asking again. */
export class AskBusy extends Error {
  override readonly name = "AskBusy";
}

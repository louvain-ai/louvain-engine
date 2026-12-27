/**
 * What an answer has been shown: each document given a random 10-hex ref minted for this answer, fenced between marks
 * its own text cannot know, announced once before any citation reaches the caller, and kept as evidence for an
 * optional `AnswerCheck`.
 */
import { randomBytes } from "node:crypto";
import type { AskEvent } from "@louvain/engine-core";

type ShownSource = {
  readonly ref: string;
  readonly id: string;
  readonly title: string;
  readonly passage: string;
};

type EvidenceItem = {
  readonly ref: string;
  readonly title: string;
  readonly text: string;
};

export type Shown = {
  mint(hit: { id: string; title: string; passage: string }): ShownSource;
  get(ref: string): ShownSource | undefined;
  recordText(ref: string, text: string): void;
  evidence(): readonly EvidenceItem[];
  announce(source: ShownSource): void;
};

/** A document as the model reads it: between fence lines whose mark its own text cannot know. */
export const fenced = (fence: string, ref: string, text: { heading: string; body: string }) =>
  `<<document ${ref} ${fence}>>\n${text.heading}\n\n${text.body}\n<<end ${fence}>>`;

const makeSource = (hit: { id: string; title: string; passage: string }): ShownSource => ({
  ref: randomBytes(5).toString("hex"),
  id: hit.id,
  title: hit.title,
  passage: hit.passage,
});

/** Tracks every document shown during one answer, its minted ref, its evidence text, and whether it was announced. */
export function shownSoFar(emit: (event: AskEvent) => void): Shown {
  const byId = new Map<string, ShownSource>();
  const byRef = new Map<string, ShownSource>();
  const textByRef = new Map<string, string>();
  const announced = new Set<string>();
  return {
    mint(hit) {
      const known = byId.get(hit.id);
      if (known) return known;
      const source = makeSource(hit);
      byId.set(hit.id, source);
      byRef.set(source.ref, source);
      textByRef.set(source.ref, hit.passage);
      return source;
    },
    get: (ref) => byRef.get(ref),
    recordText: (ref, text) => {
      if (byRef.has(ref)) textByRef.set(ref, text);
    },
    evidence: () =>
      [...byRef.values()].map((s) => ({
        ref: s.ref,
        title: s.title,
        text: textByRef.get(s.ref) ?? s.passage,
      })),
    announce(source) {
      if (announced.has(source.ref)) return;
      announced.add(source.ref);
      emit({ type: "source", ...source });
    },
  };
}

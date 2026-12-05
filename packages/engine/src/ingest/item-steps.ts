/**
 * The item steps (`steps` in the configuration): each item's words go through every one, in order, before they are
 * kept, so what a step removes is never stored, indexed or embedded. What each counted is summed into the run's
 * summary, and each step's key is folded into the item's revision (`revisionOf`), so a changed step reads every item
 * again.
 */
import type { ItemStep, ItemText } from "@louvain/engine-core";
import type { IngestSummary } from "./summary.js";

export async function stepped(
  steps: readonly ItemStep[],
  { key, text }: ItemText,
  summary: IngestSummary,
): Promise<string> {
  let words = text;
  for (const step of steps) {
    const out = await step.run({ key, text: words });
    words = out.text;
    const counted = summary.steps[step.id] ?? {};
    summary.steps[step.id] = counted;
    for (const [what, n] of Object.entries(out.counts)) counted[what] = (counted[what] ?? 0) + n;
  }
  return words;
}

/** The keys an item's revision is folded with: none for a run with no step, so an engine without steps is unchanged. */
export const stepKeys = (steps: readonly ItemStep[]): readonly string[] => steps.map((s) => s.key);

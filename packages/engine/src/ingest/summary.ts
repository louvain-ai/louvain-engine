/** What one run did, item by item and in all: the words a person reads in the summary. */

type Change = "added" | "updated" | "moved" | "removed" | "unchanged";

export type ItemOutcome =
  | { key: string; change: Exclude<Change, "moved">; reader?: string }
  | { key: string; change: "moved"; from: string; reader?: string }
  | { key: string; skipped: string; reader?: string };

export type IngestSummary = {
  collection: string;
  changed: Record<Change, number>;
  skipped: Record<string, number>;
  passages: number;
  keyword: { indexed: number; unconfigured: number; missed: number; skipped: number };
  /** Why nothing was removed by absence, when a whole listing removed nothing it might have. */
  removalsHeld: string | null;
  /** Keyword entries a withdrawal could not delete; never shown, since every hit is read again from the store. */
  keywordStale: number;
  /** What each item step counted in the items read, by step and by what (`{ redact: { email: 2 } }`). */
  steps: Record<string, Record<string, number>>;
  /**
   * Every container the collection is filed under once the run is done, by this run or an earlier one, in order: what a
   * host that states who reads a collection (a permission system) files under it.
   */
  containers: string[];
};

export function emptySummary(collection: string): IngestSummary {
  return {
    collection,
    changed: { added: 0, updated: 0, moved: 0, removed: 0, unchanged: 0 },
    skipped: {},
    passages: 0,
    keyword: { indexed: 0, unconfigured: 0, missed: 0, skipped: 0 },
    removalsHeld: null,
    keywordStale: 0,
    steps: {},
    containers: [],
  };
}

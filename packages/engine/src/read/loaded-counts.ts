import { SOURCE_COUNT_CAP, type Viewer } from "@louvain/engine-core";
import { bounded } from "./bounded.js";
import { fence, type ReadContext } from "./fence.js";
import { fenced } from "./fenced.js";
import { COUNT_LIMIT } from "./listing/limits.js";
import { notQuarantined } from "./listing/quarantine.js";

/** What a reader may read, counted: how many documents, in which collections, and whether each figure is a floor. */
export type LoadedCounts = {
  documents: number;
  collections: { name: string; documents: number }[];
  /** The walk stopped at `SOURCE_COUNT_CAP` documents: every figure is "at least". */
  bounded: boolean;
};

/**
 * How many documents the reader may read, by collection, counted under the reader's fence: a collection the reader
 * cannot read is neither named nor counted, and a reader the fence refuses reads none. A document counts by its
 * current version, as a listing shows it. The walk stops one document past the cap, so a count costs what the cap
 * does, never what the store holds, and past it says "at least".
 */
export async function loadedCounts(context: ReadContext, viewer: Viewer): Promise<LoadedCounts> {
  const reader = await fence(context, viewer);
  if (!reader) return { documents: 0, collections: [], bounded: false };
  const rows = await bounded(
    context,
    (q) => q<{ name: string; documents: number }[]>`
      select name, count(*)::int as documents from (
        select d.workspace as name
        from source_document d join event_log ce on ce.id = d.current_event_id
        where d.org_id = ${reader.orgId} and ce.org_id = ${reader.orgId}
          and ${fenced(q, reader, { column: q`ce.container`, shape: "any" })} and ${notQuarantined(q, "ce")}
        limit ${COUNT_LIMIT}
      ) walked
      group by 1 order by 1`,
  );
  const documents = rows.reduce((n, r) => n + r.documents, 0);
  if (documents <= SOURCE_COUNT_CAP) return { documents, collections: [...rows], bounded: false };
  return { documents: SOURCE_COUNT_CAP, collections: [...rows], bounded: true };
}

import { logOf } from "../../host/given.js";
import { endpointOf } from "../../store/keyword-index.js";
import type { ReadContext } from "../fence.js";

/**
 * An engine with no keyword index configured (`LOUVAIN_BM25_URL` unset) runs without one by its deployment's choice,
 * which is not an outage: its searches answer on their other legs, the absence is said once, and nothing is logged as
 * an error. It names the published image, so the one line a host sees tells it what to run. The log's scrub keeps it
 * whole only as it is: at most 200 characters, with no `: ` and no quote mark.
 */
export const NO_KEYWORD_INDEX =
  "no keyword index is configured, so searches find by meaning and figures and a listing by words is empty; run ghcr.io/louvain-ai/bm25 and name it in LOUVAIN_BM25_URL";

/** Whether this engine has no keyword index; when it has none, said once in its log. */
export function keywordIndexAbsent(context: ReadContext): boolean {
  if (endpointOf(context).configured()) return false;
  logOf(context).sayOnce(NO_KEYWORD_INDEX);
  return true;
}

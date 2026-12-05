import { logOf } from "../../host/given.js";
import { endpointOf } from "../../store/keyword-index.js";
import type { ReadContext } from "../fence.js";

/**
 * An engine with no keyword index configured (`LOUVAIN_BM25_URL` unset) runs without one by its deployment's choice,
 * which is not an outage: its searches answer on their other legs, the absence is said once, and nothing is logged as
 * an error. The sentence holds no `: `, which the log's scrub would cut.
 */
export const NO_KEYWORD_INDEX =
  "no keyword index is configured (LOUVAIN_BM25_URL), so searches find by meaning and figures and a listing by words is empty";

/** Whether this engine has no keyword index; when it has none, said once in its log. */
export function keywordIndexAbsent(context: ReadContext): boolean {
  if (endpointOf(context).configured()) return false;
  logOf(context).sayOnce(NO_KEYWORD_INDEX);
  return true;
}

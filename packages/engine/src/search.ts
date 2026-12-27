/**
 * The engine's search door, `@louvain/engine/search`: the passage search, its legs, filters, vectors, context mode,
 * and keyword index, for a layer that ranks evidence its own way. Importing it does no I/O (`check-engine-door`).
 */
export { type Evidence, queryTerms, type Speaker } from "./read/context.js";
export { asPgVector, type Embedder, readEmbedderOf } from "./read/embedding.js";
export type { KeywordIndex, WordsTest } from "./read/keyword/titled.js";
export { isStatementTimeout, VECTOR_LEG_SETTINGS } from "./read/legs.js";
export type { AddedFilters, Named } from "./read/listing/filter-seam.js";
export { speakerKey } from "./read/passages/around.js";
export { passageFilter } from "./read/passages/filter.js";
export { passageColumns } from "./read/passages/fragments.js";
export { passages } from "./read/passages/index.js";
export type { KeywordLegRead, PassageLegRead, Row } from "./read/passages/leg-types.js";
export type {
  PassageFilters,
  PassageHit,
  PassageRead,
  PassageSearch,
  PassageSearchOptions,
} from "./read/passages/search.js";
export { memoisedVector, queryVectorFor, withQueryVectorMemo } from "./read/query-vector.js";
export { queryLoader } from "./read/recent-vectors.js";
export {
  DEFAULT_PASSAGE_CONTEXT,
  type PassageContextMode,
  readsPassageContext,
  writesPassageContext,
} from "./store/context-mode.js";
export { bm25 } from "./store/keyword-index.js";

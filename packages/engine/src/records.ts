/**
 * The engine's records door, `@louvain/engine/records`: a record read whole — its revisions, window, relations,
 * conversation, date precision, and source text. Importing it does no I/O (`check-engine-door`).
 */
export { type KnownPrecision, precisionsOf } from "./read/precision.js";
export { revisionsAsPassages } from "./read/records/as-passages.js";
export {
  CONVERSATION_KEY_SQL,
  type Conversation,
  conversationKeySql,
  conversationOf,
} from "./read/records/conversation.js";
export {
  RECORDS_MAX,
  type RevisionRead,
  type RevisionSummary,
  readRevision,
  revisionSummaries,
} from "./read/records/read.js";
export { relatedRevisions } from "./read/records/related.js";
export type { SourceExtent, SourceText } from "./read/records/source-text.js";
export {
  type RevisionHit,
  type RevisionWindow,
  type RevisionWindowFilters,
  revisionWindow,
} from "./read/records/window.js";

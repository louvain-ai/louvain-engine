/**
 * The engine's fence door, `@louvain/engine/fence`: the fence and the readable set — what a layer built on the engine
 * joins so its own reads keep the engine's permission check, as-of instant, statement timeout, and version order.
 * Importing it does no I/O (`check-engine-door`).
 */
export { envSetting } from "./config/env-setting.js";
export { bounded } from "./read/bounded.js";
export type { AsOf } from "./read/context.js";
export {
  fence,
  narrow,
  type ReadContext,
  type Reader,
  readContextOf,
  readsNothing,
} from "./read/fence.js";
export { containerSet, retryingStoredSets, storeSet } from "./read/fence-set.js";
export { type ContainerSetShape, fenced, readableRows } from "./read/fenced.js";
export { hooksOf } from "./read/hooks.js";
export { type Instant, instantOf, knownAtScope, withKnownAt } from "./read/instant.js";
export { type Queryable, UUID } from "./store/sql.js";
export { laterVersion, rankOf } from "./store/version.js";

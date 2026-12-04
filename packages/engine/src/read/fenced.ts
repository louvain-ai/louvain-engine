import type { PendingQuery, Row } from "postgres";
import type { Queryable } from "../store/sql.js";
import type { Reader } from "./fence.js";
import { containerSet } from "./fence-set.js";
import { relationRows } from "./relation.js";

/**
 * Two spellings of one set, admitting the same rows. `any` lets the planner estimate each element, which costs planning
 * time on a large set, and always sends the array; `unnest` is the set as a subquery (`containerSet`): the reader's
 * stored set named by its digest, whose rows the planner has statistics for, or the array hashed once where
 * it was not stored. A query takes `any` only with a plan measurement behind it, and `any` always sends the array: its
 * plan is chosen by each element's selectivity, which neither the hashed array nor a stored set shows the planner.
 */
export type ContainerSetShape = "any" | "unnest";

/** A fenced column, with its record's id column (`record`) and the set's spelling (`shape`) where they are given. */
type FencedColumn = {
  column: PendingQuery<Row[]>;
  record?: PendingQuery<Row[]>;
  shape?: ContainerSetShape;
};

/**
 * The one predicate: `column` is one of the reader's containers, or, given its `record` column, the record is one the
 * host admitted. A reader with the host's relation, not narrowed, joins it: `in (select …)`, or with `any` its rows as
 * one array the statement builds. Otherwise `unnest` (the default) is the set as a subquery (`containerSet`:
 * stored, or the array hashed once), `any` the array the planner estimates element by element.
 */
export function fenced(sql: Queryable, reader: Reader, on: PendingQuery<Row[]> | FencedColumn) {
  const { column, ...opts }: FencedColumn = "column" in on ? on : { column: on };
  const inSet = setPredicate(sql, reader, { column, ...opts });
  if (opts.record === undefined || reader.admitted.length === 0) return inSet;
  return sql`(${inSet} or ${opts.record} = any(${reader.admitted}::text[]))`;
}

function setPredicate(sql: Queryable, reader: Reader, { column, shape }: FencedColumn) {
  if (reader.relation && reader.readable === undefined)
    return shape === "any"
      ? sql`${column} = any(array(${relationRows(sql, reader.relation)}))`
      : sql`${column} in (${relationRows(sql, reader.relation)})`;
  return shape === "any"
    ? sql`${column} = any(${reader.containers}::text[])`
    : sql`${column} in (${containerSet(sql, reader.containers)})`;
}

/**
 * The reader's whole set as a subquery yielding one column: the host's relation, or the list (`containerSet`). For the
 * version rule, which asks what the reader reads anywhere, never a narrowing.
 */
export const readableRows = (sql: Queryable, reader: Reader): PendingQuery<Row[]> =>
  reader.relation
    ? relationRows(sql, reader.relation)
    : containerSet(sql, reader.readable ?? reader.containers);

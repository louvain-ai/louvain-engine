/**
 * A host's relation inside a statement. The function's name is the one piece of SQL text a host hands the engine, so
 * it is written only when the resolver registered it and it is an identifier; its arguments and settings are bound
 * parameters. A relation is checked once, by `relationOf`, and only a checked one is written into a statement.
 */
import type { ReadableRelation, ReadableSet, ReadableSetResolver } from "@louvain/engine-core";
import type { PendingQuery, Row, Sql } from "postgres";
import type { Queryable } from "../store/sql.js";

/** A function name: an identifier, or a schema and an identifier; neither starts with a digit. */
const NAME = /^(?!\d)\w+(\.(?!\d)\w+)?$/;
/** A setting a function reads: a prefix and a name, as Postgres spells a custom one (`rebac.tenant`). */
const SETTING = /^(?!\d)\w+\.(?!\d)\w+$/;

declare const checked: unique symbol;
/** A relation `relationOf` admitted: the only kind `relationRows` writes. */
export type CheckedRelation = ReadableRelation & { readonly [checked]: true };

const isRelation = (set: ReadableSet): set is ReadableRelation => "fn" in set;

const isText = (value: unknown): value is string => typeof value === "string";
const isArgument = (value: unknown): boolean =>
  isText(value) ||
  (Array.isArray(value) && value.every(isText)) ||
  (value !== null && typeof value === "object" && Object.values(value).every(isText));

/** The resolver's registered names, refused when one is not a function name: checked when the engine is built. */
export function checkRegistered(resolver: ReadableSetResolver): void {
  for (const name of resolver.relations ?? [])
    if (!NAME.test(name))
      throw new Error(
        `the host registers ${JSON.stringify(name)} as a relation, and it is not a function name`,
      );
}

/** `relation` as a statement may join it, or a throw that says why it may not. */
function relationOf(resolver: ReadableSetResolver, relation: ReadableRelation): CheckedRelation {
  const { fn, args, settings = {} } = relation;
  if (!resolver.relations?.includes(fn) || !NAME.test(fn))
    throw new Error(
      `the host's resolver named ${JSON.stringify(fn)}, which is not a relation it registered`,
    );
  if (!args.every(isArgument))
    throw new Error(
      `the relation ${fn} was handed an argument that is not text, a list of text or an object of text`,
    );
  for (const [name, value] of Object.entries(settings))
    if (!SETTING.test(name) || !isText(value))
      throw new Error(
        `the relation ${fn} reads ${JSON.stringify(name)}, which is not a setting it can be checked by`,
      );
  return relation as CheckedRelation;
}

/** The relation as a subquery yielding its one column, `r`, gated on the settings it reads. */
export function relationRows(sql: Queryable, relation: CheckedRelation): PendingQuery<Row[]> {
  // Each argument is its own parameter, typed by the function's declaration; an object goes as JSON.
  const args = relation.args.map((a) =>
    typeof a === "string" || Array.isArray(a)
      ? sql`${a as string | string[]}`
      : sql`${sql.json(a)}`,
  );
  const list = args.length === 0 ? sql`` : args.reduce((all, a) => sql`${all}, ${a}`);
  const gates = Object.entries(relation.settings ?? {}).map(
    ([name, value]) => sql`current_setting(${name}, true) = ${value}`,
  );
  const held =
    gates.length === 0 ? sql`` : sql`where ${gates.reduce((all, g) => sql`${all} and ${g}`)}`;
  return sql`select r from ${sql(relation.fn)}(${list}) r ${held}`;
}

/**
 * A reader's set as the host answers it: its relation, checked, with its rows read once for what filters outside
 * Postgres (a keyword index, a tool's grouping); or its list as given.
 */
export async function readableOf(
  sql: Sql,
  resolver: ReadableSetResolver,
  { principal, orgId }: { principal: string; orgId: string },
): Promise<{ containers: readonly string[]; relation?: CheckedRelation }> {
  const set = await resolver.readableSet(principal, orgId);
  if (!isRelation(set)) return { containers: set };
  const relation = relationOf(resolver, set);
  const rows = await sql<{ r: string }[]>`${relationRows(sql, relation)}`;
  return { containers: rows.map((row) => row.r), relation };
}

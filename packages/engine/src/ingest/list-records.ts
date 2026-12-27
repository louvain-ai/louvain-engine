/**
 * Operator record listing (`listRecords`): paged read of ingested records in key order (`(collection, key)`), one SQL
 * statement per page. An operator read beside `ingestFrom` and `deleteOrg` — never an agent tool and never fenced to a
 * reader. Withdrawn records (`current_event_id is null`) are absent, and full `text` is fetched only when requested.
 */
import type { Engine } from "../engine.js";
import { orgIn } from "../store/tenant.js";
import { ITEM_FEED } from "./item-feed.js";

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

type Cursor = { readonly collection: string; readonly key: string };

type ListedRecord = {
  readonly collection: string;
  readonly key: string;
  readonly title: string;
  readonly kind: string;
  readonly bytes: number;
  readonly loadedAt: string;
  readonly text?: string;
};

type ListRecordsOptions = {
  readonly orgId?: string;
  readonly collection?: string;
  readonly after?: string;
  readonly limit?: number;
  readonly text?: boolean;
};

type ListRecordsPage = {
  readonly records: readonly ListedRecord[];
  readonly next: string | null;
};

type Row = {
  collection: string;
  key: string;
  title: string;
  kind: string;
  bytes: number;
  loaded_at: Date;
  text?: string;
};

const encodeCursor = (c: Cursor): string =>
  Buffer.from(JSON.stringify([c.collection, c.key]), "utf8").toString("base64url");

function decodeCursor(raw: string): Cursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw new Error("listRecords: invalid `after` cursor");
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 2 ||
    typeof parsed[0] !== "string" ||
    typeof parsed[1] !== "string"
  )
    throw new Error("listRecords: invalid `after` cursor");
  return { collection: parsed[0], key: parsed[1] };
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1)
    throw new Error("listRecords: `limit` must be a positive integer");
  return Math.min(limit, MAX_LIMIT);
}

/** Lists one page of ingested records in `orgId` (default org if omitted) in `(collection, key)` order. */
export async function listRecords(
  engine: Pick<Engine, "store">,
  options: ListRecordsOptions = {},
): Promise<ListRecordsPage> {
  const { sql } = engine.store;
  const orgId = await orgIn(sql)(options.orgId);
  const limit = clampLimit(options.limit);
  const cursor = options.after ? decodeCursor(options.after) : null;
  const wantText = options.text === true;
  const rows = await sql<Row[]>`
    select
      d.workspace as collection,
      d.native_id as key,
      r.title,
      r.kind,
      octet_length(r.content)::int as bytes,
      r.indexed_at as loaded_at
      ${wantText ? sql`, r.content as text` : sql``}
    from source_document d
    join source_revision r on r.event_id = d.current_event_id and r.source_id = d.id
    where d.org_id = ${orgId}
      and d.connector = ${ITEM_FEED}
      and d.current_event_id is not null
      ${options.collection ? sql`and d.workspace = ${options.collection}` : sql``}
      ${cursor ? sql`and (d.workspace, d.native_id) > (${cursor.collection}, ${cursor.key})` : sql``}
    order by d.workspace asc, d.native_id asc
    limit ${limit + 1}`;
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page.at(-1);
  return {
    records: page.map((r) => ({
      collection: r.collection,
      key: r.key,
      title: r.title,
      kind: r.kind,
      bytes: r.bytes,
      loadedAt: new Date(r.loaded_at).toISOString(),
      ...(wantText && r.text !== undefined ? { text: r.text } : {}),
    })),
    next: hasMore && last ? encodeCursor({ collection: last.collection, key: last.key }) : null,
  };
}

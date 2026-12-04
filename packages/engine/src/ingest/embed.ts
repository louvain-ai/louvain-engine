/**
 * The embed stage: one call for every bare chunk of a batch of records, then, in a build that keeps a context vector
 * (`PassageRules.contextVector`), the contextual text of each chunk that has a context, so a chunk's two vectors come
 * from one call and are written together. The embedder sends the call in requests of its own size.
 *
 * A vector is a function of its text and its space, so a text already embedded is not embedded again: a chunk whose words
 * one of its record's recent versions holds, in the same container, takes that passage's vector (and, for the same
 * context, its context vector), and a text asked twice in one call is sent once. A source restates an unchanged record
 * as a new version on every change to its metadata (a sheet's daily copy, each reply to a calendar invitation), and each
 * version is a new event with no passages, so without this every restatement paid for every chunk again. A vector is
 * reused only from the same org, record and container, while the org's vectors are all in the embedder's current space
 * (`embedding_space`, not mixed), and never from a passage whose vector was dropped; a withdrawn passage is deleted, so
 * it is never a source. A vector grants nothing: the row it lands on is fenced by its own record's collection, exactly
 * as a freshly embedded one is.
 */
import { toPgVector } from "@louvain/embeddings";
import { telemetryOf } from "../host/given.js";
import { embedderOf } from "../store/embedder.js";
import type { PlannedContext } from "./passage-context-write.js";
import type { MemoryWriteContext, Piece } from "./passages.js";
import { type Writes, writeHooksOf } from "./writes.js";

/**
 * One record's chunks to embed and the contexts planned for them; `from`, the record they are written for, lets a chunk
 * that the record's recent versions already hold reuse its vector (absent: every chunk is embedded).
 */
export type ToEmbed = {
  missing: readonly Piece[];
  planned: readonly PlannedContext[] | null;
  from?: MemoryWriteContext;
};

/** How many of a record's most recent other versions a write looks in for a vector to reuse: bounded by its inputs. */
const REUSE_VERSIONS = 4;

/** One embedding call for the records' chunks: each record's rows, in the order given. */
export async function embedRevisions(
  writes: Writes,
  records: readonly ToEmbed[],
): Promise<SliceRow[][]> {
  const { passageRules: rules, work } = writeHooksOf(writes);
  work.check();
  const embedsContext = rules.contextVector !== null;
  const held = await heldVectors(writes, records);
  const asked = new Set<string>();
  for (const [i, { missing, planned }] of records.entries()) {
    const known = held[i] ?? NONE;
    for (const { body, seq } of missing) {
      if (!known.bare.has(body)) asked.add(body);
      const c = embedsContext ? planned?.[seq] : null;
      if (c && !known.context.has(contextual(c.context, body))) asked.add(c.embedText);
    }
  }
  const texts = [...asked];
  const vectors = texts.length > 0 ? await embedderOf(writes).embed(texts) : [];
  work.check();
  const fresh = new Map<string, string>();
  for (const [k, text] of texts.entries()) {
    const v = vectors[k];
    if (!v) throw new Error("embedding missing for passage");
    fresh.set(text, toPgVector(v));
  }
  const reused = { bare: 0, context: 0 };
  const rows = records.map((record, i) =>
    rowsOf(record, { held: held[i] ?? NONE, fresh, embedsContext, reused }),
  );
  const telemetry = telemetryOf(writes);
  if (reused.bare > 0) telemetry.count("passage.embed.reused", reused.bare, { vector: "bare" });
  if (reused.context > 0)
    telemetry.count("passage.embed.reused", reused.context, { vector: "context" });
  return rows;
}

/** The vectors a record's recent versions already hold: by bare text, and by context and text. */
type Held = { bare: Map<string, string>; context: Map<string, string> };
const NONE: Held = { bare: new Map(), context: new Map() };

/** The key a context vector is held under: its context and its chunk, both verbatim. */
const contextual = (context: string, text: string) => `${context}\u0000${text}`;

/**
 * For each record written for an event that names a record, the vectors its most recent other versions hold for these
 * chunks' words: the same org, connector, workspace, record and container, a vector still in place, and only while the
 * org's stored vectors are all in the embedder's current space. One statement per record, bounded by its own most recent
 * versions (`REUSE_VERSIONS`) and their passages.
 */
async function heldVectors(writes: Writes, records: readonly ToEmbed[]): Promise<Held[]> {
  const out = records.map(() => NONE);
  const { sql } = writes;
  const col = writeHooksOf(writes).passageRules.contextVector;
  const inSpace = new Map<string, boolean>();
  for (const [i, { from, missing }] of records.entries()) {
    if (!from || missing.length === 0) continue;
    if (!inSpace.has(from.orgId)) inSpace.set(from.orgId, await currentSpace(writes, from.orgId));
    if (!inSpace.get(from.orgId)) continue;
    const texts = [...new Set(missing.map((m) => m.body))];
    const rows = await sql<
      { text: string; vec: string; context: string | null; vec_ctx: string | null }[]
    >`
      select p.text, p.embedding::text as vec, p.context,
             ${col ? sql`${sql(col)}::text` : sql`null::text`} as vec_ctx
        from (select o.id, o.org_id
                from event_log n
                join event_log o on o.org_id = n.org_id and o.connector = n.connector
                                and o.workspace = n.workspace and o.record_key = n.record_key
               where n.id = ${from.eventId} and n.org_id = ${from.orgId} and n.record_key is not null
                 and o.id <> n.id
               order by o.id desc
               limit ${REUSE_VERSIONS}) v
        join passage p on p.event_id = v.id and p.org_id = v.org_id
       where p.container = ${from.container} and p.text = any(${texts}::text[])
         and p.embedding is not null and p.vector_dropped_at is null`;
    const held: Held = { bare: new Map(), context: new Map() };
    for (const r of rows) {
      held.bare.set(r.text, r.vec);
      if (r.context !== null && r.vec_ctx !== null)
        held.context.set(contextual(r.context, r.text), r.vec_ctx);
    }
    out[i] = held;
  }
  return out;
}

/**
 * Whether every vector `orgId` holds is in the space the embedder writes now: a recorded space, not mixed, with the
 * embedder's fingerprint. Unknown (the lane not answering, nothing recorded) is not, and the chunk is embedded afresh.
 */
async function currentSpace(writes: Writes, orgId: string): Promise<boolean> {
  const space = await embedderOf(writes).space();
  if (!space) return false;
  const [row] = await writes.sql<{ ok: boolean }[]>`
    select fingerprint = ${space.fingerprint} and not mixed as ok
      from embedding_space where org_id = ${orgId}`;
  return row?.ok === true;
}

/** A record's rows: each bare chunk's vector and each context's, held by a version or embedded in this call. */
function rowsOf(
  { missing, planned }: ToEmbed,
  {
    held,
    fresh,
    embedsContext,
    reused,
  }: {
    held: Held;
    fresh: ReadonlyMap<string, string>;
    embedsContext: boolean;
    reused: { bare: number; context: number };
  },
): SliceRow[] {
  return missing.map(({ body, seq }) => {
    const kept = held.bare.get(body);
    if (kept) reused.bare += 1;
    const vector = kept ?? fresh.get(body);
    if (!vector) throw new Error("embedding missing for passage");
    const c = planned?.[seq] ?? null;
    let contextVector: string | null = null;
    if (c && embedsContext) {
      const keptCtx = held.context.get(contextual(c.context, body));
      if (keptCtx) reused.context += 1;
      contextVector = keptCtx ?? fresh.get(c.embedText) ?? null;
      if (!contextVector) throw new Error("embedding missing for passage context");
    }
    return { seq, text: body, vector, c, contextVector };
  });
}

/** A chunk ready to write: its text, its vector, and its context with that context's vector. */
export type SliceRow = {
  seq: number;
  text: string;
  vector: string;
  c: PlannedContext | null;
  contextVector: string | null;
};

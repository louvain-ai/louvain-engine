/**
 * The engine's tools bound for one answer: search, lookup, read, and any configured read-only tool plugins. Each
 * document shown gets a random ref minted for this answer and sits between fence lines its own text cannot know.
 * Lookup count, read length and search page size stay fixed here as the flow's own sight bounds.
 */
import { randomBytes } from "node:crypto";
import type { AskEvent, BoundResult, BoundTool, Reading, Tool } from "@louvain/engine-core";
import type { Telemetry } from "../observability/telemetry.js";
import { inputSchemaOf } from "../server/tools/schema.js";
import { fenced, type Shown } from "./evidence.js";
import { LOOKUP_SPEC, READ_SPEC, SEARCH_SPEC } from "./tool-specs.js";

/** Sight bounds owned by the engine's ask flow: no answerer can raise them. */
export const ASK_LIMITS = { lookups: 12, readChars: 12_000, searchHits: 8 } as const;

class Refused extends Error {}

type ToolHit = {
  id: string;
  title?: string | null;
  modifiedAt?: string;
  excerpt?: string;
  matchedOn?: string;
  match?: { exact?: true };
};

type SearchPage = {
  sources?: ToolHit[];
  looselyRelated?: ToolHit[];
  matched?: boolean;
  note?: string | null;
  error?: string;
};

type LookupPage = {
  is?: ToolHit[];
  mentions?: ToolHit[];
  note?: string;
  error?: string;
};

type ReadPage = {
  title?: string | null;
  modifiedAt?: string;
  text?: string;
  nextOffset?: number;
  textTruncated?: boolean;
  error?: string;
};

type Binding = {
  readonly run: Reading["tool"];
  readonly signal: AbortSignal;
  readonly shown: Shown;
  readonly emit: (event: AskEvent) => void;
  readonly telemetry: Required<Telemetry>;
  readonly fence: string;
  readonly spend: () => void;
};

const day = (date?: string) => (date ? ` (modified ${date.slice(0, 10)})` : "");

const unmatched = (note: string | null | undefined, loose: number) =>
  `${note ?? "Nothing in the documents matches this search."} ${
    loose
      ? "The documents below are only loosely related: they support an answer only where their own text says so.\n\n"
      : "Search again with other words, or say the sources do not say."
  }`;

function spender(emit: (event: AskEvent) => void): () => void {
  let lookups = 0;
  return () => {
    if (++lookups <= ASK_LIMITS.lookups) return;
    emit({ type: "activity", label: `Stopped after ${ASK_LIMITS.lookups} lookups` });
    throw new Refused(
      `This answer's ${ASK_LIMITS.lookups} lookups are spent: answer from what you have.`,
    );
  };
}

async function runTracked<T>(
  b: Binding,
  said: { tool: string; label: string },
  go: () => Promise<T>,
): Promise<T> {
  b.emit({ type: "activity", label: said.label });
  try {
    return await go();
  } catch (err) {
    if (b.signal.aborted) throw err;
    b.telemetry.error("engine.ask.lookup", err, { tool: said.tool });
    throw new Refused("That lookup failed. Answer from what you have.");
  }
}

async function searchDocuments(b: Binding, query: string): Promise<BoundResult> {
  b.spend();
  const page = await runTracked(
    b,
    { tool: "search_documents", label: `Searching “${query}”` },
    () => b.run("louvain_search_sources", { query, limit: ASK_LIMITS.searchHits }, b.signal),
  );
  const raw = page as SearchPage;
  if (raw.error) throw new Refused(raw.error);
  const sources = raw.sources ?? [];
  const matched = typeof raw.matched === "boolean" ? raw.matched : sources.length > 0;
  const listed = matched ? sources : (raw.looselyRelated ?? []);
  const shownHits = listed.map((hit) => ({
    hit,
    source: b.shown.mint({
      id: hit.id,
      title: hit.title ?? "Untitled",
      passage: hit.excerpt ?? "",
    }),
  }));
  const blocks = shownHits.map(({ hit, source }) =>
    fenced(b.fence, source.ref, {
      heading: `${source.title}${day(hit.modifiedAt)}`,
      body: source.passage,
    }),
  );
  return {
    text: (matched ? "" : unmatched(raw.note, blocks.length)) + blocks.join("\n\n"),
    shown: shownHits.map(({ source }) => ({ ref: source.ref, title: source.title })),
  };
}

async function lookupDocument(b: Binding, identifier: string): Promise<BoundResult> {
  b.spend();
  const page = await runTracked(
    b,
    { tool: "lookup_document", label: `Looking up “${identifier}”` },
    () => b.run("louvain_lookup_source", { identifier }, b.signal),
  );
  const raw = page as LookupPage;
  if (raw.error) throw new Refused(raw.error);
  const items = [
    ...(raw.is ?? []).map((h) => ({ hit: h, role: `exact match (${h.matchedOn ?? "id"})` })),
    ...(raw.mentions ?? [])
      .slice(0, ASK_LIMITS.searchHits)
      .map((h) => ({ hit: h, role: "mention" })),
  ];
  const shownHits = items.map(({ hit, role }) => ({
    hit,
    role,
    source: b.shown.mint({
      id: hit.id,
      title: hit.title ?? "Untitled",
      passage: hit.excerpt ?? hit.title ?? "",
    }),
  }));
  const blocks = shownHits.map(({ hit, role, source }) =>
    fenced(b.fence, source.ref, {
      heading: `${source.title}${day(hit.modifiedAt)} [${role}]`,
      body: source.passage,
    }),
  );
  const header = raw.note ? `${raw.note}\n\n` : "";
  return {
    text: header + blocks.join("\n\n"),
    shown: shownHits.map(({ source }) => ({ ref: source.ref, title: source.title })),
  };
}

async function readPages(
  b: Binding,
  sourceId: string,
): Promise<ReadPage & { text: string; cut: boolean }> {
  let text = "";
  let first: ReadPage | undefined;
  let offset: number | undefined = 0;
  const limit = ASK_LIMITS.readChars + 1;
  while (offset !== undefined && text.length < limit) {
    const page = (await b.run("louvain_read_source", { sourceId, offset }, b.signal)) as ReadPage;
    if (page.error || page.text === undefined)
      throw new Error(page.error ?? "document not readable");
    first ??= page;
    text += page.text;
    offset = page.nextOffset;
  }
  const cut =
    offset !== undefined || text.length > ASK_LIMITS.readChars || first?.textTruncated === true;
  return { ...first, text: text.slice(0, ASK_LIMITS.readChars), cut };
}

async function readDocument(b: Binding, ref: string): Promise<BoundResult> {
  const source = b.shown.get(ref);
  if (!source)
    throw new Refused("No document has that ref: search first, then read by a ref it gave.");
  b.spend();
  const doc = await runTracked(b, { tool: "read_document", label: `Reading ${source.title}` }, () =>
    readPages(b, source.id),
  );
  const body = `${doc.text}${doc.cut ? "\n\n(The text is cut here.)" : ""}`;
  b.shown.recordText(source.ref, body);
  b.shown.announce(source);
  return {
    text: fenced(b.fence, source.ref, { heading: `${source.title}${day(doc.modifiedAt)}`, body }),
    shown: [{ ref: source.ref, title: source.title }],
  };
}

function bindPluginTool(b: Binding, tool: Tool): BoundTool {
  return {
    name: tool.name,
    description: tool.description,
    input: inputSchemaOf(tool.args),
    run: async (input) => {
      b.spend();
      const args =
        typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
      const res = await runTracked(b, { tool: tool.name, label: `Running ${tool.title}` }, () =>
        b.run(tool.name, args, b.signal),
      );
      return { text: JSON.stringify(res), shown: [] };
    },
  };
}

const textArg = (input: unknown, name: string): string | null => {
  const value = (input as Record<string, unknown> | null)?.[name];
  return typeof value === "string" && value.trim() ? value.trim() : null;
};

const requiring =
  (field: string, msg: string, fn: (value: string) => Promise<BoundResult>) => (input: unknown) => {
    const value = textArg(input, field);
    return value ? fn(value) : Promise.reject(new Refused(msg));
  };

/** Binds the engine's read tools and read-only plugin tools for one answer under `shown` and `ASK_LIMITS`. */
export function bindAskTools(
  deps: {
    readonly run: Reading["tool"];
    readonly readTools: readonly Tool[];
    readonly signal: AbortSignal;
    readonly telemetry: Required<Telemetry>;
  },
  shown: Shown,
  emit: (event: AskEvent) => void,
): BoundTool[] {
  const b: Binding = {
    run: deps.run,
    signal: deps.signal,
    shown,
    emit,
    telemetry: deps.telemetry,
    fence: randomBytes(8).toString("hex"),
    spend: spender(emit),
  };
  return [
    {
      ...SEARCH_SPEC,
      run: requiring("query", "A query is required.", (q) => searchDocuments(b, q)),
    },
    {
      ...LOOKUP_SPEC,
      run: requiring("identifier", "An identifier is required.", (id) => lookupDocument(b, id)),
    },
    {
      ...READ_SPEC,
      run: requiring("source", "A document ref is required.", (ref) =>
        readDocument(b, ref.replace(/^\[|\]$/g, "")),
      ),
    },
    ...deps.readTools.map((tool) => bindPluginTool(b, tool)),
  ];
}

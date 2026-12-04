/**
 * One request, one resolution per reader. A search fences each of its reads, and each `fence()` used to ask the host
 * again; inside `withFenceMemo` the first answer for a reader is the request's, so a set changed mid-request never
 * makes two reads of one answer disagree. Outside it every `fence()` resolves, as before. A failed resolution is not
 * kept: the next read asks again.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { ReadableSetResolver } from "@louvain/engine-core";

type Memo = Map<ReadableSetResolver, Map<string, Promise<unknown>>>;

const requests = new AsyncLocalStorage<Memo>();

/** Run `request` with one resolution per reader; nested, the outer request's memo holds. */
export const withFenceMemo = <T>(request: () => Promise<T>): Promise<T> =>
  requests.getStore() ? request() : requests.run(new Map(), request);

/** `resolve`'s answer for this resolver and reader, once per request. */
export function memoized<T>(
  resolver: ReadableSetResolver,
  reader: { orgId: string; principal: string },
  resolve: () => Promise<T>,
): Promise<T> {
  const memo = requests.getStore();
  if (!memo) return resolve();
  const byReader = memo.get(resolver) ?? new Map<string, Promise<unknown>>();
  memo.set(resolver, byReader);
  const key = `${reader.orgId}\n${reader.principal}`;
  const held = byReader.get(key) as Promise<T> | undefined;
  if (held) return held;
  const asked = resolve().catch((err: unknown) => {
    byReader.delete(key);
    throw err;
  });
  byReader.set(key, asked);
  return asked;
}

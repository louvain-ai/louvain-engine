/**
 * `--org <slug>`, as `ingest` and `search` take it: the id of the org the person named, or undefined for the default
 * org when they named none. A slug that is no org's is refused by name, before anything is read or written.
 */

import type { Engine } from "@louvain/engine";
import { OrgRefused, orgIdOf } from "@louvain/engine";

export async function orgNamed(
  engine: Engine,
  slug: string | undefined,
): Promise<string | undefined> {
  if (slug === undefined) return undefined;
  const orgId = await orgIdOf(engine.store.sql, slug);
  if (orgId === null)
    throw new OrgRefused(`there is no org named "${slug}": make it with ./engine org add ${slug}`);
  return orgId;
}
